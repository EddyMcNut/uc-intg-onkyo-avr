// Converting between the Remote's volume slider (0..100), the AVR's display value and the value in the ISCP volume
// command, for every place that sends or shows a volume.
//
// - volumeScale: the AVR's maximum display volume (e.g. 80 or 100); slider 100 is that maximum.
// - adjustVolumeDispl: the AVR counts in 0.5 steps, so the ISCP value is twice the display value (MVL50 = display 40).
// - volumeDisplay "relative": the volume sensor shows dB instead of the slider value; the slider itself is unchanged.
import { resolveVolumeScale, type VolumeDisplay } from "./configConstants.js";
import { toHex } from "./utils.js";
import { ZONE_VOLUME_PREFIX } from "./zoneMappings.js";

// Offset of the AVR's dB display: dB = display value - 82 (display 40 = -42 dB), whatever the volume scale.
const RELATIVE_DB_OFFSET = 82;

export interface VolumeSettings {
  volumeScale?: unknown;
  adjustVolumeDispl?: boolean;
  volumeDisplay?: VolumeDisplay | string;
}

export function isRelativeVolumeDisplay(settings: VolumeSettings): boolean {
  return String(settings.volumeDisplay ?? "absolute").toLowerCase() === "relative";
}

// The ISCP volume value for a slider position.
export function sliderToIscpVolume(slider: number, settings: VolumeSettings): number {
  const sliderValue = Math.max(0, Math.min(100, Number(slider)));
  const avrDisplayValue = Math.round((sliderValue * resolveVolumeScale(settings.volumeScale)) / 100);
  return (settings.adjustVolumeDispl ?? true) ? avrDisplayValue * 2 : avrDisplayValue;
}

// The ISCP command that sets `zone` to a slider position, e.g. "MVL64".
export function absoluteVolumeCommand(zone: string, slider: number, settings: VolumeSettings): string {
  return `${ZONE_VOLUME_PREFIX[zone]}${toHex(sliderToIscpVolume(slider, settings), 2)}`;
}

export interface VolumeReport {
  // The media player's volume attribute (0..100).
  slider: number;
  // What the volume sensor shows: the slider value, or dB ("-45 dB", "-oo dB") with the relative display.
  sensor: number | string;
}

// What to show for a volume the AVR reported as an ISCP value.
export function volumeReport(iscpValue: number, settings: VolumeSettings): VolumeReport {
  const avrDisplayValue = (settings.adjustVolumeDispl ?? true) ? Math.round(iscpValue / 2) : iscpValue;
  const slider = Math.round((avrDisplayValue * 100) / resolveVolumeScale(settings.volumeScale));
  if (!isRelativeVolumeDisplay(settings)) return { slider, sensor: slider };
  return { slider, sensor: avrDisplayValue <= 0 ? "-oo dB" : `${avrDisplayValue - RELATIVE_DB_OFFSET} dB` };
}
