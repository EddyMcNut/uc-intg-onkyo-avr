import { testAvrContexts } from "./helpers/contexts.js";
import { testConfigStore } from "./helpers/configStore.js";
import { testMediaBrowser, testMediaBrowserServices } from "./helpers/mediaBrowserServices.js";
import { createParserEffects } from "../src/parserEffects.js";
import { AvrStateManager } from "../src/avrState.js";
import { IscpCommandParser } from "../src/eiscp-command-parser.js";
import { CommandSender } from "../src/commandSender.js";
import { ZoneAgnosticUpdateProcessor } from "../src/zoneAgnosticUpdateProcessor.js";
import { describe, expect, it, vi } from "vitest";

// Regression found with the virtual AVR (2026-11-22, review item 24): 1.0.1 sets the sub-source to "tunein" as soon
// as TuneIn is selected as source, so the AVR's "TuneIn Radio" list header no longer counted as a sub-source change,
// the parser dropped it, the TuneIn service entry never ran, and My Presets was never preloaded (0 presets, empty
// TuneIn browse root) — in modern and legacy navigation alike. 1.0.0 only escaped it through the spelling
// "tunein-radio", which was not in its optimistic list.

const ENTITY = "TX-RZ50 192.168.2.103 main";
const TUNEIN_HEADER = "0E01000000090100FF0E00TuneIn Radio";

function parserWith(stateReader: { getSource: () => string; getSubSource: () => string; isServiceEntryPending?: (e: string, s: string) => boolean }) {
  const none = { getBrowseState: () => null };
  return new IscpCommandParser(() => ENTITY, stateReader as any, createParserEffects({ deezer: none, tidal: none, tuneInMenu: none } as any, testAvrContexts), testAvrContexts);
}

describe("AvrStateManager pending service entry", () => {
  it("is set, read per service, and cleared", () => {
    const state = new AvrStateManager();
    state.markServiceEntryPending(ENTITY, "TuneIn Radio");
    expect(state.isServiceEntryPending(ENTITY, "tunein")).toBe(true);
    expect(state.isServiceEntryPending(ENTITY, "tidal")).toBe(false);
    state.clearServiceEntryPending(ENTITY);
    expect(state.isServiceEntryPending(ENTITY, "tunein")).toBe(false);
  });

  it("is dropped when the sub-source switches to another service", () => {
    const state = new AvrStateManager();
    state.setSubSource(ENTITY, "tunein");
    state.markServiceEntryPending(ENTITY, "tunein");
    state.setSubSource(ENTITY, "tunein"); // same service: still pending
    expect(state.isServiceEntryPending(ENTITY, "tunein")).toBe(true);
    state.setSubSource(ENTITY, "deezer");
    expect(state.isServiceEntryPending(ENTITY, "tunein")).toBe(false);
  });
});

describe("parser: the AVR's TuneIn Radio header", () => {
  it("is not a service event when the sub-source is already TuneIn and nothing is pending (repeated headers)", () => {
    const parser = parserWith({ getSource: () => "net", getSubSource: () => "tunein", isServiceEntryPending: () => false });
    expect(parser.parse("NLT", TUNEIN_HEADER)?.command).not.toBe("NLT");
  });

  it("is a service event while the entry is pending, although the sub-source is already TuneIn", () => {
    const parser = parserWith({ getSource: () => "net", getSubSource: () => "tunein", isServiceEntryPending: (_e, s) => s === "tunein" });
    const result = parser.parse("NLT", TUNEIN_HEADER);
    expect(result?.command).toBe("NLT");
  });

  it("is a service event when the sub-source differs (unchanged behaviour)", () => {
    const parser = parserWith({ getSource: () => "net", getSubSource: () => "spotify" });
    expect(parser.parse("NLT", TUNEIN_HEADER)?.command).toBe("NLT");
  });
});

