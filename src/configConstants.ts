// Pure configuration types, constants, and utility functions. No I/O, no state, no side effects.

export const DEFAULT_QUEUE_THRESHOLD = 100;

// Security: Maximum input lengths for validation
export const MAX_LENGTHS = {
  MODEL_NAME: 50,
  IP_ADDRESS: 15,
  ALBUM_ART_URL: 250,
  PIN_CODE: 4,
  USER_COMMAND: 250, // input-selector, listening-mode, etc.
  RAW_COMMAND: 20 // raw MVL20, etc.
} as const;

// Security: Validation patterns
export const PATTERNS = {
  IP_ADDRESS: /^(\d{1,3}\.){3}\d{1,3}$/,
  MODEL_NAME: /^[a-zA-Z0-9\-_.() ]+$/,
  ALBUM_ART_URL: /^[a-zA-Z0-9._\-/]+$/,
  PIN_CODE: /^\d{4}$/,
  USER_COMMAND: /^[a-z0-9\-\s.:=\/]+$/i, // Letters, numbers, hyphens, slashes, spaces, delimiters
  SELECT_OPTION: /^[a-zA-Z0-9-]+$/, // Select-entity option entries: letters, numbers, hyphens only
  RAW_COMMAND: /^[A-Z0-9]+$/ // Uppercase letters and numbers only
} as const;

// Sentinel for "show all known options". Stored in config when the user leaves the field empty or enters 'all'.
export const ALL_OPTIONS = "all";

// Parsed value of a select-entity options field: "all" = show all, null = 'none' (don't create entity), else trimmed non-empty items.
export type SelectOptions = string[] | "all" | null;
export type ListeningModePreferences = Record<string, string>;
export type InputSourceEntry = { name: string; setting: string };
export type InputSourceSettings = Record<string, InputSourceEntry>;
export type ListeningModeContext = { source: string; audioFormat: string; inputChannels?: string; name: string };
export type ListeningModeEntry = { name: string; setting: string; contexts?: ListeningModeContext[] };

export function normalizeInputSourceSettings(raw: unknown): InputSourceSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: InputSourceSettings = {};
  for (const [rawId, rawEntry] of Object.entries(raw as Record<string, unknown>)) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
    const entry = rawEntry as Record<string, unknown>;
    const id = rawId.trim().toUpperCase();
    const name = String(entry.name ?? "").trim();
    const rawSetting = String(entry.setting ?? "").trim();
    const setting = rawSetting === "detected" ? "discovered" : rawSetting;
    if (id && name && setting) result[id] = { name, setting };
  }
  return result;
}

// Simple command -> the input it selects, for the names the AVR reported now and before (see learnedSimpleCommands.ts).
export type InputCommands = Record<string, { id: string; name: string; network?: boolean }>;

export function normalizeInputCommands(raw: unknown): InputCommands {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: InputCommands = {};
  for (const [commandId, rawEntry] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^INPUT_[A-Z0-9_]+$/.test(commandId) || !rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as Record<string, unknown>;
    const id = String(entry.id ?? "").toUpperCase();
    const name = String(entry.name ?? "").trim();
    const network = entry.network === true;
    if (!name || name.length > MAX_LENGTHS.USER_COMMAND || !(network ? /^[0-9A-Z]+$/ : /^[0-9A-F]{2}$/).test(id)) continue;
    result[commandId] = { id, name, ...(network ? { network } : {}) };
  }
  return result;
}

// One listening mode name/code learned from an AVR response.
export type LearnedListeningMode = {
  code: string;
  name: string;
  source?: string;
  audioFormat?: string;
  inputChannels?: string;
};

