import { AvrContextRegistry } from "../src/avrContext.js";
import { describe, it, expect, vi } from "vitest";

function makeDeps(overrides: Record<string, any> = {}) {
  return {
    driver: { updateEntityAttributes: vi.fn() },
    eiscpInstance: { command: vi.fn() },
    state: {
      getEntitiesByPhysicalAvrAndSource: vi.fn().mockReturnValue([]),
      getSubSource: vi.fn().mockReturnValue("unknown"),
      setSubSource: vi.fn()
    },
    mediaStateStore: {
      updateNowPlaying: vi.fn(),
      clearNowPlaying: vi.fn()
    },
    avrContexts: new AvrContextRegistry(),
    getPhysicalAvrId: vi.fn().mockReturnValue("M 1.2.3.4"),
    getNetZones: vi.fn().mockReturnValue([]),
    getServiceAdapter: vi.fn().mockReturnValue(undefined),
    renderZoneMedia: vi.fn(),
    updateFrontPanelDisplay: vi.fn(),
    isNowPlayingDisplay: vi.fn().mockReturnValue(false),
    maybeRequestSongInfo: vi.fn(),
    ...overrides
  };
}

it("handleFld updates FM zones and front panel for FM source", async () => {
  const mod = await import("../src/zoneAgnosticFrontPanelRouter.js");
  const { ZoneAgnosticFrontPanelRouter } = mod as any;

  const deps = makeDeps();
  deps.state.getEntitiesByPhysicalAvrAndSource.mockImplementation((_physicalAvrId: string, source: string) => (source === "fm" ? ["M 1.2.3.4 main"] : []));
  deps.getNetZones.mockReturnValue([]);

  const router = new ZoneAgnosticFrontPanelRouter(deps);

  await router.handleFld("M 1.2.3.4 main", "89.7 FM", "main");

  expect(deps.mediaStateStore.updateNowPlaying).toHaveBeenCalledWith("M 1.2.3.4 main", "fm", { station: "89.7 FM", artist: "FM Radio" });
  expect(deps.driver.updateEntityAttributes).toHaveBeenCalledWith("M 1.2.3.4 main_tuner_presets", { current_option: "" });
  expect(deps.renderZoneMedia).toHaveBeenCalledWith("M 1.2.3.4 main", true);
  expect(deps.updateFrontPanelDisplay).toHaveBeenCalledWith(["M 1.2.3.4 main"], "89.7 FM");
});

it("handleFld updates AM zones and clears a stale tuner preset", async () => {
  const mod = await import("../src/zoneAgnosticFrontPanelRouter.js");
  const { ZoneAgnosticFrontPanelRouter } = mod as any;

  const deps = makeDeps();
  deps.state.getEntitiesByPhysicalAvrAndSource.mockImplementation((_physicalAvrId: string, source: string) => (source === "am" ? ["M 1.2.3.4 main"] : []));

  const router = new ZoneAgnosticFrontPanelRouter(deps);

  await router.handleFld("M 1.2.3.4 main", "630 AM", "main");

  expect(deps.mediaStateStore.updateNowPlaying).toHaveBeenCalledWith("M 1.2.3.4 main", "am", { station: "630 AM", artist: "AM Radio" });
  expect(deps.driver.updateEntityAttributes).toHaveBeenCalledWith("M 1.2.3.4 main_tuner_presets", { current_option: "" });
  expect(deps.updateFrontPanelDisplay).toHaveBeenCalledWith(["M 1.2.3.4 main"], "630 AM");
});

