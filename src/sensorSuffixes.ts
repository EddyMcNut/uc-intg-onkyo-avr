// Single source of truth for sensor/select entity ID suffixes.

export const SENSOR_SUFFIXES = [
  "_mute_sensor",
  "_volume_sensor",
  "_source_sensor",
  "_audio_input_sensor",
  "_audio_output_sensor",
  "_video_input_sensor",
  "_video_output_sensor",
  "_output_display_sensor",
  "_front_panel_display_sensor",
  "_treble_sensor",
  "_bass_sensor",
  "_vocal_sensor",
  "_temp_center_sensor",
  "_temp_subwoofer_sensor"
] as const;

export const SELECT_SUFFIXES = {
  listeningMode: "_listening_mode",
  inputSelector: "_input_selector",
  tunerPresets: "_tuner_presets",
  dirac: "_dirac",
  bluetoothTx: "_bluetooth_tx",
  dolbyVolume: "_dolby_volume",
  dynamicVolume: "_dynamic_volume",
  lateNight: "_late_night"
} as const;

// Suffix used for the optional remote entity.
export const REMOTE_SUFFIX = "_remote";

// Suffixes of the optional number entities (see numberEntities.ts), by the AVR value they show.
export const NUMBER_SUFFIX = {
  bass: "_bass_number",
  treble: "_treble_number",
  vocal: "_vocal_number",
  center: "_temp_center_number",
  subwoofer: "_temp_subwoofer_number"
} as const;
export const NUMBER_SUFFIXES = Object.values(NUMBER_SUFFIX);

// Suffixes of the optional sound switch entities (see soundSettings.ts).
export const SWITCH_SUFFIX = {
  musicOptimizer: "_music_optimizer_switch",
  cinemaFilter: "_cinema_filter_switch",
  dynamicEq: "_dynamic_eq_switch",
  loudnessManagement: "_loudness_management_switch"
} as const;
export const SWITCH_SUFFIXES = Object.values(SWITCH_SUFFIX);

// All sensor/select suffixes (for use in regex construction, etc.)
export const ALL_SUFFIXES = [...SENSOR_SUFFIXES, ...Object.values(SELECT_SUFFIXES), REMOTE_SUFFIX, ...NUMBER_SUFFIXES, ...SWITCH_SUFFIXES] as readonly string[];

// Matches one of the suffixes, including its leading "_", at the end of an entity id.
const SUFFIX_PATTERN = new RegExp(`(?:${ALL_SUFFIXES.join("|")})$`);

// The zone entity id an entity belongs to: "TX-RZ50 192.168.2.103 main_tuner_presets" -> "TX-RZ50 192.168.2.103 main".
// Ids without a known suffix are returned unchanged.
export function baseEntityIdOf(entityId: string): string {
  return entityId.replace(SUFFIX_PATTERN, "");
}
