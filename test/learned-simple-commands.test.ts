// Simple commands for the names learned from the AVR: its inputs and its listening modes.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { AvrContextRegistry } from "../src/avrContext.js";
import { normalizeAvrConfig, type AvrConfig, type IntegrationConfig } from "../src/configConstants.js";
import { EiscpDriver } from "../src/eiscp.js";
import { EntityPublisher } from "../src/entityPublisher.js";
import { learnedSimpleCommandsOf, rememberInputCommands } from "../src/learnedSimpleCommands.js";

const AVR = "M 1.2.3.4";
const ZONE = `${AVR} main`;

function memoryConfig(avr: Partial<AvrConfig> = {}) {
  let config: IntegrationConfig = { avrs: ["main", "zone2"].map((zone) => ({ model: "M", ip: "1.2.3.4", port: 60128, zone, ...avr }) as AvrConfig) };
  return {
    get: () => config,
    save: vi.fn((changes: Partial<IntegrationConfig>) => {
      config = { ...config, ...changes };
      return true;
    })
  };
}

function eiscpFor(config: ReturnType<typeof memoryConfig>, source = "tv", audioFormat = "PCM") {
  const stateReader = { getSource: () => source, getSubSource: () => "unknown", getAudioFormat: () => audioFormat };
  const eiscp = new EiscpDriver({ model: "M", host: "1.2.3.4", port: 60128 } as never, new AvrContextRegistry(), config as never, stateReader as never);
  const sent: string[] = [];
  vi.spyOn(eiscp, "raw").mockImplementation(async (command) => void sent.push(command));
  return { eiscp, sent };
}

describe("commands for the inputs of the AVR", () => {
  let config: ReturnType<typeof memoryConfig>;
  beforeEach(() => (config = memoryConfig()));

  it("makes readable commands and stores them for all zones", () => {
    expect(rememberInputCommands(config, AVR, [{ id: "11", name: "Strm Box" }])).toBe(true);
    expect(learnedSimpleCommandsOf(config, ZONE)).toEqual(["INPUT_STRM_BOX"]);
    expect(learnedSimpleCommandsOf(config, `${AVR} zone2`)).toEqual(["INPUT_STRM_BOX"]);
  });

  it("saves nothing when the AVR reports the same inputs again", () => {
    rememberInputCommands(config, AVR, [{ id: "11", name: "Strm Box" }]);
    expect(rememberInputCommands(config, AVR, [{ id: "11", name: "Strm Box" }])).toBe(false);
    expect(config.save).toHaveBeenCalledTimes(1);
  });

  it("sends the input id, in the zone's own command", async () => {
    rememberInputCommands(config, AVR, [{ id: "2e", name: "Café / Ünit+" }]);
    const { eiscp, sent } = eiscpFor(config);
    expect(await eiscp.learnedSimpleCommand("INPUT_CAFE_UNIT_PLUS", "main")).toBe(true);
    expect(await eiscp.learnedSimpleCommand("INPUT_CAFE_UNIT_PLUS", "zone2")).toBe(true);
    expect(sent).toEqual(["SLI2E", "SLZ2E"]);
  });

  it("keeps the command of the earlier name after a rename", async () => {
    rememberInputCommands(config, AVR, [{ id: "11", name: "Strm Box" }]);
    rememberInputCommands(config, AVR, [{ id: "11", name: "Shield" }]);
    const { eiscp, sent } = eiscpFor(config);
    await eiscp.learnedSimpleCommand("INPUT_STRM_BOX", "main");
    await eiscp.learnedSimpleCommand("INPUT_SHIELD", "main");
    expect(sent).toEqual(["SLI11", "SLI11"]);
  });

  it("follows the name when another input gets it", async () => {
    rememberInputCommands(config, AVR, [{ id: "11", name: "Strm Box" }]);
    rememberInputCommands(config, AVR, [
      { id: "11", name: "Shield" },
      { id: "10", name: "Strm Box" }
    ]);
    const { eiscp, sent } = eiscpFor(config);
    await eiscp.learnedSimpleCommand("INPUT_STRM_BOX", "main");
    expect(sent).toEqual(["SLI10"]);
  });

  it("leaves the fixed commands alone", () => {
    rememberInputCommands(config, AVR, [
      { id: "02", name: "GAME" }, // the input INPUT_GAME already selects
      { id: "11", name: "Phono" } // INPUT_PHONO selects another input
    ]);
    expect(learnedSimpleCommandsOf(config, ZONE)).toEqual(["INPUT_PHONO_11"]);
  });

  it("gives two inputs whose names only differ in punctuation their own command", () => {
    rememberInputCommands(config, AVR, [
      { id: "10", name: "My Box" },
      { id: "11", name: "My-Box" }
    ]);
    expect(learnedSimpleCommandsOf(config, ZONE)).toEqual(["INPUT_MY_BOX", "INPUT_MY_BOX_11"]);
  });

  it("skips a name without any usable character", () => {
    expect(rememberInputCommands(config, AVR, [{ id: "11", name: "テレビ" }])).toBe(false);
  });

  it("drops malformed stored commands", () => {
    const raw = { INPUT_OK: { id: "11", name: "Ok" }, INPUT_BAD: { id: "11\r\n!1PWR00", name: "Bad" }, constructor: { id: "11", name: "x" }, INPUT_EMPTY: null };
    expect(normalizeAvrConfig({ ...config.get().avrs![0], inputCommands: raw as never }).inputCommands).toEqual({ INPUT_OK: { id: "11", name: "Ok" } });
  });
});

