import { testMediaBrowser, testMediaBrowserServices } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { testConfigStore } from "./helpers/configStore.js";
import { avrStateManager } from "./helpers/avrState.js";
import { clearTuneInPresets, listTuneInPresets } from "./helpers/tuneInPresets.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { EiscpDriver } from "../src/eiscp.js";
import { TuneInPreloader } from "../src/tuneInPreloader.js";
import { PlayMediaCommandHandler } from "../src/playMediaCommandHandler.js";

// The AVR by itself shows only the first ten rows of My Presets; the media browser must list all of them.
const entityId = "TX-RZ50 192.0.2.103 main";
const MENU_DELAY = 500;
const OPEN_DELAY = 360; // NLSI until the AVR reports My Presets

type Options = { mode?: "modern" | "legacy"; style?: string; presets?: number; replyDelay?: number };

function setup({ mode = "modern", style = "mypresets-alphabetical", presets = 16, replyDelay = 50 }: Options = {}) {
  testConfigStore.get.mockReturnValue({ avrs: [{ model: "TX-RZ50", ip: "192.0.2.103", zone: "main", tuneinMenuStyle: style, networkNavigationMode: mode }] } as never);
  const driver = new EiscpDriver(
    { model: "TX-RZ50", host: "192.0.2.103", networkNavigationMode: mode, netMenuDelay: MENU_DELAY, tuneinPresetPosition: 1 },
    testAvrContexts,
    testConfigStore,
    avrStateManager
  );
  const context = testAvrContexts.forEntity(entityId)!;
  const titles = Array.from({ length: presets }, (_, i) => `Station ${i + 1} (Pop)`);
  const sent: { command: string; t: number }[] = [];
  const start = Date.now();
  let menu = "root";
  // An NLT header: the list it opens and, for TuneIn's lists, its title.
  const header = (service: string, layer: number) => {
    context.netList = { service, layer };
    context.netScreen = "list";
    context.netHeaderCount++;
  };
  const show = (title: string, layer: number) => {
    header("0E", layer);
    testMediaBrowserServices.setTuneInBrowseContext(entityId, title);
  };
  vi.spyOn(driver as unknown as { enqueueSend: (data: string | (() => string)) => Promise<void> }, "enqueueSend").mockImplementation(async (data) => {
    // A function gives the command when its turn comes (as EiscpDriver.enqueueSend calls it).
    const command = typeof data === "function" ? data() : data;
    sent.push({ command, t: Date.now() - start });
    if (command === "NTCTOP") {
      header("F3", 0);
    } else if (command === "NTCSELECT") {
      menu = "root";
      show("TuneIn Radio", 1);
    } else if (command.startsWith("NLSI") && menu === "root") {
      menu = "presets";
      setTimeout(() => {
        show("My Presets", 2);
        titles.slice(0, 10).forEach((title, i) => testMediaBrowserServices.ingestTuneInListEntry(entityId, `U${i}-${title}`));
      }, OPEN_DELAY);
    } else if (command.startsWith("NLAL") && command.slice(8, 10) === "02" && menu === "presets") {
      const offset = parseInt(command.slice(10, 14), 16);
      const items = titles.slice(offset, offset + parseInt(command.slice(14), 16)).map((title) => `<item iconid="2d" title="${title}" selectable="1"/>`);
      setTimeout(() => testMediaBrowserServices.ingestTuneInXmlEntries(entityId, `<items offset="${offset}" totalitems="${presets}">${items.join("")}</items>`), replyDelay);
    }
  });
  const preloader = new TuneInPreloader(driver, testAvrContexts, testMediaBrowserServices);
  const handler = new PlayMediaCommandHandler(driver, avrStateManager, testAvrContexts, testMediaBrowserServices);
  const playPreset = (index: number) =>
    handler.handle({ entityId, mediaId: `tunein:preset:${index}`, mediaType: "radio", networkNavigationMode: mode, netMenuDelay: MENU_DELAY, setZonePrefix: (cmd) => cmd });
  const browser = testMediaBrowser(avrStateManager);
  const browse = async (page = 1, limit = 100) => ((await browser.browseMedia(entityId, { paging: new uc.Paging(page, limit) })) as uc.BrowseResult).media?.items?.length;
  return { preloader, sent, commands: () => sent.map(({ command }) => command), playPreset, browse };
}

const finish = async <T>(work: Promise<T>) => {
  await vi.runAllTimersAsync();
  return work;
};

