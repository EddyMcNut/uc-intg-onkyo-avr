// Sound settings of the AVR as entities: settings that are on or off as switch entities, settings with more
// choices as select entities. Each has its own setup option. Main zone only, the eISCP commands below are the main
// zone's.
//
// Which of these settings an AVR has depends on the model. The entities show only what the AVR reports: a change is
// followed by a query, so an AVR that refuses a change, or does not report one by itself, still gives the real setting.
// An AVR answers "N/A" for a setting it does not have or cannot use now; one it does not know may stay unanswered.

import * as uc from "@unfoldedcircle/integration-api";
import { Select, SelectAttributes, SelectStates, SwitchAttributes, SwitchCommands, SwitchFeatures, SwitchStates } from "@unfoldedcircle/integration-api";
import { AudioFormatType, classifyAudioFormat } from "./audioFormatClassifier.js";
import { autoDetectCreatesEntity, autoDetectIsAsked, buildPhysicalAvrId, parseAutoDetectSetting, type AvrConfig } from "./configConstants.js";
import type { SelectEntitySpec } from "./selectEntityHandler.js";
import { SELECT_SUFFIXES, SWITCH_SUFFIX } from "./sensorSuffixes.js";
import type { EiscpInstance, IAvrInstanceLookup, IPhysicalConnectionLookup } from "./types.js";
import log from "./loggers.js";

const logSource = "soundSwitchHandler:";

type SoundEntityOption =
  | "createMusicOptimizerSwitchEntity"
  | "createCinemaFilterSwitchEntity"
  | "createDynamicEqSwitchEntity"
  | "createLoudnessManagementSwitchEntity"
  | "createDolbyVolumeSelectEntity"
  | "createDynamicVolumeSelectEntity"
  | "createLateNightSelectEntity";

export interface SoundSetting {
  // The setup option that creates this entity.
  entityOption: SoundEntityOption;
  // Command name in eiscp-commands.ts.
  command: string;
  suffix: string;
  label: string;
}

export interface SoundSelect extends SoundSetting {
  // Value name in eiscp-commands.ts -> option shown, in display order.
  options: SoundOptions;
}

export type SoundOptions = Readonly<Record<string, string>>;

// Late Night has the same codes for Dolby Digital (off, low, high) and Dolby TrueHD (off, on, on, auto). These are the
// options while the format is not known to be one of the two. "Dolby Atmos" is not: either of them can carry it.
const LATE_NIGHT_OPTIONS: SoundOptions = { off: "Off", "low-dolbydigital": "Low / On", "high-dolbydigital": "High", "auto-dolby-truehd": "Auto" };
const LATE_NIGHT_DOLBY_DIGITAL: SoundOptions = { off: "Off", "low-dolbydigital": "Low", "high-dolbydigital": "High" };
const LATE_NIGHT_DOLBY_TRUEHD: SoundOptions = { off: "Off", "low-dolbydigital": "On", "high-dolbydigital": "On", "auto-dolby-truehd": "Auto" };

// The Late Night options for the audio input the AVR reports ("Dolby TrueHD | 48 kHz 7.1 ch").
export function lateNightOptionsFor(audioInput: string): SoundOptions {
  const format = classifyAudioFormat(audioInput);
  if (format === AudioFormatType.DolbyDigital) return LATE_NIGHT_DOLBY_DIGITAL;
  if (format === AudioFormatType.DolbyTrueHD) return LATE_NIGHT_DOLBY_TRUEHD;
  return LATE_NIGHT_OPTIONS;
}

export function optionLabels(options: SoundOptions): string[] {
  return [...new Set(Object.values(options))];
}

export const LATE_NIGHT_COMMAND = "late-night";

export const SOUND_SWITCHES: readonly SoundSetting[] = [
  { entityOption: "createMusicOptimizerSwitchEntity", command: "music-optimizer", suffix: SWITCH_SUFFIX.musicOptimizer, label: "Music Optimizer" },
  { entityOption: "createCinemaFilterSwitchEntity", command: "cinema-filter", suffix: SWITCH_SUFFIX.cinemaFilter, label: "Cinema Filter" },
  { entityOption: "createDynamicEqSwitchEntity", command: "audyssey-dynamic-eq", suffix: SWITCH_SUFFIX.dynamicEq, label: "Audyssey Dynamic EQ" },
  { entityOption: "createLoudnessManagementSwitchEntity", command: "loudness-management", suffix: SWITCH_SUFFIX.loudnessManagement, label: "Loudness Management" }
];

