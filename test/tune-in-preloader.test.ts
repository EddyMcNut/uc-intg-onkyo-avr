import { testMediaBrowser, testMediaBrowserServices } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { testConfigStore } from "./helpers/configStore.js";
import { avrStateManager } from "./helpers/avrState.js";
import { clearTuneInPresets } from "./helpers/tuneInPresets.js";
import { tuneInMenuReplies } from "./helpers/netMenuReplies.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EiscpDriver } from "../src/eiscp.js";
import { CommandSender } from "../src/commandSender.js";
import { remoteEntityCommandHandler } from "../src/remoteEntityCommandHandler.js";
import { PlayMediaCommandHandler } from "../src/playMediaCommandHandler.js";
import { TuneInPreloader } from "../src/tuneInPreloader.js";

// Opening TuneIn walks the AVR's menu to collect the presets; playing a preset walks the same menu.
const entityId = "TX-RZ50 192.0.2.103 main";
const MENU_DELAY = 500;
// Playing a preset in modern navigation: with My Presets open, it asks for the whole list before selecting the preset.
const PLAY_PRESET_5 = ["NTCTOP", "NTCSELECT", "NLSI00001", "NLAL000002000003E7", "NLSI00005"];

function setup(mode: "modern" | "legacy") {
  const driver = new EiscpDriver(
    { model: "TX-RZ50", host: "192.0.2.103", networkNavigationMode: mode, netMenuDelay: MENU_DELAY, tuneinPresetPosition: 1 },
    testAvrContexts,
    testConfigStore,
    avrStateManager
  );
  const commands: string[] = [];
  // Modern navigation waits for the list each step opens; legacy navigation uses fixed waits.
  const reply = mode === "modern" ? tuneInMenuReplies(testAvrContexts.forEntity(entityId)!) : () => {};
  vi.spyOn(driver as unknown as { enqueueSend: (data: string | (() => string)) => Promise<void> }, "enqueueSend").mockImplementation(async (data) => {
    // A function gives the command when its turn comes (as EiscpDriver.enqueueSend calls it).
    const command = typeof data === "function" ? data() : data;
    commands.push(command);
    reply(command);
  });
  const preloader = new TuneInPreloader(driver, testAvrContexts, testMediaBrowserServices);
  const receiver = { maybeUpdateImage: vi.fn() };
  const handler = new PlayMediaCommandHandler(driver, avrStateManager, testAvrContexts, testMediaBrowserServices);
  const playPreset = (index: number) =>
    handler.handle({ entityId, mediaId: `tunein:preset:${index}`, mediaType: "radio", networkNavigationMode: mode, netMenuDelay: MENU_DELAY, setZonePrefix: (cmd) => cmd });
  // The same preset as a simple command, of the media player and of the remote entity.
  const config = { model: "TX-RZ50", ip: "192.0.2.103", port: 60128, zone: "main" };
  driver["isConnected"] = true;
  const sender = new CommandSender(
    {} as never,
    { ...config, avrs: [config], queueThreshold: 0 } as never,
    driver,
    avrStateManager,
    receiver as never,
    testAvrContexts,
    testMediaBrowser(avrStateManager),
    async () => true
  );
  const remote = new remoteEntityCommandHandler(
    {} as never,
    { getPhysicalConnection: () => ({ eiscp: driver, commandReceiver: receiver }), ensureConnectedForCommand: async () => true } as never,
    { get: () => ({ config, commandSender: sender }) } as never,
    avrStateManager,
    testAvrContexts
  );
  const simpleCommand = {
    "media player": (cmd: string) => sender.sharedCmdHandler({ id: entityId, attributes: {} } as never, cmd),
    "remote entity": (cmd: string) => remote.handle({ id: `${entityId}_remote`, attributes: {} } as never, "send_cmd", { command: cmd })
  };
  return { preloader, commands, playPreset, simpleCommand };
}

describe("playing a TuneIn preset while the presets are being preloaded", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearTuneInPresets(entityId);
    avrStateManager.setSource(entityId, "net");
    avrStateManager.setSubSource(entityId, "tunein");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // During NTCTOP, NTCSELECT, NLSI and the first NLAL of the preload.
  it.each([100, 600, 2100, 2550])("modern: the preload sends nothing more once the preset is played (%d ms after it started)", async (ms) => {
    const { preloader, commands, playPreset } = setup("modern");
    const preload = preloader.preloadTuneInPresets(entityId);
    await vi.advanceTimersByTimeAsync(ms);
    commands.length = 0;

    const played = playPreset(5);
    await vi.runAllTimersAsync();
    await Promise.all([preload, played]);

    expect(commands).toEqual(["NSV0E0", ...PLAY_PRESET_5]);
  });

  it("legacy: the preload sends nothing more once the preset is played", async () => {
    const { preloader, commands, playPreset } = setup("legacy");
    const preload = preloader.preloadTuneInPresets(entityId);
    await vi.advanceTimersByTimeAsync(100);

    const played = playPreset(5);
    await vi.runAllTimersAsync();
    await Promise.all([preload, played]);

    expect(commands.slice(-4)).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001", "NLSI00005"]);
    expect(commands.filter((command) => command.startsWith("NLAL"))).toEqual([]);
  });

  it.each(["media player", "remote entity"] as const)("simple command of the %s: the preload sends nothing more once the preset is played", async (entity) => {
    const { preloader, commands, simpleCommand } = setup("modern");
    const preload = preloader.preloadTuneInPresets(entityId);
    await vi.advanceTimersByTimeAsync(600);
    commands.length = 0;

    const played = simpleCommand[entity]("TUNEIN_PRESET_5");
    await vi.runAllTimersAsync();
    await preload;

    await expect(played).resolves.toBe(200);
    expect(commands).toEqual(PLAY_PRESET_5);
  });

  it.each(["media player", "remote entity"] as const)("another simple command of the %s leaves the preload running", async (entity) => {
    const { preloader, commands, simpleCommand } = setup("modern");
    const preload = preloader.preloadTuneInPresets(entityId);
    await vi.advanceTimersByTimeAsync(600);

    await expect(simpleCommand[entity]("MUTE_ON")).resolves.toBe(200);
    await vi.runAllTimersAsync();
    await preload;

    expect(commands).toContain("AMT01");
    expect(commands).toContain("NLSI00001");
    expect(commands.filter((command) => command.startsWith("NLAL"))).toHaveLength(3);
  });

  it("starts no new preload while the preset is being selected, but does afterwards", async () => {
    const { preloader, commands, playPreset } = setup("modern");
    const played = playPreset(5);
    await vi.advanceTimersByTimeAsync(MENU_DELAY + 100); // the AVR shows TuneIn again after NTCSELECT
    await preloader.preloadTuneInPresets(entityId);
    await vi.runAllTimersAsync();
    await played;
    expect(commands).toEqual(PLAY_PRESET_5);

    commands.length = 0;
    const preload = preloader.preloadTuneInPresets(entityId);
    await vi.runAllTimersAsync();
    await preload;
    expect(commands.slice(0, 3)).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001"]);
  });

  it("allows a preload again when playing the preset failed", async () => {
    const { preloader, commands } = setup("modern");
    const { netMenu } = testAvrContexts.forEntity(entityId)!;
    await expect(netMenu.navigate("preset", () => Promise.reject(new Error("not connected")))).rejects.toThrow("not connected");

    const preload = preloader.preloadTuneInPresets(entityId);
    await vi.runAllTimersAsync();
    await preload;
    expect(commands[0]).toBe("NTCTOP");
  });
});