describe("TuneIn My Presets: the whole list", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearTuneInPresets(entityId);
    testMediaBrowserServices.setTuneInBrowseContext(entityId, "TuneIn Radio");
    avrStateManager.setSource(entityId, "net");
    avrStateManager.setSubSource(entityId, "tunein");
    avrStateManager.clearServiceEntryPending(entityId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    testConfigStore.get.mockReset();
  });

  it.each(["modern", "legacy"] as const)("%s: playing a preset before the list was loaded loads it, once", async (mode) => {
    const { commands, sent, playPreset, browse } = setup({ mode });
    await finish(playPreset(12));
    expect(commands()).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001", expect.stringMatching(/^NLAL....02000003E7$/), "NLSI00012"]);
    expect(listTuneInPresets(entityId)).toHaveLength(16);
    expect(await finish(browse())).toBe(16);
    // Legacy: the request fits in the pause that is there anyway. Modern: the preset follows once the whole list is there.
    if (mode === "legacy") expect(sent[4].t - sent[2].t).toBe(2 * MENU_DELAY);
    else expect(sent[4].t - sent[2].t).toBeLessThan(2 * MENU_DELAY);

    sent.length = 0;
    await finish(playPreset(3));
    expect(commands()).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001", "NLSI00003"]);
  });

  it.each([100, 600, 2100, 2550])("a preset played %d ms into the preload still leaves the whole list", async (ms) => {
    const { preloader, playPreset } = setup();
    const preload = preloader.preloadTuneInPresets(entityId);
    await vi.advanceTimersByTimeAsync(ms);
    await finish(Promise.all([playPreset(5), preload]));
    expect(listTuneInPresets(entityId)).toHaveLength(16);
  });

  it("selects the preset only after a slow list has arrived", async () => {
    const { sent, playPreset } = setup({ replyDelay: 1500 });
    await finish(playPreset(5));
    const request = sent.find(({ command }) => command.startsWith("NLAL"))!;
    expect(sent.at(-1)!.command).toBe("NLSI00005");
    expect(sent.at(-1)!.t - request.t).toBeGreaterThanOrEqual(1500);
    expect(listTuneInPresets(entityId)).toHaveLength(16);
  });

  it("plays the preset as well when the AVR never sends the list", async () => {
    const { commands, playPreset } = setup({ replyDelay: 60_000 });
    const played = playPreset(5);
    await vi.advanceTimersByTimeAsync(10_000);
    await played;
    expect(commands().at(-1)).toBe("NLSI00005");
  });

  it("does not ask for the list when the browser shows TuneIn's full menu", async () => {
    const { commands, playPreset } = setup({ style: "full" });
    await finish(playPreset(5));
    expect(commands().filter((command) => command.startsWith("NLAL"))).toEqual([]);
  });

  it("preloads more presets than fit in one page", async () => {
    const { preloader, browse } = setup({ presets: 90 });
    await finish(preloader.preloadTuneInPresets(entityId));
    expect(await finish(browse())).toBe(90);
  });

  it("a browse during the preload waits for the whole list", async () => {
    const { preloader, browse } = setup();
    const preload = preloader.preloadTuneInPresets(entityId);
    await vi.advanceTimersByTimeAsync(OPEN_DELAY + 10); // My Presets is open: ten rows
    expect(listTuneInPresets(entityId)).toHaveLength(10);
    await expect(finish(browse())).resolves.toBe(16);
    await preload;
  });

  it("a browse right after selecting TuneIn waits until the AVR has opened it", async () => {
    const { preloader, browse } = setup();
    avrStateManager.markServiceEntryPending(entityId, "tunein");
    const result = browse();
    await vi.advanceTimersByTimeAsync(1000);
    avrStateManager.clearServiceEntryPending(entityId);
    const preload = preloader.preloadTuneInPresets(entityId);
    await expect(finish(result)).resolves.toBe(16);
    await preload;
  });

  it("a browse is answered with what is there when the list does not arrive in time", async () => {
    const { browse } = setup();
    avrStateManager.markServiceEntryPending(entityId, "tunein");
    const result = browse();
    await vi.advanceTimersByTimeAsync(10_100);
    await expect(result).resolves.toBe(0);
  });

  it("a new TuneIn entry loads the list again", async () => {
    const { commands, sent, playPreset } = setup();
    await finish(playPreset(5));
    clearTuneInPresets(entityId);
    sent.length = 0;
    await finish(playPreset(5));
    expect(commands().filter((command) => command.startsWith("NLAL"))).toHaveLength(1);
    expect(listTuneInPresets(entityId)).toHaveLength(16);
  });
});