// Normalize persisted learned listening modes and drop malformed entries.
export function normalizeLearnedListeningModes(raw: unknown): LearnedListeningMode[] {
  if (!Array.isArray(raw)) return [];
  const modes: LearnedListeningMode[] = [];
  const add = (item: LearnedListeningMode): void => {
    const existing = modes.find(
      (candidate) => candidate.code === item.code && candidate.source === item.source && candidate.audioFormat === item.audioFormat && candidate.inputChannels === item.inputChannels
    );
    if (existing) Object.assign(existing, item);
    else modes.push(item);
  };
  for (const rawMode of raw) {
    if (!rawMode || typeof rawMode !== "object") continue;
    const mode = rawMode as Record<string, unknown>;
    if (Array.isArray(mode.modes)) {
      for (const nested of normalizeLearnedListeningModes(mode.modes)) {
        add(nested);
      }
      continue;
    }
    const code = String(mode.code ?? "")
      .trim()
      .toUpperCase();
    const name = String(mode.name ?? "").trim();
    if (!code || !/^[0-9A-F]{2}$/i.test(code) || !name || name.length > MAX_LENGTHS.USER_COMMAND) continue;
    const source = String(mode.source ?? "").trim();
    const audioFormat = String(mode.audioFormat ?? "").trim();
    const inputChannels = String(mode.inputChannels ?? "").trim();
    add({ code, name, ...(source ? { source } : {}), ...(audioFormat ? { audioFormat } : {}), ...(inputChannels ? { inputChannels } : {}) });
  }
  return modes;
}

// Parse a select-entity options field: 'all'/empty/undefined = show all, 'none' = don't create entity, else trimmed non-empty items.
export function parseSelectOptions(raw: unknown): SelectOptions {
  if (raw === null) return null;
  if (raw === undefined || raw === "") return ALL_OPTIONS;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (lower === "none") return null;
    if (lower === "all") return ALL_OPTIONS;
    return trimmed
      .split(/[;,]/)
      .map((s) => s.trim())
      .filter((s) => s !== "");
  }
  if (Array.isArray(raw)) {
    const arr = (raw as unknown[]).map((s) => String(s).trim()).filter(Boolean);
    if (arr.length === 0) return ALL_OPTIONS;
    if (arr.length === 1 && arr[0].toLowerCase() === "none") return null;
    if (arr.length === 1 && arr[0].toLowerCase() === "all") return ALL_OPTIONS;
    return arr;
  }
  // Unknown type: return empty (treated as "all" by consumers) so callers can distinguish and validate the bad input.
  return [];
}

// Parse a boolean-like value from string/boolean/undefined
export function parseBoolean(value: unknown, defaultValue: boolean): boolean {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }
  return defaultValue;
}

// Valid zone identifiers
export type AvrZone = "main" | "zone2" | "zone3" | "zone4";

// Construct entity ID: "MODEL IP ZONE" (e.g. "TX-RZ50 192.168.2.103 main").
export function buildEntityId(model: string, host: string, zone: string): string {
  return `${model} ${host} ${zone}`;
}

// Construct physical AVR ID: "MODEL IP" (e.g. "TX-RZ50 192.168.2.103"), zone-agnostic.
export function buildPhysicalAvrId(model: string, host: string): string {
  return `${model} ${host}`;
}

// Derive physical AVR ID from entity ID "MODEL HOST ZONE" — returns null if fewer than 3 parts.
export function physicalAvrIdFromEntityId(entityId: string): string | null {
  const parts = entityId.trim().split(/\s+/);
  if (parts.length < 3) {
    return null;
  }
  const host = parts[parts.length - 2];
  const model = parts.slice(0, -2).join(" ");
  return buildPhysicalAvrId(model, host);
}

// Volume scale setting. `VOLUME_SCALE_AUTO` is stored in the config until the AVR itself has reported its own maximum display volume through NRI. From then on the resolved 0-80 or 0-100 is stored, exactly like a manually chosen value, so it is never re-evaluated afterwards.
export const VOLUME_SCALE_AUTO = "auto";
export type VolumeScale = 80 | 100 | typeof VOLUME_SCALE_AUTO;