export const SOUND_SELECTS: readonly SoundSelect[] = [
  {
    entityOption: "createDolbyVolumeSelectEntity",
    command: "dolby-volume",
    suffix: SELECT_SUFFIXES.dolbyVolume,
    label: "Dolby Volume",
    options: { off: "Off", low: "Low / On", mid: "Mid", high: "High" }
  },
  {
    entityOption: "createDynamicVolumeSelectEntity",
    command: "audyssey-dynamic-volume",
    suffix: SELECT_SUFFIXES.dynamicVolume,
    label: "Audyssey Dynamic Volume",
    options: { off: "Off", light: "Light", medium: "Medium", heavy: "Heavy" }
  },
  { entityOption: "createLateNightSelectEntity", command: LATE_NIGHT_COMMAND, suffix: SELECT_SUFFIXES.lateNight, label: "Late Night", options: LATE_NIGHT_OPTIONS }
];

export const SOUND_SETTINGS: readonly SoundSetting[] = [...SOUND_SWITCHES, ...SOUND_SELECTS];

// The commands to ask the AVR for: the settings with an entity, and those still on "auto", whose answer can create it
// (see soundSettingDiscoveryPatch).
export function soundSettingCommands(config: Pick<AvrConfig, "zone" | SoundEntityOption>): string[] {
  if (config.zone !== "main") return [];
  return SOUND_SETTINGS.filter((setting) => autoDetectIsAsked(config[setting.entityOption])).map((setting) => setting.command);
}

export function hasSoundEntity(setting: SoundSetting, config: Pick<AvrConfig, "zone" | SoundEntityOption>): boolean {
  return config.zone === "main" && autoDetectCreatesEntity(config[setting.entityOption]);
}

export function createSoundSwitchEntity(setting: SoundSetting, avrEntry: string, displayBaseName: string, cmdHandler: uc.CommandHandler): uc.Switch {
  return new uc.Switch(
    `${avrEntry}${setting.suffix}`,
    { en: `${displayBaseName} ${setting.label}` },
    { features: [SwitchFeatures.OnOff, SwitchFeatures.Toggle], attributes: { [SwitchAttributes.State]: SwitchStates.Unknown }, cmdHandler }
  );
}

export function createSoundSelectEntity(setting: SoundSelect, avrEntry: string, displayBaseName: string, cmdHandler: uc.CommandHandler): Select {
  const select = new Select(
    `${avrEntry}${setting.suffix}`,
    { en: `${displayBaseName} ${setting.label}` },
    { attributes: { state: SelectStates.On, current_option: "", options: optionLabels(setting.options) } }
  );
  select.setCmdHandler(cmdHandler);
  return select;
}

async function setAndAsk(eiscp: EiscpInstance, command: string, value: string): Promise<void> {
  await eiscp.command({ zone: "main", command, args: value });
  await eiscp.command({ zone: "main", command, args: "query" });
}

// How SelectEntityHandler handles one of the selects. `currentOptions`: the options it has now, when they depend on
// what is playing.
export function soundSelectSpec(setting: SoundSelect, currentOptions: (avrEntry: string) => SoundOptions | undefined = () => undefined): SelectEntitySpec {
  return {
    entitySuffix: setting.suffix,
    eiscpCommand: setting.command,
    logLabel: setting.label,
    getOptions: (avrEntry) => optionLabels(currentOptions(avrEntry) ?? setting.options),
    sendOptionToAvr: async (eiscp, _avrEntry, _zone, option) => {
      // An activity can hold an option that was offered while another format was playing.
      const known = setting.command === LATE_NIGHT_COMMAND ? [LATE_NIGHT_OPTIONS, LATE_NIGHT_DOLBY_DIGITAL, LATE_NIGHT_DOLBY_TRUEHD] : [setting.options];
      const value = known.flatMap((options) => Object.entries(options)).find(([, label]) => label === option)?.[0];
      if (!value) throw new Error(`unknown ${setting.label} option '${option}'`);
      await setAndAsk(eiscp, setting.command, value);
    },
    showOnlyAvrReports: true
  };
}

