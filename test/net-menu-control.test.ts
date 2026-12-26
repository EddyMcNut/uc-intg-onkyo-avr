import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { EiscpDriver } from "../src/eiscp.js";
import { NetMenuControl } from "../src/netMenuControl.js";
import { PlayMediaCommandHandler } from "../src/playMediaCommandHandler.js";
import { TuneInPreloader } from "../src/tuneInPreloader.js";
import { avrStateManager } from "./helpers/avrState.js";
import { testConfigStore } from "./helpers/configStore.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { testMediaBrowserServices } from "./helpers/mediaBrowserServices.js";
import { clearTuneInPresets } from "./helpers/tuneInPresets.js";
import { tuneInMenuReplies } from "./helpers/netMenuReplies.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("NetMenuControl", () => {
  // A sequence that sends "<name>1", "<name>2", ... with a pause after each.
  const steps = (menu: NetMenuControl, sent: string[], name: string) => async () => {
    for (let i = 1; i <= 3; i++) {
      menu.assertCurrent();
      sent.push(`${name}${i}`);
      await menu.wait(100);
    }
    return name;
  };

  it("stops the running sequence for a later choice of the user, and tells the later one", async () => {
    const menu = new NetMenuControl();
    const sent: string[] = [];
    const a = menu.navigate("a", steps(menu, sent, "a"));
    await vi.advanceTimersByTimeAsync(150);
    const interrupted = vi.fn();
    const b = menu.navigate("b", (wasRunning) => {
      interrupted(wasRunning);
      return steps(menu, sent, "b")();
    });
    await vi.runAllTimersAsync();
    expect(await a).toBeUndefined();
    expect(await b).toBe("b");
    expect(sent).toEqual(["a1", "a2", "b1", "b2", "b3"]);
    expect(interrupted).toHaveBeenCalledWith(true);
  });

  it("treats a sequence within a sequence as a part of it", async () => {
    const menu = new NetMenuControl();
    const sent: string[] = [];
    const outer = menu.navigate("outer", async () => {
      await menu.navigate("inner", steps(menu, sent, "inner"));
      return steps(menu, sent, "outer")();
    });
    await vi.runAllTimersAsync();
    expect(await outer).toBe("outer");
    expect(sent).toHaveLength(6);
  });

  it("does background work only when nothing else runs, and stops it for the user", async () => {
    const menu = new NetMenuControl();
    const sent: string[] = [];
    const background = (name: string) => menu.runInBackground(name, async () => void (await steps(menu, sent, name)()));
    const user = menu.navigate("user", steps(menu, sent, "user"));
    await background("skipped");
    await vi.runAllTimersAsync();
    await user;
    expect(sent).toEqual(["user1", "user2", "user3"]);

    sent.length = 0;
    const running = background("load");
    await menu.navigate("user", async () => void sent.push("user"));
    await vi.runAllTimersAsync();
    await running;
    expect(sent).toEqual(["load1", "user"]);
  });

  it("tells when the user's action is done, not waiting for background work", async () => {
    const menu = new NetMenuControl();
    await expect(menu.userActionDone(1000)).resolves.toBe(true);

    const user = menu.navigate("user", () => menu.wait(2000));
    const done = menu.userActionDone(5000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(Promise.race([done, Promise.resolve("waiting")])).resolves.toBe("waiting");
    await vi.advanceTimersByTimeAsync(1100);
    await expect(done).resolves.toBe(true);
    await user;

    const background = menu.runInBackground("load", () => menu.wait(2000));
    await expect(menu.userActionDone(100)).resolves.toBe(true);
    await vi.runAllTimersAsync();
    await background;
  });

  it("passes on other errors and is free again afterwards", async () => {
    const menu = new NetMenuControl();
    await expect(menu.navigate("a", () => Promise.reject(new Error("not connected")))).rejects.toThrow("not connected");
    const work = vi.fn(async () => {});
    await menu.runInBackground("b", work);
    expect(work).toHaveBeenCalled();
  });
});

describe("two actions in the AVR's NET menu", () => {
  const AVR = "TX-RZ50 192.0.2.103";
  const main = `${AVR} main`;

  function setup() {
    const driver = new EiscpDriver(
      { model: "TX-RZ50", host: "192.0.2.103", networkNavigationMode: "modern", netMenuDelay: 500, tuneinPresetPosition: 1 },
      testAvrContexts,
      testConfigStore,
      avrStateManager
    );
    const sent: string[] = [];
    const reply = tuneInMenuReplies(testAvrContexts.get(AVR));
    vi.spyOn(driver as unknown as { enqueueSend: (data: string | (() => string)) => Promise<void> }, "enqueueSend").mockImplementation(async (data) => {
      // A function gives the command when its turn comes (as EiscpDriver.enqueueSend calls it).
      const command = typeof data === "function" ? data() : data;
      sent.push(command);
      reply(command);
    });
    const handler = new PlayMediaCommandHandler(driver, avrStateManager, testAvrContexts, testMediaBrowserServices);
    const playPreset = (index: number, entityId = main) =>
      handler.handle({ entityId, mediaId: `tunein:preset:${index}`, mediaType: "radio", networkNavigationMode: "modern", netMenuDelay: 500, setZonePrefix: (cmd) => cmd });
    return { driver, sent, playPreset, preloader: new TuneInPreloader(driver, testAvrContexts, testMediaBrowserServices) };
  }

  beforeEach(() => {
    testAvrContexts.clear();
    for (const zone of [main, `${AVR} zone2`]) {
      clearTuneInPresets(zone);
      avrStateManager.setSource(zone, "net");
      avrStateManager.setSubSource(zone, "tunein");
    }
  });

  it.each([main, `${AVR} zone2`])("plays only the last of two presets (the second one from %s)", async (second) => {
    const { sent, playPreset } = setup();
    const first = playPreset(3);
    await vi.advanceTimersByTimeAsync(900);
    const last = playPreset(5, second);
    await vi.runAllTimersAsync();
    expect(await first).toBe(uc.StatusCodes.Ok);
    expect(await last).toBe(uc.StatusCodes.Ok);
    expect(sent).not.toContain("NLSI00003");
    expect(sent.at(-1)).toBe("NLSI00005");
    expect(sent.filter((command) => command === "NLSI00001")).toHaveLength(1);
  });

  it("selects nothing in the list of a service chosen while the presets are loaded", async () => {
    const { driver, sent, preloader } = setup();
    const preload = preloader.preloadTuneInPresets(main);
    await vi.advanceTimersByTimeAsync(600);
    sent.length = 0;
    const tidal = driver.command("input-selector tidal");
    await vi.runAllTimersAsync();
    await Promise.all([preload, tidal]);
    expect(sent).toEqual(["SLI2B", "NSV1B0", "SLIQSTN"]);
  });

  it("loads the presets when the AVR reports TuneIn right after it was selected", async () => {
    const { driver, sent, preloader } = setup();
    const tunein = driver.command("input-selector tunein");
    await vi.advanceTimersByTimeAsync(1200); // the service was selected, the input is not asked for yet
    const preload = preloader.preloadTuneInPresets(main);
    await vi.runAllTimersAsync();
    await Promise.all([tunein, preload]);
    expect(sent.some((command) => command.startsWith("NLAL"))).toBe(true);
  });
});