// Used for volume arithmetic as long as the setting is still "auto" and no AVR report is available.
export const VOLUME_SCALE_FALLBACK = 100;

// Coerce any stored or user-supplied volume scale to "auto", 80 or 100. Anything unknown becomes the default ("auto").
export function parseVolumeScale(raw: unknown): VolumeScale {
  if (typeof raw === "string" && raw.trim().toLowerCase() === VOLUME_SCALE_AUTO) {
    return VOLUME_SCALE_AUTO;
  }
  const parsed = typeof raw === "number" ? raw : parseInt(String(raw ?? "").trim(), 10);
  return parsed === 80 || parsed === 100 ? parsed : VOLUME_SCALE_AUTO;
}

// Numeric volume scale for volume arithmetic. An unresolved "auto" (or anything unusable) falls back to VOLUME_SCALE_FALLBACK, which is also the documented default for AVRs that do not report their own maximum.
export function resolveVolumeScale(raw: unknown): number {
  const parsed = typeof raw === "number" ? raw : parseInt(String(raw ?? "").trim(), 10);
  return isNaN(parsed) || parsed <= 0 ? VOLUME_SCALE_FALLBACK : parsed;
}

// The setup options that choose which optional entities are created for an AVR. Each one is described here once:
// its key (the config key and the setup form field id), default, how it is read from a config file, setup form or
// backup, and the message for a value that cannot be read. Defaults, types, normalizing, validation and the setup
// flow all go through this table; the setup form's texts for each option are in setupFormBuilder.ts
// (ENTITY_OPTION_FIELDS, which the compiler keeps complete). Table order is the order on the setup page.
interface EntityOptionSpec<T> {
  default: T;
  parse: (raw: unknown) => T;
  // Whether a value from a payload can be read at all; unset (undefined) is always fine.
  accepts: (raw: unknown) => boolean;
  error: string;
}

function booleanOption(key: string, defaultValue: boolean): EntityOptionSpec<boolean> {
  return {
    default: defaultValue,
    parse: (raw) => parseBoolean(raw, defaultValue),
    accepts: (raw) => typeof raw === "boolean" || typeof raw === "string",
    error: `${key} must be boolean`
  };
}

// An entity option the setup can fill in from what the AVR answers (see setupInputSourceProbe.ts). It stays "auto"
// until the AVR could be asked; the answer is then stored as "discovered-yes" or "discovered-no", which a reconfigure
// keeps and shows as found by the AVR. "yes" and "no" are the user's own choice and are never replaced.
export const AUTO_DETECT_SETTINGS = ["auto", "yes", "no", "discovered-yes", "discovered-no"] as const;
export type AutoDetectSetting = (typeof AUTO_DETECT_SETTINGS)[number];

export function parseAutoDetectSetting(raw: unknown): AutoDetectSetting {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();
  if ((AUTO_DETECT_SETTINGS as readonly string[]).includes(value)) return value as AutoDetectSetting;
  if (value === "true") return "yes";
  if (value === "false") return "no";
  return "auto";
}

function autoDetectOption(key: string): EntityOptionSpec<AutoDetectSetting> {
  return {
    default: "auto",
    parse: parseAutoDetectSetting,
    accepts: (raw) => typeof raw === "boolean" || [...AUTO_DETECT_SETTINGS, "true", "false"].includes(String(raw).trim().toLowerCase()),
    error: `${key} must be "auto", "yes", "no", "discovered-yes" or "discovered-no"`
  };
}

// Whether an auto-detect option creates its entity: only for a "yes", chosen or discovered. An "auto" creates none
// yet, so no entity appears for a setting the AVR then turns out not to have.
export function autoDetectCreatesEntity(raw: unknown): boolean {
  const value = parseAutoDetectSetting(raw);
  return value === "yes" || value === "discovered-yes";
}

// Whether the AVR is asked for an auto-detect setting: unless it is "no", so that an "auto" can still be found.
export function autoDetectIsAsked(raw: unknown): boolean {
  const value = parseAutoDetectSetting(raw);
  return value !== "no" && value !== "discovered-no";
}

