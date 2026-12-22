import { testAvrContexts } from "./helpers/contexts.js";
import { tuneInMenuReplies, type TuneInMenuTiming } from "./helpers/netMenuReplies.js";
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

    function setup(networkNavigationMode: "modern" | "legacy", timing?: TuneInMenuTiming) {
      vi.useFakeTimers();
      const config: EiscpConfig = { model: "TX-RZ30", host: "192.0.2.30", netMenuDelay: 500, tuneinPresetPosition: 1, networkNavigationMode };
      const context = testAvrContexts.get("TX-RZ30 192.0.2.30");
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
  });
});
