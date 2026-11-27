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

// Drop what cannot be selected and what the option list cannot show. Empty names are empty slots, which the AVR reports as `name=""`. Two slots can carry the same station name (e.g. the same station once for DAB and once for FM), which would make a duplicate option in the select entity that could not be told apart, so the first (lowest) slot wins.
export function normalizeTunerPresets(raw: AvrTunerPreset[]): AvrTunerPreset[] {
  const usable = raw.filter((preset) => Number.isInteger(preset.slot) && preset.slot >= 1 && preset.name.trim() !== "");

  // Sorted first, so the lowest slot of a repeated station name is the one that survives.
  usable.sort((a, b) => a.slot - b.slot);

  const seenNames = new Set<string>();
  const presets: AvrTunerPreset[] = [];

  for (const preset of usable) {
    const key = preset.name.trim().toLowerCase();
    if (seenNames.has(key)) {
      continue;
    }
    seenNames.add(key);
    presets.push({ slot: preset.slot, name: preset.name.trim(), band: preset.band, freq: preset.freq });
  }

  return presets;
}

// The presets collected for one physical AVR. One instance lives in that AVR's AvrContext (see avrContext.ts).
export class TunerPresetStore {
  private presets: AvrTunerPreset[] = [];
  // Every named slot, also the ones whose name repeats a lower slot (left out of `presets`): the AVR reports the slot
  // it is on, e.g. STRKSTAD on FM (slot 40) while the option is DAB slot 22's (session 3, review item 27).
  private namesBySlot = new Map<number, string>();
  // Every named slot per lower-case station name, in slot order: a name on several slots (STRKSTAD: DAB 22, FM 40)
  // is recalled on the slot of the current band (review item 27, Eddy 2026-11-27).
  private slotsByName = new Map<string, AvrTunerPreset[]>();

  // Store the presets collected for the AVR. Returns true when the effective list changed.
  set(presets: AvrTunerPreset[]): boolean {
    const normalized = normalizeTunerPresets(presets);
    const changed = JSON.stringify(normalized) !== JSON.stringify(this.presets);
    this.presets = normalized;
    const named = presets.filter((p) => Number.isInteger(p.slot) && p.slot >= 1 && p.name.trim() !== "").sort((a, b) => a.slot - b.slot);
    this.namesBySlot = new Map(named.map((p) => [p.slot, p.name.trim()]));
    this.slotsByName = new Map();
    for (const p of named) {
      const key = p.name.trim().toLowerCase();
      const slots = this.slotsByName.get(key) ?? [];
      slots.push({ slot: p.slot, name: p.name.trim(), band: p.band, freq: p.freq });
      this.slotsByName.set(key, slots);
    }
    return changed;
  }

  // Presets in AVR slot order. Empty when nothing was collected.
  list(): AvrTunerPreset[] {
    return [...this.presets];
  }

  // Station names for the select entity: alphabetical for user-facing option cycling, or in preset (slot) order.
  names(mode: "alphabetical" | "preset-order" = "alphabetical"): string[] {
    const names = this.presets.map((preset) => preset.name);
    return mode === "preset-order" ? names : names.sort((a, b) => a.localeCompare(b));
  }

  // True when the AVR reported at least one station.
  has(): boolean {
    return this.presets.length > 0;
  }

  // The stored preset for a station name, used to turn a selection back into a slot number. With `band` (the band of
  // the current input), a name on several slots gives the slot on that band; otherwise the lowest slot.
  findByName(name: string, band?: string): AvrTunerPreset | undefined {
    const slots = this.slotsByName.get(name.trim().toLowerCase()) ?? [];
    return (band !== undefined ? slots.find((preset) => preset.band === band) : undefined) ?? slots[0];
  }

  // The station name the AVR currently has selected for a slot, used to report state back.
  findNameBySlot(slot: number): string | undefined {
    return this.namesBySlot.get(slot);
  }

  // Forget the collected presets, e.g. when the AVR stops answering with a preset list.
  clear(): void {
    this.presets = [];
    this.namesBySlot.clear();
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
