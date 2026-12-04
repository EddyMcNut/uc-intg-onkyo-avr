// Tuner presets (DAB / DAB+ / FM / AM) the AVR reported about itself, collected from the NRI payload.
//
// This is the runtime counterpart of nothing in the command tables: `PRS` can only address a preset
// slot by number, and only NRI states which slot holds which station, with the exact station name the
// AVR shows. Selecting a station from the select entity therefore needs this map to turn a station
// name back into the slot number to send.
//
// The list is deliberately not persisted: the AVR is asked again on every NRI reply, so a station
// renamed or deleted on the device is reflected without a config change.

import { PRESET_BAND_DAB, PRESET_BAND_FM } from "./avrInfoStore.js";

// One stored tuner preset, as reported by the AVR.
export type AvrTunerPreset = {
  // 1-based slot number on the AVR, which is what `PRS` recalls.
  slot: number;
  // Station name exactly as the AVR shows it, e.g. "NPO FunX" or "STRKSTAD".
  name: string;
  // Raw band attribute, see PRESET_BAND_* in avrInfoStore.
  band: string;
  // Frequency in MHz for FM/AM, "0" for DAB which has none.
  freq: string;
};

// A preset as the select entity offers it: `label` is the option text. It is the station name, or, for a name the AVR
// has on more than one band (STRKSTAD on DAB slot 22 and on FM slot 40), the name with its band, e.g.
// "STRKSTAD (DAB)" and "STRKSTAD (FM)", so each of them can be chosen.
export type TunerPresetOption = AvrTunerPreset & { label: string };

// FM, AM or DAB for a preset. The AVR reports FM and AM with the same band attribute; the frequency (in MHz) tells
// them apart: FM is 64–110 MHz, AM lies far below.
export function presetBandLabel(preset: Pick<AvrTunerPreset, "band" | "freq">): string {
  if (preset.band === PRESET_BAND_DAB) return "DAB";
  const mhz = Number.parseFloat(preset.freq);
  return preset.band === PRESET_BAND_FM && Number.isFinite(mhz) && mhz > 0 && mhz < 30 ? "AM" : "FM";
}

const usableSlots = (raw: AvrTunerPreset[]): AvrTunerPreset[] =>
  raw
    .filter((preset) => Number.isInteger(preset.slot) && preset.slot >= 1 && preset.name.trim() !== "")
    .map((preset) => ({ slot: preset.slot, name: preset.name.trim(), band: preset.band, freq: preset.freq }))
    .sort((a, b) => a.slot - b.slot);

// The options for the select entity, in AVR slot order. Empty names are empty slots, which the AVR reports as
// `name=""`, and slots that cannot be recalled are dropped. A name on several bands gets one option per band; the
// same name twice on one band cannot be told apart, so its lowest slot is the option.
export function normalizeTunerPresets(raw: AvrTunerPreset[]): TunerPresetOption[] {
  const usable = usableSlots(raw);
  const bandsByName = new Map<string, Set<string>>();
  for (const preset of usable) {
    const key = preset.name.toLowerCase();
    bandsByName.set(key, (bandsByName.get(key) ?? new Set()).add(presetBandLabel(preset)));
  }

  const seenLabels = new Set<string>();
  const options: TunerPresetOption[] = [];
  for (const preset of usable) {
    const onSeveralBands = (bandsByName.get(preset.name.toLowerCase())?.size ?? 0) > 1;
    const label = onSeveralBands ? `${preset.name} (${presetBandLabel(preset)})` : preset.name;
    if (seenLabels.has(label.toLowerCase())) continue;
    seenLabels.add(label.toLowerCase());
    options.push({ ...preset, label });
  }
  return options;
}

// The presets collected for one physical AVR. One instance lives in that AVR's AvrContext (see avrContext.ts).
export class TunerPresetStore {
  private presets: TunerPresetOption[] = [];
  // The option label for every named slot, also the ones that are no option of their own (a name repeated on one
  // band shows the option of its name on that band): the AVR reports the slot it is on.
  private labelsBySlot = new Map<number, string>();
  // Every named slot per lower-case station name, in slot order: a name on several slots (STRKSTAD: DAB 22, FM 40)
  // is recalled on the slot of the current band (on FM, FM slot 40, not the lower DAB slot 22).
  private slotsByName = new Map<string, AvrTunerPreset[]>();
  // Per zone entity: the slot the AVR reported before the list was collected (see noteReportedSlot).
  private unresolvedSlots = new Map<string, number>();