// The entity attributes for a value the AVR reported, with the suffix of the entity they belong to. `argument` is the
// parser's: the value's name, all its names when it has several, or "undefined" for "N/A". Undefined when the report
// says nothing about the setting. `currentOptions`: see soundSelectSpec.
export function soundSettingUpdate(command: string, argument: unknown, currentOptions?: SoundOptions): { suffix: string; attributes: Record<string, string> } | undefined {
  const names = (Array.isArray(argument) ? argument : [argument]).map(String);
  const notAvailable = names[0] === "undefined";

  const soundSwitch = SOUND_SWITCHES.find((setting) => setting.command === command);
  if (soundSwitch) {
    const state = notAvailable ? SwitchStates.Unknown : names.includes("on") ? SwitchStates.On : names.includes("off") ? SwitchStates.Off : undefined;
    return state && { suffix: soundSwitch.suffix, attributes: { [SwitchAttributes.State]: state } };
  }

  const soundSelect = SOUND_SELECTS.find((setting) => setting.command === command);
  if (!soundSelect) return undefined;
  const value = names.find((name) => Object.hasOwn(soundSelect.options, name));
  if (value === undefined && !notAvailable) return undefined;
  return { suffix: soundSelect.suffix, attributes: { [SelectAttributes.CurrentOption]: value === undefined ? "" : (currentOptions?.[value] ?? soundSelect.options[value]) } };
}

// The config change that records a sound setting as found on the AVR: when its option is still "auto" and the AVR
// reported one of the setting's values ("N/A" does not count, see soundSettingUpdate). The entity is then created. Only
// "yes" is decided while running: "no" would need a query that stays unanswered.
export function soundSettingDiscoveryPatch(avr: AvrConfig | undefined, command: string, argument: unknown): Partial<AvrConfig> | undefined {
  const setting = SOUND_SETTINGS.find((s) => s.command === command);
  if (!avr || !setting || parseAutoDetectSetting(avr[setting.entityOption]) !== "auto") return undefined;
  const names = (Array.isArray(argument) ? argument : [argument]).map(String);
  const values = "options" in setting ? Object.keys((setting as SoundSelect).options) : ["on", "off"];
  if (!names.some((name) => values.includes(name))) return undefined;
  return { [setting.entityOption]: "discovered-yes" };
}

export class SoundSwitchHandler {
  constructor(
    private readonly connectionManager: IPhysicalConnectionLookup,
    private readonly avrInstances: IAvrInstanceLookup
  ) {}

  async handle(entity: uc.Entity, cmdId: string): Promise<uc.StatusCodes> {
    const value = valueFor(cmdId, entity.attributes?.[SwitchAttributes.State]);
    log.info("%s [%s] command: %s -> %s", logSource, entity.id, cmdId, value ?? "not supported");
    const setting = SOUND_SWITCHES.find((s) => entity.id.endsWith(s.suffix));
    const instance = setting && this.avrInstances.get(entity.id.slice(0, -setting.suffix.length));
    if (!instance) {
      log.error("%s [%s] No AVR instance found", logSource, entity.id);
      return uc.StatusCodes.NotFound;
    }
    if (!value) return uc.StatusCodes.BadRequest;

    const physicalAVR = buildPhysicalAvrId(instance.config.model, instance.config.ip);
    const connection = this.connectionManager.getPhysicalConnection(physicalAVR);
    if (!connection) return uc.StatusCodes.ServiceUnavailable;
    if (!(await this.connectionManager.ensureConnectedForCommand(physicalAVR, entity.id))) return uc.StatusCodes.Timeout;

    try {
      await setAndAsk(connection.eiscp, setting.command, value);
      return uc.StatusCodes.Ok;
    } catch (err) {
      log.error("%s [%s] Failed to set %s to '%s': %s", logSource, entity.id, setting.label, value, err);
      return uc.StatusCodes.ServerError;
    }
  }
}

function valueFor(cmdId: string, state: unknown): string | undefined {
  if (cmdId === SwitchCommands.On) return "on";
  if (cmdId === SwitchCommands.Off) return "off";
  if (cmdId !== SwitchCommands.Toggle) return undefined;
  if (state === SwitchStates.On) return "off";
  if (state === SwitchStates.Off) return "on";
  return "up"; // the setting is not known: the AVR's own "next value"
}