describe("select source marks the TuneIn entry as pending", () => {
  function senderFor(tuneinMenuStyle: string, networkNavigationMode: "modern" | "legacy") {
    const state = new AvrStateManager();
    const config = { queueThreshold: -1, volumeScale: 100, avrs: [{ model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main", tuneinMenuStyle, networkNavigationMode }] };
    const eiscp = { command: vi.fn(), raw: vi.fn(), eiscpConfig: { networkNavigationMode } };
    const sender = new CommandSender({} as any, config as any, eiscp as any, state, undefined, testAvrContexts, testMediaBrowser(state));
    return { sender: sender as any, state };
  }

  for (const mode of ["modern", "legacy"] as const) {
    it(`TuneIn, My Presets style, ${mode}: sub-source set ahead and entry pending`, () => {
      const { sender, state } = senderFor("mypresets-alphabetical", mode);
      sender.resetBrowseStateBeforeSourceSelection(ENTITY, "📡 TuneIn Radio");
      expect(state.getSubSource(ENTITY)).toBe("tunein");
      expect(state.isServiceEntryPending(ENTITY, "tunein")).toBe(true);
    });

    it(`TuneIn, Full Menu style, ${mode}: sub-source set ahead, no pending entry (no preload, menu state kept)`, () => {
      const { sender, state } = senderFor("full", mode);
      sender.resetBrowseStateBeforeSourceSelection(ENTITY, "📡 TuneIn Radio");
      expect(state.getSubSource(ENTITY)).toBe("tunein");
      expect(state.isServiceEntryPending(ENTITY, "tunein")).toBe(false);
    });
  }

  it("other services keep their 1.0.0 behaviour: set ahead, no pending entry", () => {
    const { sender, state } = senderFor("mypresets-alphabetical", "modern");
    sender.resetBrowseStateBeforeSourceSelection(ENTITY, "📡 Deezer");
    expect(state.getSubSource(ENTITY)).toBe("deezer");
    expect(state.isServiceEntryPending(ENTITY, "deezer")).toBe(false);
  });
});

describe("handleNlt confirms the service once", () => {
  it("runs the TuneIn service entry (preload) and clears the pending mark", async () => {
    const state = new AvrStateManager();
    const eiscp = { command: async () => undefined, raw: vi.fn(async () => undefined), eiscpConfig: { networkNavigationMode: "modern", netMenuDelay: 0, tuneinPresetPosition: 1 } };
    const processor = new ZoneAgnosticUpdateProcessor(
      { updateEntityAttributes: () => true } as any,
      { ip: "192.168.2.103", albumArtURL: "na", avrs: [{ model: "TX-RZ50", ip: "192.168.2.103", zone: "main", tuneinMenuStyle: "mypresets-alphabetical" }] } as any,
      eiscp as any,
      state,
      testAvrContexts,
      testMediaBrowserServices,
      testConfigStore
    );
    state.setPowerState(ENTITY, "on");
    state.setSource(ENTITY, "net");
    state.setSubSource(ENTITY, "tunein");
    state.markServiceEntryPending(ENTITY, "tunein");

    await processor.handleNlt(ENTITY, "TuneIn Radio", "main");

    expect(state.isServiceEntryPending(ENTITY, "tunein")).toBe(false);
    // The preload starts with the My Presets navigation (modern: NTCTOP first).
    expect(eiscp.raw).toHaveBeenCalledWith("NTCTOP");
  });
});

// Review item 27 (session 3, 19:07:00.406 and 19:07:09.267): after a DAB preset change the AVR first sends an empty DSN
// while tuning, then the name; the empty one blanked the tuner preset selection.
describe("handleDsn and the tuner preset selection (review item 27)", () => {
  function dabProcessor() {
    const state = new AvrStateManager();
    const updates: [string, any][] = [];
    const eiscp = { command: async () => undefined, raw: vi.fn(async () => undefined), eiscpConfig: { networkNavigationMode: "modern", netMenuDelay: 0, tuneinPresetPosition: 1 } };
    const processor = new ZoneAgnosticUpdateProcessor(
      { updateEntityAttributes: (id: string, attrs: any) => (updates.push([id, attrs]), true) } as any,
      { ip: "192.168.2.103", albumArtURL: "na", avrs: [{ model: "TX-RZ50", ip: "192.168.2.103", zone: "main" }] } as any,
      eiscp as any,
      state,
      testAvrContexts,
      testMediaBrowserServices,
      testConfigStore
    );
    state.setPowerState(ENTITY, "on");
    state.setSource(ENTITY, "dab");
    testAvrContexts.get("TX-RZ50 192.168.2.103").tunerPresets.set([{ slot: 21, name: "Sublime", band: "2", freq: "0" }]);
    const presetUpdates = () => updates.filter(([id]) => id.endsWith("_tuner_presets")).map(([, a]) => a.current_option);
    return { processor, presetUpdates };
  }

  it("an empty DSN leaves the selection, the name then sets it", async () => {
    const { processor, presetUpdates } = dabProcessor();
    await processor.handleDsn(ENTITY, "                ", "main");
    await processor.handleDsn(ENTITY, "Sublime         ", "main");
    expect(presetUpdates()).toEqual(["Sublime"]);
  });

  it("an unknown station name clears it (another station)", async () => {
    const { processor, presetUpdates } = dabProcessor();
    await processor.handleDsn(ENTITY, "Some Station", "main");
    expect(presetUpdates()).toEqual([""]);
  });
});