const TUNER_PRESET_MODE_SPELLINGS = ["true", "false", "yes", "no", "alphabetical", "preset-order", "preset_order", "presetorder", "none"];

function tunerPresetOption(defaultValue: TunerPresetMode): EntityOptionSpec<TunerPresetMode> {
  return {
    default: defaultValue,
    parse: (raw) => parseTunerPresetMode(raw ?? defaultValue),
    // Legacy booleans are accepted (true = alphabetical, false = none).
    accepts: (raw) => typeof raw === "boolean" || TUNER_PRESET_MODE_SPELLINGS.includes(String(raw).toLowerCase()),
    error: 'createTunerPresets must be "alphabetical", "preset-order", or "none"'
  };
}

export const ENTITY_OPTIONS = {
  createRemoteEntity: booleanOption("createRemoteEntity", true),
  createSensors: booleanOption("createSensors", true),
  createTunerPresets: tunerPresetOption("alphabetical"),
  createDiracSelectEntity: booleanOption("createDiracSelectEntity", true),
  createBluetoothTxSelectEntity: booleanOption("createBluetoothTxSelectEntity", true),
  createNumberEntities: booleanOption("createNumberEntities", true),
  createMusicOptimizerSwitchEntity: autoDetectOption("createMusicOptimizerSwitchEntity"),
  createCinemaFilterSwitchEntity: autoDetectOption("createCinemaFilterSwitchEntity"),
  createDynamicEqSwitchEntity: autoDetectOption("createDynamicEqSwitchEntity"),
  createLoudnessManagementSwitchEntity: autoDetectOption("createLoudnessManagementSwitchEntity"),
  createDolbyVolumeSelectEntity: autoDetectOption("createDolbyVolumeSelectEntity"),
  createDynamicVolumeSelectEntity: autoDetectOption("createDynamicVolumeSelectEntity"),
  createLateNightSelectEntity: autoDetectOption("createLateNightSelectEntity")
};

export type EntityOptionKey = keyof typeof ENTITY_OPTIONS;
export type EntityOptionValues = { [K in EntityOptionKey]: (typeof ENTITY_OPTIONS)[K]["default"] };
export const ENTITY_OPTION_KEYS = Object.keys(ENTITY_OPTIONS) as EntityOptionKey[];

function entityOptionDefaults(): EntityOptionValues {
  return Object.fromEntries(ENTITY_OPTION_KEYS.map((key) => [key, ENTITY_OPTIONS[key].default])) as EntityOptionValues;
}

// Every entity option read from untyped input; anything unset or unusable becomes the option's default.
export function parseEntityOptions(raw: Partial<Record<EntityOptionKey, unknown>>): EntityOptionValues {
  return Object.fromEntries(ENTITY_OPTION_KEYS.map((key) => [key, ENTITY_OPTIONS[key].parse(raw[key])])) as EntityOptionValues;
}

// Messages for entity options in a payload that cannot be read.
export function entityOptionErrors(raw: Partial<Record<EntityOptionKey, unknown>>): string[] {
  return ENTITY_OPTION_KEYS.filter((key) => raw[key] !== undefined && !ENTITY_OPTIONS[key].accepts(raw[key])).map((key) => ENTITY_OPTIONS[key].error);
}

// Just the entity options of a config (unset ones stay unset).
export function pickEntityOptions(source: Partial<Record<EntityOptionKey, unknown>> | undefined): Partial<Record<EntityOptionKey, unknown>> {
  return Object.fromEntries(ENTITY_OPTION_KEYS.map((key) => [key, source?.[key]]));
}

