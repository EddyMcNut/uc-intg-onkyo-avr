import { describe, it, expect, beforeEach } from "vitest";
import { normalizeTunerPresets, presetBandLabel, tunerBandOfSource, tunerPresetCommandValue, type AvrTunerPreset } from "../src/tunerPresetStore.js";
import { AvrContextRegistry } from "../src/avrContext.js";

const AVR = "TX-RZ50 1.2.3.4";
const OTHER_AVR = "TX-RZ50 1.2.3.5";

function preset(slot: number, name: string, band = "2", freq = "0"): AvrTunerPreset {
  return { slot, name, band, freq };
}

let registry: AvrContextRegistry;
const store = (avr: string) => registry.get(avr).tunerPresets;

describe("tunerPresetStore", () => {
  beforeEach(() => {
    registry = new AvrContextRegistry();
  });

  it("keeps the stations in AVR slot order and drops empty slots", () => {
    const presets = normalizeTunerPresets([preset(12, "NPO FunX  "), preset(1, "R10 80s   "), preset(26, "   "), preset(13, ""), preset(28, "STRKSTAD", "1", "107.20")]);

    expect(presets.map((p) => [p.slot, p.label])).toEqual([
      [1, "R10 80s"],
      [12, "NPO FunX"],
      [28, "STRKSTAD"]
    ]);
  });

  it("drops slots that cannot be recalled", () => {
    expect(normalizeTunerPresets([preset(0, "Zero"), preset(-1, "Negative"), preset(1.5, "Fraction"), preset(Number.NaN, "Broken")])).toEqual([]);
  });

  it("keeps the first slot of a station name repeated on one band", () => {
    // Two DAB slots with the same name cannot be told apart in a dropdown, so the lowest slot is the option.
    const presets = normalizeTunerPresets([preset(16, "STRKSTAD"), preset(4, "strkstad")]);

    expect(presets).toEqual([{ slot: 4, name: "strkstad", band: "2", freq: "0", label: "strkstad" }]);
  });

  it("offers a name the AVR has on several bands once per band, with the band", () => {
    // STRKSTAD on DAB slot 22 and on FM slot 40: with one option "STRKSTAD" only one of them could be chosen.
    const presets = normalizeTunerPresets([preset(40, "STRKSTAD", "1", "107.20"), preset(22, "STRKSTAD"), preset(30, "STRKSTAD"), preset(5, "Veronica")]);

    expect(presets.map((p) => [p.slot, p.label])).toEqual([
      [5, "Veronica"],
      [22, "STRKSTAD (DAB)"],
      [40, "STRKSTAD (FM)"]
    ]);
  });

  it("tells FM and AM apart by the frequency", () => {
    expect(presetBandLabel({ band: "1", freq: "107.20" })).toBe("FM");
    expect(presetBandLabel({ band: "1", freq: "0.747" })).toBe("AM");
    expect(presetBandLabel({ band: "1", freq: "" })).toBe("FM");
    expect(presetBandLabel({ band: "2", freq: "0" })).toBe("DAB");
  });

  it("reports a change only when the effective list differs", () => {
    expect(store(AVR).set([preset(1, "R10 80s")])).toBe(true);
    expect(store(AVR).set([preset(1, "R10 80s")])).toBe(false);
    expect(store(AVR).set([preset(1, "R10 80s"), preset(2, "R10")])).toBe(true);
    // Dropping everything leaves the AVR without known stations.
    expect(store(AVR).set([])).toBe(true);
    expect(store(AVR).has()).toBe(false);
  });

  it("looks up a station by name and by slot", () => {
    store(AVR).set([preset(1, "R10 80s"), preset(28, "STRKSTAD", "1", "107.20")]);

    expect(store(AVR).findByName("strkstad")?.slot).toBe(28);
    expect(store(AVR).findByName("STRKSTAD")?.freq).toBe("107.20");
    expect(store(AVR).findByName("NPO FunX")).toBeUndefined();
    expect(store(AVR).labelBySlot(1)).toBe("R10 80s");
    expect(store(AVR).labelBySlot(27)).toBeUndefined();
  });

  it("maps the slot the AVR reports to its option (STRKSTAD on DAB 22 and FM 40, and a repeated DAB slot 30)", () => {
    store(AVR).set([preset(22, "STRKSTAD"), preset(40, "STRKSTAD", "1", "107.20"), preset(30, "STRKSTAD"), preset(5, "Veronica")]);

    expect(store(AVR).names()).toEqual(["STRKSTAD (DAB)", "STRKSTAD (FM)", "Veronica"]);
    expect(store(AVR).labelBySlot(40)).toBe("STRKSTAD (FM)");
    expect(store(AVR).labelBySlot(22)).toBe("STRKSTAD (DAB)");
    expect(store(AVR).labelBySlot(30)).toBe("STRKSTAD (DAB)");
    expect(store(AVR).labelBySlot(5)).toBe("Veronica");
    expect(store(AVR).labelBySlot(6)).toBeUndefined();
    store(AVR).clear();
    expect(store(AVR).labelBySlot(40)).toBeUndefined();
  });

  // After connecting, the AVR's PRS answer can arrive before its preset list: that slot is named once the list is in.
  it("names a slot reported before the list was collected once, per zone; a slot reported after it waits for nothing", () => {
    store(AVR).noteReportedSlot("main", 24);
    store(AVR).noteReportedSlot("zone2", 6);
    expect(store(AVR).takeUnresolvedSlotLabel("main")).toBeUndefined();

    store(AVR).set([preset(24, "SkyRadio"), preset(5, "Veronica")]);
    expect(store(AVR).takeUnresolvedSlotLabel("main")).toBe("SkyRadio");
    expect(store(AVR).takeUnresolvedSlotLabel("main")).toBeUndefined();
    expect(store(AVR).takeUnresolvedSlotLabel("zone2")).toBeUndefined();

    store(AVR).noteReportedSlot("main", 5);
    expect(store(AVR).takeUnresolvedSlotLabel("main")).toBeUndefined();
  });

  it("maps an option back to its slot, and a station name shown on a band to its option", () => {
    store(AVR).set([preset(22, "STRKSTAD"), preset(40, "STRKSTAD", "1", "107.20"), preset(5, "Veronica")]);

    expect(store(AVR).findByLabel("STRKSTAD (FM)")?.slot).toBe(40);
    expect(store(AVR).findByLabel("strkstad (dab)")?.slot).toBe(22);
    expect(store(AVR).findByLabel("Veronica")?.slot).toBe(5);
    // A name without band is no option any more; findByName still resolves it (activities saved before).
    expect(store(AVR).findByLabel("STRKSTAD")).toBeUndefined();
    expect(store(AVR).labelForName("STRKSTAD  ", "1")).toBe("STRKSTAD (FM)");
    expect(store(AVR).labelForName("STRKSTAD", "2")).toBe("STRKSTAD (DAB)");
    expect(store(AVR).labelForName("Veronica", "1")).toBeUndefined();
    expect(store(AVR).labelForName("Sky Xmas", "2")).toBeUndefined();
  });

  // On FM, "STRKSTAD" recalls FM slot 40, not DAB slot 22.
  it("a name on several slots gives the slot on the current band, else the lowest slot", () => {
    store(AVR).set([preset(40, "STRKSTAD", "1", "107.20"), preset(22, "STRKSTAD"), preset(5, "Veronica")]);

    expect(store(AVR).findByName("STRKSTAD", tunerBandOfSource("fm"))?.slot).toBe(40);
    expect(store(AVR).findByName("strkstad", tunerBandOfSource("dab"))?.slot).toBe(22);
    expect(store(AVR).findByName("STRKSTAD")?.slot).toBe(22);
    expect(store(AVR).findByName("STRKSTAD", tunerBandOfSource("net"))?.slot).toBe(22);
    // A name only on another band is still recalled (the AVR switches to that band).
    expect(store(AVR).findByName("Veronica", tunerBandOfSource("fm"))?.slot).toBe(5);
    store(AVR).clear();
    expect(store(AVR).findByName("STRKSTAD")).toBeUndefined();
  });

  it("maps the tuner inputs to their preset band", () => {
    expect(tunerBandOfSource("fm")).toBe("1");
    expect(tunerBandOfSource("AM")).toBe("1");
    expect(tunerBandOfSource("dab")).toBe("2");
    expect(tunerBandOfSource("net")).toBeUndefined();
    expect(tunerBandOfSource(undefined)).toBeUndefined();
  });

  it("offers the station names alphabetically", () => {
    store(AVR).set([preset(1, "STRKSTAD", "1", "107.20"), preset(28, "R10 80s")]);

    expect(store(AVR).names()).toEqual(["R10 80s", "STRKSTAD"]);
    expect(store(AVR).list()).toHaveLength(2);
  });

  it("keeps the presets of other AVRs apart", () => {
    store(AVR).set([preset(1, "R10 80s")]);
    store(OTHER_AVR).set([preset(2, "NPO FunX")]);

    expect(store(AVR).names()).toEqual(["R10 80s"]);
    expect(store(OTHER_AVR).names()).toEqual(["NPO FunX"]);

    store(AVR).clear();
    expect(store(AVR).has()).toBe(false);
    expect(store(OTHER_AVR).has()).toBe(true);
  });

  it("formats the PRS value as the slot number in upper case hex", () => {
    expect(tunerPresetCommandValue(1)).toBe("01");
    expect(tunerPresetCommandValue(12)).toBe("0C");
    expect(tunerPresetCommandValue(26)).toBe("1A");
    expect(tunerPresetCommandValue(40)).toBe("28");
  });
});
