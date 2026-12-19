import { describe, it, expect } from "vitest";
import { eiscpCommands } from "../src/eiscp-commands.js";
import { resolveIscpCommand } from "../src/iscpCommandResolver.js";
import { encodeSignedLevel } from "../src/numberEntities.js";
import { avrStateManager } from "./helpers/avrState.js";
import { testConfigStore } from "./helpers/configStore.js";
import { testAvrContexts } from "./helpers/contexts.js";

describe("simpleCommands", () => {
  it("exports ALL_SIMPLE_COMMANDS as an array", async () => {
    const mod = await import("../src/simpleCommands.js");
    expect(Array.isArray(mod.ALL_SIMPLE_COMMANDS)).toBe(true);
    expect(mod.ALL_SIMPLE_COMMANDS.length).toBeGreaterThan(0);
    expect(mod.SIMPLE_COMMANDS_MAP).toBeDefined();
    expect(typeof mod.ALL_INPUT_SELECTOR_NAMES).toBe("object");
  });

  it("replaces spaces with underscores in generated command IDs", async () => {
    const { SIMPLE_COMMANDS_MAP, ALL_SIMPLE_COMMANDS } = await import("../src/simpleCommands.js");

    const spacedId = "LISTENING_MODE_DOLBY_PLIIX_GAME";
    expect(spacedId in SIMPLE_COMMANDS_MAP).toBe(true);
    expect(SIMPLE_COMMANDS_MAP[spacedId]).toBe("listening-mode Dolby-PLIIx-Game");

    for (const cmd of ALL_SIMPLE_COMMANDS) {
      expect(cmd).not.toMatch(/[\s-]/);
    }
  });

  it("does not expose context-dependent AVR listening-mode names as simple commands", async () => {
    const { SIMPLE_COMMANDS_MAP } = await import("../src/simpleCommands.js");

    expect(SIMPLE_COMMANDS_MAP.LISTENING_MODE_CUSTOM_STEREO).toBeUndefined();
    expect(SIMPLE_COMMANDS_MAP.LISTENING_MODE_DIRECT_LEARNED).toBeUndefined();
  });

  it.each([
    { prefix: "CENTER_TEMP_LEVEL", code: "CTL", min: -12, max: 12 },
    { prefix: "SUBWOOFER_TEMP_LEVEL", code: "SWL", min: -15, max: 12 }
  ])("$prefix sets $min to $max dB, sent in 0.5 dB steps", async ({ prefix, code, min, max }) => {
    const { SIMPLE_COMMANDS_MAP, ALL_SIMPLE_COMMANDS } = await import("../src/simpleCommands.js");
    const levels = ALL_SIMPLE_COMMANDS.filter((id) => id.startsWith(prefix) && id.endsWith("DB"));
    expect(levels).toHaveLength(max - min + 1);
    const sent = (name: string) => {
      const [command, value] = SIMPLE_COMMANDS_MAP[`${prefix}_${name}`].split(" ");
      return resolveIscpCommand(command, value, "main", { config: {}, stateReader: avrStateManager, avrContexts: testAvrContexts, configSource: testConfigStore });
    };
    for (let level = min; level <= max; level++) {
      const name = level === 0 ? "0DB" : `${level < 0 ? "MINUS" : "PLUS"}_${Math.abs(level)}DB`;
      expect(sent(name)).toBe(`${code}${encodeSignedLevel(level, 0.5, 2)}`);
    }
    expect(sent("MINUS_12DB")).toBe(`${code}-18`);
    expect(sent("0DB")).toBe(`${code}000`);
    expect(sent("PLUS_3DB")).toBe(`${code}+06`);
    expect(sent("UP")).toBe(`${code}UP`);
  });

  // Commands are generated from one table and sent with another. A value missing from the second is sent as plain text
  // ("HDOboth-main"), which the AVR ignores.
  it("sends every command as a code from the table it was generated from", async () => {
    const { SIMPLE_COMMANDS_MAP } = await import("../src/simpleCommands.js");
    const tables = Object.entries(eiscpCommands.commands as Record<string, { name: string; values: Record<string, { name?: string | string[] }> }>);
    const context = { config: {}, stateReader: avrStateManager, avrContexts: testAvrContexts, configSource: testConfigStore };
    const wrong: string[] = [];
    for (const [id, commandString] of Object.entries(SIMPLE_COMMANDS_MAP)) {
      const separator = commandString.indexOf(" ");
      const command = commandString.slice(0, separator);
      const value = commandString.slice(separator + 1);
      // EiscpDriver splits these into one command per zone.
      if (command.startsWith("multi-zone-")) continue;
      const [prefix, table] = tables.find(([, candidate]) => candidate.name === command)!;
      const codes = Object.entries(table.values)
        .filter(([, entry]) => [entry.name ?? []].flat().includes(value))
        .map(([code]) => prefix + code);
      // A number from a range ("preset 12") is sent in hexadecimal.
      if (codes.length === 0 && /^\d+$/.test(value)) codes.push(prefix + Number(value).toString(16).toUpperCase().padStart(2, "0"));
      const sent = resolveIscpCommand(command, value, "main", context);
      // These inputs open directly as a network service.
      if (["INPUT_TIDAL", "INPUT_DEEZER", "INPUT_MUSIC_SERVER"].includes(id) && /^NSV[0-9A-F]{2}0$/.test(sent)) continue;
      if (!codes.includes(sent)) wrong.push(`${id}: ${sent}, expected ${codes.join(" or ")}`);
    }
    expect(wrong).toEqual([]);
  });
});
