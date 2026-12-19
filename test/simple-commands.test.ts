import { describe, it, expect } from "vitest";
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
});