  // Store the presets collected for the AVR. Returns true when the effective list changed.
  set(presets: AvrTunerPreset[]): boolean {
    const normalized = normalizeTunerPresets(presets);
    const changed = JSON.stringify(normalized) !== JSON.stringify(this.presets);
    this.presets = normalized;
    const named = usableSlots(presets);
    this.slotsByName = new Map();
    for (const p of named) {
      const key = p.name.toLowerCase();
      this.slotsByName.set(key, [...(this.slotsByName.get(key) ?? []), p]);
    }
    const labelOf = (p: AvrTunerPreset) => normalized.find((o) => o.name.toLowerCase() === p.name.toLowerCase() && presetBandLabel(o) === presetBandLabel(p))?.label ?? p.name;
    this.labelsBySlot = new Map(named.map((p) => [p.slot, labelOf(p)]));
    return changed;
  }

  // Options in AVR slot order. Empty when nothing was collected.
  list(): TunerPresetOption[] {
    return [...this.presets];
  }

  // Option labels for the select entity: alphabetical for user-facing option cycling, or in preset (slot) order.
  names(mode: "alphabetical" | "preset-order" = "alphabetical"): string[] {
    const labels = this.presets.map((preset) => preset.label);
    return mode === "preset-order" ? labels : labels.sort((a, b) => a.localeCompare(b));
  }

  // True when the AVR reported at least one station.
  has(): boolean {
    return this.presets.length > 0;
  }

  // The preset of a select option, used to turn a selection back into a slot number.
  findByLabel(label: string): TunerPresetOption | undefined {
    const key = label.trim().toLowerCase();
    return this.presets.find((preset) => preset.label.toLowerCase() === key);
  }

  // The stored preset for a station name (as the AVR shows it, or an option saved before names got a band). With
  // `band` (the band of the current input), a name on several slots gives the slot on that band; otherwise the
  // lowest slot.
  findByName(name: string, band?: string): AvrTunerPreset | undefined {
    const slots = this.slotsByName.get(name.trim().toLowerCase()) ?? [];
    return (band !== undefined ? slots.find((preset) => preset.band === band) : undefined) ?? slots[0];
  }

  // The option label for a slot the AVR reports (`PRS`), undefined for a slot without a station.
  labelBySlot(slot: number): string | undefined {
    return this.labelsBySlot.get(slot);
  }

  // The option label for a station name the AVR shows on a band (DSN on DAB, the front panel on FM/AM), undefined
  // when no preset on that band has the name.
  labelForName(name: string, band: string): string | undefined {
    const preset = (this.slotsByName.get(name.trim().toLowerCase()) ?? []).find((p) => p.band === band);
    return preset ? this.labelBySlot(preset.slot) : undefined;
  }

  // Remember the slot the AVR reported for a zone (`PRS`) while no preset list is collected: after connecting, the
  // AVR's PRS answer can arrive before its NRI reply, so the option of that slot is only known once set() ran.
  noteReportedSlot(zoneEntityId: string, slot: number): void {
    if (this.has()) this.unresolvedSlots.delete(zoneEntityId);
    else this.unresolvedSlots.set(zoneEntityId, slot);
  }

  // The option label for a slot reported before the list was collected, given once; undefined when no such slot is
  // waiting, the list is still missing, or the slot holds no station.
  takeUnresolvedSlotLabel(zoneEntityId: string): string | undefined {
    const slot = this.unresolvedSlots.get(zoneEntityId);
    if (slot === undefined || !this.has()) return undefined;
    this.unresolvedSlots.delete(zoneEntityId);
    return this.labelBySlot(slot);
  }

  // Forget the collected presets, e.g. when the AVR stops answering with a preset list.
  clear(): void {
    this.presets = [];
    this.labelsBySlot.clear();
    this.slotsByName.clear();
  }
}

// `PRS` value for a slot: the slot number in upper case hex, zero padded to two characters.
export function tunerPresetCommandValue(slot: number): string {
  return Math.trunc(slot).toString(16).toUpperCase().padStart(2, "0");
}

// Preset band of a tuner input (the canonical source name), undefined for any other input.
export function tunerBandOfSource(source: string | undefined): string | undefined {
  switch (source?.toLowerCase()) {
    case "fm":
    case "am":
      return PRESET_BAND_FM;
    case "dab":
      return PRESET_BAND_DAB;
    default:
      return undefined;
  }
}
