import { testAvrContexts } from "./helpers/contexts.js";
import { tuneInMenuReplies, type TuneInMenuTiming } from "./helpers/netMenuReplies.js";
import { setAvrInfo } from "./helpers/avrInfo.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NetMenuControl } from "../src/netMenuControl.js";
import { EiscpCommandWorkflow } from "../src/eiscpCommandWorkflow.js";
import type { EiscpConfig } from "../src/eiscpTypes.js";
import log from "../src/loggers.js";

describe("EiscpCommandWorkflow", () => {
  it("navigates to a TuneIn preset and publishes progress metadata", async () => {
    const raw = vi.fn().mockResolvedValue(undefined);
    const publishMetadata = vi.fn();
    const workflow = new EiscpCommandWorkflow({
      avrContexts: testAvrContexts,
      showsTuneInPresets: () => true,
      getConfig: () => ({ netMenuDelay: 0, tuneinPresetPosition: 2 }),
      raw,
      netMenu: () => new NetMenuControl(),
      publishMetadata,
      getMetadata: () => ({})
    });

    await workflow.send("TIP0A", "main");

    expect(publishMetadata).toHaveBeenCalledWith({ artist: "Selecting preset 10...", album: "please wait" }, "TIP0A");
    expect(raw.mock.calls.map(([command]) => command)).toEqual(["NTCTOP", "NTCSELECT", "NLSI00002", "NLSI00010"]);
  });

  it("selects a network service by ID using the requested zone prefix", async () => {
    const raw = vi.fn().mockResolvedValue(undefined);
    const workflow = new EiscpCommandWorkflow({
      avrContexts: testAvrContexts,
      showsTuneInPresets: () => true,
      getConfig: () => ({ netMenuDelay: 0 }),
      raw,
      netMenu: () => new NetMenuControl(),
      publishMetadata: vi.fn(),
      getMetadata: () => ({})
    });

    await workflow.send("NSV1A0", "zone2");

    expect(raw.mock.calls.map(([command]) => command)).toEqual(["SLZ2B", "NSV1A0", "SLZQSTN"]);
  });

  describe("TuneIn preset on an AVR that reports its lists", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    // `host`: an AVR of its own, for a test that changes its AVR info or start-up state.
    function setup(networkNavigationMode: "modern" | "legacy", timing?: TuneInMenuTiming, host = "192.0.2.30") {
      vi.useFakeTimers();
      const config: EiscpConfig = { model: "TX-RZ30", host, netMenuDelay: 500, tuneinPresetPosition: 1, networkNavigationMode };
      const context = testAvrContexts.get(`TX-RZ30 ${host}`);
      const reply = timing === undefined ? () => {} : tuneInMenuReplies(context, timing);
      const commands: string[] = [];
      const warn = vi.spyOn(log, "warn").mockImplementation(() => log);
      // The parser's stored metadata: a station played before.
      const metadata: { artist?: string; album?: string } = { artist: "Radio 10", album: "Pop" };
      const workflow = new EiscpCommandWorkflow({
        avrContexts: testAvrContexts,
        showsTuneInPresets: () => false,
        getConfig: () => config,
        // As EiscpDriver.raw: a stopped sequence sends nothing more.
        raw: async (command) => {
          context.netMenu.assertCurrent();
          commands.push(command);
          reply(command);
        },
        netMenu: () => context.netMenu,
        publishMetadata: (patch) => void Object.assign(metadata, patch),
        getMetadata: () => ({ ...metadata })
      });
      return { workflow, commands, warn, metadata, context };
    }

    // With a NET menu delay of 500 ms the fixed waits selected the preset 3000 ms after NTCTOP.
    it("modern: sends each step as soon as the AVR shows the list the previous one opened", async () => {
      const { workflow, commands } = setup("modern", { top: 300, tuneIn: 1200, myPresets: 300 });
      const sent = workflow.send("TIP05", "main");

      await vi.advanceTimersByTimeAsync(2000);

      expect(commands).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001", "NLSI00005"]);
      await sent;
    });

    // TuneIn loading slowly right after power-on: the fixed 1500 ms wait sent NLSI before TuneIn's list was there.
    it("modern: waits for a TuneIn list that takes longer than the fixed wait did", async () => {
      const { workflow, commands, warn } = setup("modern", { top: 300, tuneIn: 4000, myPresets: 300 });
      const sent = workflow.send("TIP05", "main");

      await vi.advanceTimersByTimeAsync(3000);
      expect(commands).toEqual(["NTCTOP", "NTCSELECT"]);

      await vi.runAllTimersAsync();
      await sent;
      expect(commands).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001", "NLSI00005"]);
      expect(warn).not.toHaveBeenCalled();
    });

    it("modern: selects nothing and warns when TuneIn's list does not come", async () => {
      const { workflow, commands, warn } = setup("modern", { top: 300, tuneIn: undefined });
      const sent = workflow.send("TIP05", "main");

      await vi.runAllTimersAsync();
      await sent;

      expect(commands).toEqual(["NTCTOP", "NTCSELECT"]);
      expect(warn).toHaveBeenCalledWith(expect.any(String), 5, "TuneIn within 5000 ms after NTCSELECT");
    });

    it("legacy: keeps the fixed waits, also without any reply of the AVR", async () => {
      const { workflow, commands, warn } = setup("legacy");
      const sent = workflow.send("TIP05", "main");

      await vi.advanceTimersByTimeAsync(2001); // NTCTOP, 500 ms, NTCSELECT, 1500 ms, NLSI
      expect(commands).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001"]);

      await vi.runAllTimersAsync();
      await sent;
      expect(commands).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001", "NLSI00005"]);
      expect(warn).not.toHaveBeenCalled();
    });

    describe("the 'Selecting preset' text", () => {
      const placeholder = (preset: number) => ({ artist: `Selecting preset ${preset}...`, album: "please wait" });

      it("stays once the preset is selected, until the AVR sends the station's metadata", async () => {
        const { workflow, metadata } = setup("modern", { top: 300, tuneIn: 1200, myPresets: 300 });
        const sent = workflow.send("TIP05", "main");
        await vi.runAllTimersAsync();
        await sent;
        expect(metadata).toEqual(placeholder(5));
      });

      it("gives way to what was shown before when a list does not come", async () => {
        const { workflow, metadata } = setup("modern", { top: 300, tuneIn: undefined });
        const sent = workflow.send("TIP05", "main");
        await vi.advanceTimersByTimeAsync(100);
        expect(metadata).toEqual(placeholder(5));

        await vi.runAllTimersAsync();
        await sent;
        expect(metadata).toEqual({ artist: "Radio 10", album: "Pop" });
      });

      it("gives way to what was shown before when another action stops the preset", async () => {
        const { workflow, metadata, warn, context } = setup("modern", { top: 300, tuneIn: undefined });
        const sent = workflow.send("TIP05", "main");
        await vi.advanceTimersByTimeAsync(1000);
        await context.netMenu.navigate("service selection", async () => {});

        await vi.runAllTimersAsync();
        await sent;
        expect(metadata).toEqual({ artist: "Radio 10", album: "Pop" });
        expect(warn).not.toHaveBeenCalled();
      });

      it("is not restored over metadata the AVR sent meanwhile", async () => {
        const { workflow, metadata } = setup("modern", { top: 300, tuneIn: undefined });
        const sent = workflow.send("TIP05", "main");
        await vi.advanceTimersByTimeAsync(1000);
        Object.assign(metadata, { artist: "Radio 538", album: "Hits" });

        await vi.runAllTimersAsync();
        await sent;
        expect(metadata).toEqual({ artist: "Radio 538", album: "Hits" });
      });

      it("of a preset stopped by another preset is not what a failing later preset restores", async () => {
        const { workflow, metadata } = setup("modern", { top: 300, tuneIn: undefined });
        const first = workflow.send("TIP03", "main");
        await vi.advanceTimersByTimeAsync(1000);
        const second = workflow.send("TIP05", "main");
        await vi.advanceTimersByTimeAsync(100);
        expect(metadata).toEqual(placeholder(5));

        await vi.runAllTimersAsync();
        await Promise.all([first, second]);
        expect(metadata).toEqual({ artist: "Radio 10", album: "Pop" });
      });

      it("of a later run of the same preset is not replaced when the stopped run ends", async () => {
        const { workflow, metadata } = setup("modern", { top: 300, tuneIn: 1200, myPresets: 300 });
        const first = workflow.send("TIP05", "main");
        await vi.advanceTimersByTimeAsync(100);
        const second = workflow.send("TIP05", "main");

        await vi.runAllTimersAsync();
        await Promise.all([first, second]);
        expect(metadata).toEqual(placeholder(5));
      });
    });

    // An AVR whose info lists TuneIn as a network service (service id 0E, as on a TX-RZ50).
    const listingTuneIn = (host: string) =>
      setAvrInfo(`TX-RZ30 ${host} main`, {
        model: "TX-RZ30",
        friendlyName: "",
        firmwareVersion: "",
        presetCount: 0,
        presets: [],
        netServices: [{ id: "0e", name: "TuneIn Radio", enabled: true, hasAccount: true }],
        zones: [],
        selectors: [],
        controls: [],
        tunerBands: []
      });

    describe("TuneIn known as a network service", () => {
      it("modern: selects the NET input, then TuneIn as a service, then My Presets once TuneIn's list is there", async () => {
        const { workflow, commands } = setup("modern", { tuneIn: 1200, myPresets: 300 }, "192.0.2.31");
        listingTuneIn("192.0.2.31");
        const sent = workflow.send("TIP05", "main");

        await vi.advanceTimersByTimeAsync(1600); // NET input, the NET menu delay, NSV0E0, not yet TuneIn's list
        expect(commands).toEqual(["SLI2B", "NSV0E0"]);

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLSI00001", "NLSI00005"]);
      });

      // A service selection without TuneIn's list after 5 s: the AVR is asked what it shows (answered at once), then
      // the selection is sent once more. Each step goes out as soon as the AVR has answered the one before.
      it("modern: sends the service selection once more when the AVR dropped it", async () => {
        const { workflow, commands, warn } = setup("modern", { tuneIn: 1200, myPresets: 300, dropsFirstService: true }, "192.0.2.35");
        listingTuneIn("192.0.2.35");
        const info = vi.spyOn(log, "info");
        const sent = workflow.send("TIP05", "main");

        await vi.advanceTimersByTimeAsync(500 + 5000 + 100); // NET input, the NET menu delay, 5 s for TuneIn, the answer to NLTQSTN
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLTQSTN", "NSV0E0"]);
        expect(info).toHaveBeenCalledWith(expect.any(String), "TuneIn", 5000, "NSV0E0", "an unknown screen", "NSV0E0");

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLTQSTN", "NSV0E0", "NLSI00001", "NLSI00005"]);
        expect(warn).not.toHaveBeenCalled();
      });

      it("modern: goes on as soon as TuneIn's list comes, also when that is after the selection was sent again", async () => {
        const { workflow, commands, warn } = setup("modern", { tuneIn: 7000, myPresets: 300 }, "192.0.2.36");
        listingTuneIn("192.0.2.36");
        const sent = workflow.send("TIP05", "main");

        await vi.advanceTimersByTimeAsync(500 + 7000 + 100); // TuneIn's list of the first selection
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLTQSTN", "NSV0E0", "NLSI00001"]);

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLTQSTN", "NSV0E0", "NLSI00001", "NLSI00005"]);
        expect(warn).not.toHaveBeenCalled();
      });

      it("modern: does not select TuneIn again when the AVR answers that it shows TuneIn's list", async () => {
        const shown = testAvrContexts.get("TX-RZ30 192.0.2.37");
        shown.netList = { service: "0E", layer: 1 };
        shown.netScreen = "list";
        const { workflow, commands, warn } = setup("modern", { tuneIn: 1200, myPresets: 300, dropsFirstService: true }, "192.0.2.37");
        listingTuneIn("192.0.2.37");
        const sent = workflow.send("TIP05", "main");

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLTQSTN", "NLSI00001", "NLSI00005"]);
        expect(warn).not.toHaveBeenCalled();
      });

      it("modern: selects nothing and says what the AVR showed when TuneIn's list does not come after the second selection", async () => {
        const { workflow, commands, warn } = setup("modern", { tuneIn: undefined }, "192.0.2.38");
        listingTuneIn("192.0.2.38");
        const sent = workflow.send("TIP05", "main");

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLTQSTN", "NSV0E0"]);
        expect(warn).toHaveBeenCalledWith(expect.any(String), 5, "TuneIn after NSV0E0, also not within 10000 ms after sending it again (before that it showed list F3 layer 0)");
      });

      it("legacy: keeps the NET top list and its selected line", async () => {
        const { workflow, commands } = setup("legacy", undefined, "192.0.2.31");
        listingTuneIn("192.0.2.31");
        const sent = workflow.send("TIP05", "main");
        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["NTCTOP", "NTCSELECT", "NLSI00001", "NLSI00005"]);
      });
    });

    // Spotify shows its playback screen after NSV0A0; the NET top list before it does not count.
    describe("service selection", () => {
      it("modern: asks for the input once the AVR shows the service", async () => {
        const { workflow, commands, warn } = setup("modern", { service: 1000 }, "192.0.2.40");
        const sent = workflow.send("NSV0A0", "main");

        await vi.advanceTimersByTimeAsync(500 + 900); // NET input, the NET menu delay, only the NET top list so far
        expect(commands).toEqual(["SLI2B", "NSV0A0"]);

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0A0", "SLIQSTN"]);
        expect(warn).not.toHaveBeenCalled();
      });

      it("modern: sends the selection once more when the AVR dropped it", async () => {
        const { workflow, commands, warn } = setup("modern", { service: 1000, dropsFirstService: true }, "192.0.2.41");
        const sent = workflow.send("NSV0A0", "main");

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0A0", "NLTQSTN", "NSV0A0", "SLIQSTN"]);
        expect(warn).not.toHaveBeenCalled();
      });

      it("modern: warns, and still asks for the input, when the AVR does not show the service", async () => {
        const { workflow, commands, warn } = setup("modern", undefined, "192.0.2.42");
        const sent = workflow.send("NSV0A0", "main");

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0A0", "NLTQSTN", "NSV0A0", "SLIQSTN"]);
        expect(warn).toHaveBeenCalledWith(expect.any(String), "service 0A", "service 0A after NSV0A0, also not within 10000 ms after sending it again (before that it showed no answer to NLTQSTN)");
      });

      it("legacy: sends the selection without waiting for the AVR", async () => {
        const { workflow, commands } = setup("legacy", undefined, "192.0.2.43");
        const sent = workflow.send("NSV0A0", "main");

        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0A0", "SLIQSTN"]);
      });
    });

    describe("after power-on, while the AVR starts up", () => {
      // An AVR that sends NDS, switched on from standby.
      function startingUp(host: string) {
        const { netStartup } = testAvrContexts.get(`TX-RZ30 ${host}`);
        netStartup.connected();
        netStartup.netStatusReported();
        netStartup.powerReported("PWR", false);
        netStartup.powerOnSent();
        netStartup.powerReported("PWR", true);
        return netStartup;
      }

      it("sends the preset's commands only once the AVR has reported NDS", async () => {
        const { workflow, commands, metadata } = setup("modern", { tuneIn: 1200, myPresets: 300 }, "192.0.2.32");
        listingTuneIn("192.0.2.32");
        const netStartup = startingUp("192.0.2.32");
        const sent = workflow.send("TIP05", "main");

        await vi.advanceTimersByTimeAsync(12_000);
        expect(commands).toEqual([]);
        expect(metadata).toEqual({ artist: "Selecting preset 5...", album: "please wait" });

        netStartup.netStatusReported();
        await vi.runAllTimersAsync();
        await sent;
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLSI00001", "NLSI00005"]);
      });

      // The activity: TuneIn as input, then the preset. Both wait; the preset, as the later choice, stops the input
      // selection and selects the NET input and TuneIn itself.
      it("keeps the order of the user's actions: a preset stops a service selection that waits", async () => {
        const { workflow, commands } = setup("modern", { tuneIn: 1200, myPresets: 300 }, "192.0.2.33");
        listingTuneIn("192.0.2.33");
        const netStartup = startingUp("192.0.2.33");
        const service = workflow.send("NSS01", "main");
        await vi.advanceTimersByTimeAsync(3000);
        const preset = workflow.send("TIP05", "main");

        await vi.advanceTimersByTimeAsync(9000);
        netStartup.netStatusReported();
        await vi.runAllTimersAsync();
        await Promise.all([service, preset]);
        expect(commands).toEqual(["SLI2B", "NSV0E0", "NLSI00001", "NLSI00005"]);
      });

      // The activity: power on, Spotify as input, play. The play key waits for the start-up and for the service
      // selection, which it does not stop, so it reaches Spotify.
      it("sends a playback key once the AVR has started up and the service selection is done", async () => {
        const { workflow, commands } = setup("modern", { service: 1000 }, "192.0.2.44");
        const netStartup = startingUp("192.0.2.44");
        const service = workflow.send("NSV0A0", "main");
        await vi.advanceTimersByTimeAsync(3000);
        expect(workflow.holdsPlayback("NTCPLAY")).toBe(true);
        const play = workflow.sendPlaybackAfterStartup("NTCPLAY");

        await vi.advanceTimersByTimeAsync(9000);
        expect(commands).toEqual([]);

        netStartup.netStatusReported();
        await vi.advanceTimersByTimeAsync(500 + 900); // NET input, the NET menu delay, NSV0A0, no Spotify screen yet
        expect(commands).toEqual(["SLI2B", "NSV0A0"]);

        await vi.runAllTimersAsync();
        await Promise.all([service, play]);
        expect(commands).toEqual(["SLI2B", "NSV0A0", "NTCPLAY", "SLIQSTN"]);
      });

      it("holds only playback keys, and only while the AVR starts up", () => {
        const { workflow } = setup("modern", undefined, "192.0.2.45");
        expect(workflow.holdsPlayback("NTCPLAY")).toBe(false);
        startingUp("192.0.2.45");
        expect(workflow.holdsPlayback("NTCPLAY")).toBe(true);
        expect(workflow.holdsPlayback("NTCTRUP")).toBe(true);
        expect(workflow.holdsPlayback("NTCTOP")).toBe(false);
        expect(workflow.holdsPlayback("MVLUP")).toBe(false);
      });

      it("lets the Remote have its answer at once: in modern navigation always, in legacy only while the AVR starts up", () => {
        expect(setup("modern", undefined, "192.0.2.34").workflow.answersAtOnce()).toBe(true);
        const { workflow } = setup("legacy", undefined, "192.0.2.34");
        expect(workflow.answersAtOnce()).toBe(false);
        startingUp("192.0.2.34");
        expect(workflow.answersAtOnce()).toBe(true);
      });
    });
  });
});