// Default values for AVR configuration
export const AVR_DEFAULTS = {
  queueThreshold: DEFAULT_QUEUE_THRESHOLD,
  albumArtURL: "album_art.cgi",
  volumeScale: VOLUME_SCALE_AUTO,
  useAvrReportedInputs: true,
  volumeDisplay: "absolute",
  adjustVolumeDispl: true,
  entityNameStyle: "short",
  ...entityOptionDefaults(),
  netMenuDelay: 500,
  tuneinPresetPosition: 1,
  tuneinMenuStyle: "mypresets-alphabetical",
  inputSourceLayout: "combined",
  networkInputMarker: "none",
  networkNavigationMode: "modern",
  port: 60128
} as const;

export type EntityNameStyle = "long" | "short";
export type TunerPresetMode = "alphabetical" | "preset-order" | "none";

// Accept the old boolean values while normalizing the setting to its three
// explicit modes. This keeps existing config files working.
export function parseTunerPresetMode(raw: unknown): TunerPresetMode {
  if (raw === true || String(raw ?? "").toLowerCase() === "true" || String(raw ?? "").toLowerCase() === "yes") return "alphabetical";
  if (raw === false || String(raw ?? "").toLowerCase() === "false" || String(raw ?? "").toLowerCase() === "no") return "none";
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (value === "preset-order" || value === "preset_order" || value === "presetorder") return "preset-order";
  if (value === "none") return "none";
  return "alphabetical";
}

export function isTunerPresetModeEnabled(raw: unknown): boolean {
  return parseTunerPresetMode(raw) !== "none";
}
export type VolumeDisplay = "absolute" | "relative";
export type TuneInMenuStyle = "mypresets-alphabetical" | "mypresets-preset-order" | "full";

export function parseTuneInMenuStyle(raw: unknown): TuneInMenuStyle {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (value === "full") return "full";
  if (value === "mypresets-preset-order" || value === "mypresets_preset_order" || value === "preset-order") return "mypresets-preset-order";
  return "mypresets-alphabetical";
}
// `separate` is retained as a legacy persisted value and normalized to `network-last`.
export type InputSourceLayout = "combined" | "network-first" | "network-last" | "separate";
export type NetworkInputMarker = "none" | "🌐" | "📡" | "🔗" | "☁️" | "🛜" | "🎵" | "▶️";
export const NETWORK_INPUT_MARKERS: readonly NetworkInputMarker[] = ["none", "🌐", "📡", "🔗", "☁️", "🛜", "🎵", "▶️"];
export type NetworkNavigationMode = "modern" | "legacy";
export const NETWORK_NAVIGATION_MODES: readonly NetworkNavigationMode[] = ["modern", "legacy"];
export type LogLevel = "debug" | "info" | "warn" | "error";

// The stored form of the entity options: createTunerPresets may still hold a legacy boolean.
type StoredEntityOptions = Partial<Omit<EntityOptionValues, "createTunerPresets">> & { createTunerPresets?: TunerPresetMode | boolean };

export interface AvrConfig extends StoredEntityOptions {
  model: string;
  ip: string;
  port: number;
  zone: AvrZone;
  queueThreshold?: number;
  albumArtURL?: string;
  volumeScale?: VolumeScale; // "auto" (resolve from the AVR), 80 or 100
  volumeScaleDiscovered?: boolean; // true when the concrete scale was reported by the AVR
  useAvrReportedInputs?: boolean; // use AVR-reported names and IDs when available
  volumeDisplay?: VolumeDisplay; // absolute = 1-100 style, relative = dB style
  adjustVolumeDispl?: boolean; // true = use 0.5 dB steps (×2 / ÷2), false = direct EISCP value
  entityNameStyle?: EntityNameStyle; // long = include host/ip in visible names, short = omit host/ip
  // createRemoteEntity, createSensors, createTunerPresets, createDiracSelectEntity, createBluetoothTxSelectEntity,
  // createNumberEntities, createMusicOptimizerSwitchEntity, createCinemaFilterSwitchEntity, createDynamicEqSwitchEntity,
  // createLoudnessManagementSwitchEntity, createDolbyVolumeSelectEntity,
  // createDynamicVolumeSelectEntity, createLateNightSelectEntity: see ENTITY_OPTIONS
  netMenuDelay?: number; // delay in ms for NET menu to load (default 2500)
  tuneinPresetPosition?: number; // position of "My Presets" in TuneIn menu (1-10, default 1)
  tuneinMenuStyle?: TuneInMenuStyle; // choose TuneIn navigation and My Presets sorting mode
  inputSourceLayout?: InputSourceLayout;
  networkInputMarker?: NetworkInputMarker;
  networkNavigationMode?: NetworkNavigationMode;
  // undefined = all options, non-empty = exact options, null = don't create entity. Empty input is normalized to "all".
  listeningModes?: Record<string, ListeningModeEntry>;
  idInputSources?: InputSourceSettings;
  inputCommands?: InputCommands;
}