it("handleFld updates NET zones when detected", async () => {
  const mod = await import("../src/zoneAgnosticFrontPanelRouter.js");
  const { ZoneAgnosticFrontPanelRouter } = mod as any;

  const serviceAdapter = { onServiceDetectedFromFld: vi.fn() };
  const deps = makeDeps({
    getNetZones: vi.fn().mockReturnValue(["M 1.2.3.4 main", "M 1.2.3.4 zone2"]),
    getServiceAdapter: vi.fn().mockReturnValue(serviceAdapter),
    state: {
      getEntitiesByPhysicalAvrAndSource: vi.fn().mockReturnValue([]),
      getSubSource: vi.fn().mockReturnValue("unknown"),
      setSubSource: vi.fn()
    }
  });

  const router = new ZoneAgnosticFrontPanelRouter(deps);

  await router.handleFld("M 1.2.3.4 main", "Spotify", "main");

  expect(deps.updateFrontPanelDisplay).toHaveBeenCalledWith(["M 1.2.3.4 main", "M 1.2.3.4 zone2"], "Spotify");
  expect(deps.state.setSubSource).toHaveBeenCalledWith("M 1.2.3.4 main", "spotify", deps.eiscpInstance, "main", deps.driver);
  expect(deps.state.setSubSource).toHaveBeenCalledWith("M 1.2.3.4 zone2", "spotify", deps.eiscpInstance, "main", deps.driver);
  expect(serviceAdapter.onServiceDetectedFromFld).toHaveBeenCalled();
  expect(deps.maybeRequestSongInfo).toHaveBeenCalledWith("spotify", 2);
});

it("handleFld does not set subsource when already correct", async () => {
  const mod = await import("../src/zoneAgnosticFrontPanelRouter.js");
  const { ZoneAgnosticFrontPanelRouter } = mod as any;

  const deps = makeDeps({
    getNetZones: vi.fn().mockReturnValue(["M 1.2.3.4 main"]),
    state: {
      getEntitiesByPhysicalAvrAndSource: vi.fn().mockReturnValue([]),
      getSubSource: vi.fn().mockReturnValue("spotify"),
      setSubSource: vi.fn()
    },
    isNowPlayingDisplay: vi.fn().mockReturnValue(false)
  });

  const router = new ZoneAgnosticFrontPanelRouter(deps);

  await router.handleFld("M 1.2.3.4 main", "Spotify", "main");

  expect(deps.state.setSubSource).not.toHaveBeenCalled();
});

it("handleFld skips setSubSource and serviceAdapter when isNowPlayingDisplay is true", async () => {
  const mod = await import("../src/zoneAgnosticFrontPanelRouter.js");
  const { ZoneAgnosticFrontPanelRouter } = mod as any;

  const deps = makeDeps({
    getNetZones: vi.fn().mockReturnValue(["M 1.2.3.4 main"]),
    isNowPlayingDisplay: vi.fn().mockReturnValue(true),
    state: {
      getEntitiesByPhysicalAvrAndSource: vi.fn().mockReturnValue([]),
      getSubSource: vi.fn().mockReturnValue("spotify"),
      setSubSource: vi.fn()
    }
  });

  const router = new ZoneAgnosticFrontPanelRouter(deps);

  await router.handleFld("M 1.2.3.4 main", "Spotify", "main");

  expect(deps.state.setSubSource).not.toHaveBeenCalled();
  expect(deps.getServiceAdapter).not.toHaveBeenCalled();
  expect(deps.maybeRequestSongInfo).toHaveBeenCalledWith("spotify", 1);
});

it("handleFld updates front panel for sourceEntityId when no FM or NET zones", async () => {
  const mod = await import("../src/zoneAgnosticFrontPanelRouter.js");
  const { ZoneAgnosticFrontPanelRouter } = mod as any;

  const deps = makeDeps();
  deps.state.getEntitiesByPhysicalAvrAndSource.mockReturnValue([]);
  deps.getNetZones.mockReturnValue([]);

  const router = new ZoneAgnosticFrontPanelRouter(deps);

  await router.handleFld("M 1.2.3.4 main", "Some text", "main");

  expect(deps.updateFrontPanelDisplay).toHaveBeenCalledWith(["M 1.2.3.4 main"], "Some text");
});

it("handleMetadata updates media state and calls service adapter", async () => {
  const mod = await import("../src/zoneAgnosticFrontPanelRouter.js");
  const { ZoneAgnosticFrontPanelRouter } = mod as any;

  const serviceAdapter = { handleMetadata: vi.fn() };
  const deps = makeDeps({
    getNetZones: vi.fn().mockReturnValue(["M 1.2.3.4 main"]),
    getServiceAdapter: vi.fn().mockReturnValue(serviceAdapter),
    state: {
      getEntitiesByPhysicalAvrAndSource: vi.fn().mockReturnValue([]),
      getSubSource: vi.fn().mockReturnValue("tidal"),
      setSubSource: vi.fn()
    }
  });

  const router = new ZoneAgnosticFrontPanelRouter(deps);

  await router.handleMetadata("M 1.2.3.4 main", { title: "Song Title", album: "Album Name", artist: "Artist Name" });

  expect(deps.mediaStateStore.updateNowPlaying).toHaveBeenCalledWith("M 1.2.3.4 main", "net", { title: "Song Title", album: "Album Name", artist: "Artist Name" });
  expect(deps.renderZoneMedia).toHaveBeenCalledWith("M 1.2.3.4 main", true);
  expect(serviceAdapter.handleMetadata).toHaveBeenCalledWith("M 1.2.3.4 main", "Artist Name");
});

