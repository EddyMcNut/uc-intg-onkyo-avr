import { testAvrContexts } from "./helpers/contexts.js";
import { testConfigStore } from "./helpers/configStore.js";
import { testMediaBrowser, testMediaBrowserServices } from "./helpers/mediaBrowserServices.js";
import { createParserEffects } from "../src/parserEffects.js";
import { AvrStateManager } from "../src/avrState.js";
import { IscpCommandParser } from "../src/eiscp-command-parser.js";
import { CommandSender } from "../src/commandSender.js";
import { ZoneAgnosticUpdateProcessor } from "../src/zoneAgnosticUpdateProcessor.js";
import { describe, expect, it, vi } from "vitest";

// The sub-source is set to "tunein" as soon as TuneIn is selected as source, so the AVR's "TuneIn Radio" list header
// no longer counts as a sub-source change; without marking the entry as pending, the parser dropped it, the TuneIn
// service entry never ran, and My Presets was never preloaded (0 presets, empty TuneIn browse root) — in modern and
// legacy navigation alike.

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
    const sender = new CommandSender({} as any, config as any, eiscp as any, state, undefined, testAvrContexts, testMediaBrowser(state), async () => true);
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

  it("other services are set ahead without a pending entry", () => {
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
    expect(eiscp.raw).toHaveBeenCalledWith("NTCTOP", expect.any(Function));
  });
});

// After a DAB preset change the AVR first sends an empty DSN
// while tuning, then the name; the empty one blanked the tuner preset selection.
describe("handleDsn and the tuner preset selection", () => {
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
    testAvrContexts.get("TX-RZ50 192.168.2.103").tunerPresets.set([
      { slot: 21, name: "Sublime", band: "2", freq: "0" },
      { slot: 22, name: "STRKSTAD", band: "2", freq: "0" },
      { slot: 40, name: "STRKSTAD", band: "1", freq: "107.20" }
    ]);
    const presetUpdates = () => updates.filter(([id]) => id.endsWith("_tuner_presets")).map(([, a]) => a.current_option);
    const frontPanelUpdates = () => updates.filter(([id]) => id.endsWith("_front_panel_display_sensor")).map(([, a]) => a.value);
    return { processor, presetUpdates, frontPanelUpdates, raw: eiscp.raw };
  }

  // A preset recall on DAB brings a new DSN but no FLD: the front panel sensor kept the previous station.
  it("the station name updates the front panel display; the empty DSN while tuning leaves it", async () => {
    const { processor, frontPanelUpdates } = dabProcessor();
    await processor.handleDsn(ENTITY, "Sky Xmas        ", "main");
    await processor.handleDsn(ENTITY, "                ", "main");
    await processor.handleDsn(ENTITY, "JOEnstop        ", "main");
    expect(frontPanelUpdates()).toEqual(["Sky Xmas", "JOEnstop"]);
  });

  it("an empty DSN leaves the selection, the name then sets it", async () => {
    const { processor, presetUpdates } = dabProcessor();
    await processor.handleDsn(ENTITY, "                ", "main");
    await processor.handleDsn(ENTITY, "Sublime         ", "main");
    expect(presetUpdates()).toEqual(["Sublime"]);
  });

  it("a name on two bands selects its DAB option", async () => {
    const { processor, presetUpdates } = dabProcessor();
    await processor.handleDsn(ENTITY, "STRKSTAD        ", "main");
    expect(presetUpdates()).toEqual(["STRKSTAD (DAB)"]);
  });

  // The preset "SkyRadio" (slot 24) broadcast the name "Sky Xmas": clearing on an unknown name emptied the select
  // right after PRS had set it. Whether the AVR is still on the preset is asked instead (PRSQSTN; the PRS answer
  // sets or clears the selection).
  it("a name that is no preset leaves the selection and asks the AVR for its preset slot, once per name", async () => {
    const { processor, presetUpdates, raw } = dabProcessor();
    await processor.handleDsn(ENTITY, "Sky Xmas        ", "main");
    await processor.handleDsn(ENTITY, "Sky Xmas        ", "main");
    await processor.handleDsn(ENTITY, "Sky Xmas        ", "main");
    expect(presetUpdates()).toEqual([]);
    expect((raw.mock.calls as unknown[][]).filter(([cmd]) => cmd === "PRSQSTN")).toHaveLength(1);

    // Another unknown name asks again; after a known name the same unknown name asks again too.
    await processor.handleDsn(ENTITY, "Some Station", "main");
    await processor.handleDsn(ENTITY, "Sublime", "main");
    await processor.handleDsn(ENTITY, "Sky Xmas", "main");
    expect((raw.mock.calls as unknown[][]).filter(([cmd]) => cmd === "PRSQSTN")).toHaveLength(3);
    expect(presetUpdates()).toEqual(["Sublime"]);
  });
});
