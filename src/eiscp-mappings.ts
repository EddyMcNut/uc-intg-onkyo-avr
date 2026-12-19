// The command table by name, to send named commands ("audio-muting on" -> AMT01). Built from eiscp-commands.ts, which is
// the only place to add or correct a code; what that table cannot express is listed here.
import { eiscpCommands } from "./eiscp-commands.js";

type ValueMap = Record<string, { value: string }>;
type CommandTable = Record<string, { name: string; values: Record<string, { name?: string | string[]; description: string }> }>;

// Other names for a command. The "-main" names stem from commands that a docking station has under the same name.
const COMMAND_ALIASES: Record<string, string> = {
  "master-volume": "MVL",
  "tuning-main": "TUN",
  "preset-memory-main": "PRM",
  "hd-radio-artist-name-info-main": "HAT",
  "hd-radio-channel-name-info-main": "HCN",
  "hd-radio-title-info-main": "HTI",
  "hd-radio-detail-info-main": "HDS",
  "hd-radio-channel-program-main": "HPR",
  "hd-radio-blend-mode-main": "HBL",
  "hd-radio-tuner-status-main": "HTS",
  "ipod-mode-change-usb": "NMD"
};

// Names that come before those of the table.
const LEADING_NAMES: Record<string, ValueMap> = {
  // The first name of an input is the one for the source sensor and the setup defaults; the table has another one first,
  // which the input select shows.
  SLI: { dvd: { value: "10" }, tape1: { value: "20" } },
  // Listening modes that can be sent by name, but are not offered as a simple command or a select option.
  LMD: {
    plii: { value: "8B" },
    "pliiz-height-thx-u2": { value: "99" },
    "game-sports": { value: "0E" },
    "plii-movie-audyssey-dsx": { value: "A0" },
    "plii-music-audyssey-dsx": { value: "A1" },
    "plii-game-audyssey-dsx": { value: "A2" },
    "neo-6-cinema-audyssey-dsx": { value: "A3" },
    "neo-6-music-audyssey-dsx": { value: "A4" },
    "neural-surround-audyssey-dsx": { value: "A5" },
    "neural-digital-music-audyssey-dsx": { value: "A6" },
    "dolby-ex-audyssey-dsx": { value: "A7" }
  }
};

// Commands whose value can be a number, sent and reported in hexadecimal ("preset 12" -> PRS0C). They get the key
// "intgrRange" with the numbers they take.
const NUMBER_RANGES: Record<string, string> = {
  MVL: "0,100",
  SLP: "1,90",
  PRS: "1,40",
  PRM: "1,40",
  UPM: "1,40",
  TIP: "1,999",
  XCH: "0,597",
  SCH: "0,597"
};

function buildMappings(commands: CommandTable): { command_mappings: Record<string, string>; value_mappings: Record<string, ValueMap> } {
  const commandMappings: Record<string, string> = { ...COMMAND_ALIASES };
  const valueMappings: Record<string, ValueMap> = {};
  for (const [prefix, { name, values }] of Object.entries(commands)) {
    // The AVR's own commands come before those of the docking station with the same name.
    commandMappings[name] ??= prefix;
    const byName: ValueMap = { ...LEADING_NAMES[prefix] };
    if (prefix in NUMBER_RANGES) byName.intgrRange = { value: NUMBER_RANGES[prefix] };
    for (const [code, entry] of Object.entries(values)) {
      // Two codes with the same name: the last one is sent ("dimmer-level dim" steps to the next level).
      for (const valueName of [entry.name ?? []].flat()) byName[valueName] = { value: code };
    }
    valueMappings[prefix] = byName;
  }
  return { command_mappings: commandMappings, value_mappings: valueMappings };
}

export const eiscpMappings = buildMappings(eiscpCommands.commands);