describe("commands for learned listening modes", () => {
  const listeningModes = {
    "80": {
      name: "Dolby Atmos",
      setting: "discovered",
      contexts: [
        { source: "tv", audioFormat: "Dolby Atmos", name: "Atmos Special" },
        { source: "tv", audioFormat: "PCM", name: "Dolby Audio - Surr" }
      ]
    },
    "82": { name: "DTS Special", setting: "discovered", contexts: [{ source: "bd", audioFormat: "DTS", name: "Dolby Audio - Surr" }] },
    "00": { name: "Stereo", setting: "discovered" },
    FF: { name: "N/A", setting: "discovered" }
  };

  it("offers each learned name once, without the fixed commands", () => {
    const commands = learnedSimpleCommandsOf(memoryConfig({ listeningModes }), ZONE);
    expect(commands).toContain("LISTENING_MODE_ATMOS_SPECIAL");
    expect(commands.filter((id) => id === "LISTENING_MODE_DOLBY_AUDIO_SURR")).toHaveLength(1);
    expect(commands).not.toContain("LISTENING_MODE_STEREO");
    expect(commands).not.toContain("LISTENING_MODE_N_A");
  });

  it("sends the code the name has for the current source and audio format", async () => {
    const config = memoryConfig({ listeningModes });
    const tv = eiscpFor(config, "tv", "PCM");
    const bd = eiscpFor(config, "bd", "DTS");
    await tv.eiscp.learnedSimpleCommand("LISTENING_MODE_DOLBY_AUDIO_SURR", "main");
    await bd.eiscp.learnedSimpleCommand("LISTENING_MODE_DOLBY_AUDIO_SURR", "main");
    expect([...tv.sent, ...bd.sent]).toEqual(["LMD80", "LMD82"]);
  });

  it("still sends a mode learned for another audio format", async () => {
    const { eiscp, sent } = eiscpFor(memoryConfig({ listeningModes }), "tv", "PCM");
    await eiscp.learnedSimpleCommand("LISTENING_MODE_ATMOS_SPECIAL", "main");
    expect(sent).toEqual(["LMD80"]);
  });

  it("sends nothing for a command it does not know", async () => {
    const { eiscp, sent } = eiscpFor(memoryConfig({ listeningModes }));
    expect(await eiscp.learnedSimpleCommand("LISTENING_MODE_NOPE", "main")).toBe(false);
    expect(await eiscp.learnedSimpleCommand("constructor", "main")).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("offering new commands to the Remote", () => {
  it("adds them to the media player and the remote entity, and only tells the Remote when something is new", () => {
    const entities = new Map([ZONE, `${ZONE}_remote`].map((id) => [id, { id, options: { simple_commands: ["INPUT_FM"] } }]));
    const updateAvailableEntity = vi.fn();
    const driver = { getAvailableEntities: () => ({ getEntity: (id: string) => entities.get(id) ?? null }), updateAvailableEntity };
    const publisher = new EntityPublisher({ driver: driver as unknown as uc.IntegrationAPI, entityRegistrar: { getLearnedSimpleCommands: () => ["INPUT_FM", "INPUT_STRM_BOX"] } } as never);
    const avr = { model: "M", ip: "1.2.3.4", zone: "main" } as AvrConfig;

    publisher.publishLearnedCommands(avr);
    publisher.publishLearnedCommands(avr);

    expect(updateAvailableEntity).toHaveBeenCalledTimes(2);
    for (const entity of entities.values()) expect(entity.options.simple_commands).toEqual(["INPUT_FM", "INPUT_STRM_BOX"]);
  });
});