export interface IntegrationConfig {
  avrs?: AvrConfig[];
  logLevel?: LogLevel;
  queueThreshold?: number;
  albumArtURL?: string;
  volumeScale?: VolumeScale; // "auto" (resolve from the AVR), 80 or 100
  useAvrReportedInputs?: boolean;
  volumeDisplay?: VolumeDisplay;
  adjustVolumeDispl?: boolean; // true = use 0.5 dB steps (×2 / ÷2), false = direct EISCP value
  entityNameStyle?: EntityNameStyle;
  createSensors?: boolean; // true = create sensor entities
  createTunerPresets?: TunerPresetMode | boolean;
  createRemoteEntity?: boolean; // true = create a remote entity
  // Legacy fields for backward compatibility
  model?: string;
  ip?: string;
  port?: number;
  selectedAvr?: string;
}

// AVR config with all optional fields resolved to defaults. Returned by normalizeAvrConfig.
export interface NormalizedAvrConfig extends EntityOptionValues {
  model: string;
  ip: string;
  port: number;
  zone: AvrZone;
  queueThreshold: number;
  albumArtURL: string;
  volumeScale: VolumeScale;
  volumeScaleDiscovered: boolean;
  useAvrReportedInputs: boolean;
  volumeDisplay: VolumeDisplay;
  adjustVolumeDispl: boolean;
  entityNameStyle: EntityNameStyle;
  netMenuDelay: number;
  tuneinPresetPosition: number;
  tuneinMenuStyle: TuneInMenuStyle;
  inputSourceLayout: InputSourceLayout;
  networkInputMarker: NetworkInputMarker;
  networkNavigationMode: NetworkNavigationMode;
  listeningModes: Record<string, ListeningModeEntry>;
  idInputSources: InputSourceSettings;
  inputCommands: InputCommands;
}

// ---------------------------------------------------------------------------------------------------------------
// Per-field parsers: the single definition of how each AVR setting is read from untyped input (config file,
// backup payload, setup form). They never throw; anything unusable becomes the field's default.
// Used by normalizeAvrConfig (runtime and config load), validateAvrPayload (configValidation.ts) and ManualConfigParser.
// ---------------------------------------------------------------------------------------------------------------

// Integer from a number or numeric string. Values that are not a number, or fall outside [min, max], give `fallback`.
export function parseIntegerSetting(raw: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  const parsed = typeof raw === "number" ? raw : parseInt(String(raw ?? "").trim(), 10);
  return Number.isNaN(parsed) || parsed < min || parsed > max ? fallback : parsed;
}

export function parsePort(raw: unknown): number {
  return parseIntegerSetting(raw, AVR_DEFAULTS.port, 1, 65535);
}

export function parseQueueThreshold(raw: unknown): number {
  return parseIntegerSetting(raw, AVR_DEFAULTS.queueThreshold, 0);
}

export function parseNetMenuDelay(raw: unknown): number {
  return parseIntegerSetting(raw, AVR_DEFAULTS.netMenuDelay, 0);
}

export const TUNEIN_PRESET_POSITION_MIN = 1;
export const TUNEIN_PRESET_POSITION_MAX = 10;