it("handleMetadata returns early when argument is null", async () => {
  const mod = await import("../src/zoneAgnosticFrontPanelRouter.js");
  const { ZoneAgnosticFrontPanelRouter } = mod as any;

  const deps = makeDeps();
  const router = new ZoneAgnosticFrontPanelRouter(deps);

  await router.handleMetadata("M 1.2.3.4 main", null);

  expect(deps.mediaStateStore.updateNowPlaying).not.toHaveBeenCalled();
});

// On an FM preset the display cycles through RDS text with the preset number
// at the end ("STRKSTAD    40", "  JOUW      40", "            40"); the parser passes "STRKSTAD", "JOUW", "".
describe("handleFld and the tuner preset selection on FM", () => {
  async function fmRouter() {
    const { ZoneAgnosticFrontPanelRouter } = (await import("../src/zoneAgnosticFrontPanelRouter.js")) as any;
    const deps = makeDeps();
    deps.state.getEntitiesByPhysicalAvrAndSource.mockImplementation((_id: string, source: string) => (source === "fm" ? ["M 1.2.3.4 main"] : []));
    deps.avrContexts.get("M 1.2.3.4").tunerPresets.set([{ slot: 40, name: "STRKSTAD", band: "1", freq: "107.20" }]);
    const presetUpdates = () => (deps.driver.updateEntityAttributes.mock.calls as any[][]).filter((call) => String(call[0]).endsWith("_tuner_presets")).map((call) => call[1].current_option);
    return { router: new ZoneAgnosticFrontPanelRouter(deps), presetUpdates };
  }

  it("a preset name selects it", async () => {
    const { router, presetUpdates } = await fmRouter();
    await router.handleFld("M 1.2.3.4 main", "STRKSTAD", "main");
    expect(presetUpdates()).toEqual(["STRKSTAD"]);
  });

  it("RDS text and a blank display leave the selection (they blanked it)", async () => {
    const { router, presetUpdates } = await fmRouter();
    await router.handleFld("M 1.2.3.4 main", "JOUW", "main");
    await router.handleFld("M 1.2.3.4 main", "STREEK-", "main");
    await router.handleFld("M 1.2.3.4 main", "", "main");
    expect(presetUpdates()).toEqual([]);
  });

  it("a name the AVR also has on DAB selects the FM option", async () => {
    const { router, presetUpdates } = await fmRouter();
    const deps = (router as any).deps;
    deps.avrContexts.get("M 1.2.3.4").tunerPresets.set([
      { slot: 22, name: "STRKSTAD", band: "2", freq: "0" },
      { slot: 40, name: "STRKSTAD", band: "1", freq: "107.20" }
    ]);
    await router.handleFld("M 1.2.3.4 main", "STRKSTAD", "main");
    expect(presetUpdates()).toEqual(["STRKSTAD (FM)"]);
  });

  it("a frequency (manual tuning) that is no preset clears it", async () => {
    const { router, presetUpdates } = await fmRouter();
    await router.handleFld("M 1.2.3.4 main", "87.50 MHz", "main");
    expect(presetUpdates()).toEqual([""]);
  });
});

describe("looksLikeFrequency", () => {
  it("knows frequencies, not RDS text", async () => {
    const { looksLikeFrequency } = await import("../src/zoneAgnosticFrontPanelRouter.js");
    for (const f of ["89.7 FM", "630 AM", "107.20 MHz", "87,50"]) expect(looksLikeFrequency(f)).toBe(true);
    for (const t of ["", "JOUW", "STRKSTAD", "-STAD", "100% NL"]) expect(looksLikeFrequency(t)).toBe(false);
  });
});
