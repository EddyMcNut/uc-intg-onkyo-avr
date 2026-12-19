// Simple commands for the names the AVR itself uses: its inputs ("AppleTV" -> INPUT_APPLETV) and the listening modes
// it reported ("Dolby Atmos" -> LISTENING_MODE_DOLBY_ATMOS). They come on top of the fixed ones (simpleCommands.ts),
// which never change meaning, as button mappings and activities use both.
import type { ConfigSource, ConfigStore } from "./configManager.js";
import { buildEntityId, buildPhysicalAvrId, physicalAvrIdFromEntityId, type InputCommands } from "./configConstants.js";
import type { AvrInput } from "./inputSourceStore.js";
import { eiscpMappings } from "./eiscp-mappings.js";
import { resolveIscpCommand, type IscpCommandContext } from "./iscpCommandResolver.js";
import { getAllLearnedListeningModes, getLearnedListeningModes } from "./learnedListeningModeStore.js";
import { SIMPLE_COMMANDS_MAP } from "./simpleCommands.js";
import { getZonePrefix } from "./zoneMappings.js";

const INPUT_PREFIX = "INPUT";
const LISTENING_MODE_PREFIX = "LISTENING_MODE";
// What the AVR reports while it has no listening mode to show.
const NO_LISTENING_MODE = new Set(["n/a", "unknown"]);

// Simple command for a name: letters and digits, everything else a single underscore. Undefined when nothing is left
// (a name in another script).
function commandIdOf(prefix: string, name: string): string | undefined {
  const id = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\+/g, " PLUS ")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  return id ? `${prefix}_${id}` : undefined;
}

function isFixedCommand(commandId: string): boolean {
  return Object.hasOwn(SIMPLE_COMMANDS_MAP, commandId);
}

// The input id a fixed command such as INPUT_GAME selects.
function inputIdOfFixedCommand(commandId: string): string | undefined {
  const alias = SIMPLE_COMMANDS_MAP[commandId].split(" ")[1];
  return (eiscpMappings.value_mappings.SLI as Record<string, { value: string }>)[alias]?.value.toUpperCase();
}

function avrConfigOf(config: ConfigSource, physicalAvrId: string) {
  return config.get().avrs?.find((avr) => buildPhysicalAvrId(avr.model, avr.ip) === physicalAvrId);
}

// The commands for the inputs the AVR reports now. A name that already is a fixed command for another input, or that
// two inputs share, gets the input id added (INPUT_GAME_05).
function inputCommandsOf(inputs: AvrInput[]): InputCommands {
  const commands: InputCommands = {};
  for (const input of inputs) {
    const inputId = input.id.toUpperCase();
    let commandId = commandIdOf(INPUT_PREFIX, input.name);
    if (!commandId) continue;
    if (isFixedCommand(commandId)) {
      if (input.network || inputIdOfFixedCommand(commandId) === inputId) continue;
      commandId = `${commandId}_${inputId}`;
    } else if (commands[commandId]) {
      commandId = `${commandId}_${inputId}`;
    }
    commands[commandId] = { id: inputId, name: input.name, ...(input.network ? { network: true } : {}) };
  }
  return commands;
}

// Store the commands for the inputs the AVR reports. The command of an earlier name stays, so renaming an input on the
// AVR does not break a button; only when another input gets that name, the command follows the name. Returns true when
// something changed.
export function rememberInputCommands(config: Pick<ConfigStore, "get" | "save">, physicalAvrId: string, inputs: AvrInput[]): boolean {
  const known = avrConfigOf(config, physicalAvrId)?.inputCommands ?? {};
  const inputCommands = { ...known, ...inputCommandsOf(inputs) };
  if (JSON.stringify(inputCommands) === JSON.stringify(known)) return false;
  config.save({ avrs: (config.get().avrs ?? []).map((avr) => (buildPhysicalAvrId(avr.model, avr.ip) === physicalAvrId ? { ...avr, inputCommands } : avr)) });
  return true;
}

// The learned simple commands of the AVR a zone entity belongs to.
export function learnedSimpleCommandsOf(config: ConfigSource, zoneEntityId: string): string[] {
  const physicalAvrId = physicalAvrIdFromEntityId(zoneEntityId);
  if (!physicalAvrId) return [];
  const modes = getAllLearnedListeningModes(config, physicalAvrId)
    .filter((mode) => !NO_LISTENING_MODE.has(mode.name.toLowerCase()))
    .map((mode) => commandIdOf(LISTENING_MODE_PREFIX, mode.name))
    .filter((id): id is string => id !== undefined && !isFixedCommand(id));
  return [...new Set([...Object.keys(avrConfigOf(config, physicalAvrId)?.inputCommands ?? {}), ...modes])];
}

// The ISCP message a learned simple command sends now; undefined when it is not one.
export function resolveLearnedSimpleCommand(commandId: string, zone: string, context: IscpCommandContext): string | undefined {
  const model = context.config.model ?? "";
  const host = context.config.host ?? "";
  const physicalAvrId = buildPhysicalAvrId(model, host);

  const inputCommands = avrConfigOf(context.configSource, physicalAvrId)?.inputCommands ?? {};
  if (Object.hasOwn(inputCommands, commandId)) {
    const input = inputCommands[commandId];
    // A network service is opened by name; an input by its id, as its name can also be a fixed name of another input.
    return input.network ? resolveIscpCommand("input-selector", input.name, zone, context) : `${getZonePrefix("SLI", zone)}${input.id}`;
  }

  // One name can have another code per source and audio format: the code for the current ones goes first.
  const entityId = buildEntityId(model, host, zone);
  const current = getLearnedListeningModes(context.configSource, entityId, context.stateReader.getSource(entityId), context.stateReader.getAudioFormat?.(entityId));
  const mode = [...current, ...getAllLearnedListeningModes(context.configSource, physicalAvrId)].find((item) => commandIdOf(LISTENING_MODE_PREFIX, item.name) === commandId);
  return mode ? `${getZonePrefix("LMD", zone)}${mode.code}` : undefined;
}