export function parseTuneInPresetPosition(raw: unknown): number {
  return parseIntegerSetting(raw, AVR_DEFAULTS.tuneinPresetPosition, TUNEIN_PRESET_POSITION_MIN, TUNEIN_PRESET_POSITION_MAX);
}

export function parseAlbumArtUrl(raw: unknown): string {
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : AVR_DEFAULTS.albumArtURL;
}

export function parseVolumeDisplay(raw: unknown): VolumeDisplay {
  return String(raw ?? AVR_DEFAULTS.volumeDisplay).toLowerCase() === "relative" ? "relative" : "absolute";
}

export function parseEntityNameStyle(raw: unknown): EntityNameStyle {
  return String(raw ?? AVR_DEFAULTS.entityNameStyle).toLowerCase() === "short" ? "short" : "long";
}

// The legacy persisted value "separate" means "network-last".
export function parseInputSourceLayout(raw: unknown): InputSourceLayout {
  const value = String(raw ?? AVR_DEFAULTS.inputSourceLayout).toLowerCase();
  if (value === "network-first") return "network-first";
  if (value === "network-last" || value === "separate") return "network-last";
  return "combined";
}

export function parseNetworkInputMarker(raw: unknown): NetworkInputMarker {
  return NETWORK_INPUT_MARKERS.includes(raw as NetworkInputMarker) ? (raw as NetworkInputMarker) : AVR_DEFAULTS.networkInputMarker;
}

export function parseNetworkNavigationMode(raw: unknown): NetworkNavigationMode {
  return String(raw ?? AVR_DEFAULTS.networkNavigationMode).toLowerCase() === "legacy" ? "legacy" : "modern";
}

// Coerce and apply defaults to a raw AvrConfig. Adding a field: add its parser above, then add it here and to
// AvrConfig/NormalizedAvrConfig. applyAvrDefaults and validateAvrPayload (configValidation.ts) build on this function.
export function normalizeAvrConfig(raw: AvrConfig): NormalizedAvrConfig {
  return {
    model: raw.model,
    ip: raw.ip,
    port: parsePort(raw.port),
    zone: raw.zone,
    queueThreshold: parseQueueThreshold(raw.queueThreshold),
    albumArtURL: parseAlbumArtUrl(raw.albumArtURL),
    volumeScale: parseVolumeScale(raw.volumeScale),
    volumeScaleDiscovered: Boolean(raw.volumeScaleDiscovered),
    useAvrReportedInputs: parseBoolean(raw.useAvrReportedInputs, AVR_DEFAULTS.useAvrReportedInputs),
    volumeDisplay: parseVolumeDisplay(raw.volumeDisplay),
    adjustVolumeDispl: parseBoolean(raw.adjustVolumeDispl, AVR_DEFAULTS.adjustVolumeDispl),
    entityNameStyle: parseEntityNameStyle(raw.entityNameStyle),
    ...parseEntityOptions(raw),
    netMenuDelay: parseNetMenuDelay(raw.netMenuDelay),
    tuneinPresetPosition: parseTuneInPresetPosition(raw.tuneinPresetPosition),
    tuneinMenuStyle: parseTuneInMenuStyle(raw.tuneinMenuStyle ?? AVR_DEFAULTS.tuneinMenuStyle),
    inputSourceLayout: parseInputSourceLayout(raw.inputSourceLayout),
    networkInputMarker: parseNetworkInputMarker(raw.networkInputMarker),
    networkNavigationMode: parseNetworkNavigationMode(raw.networkNavigationMode),
    listeningModes:
      raw.listeningModes && typeof raw.listeningModes === "object" && !Array.isArray(raw.listeningModes) ? { ...(raw.listeningModes as Record<string, { name: string; setting: string }>) } : {},
    idInputSources: normalizeInputSourceSettings(raw.idInputSources),
    inputCommands: normalizeInputCommands(raw.inputCommands)
  };
}
