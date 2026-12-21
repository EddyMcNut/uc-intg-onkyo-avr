// The mappings by name are built from the command table (eiscp-commands.ts).
import { describe, expect, it } from "vitest";
import { eiscpCommands } from "../src/eiscp-commands.js";
import { eiscpMappings } from "../src/eiscp-mappings.js";
import { getInputSourceAliases } from "../src/inputSourcePreferences.js";
import { SIMPLE_COMMANDS_MAP } from "../src/simpleCommands.js";

const tables = Object.entries(eiscpCommands.commands as Record<string, { name: string; values: Record<string, { name?: string | string[] }> }>);
const { command_mappings: commands, value_mappings: values } = eiscpMappings;

describe("eiscpMappings", () => {
  it("has every command and value name of the table", () => {
    for (const [prefix, table] of tables) {
      expect(commands[table.name]).toBeDefined();
      for (const name of Object.values(table.values).flatMap((entry) => entry.name ?? [])) expect(values[prefix][name], `${prefix} ${name}`).toBeDefined();
    }
  });

  // A name shared by two codes can send the wrong one, so each case has to be a deliberate one.
  it("has no unexpected name for two codes of a command", () => {
    const shared = tables.flatMap(([prefix, table]) => {
      const names = Object.values(table.values).flatMap((entry) => [...new Set([entry.name ?? []].flat())]);
      return [...new Set(names.filter((name, index) => names.indexOf(name) !== index))].map((name) => `${prefix} ${name}`);
    });
    expect(shared).toEqual(["DIM dim"]);
  });

  it("steps to the next dimmer level with 'dim'", () => {
    expect(values.DIM.dim.value).toBe("DIM");
  });

  it("sends the AVR's own command when a docking station command has the same name", () => {
    expect(commands.tuning).toBe("TUN");
    expect(commands["preset-memory"]).toBe("PRM");
    expect(commands["hd-radio-title-info"]).toBe("HTI");
  });

  it("sends the code that fits the name", () => {
    expect(values.RES["1080p"].value).toBe("05");
    expect(values.VWM.zoom.value).toBe("03");
    expect(values.VWM["wide-zoom"].value).toBe("04");
    expect(values.LMD["thx-u2"].value).toBe("50");
    expect(values.LMD["thx-games"].value).toBe("52");
  });

  it("knows listening modes by name that are not simple commands", () => {
    expect(values.LMD["game-sports"].value).toBe("0E");
    expect(SIMPLE_COMMANDS_MAP.LISTENING_MODE_GAME_SPORTS).toBeUndefined();
  });

  it("keeps the first name of inputs with two names", () => {
    expect(getInputSourceAliases("10")).toEqual(["dvd", "bd"]);
    expect(getInputSourceAliases("20")).toEqual(["tape1", "tape"]);
  });
});
