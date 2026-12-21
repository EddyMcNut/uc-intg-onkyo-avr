import { describe, expect, it, vi } from "vitest";
import { AVR_DEFAULTS, ENTITY_OPTIONS, ENTITY_OPTION_KEYS, normalizeAvrConfig, pickEntityOptions, type AvrConfig } from "../src/configConstants.js";
import { validateAvrPayload, validateConfigPayload } from "../src/configValidation.js";
import { ManualConfigParser, entityOptionsOf } from "../src/manualConfigParser.js";
import { SetupFormBuilder } from "../src/setupFormBuilder.js";
import { ConfigPersistenceManager } from "../src/configPersistenceManager.js";

// Every entity option ("Create … entity?") is described once in ENTITY_OPTIONS; these tests check that each one,
// whatever it is, reaches every place a setup option has to reach.

const AVR = { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" as const };
// A value per option that differs from its default, in the form a setup form sends it.
const nonDefault = (key: (typeof ENTITY_OPTION_KEYS)[number]) => {
  const defaultValue = ENTITY_OPTIONS[key].default;
  if (typeof defaultValue === "boolean") return String(!defaultValue);
  return defaultValue === "auto" ? "no" : "none";
};
const nonDefaultParsed = (key: (typeof ENTITY_OPTION_KEYS)[number]) => ENTITY_OPTIONS[key].parse(nonDefault(key));

function fakeStore() {
  const added: Record<string, unknown>[] = [];
  return { added, store: { get: () => ({ avrs: [] }), save: vi.fn(), addAvr: (avr: Record<string, unknown>) => added.push(avr) } };
}

describe.each(ENTITY_OPTION_KEYS)("entity option %s", (key) => {
  it("has its default in AVR_DEFAULTS and in a normalized config without it", () => {
    expect(AVR_DEFAULTS[key]).toBe(ENTITY_OPTIONS[key].default);
    expect(normalizeAvrConfig({ ...AVR })[key]).toBe(ENTITY_OPTIONS[key].default);
  });

  it("is on the last setup page, showing the current value", () => {
    const parsed = new ManualConfigParser().parse({ model: AVR.model, ipAddress: AVR.ip, [key]: nonDefault(key) });
    const field = (new SetupFormBuilder().buildManualConfigPage3(parsed) as any).settings.find((s: { id: string }) => s.id === key);
    expect(field.field.dropdown.value).toBe(String(nonDefaultParsed(key)));
    expect(field.field.dropdown.items.map((i: { id: string }) => i.id)).toContain(String(nonDefaultParsed(key)));
  });

  it("is parsed from the form and saved by both save paths", async () => {
    const parsed = new ManualConfigParser().parse({ model: AVR.model, ipAddress: AVR.ip, [key]: nonDefault(key) });
    expect(entityOptionsOf(parsed)[key]).toBe(nonDefaultParsed(key));

    const manual = fakeStore();
    await new ConfigPersistenceManager(
      vi.fn(async () => {}),
      manual.store as never
    ).saveManualConfiguration(parsed);
    expect(manual.added[0][key]).toBe(nonDefaultParsed(key));

    const discovered = fakeStore();
    await new ConfigPersistenceManager(
      vi.fn(async () => {}),
      discovered.store as never
    ).saveDiscoveredAvr({ model: AVR.model, host: AVR.ip, port: AVR.port }, parsed);
    expect(discovered.added[0][key]).toBe(nonDefaultParsed(key));
  });

  it("is taken from the stored config to prefill the setup form", () => {
    const stored: AvrConfig = { ...AVR, [key]: nonDefaultParsed(key) };
    expect(pickEntityOptions(stored)[key]).toBe(nonDefaultParsed(key));
  });

  it("survives a backup restore and reports a value it cannot read", () => {
    const restored = validateConfigPayload({ config: { avrs: [{ ...AVR, [key]: nonDefault(key) }] } });
    expect(restored.errors).toEqual([]);
    expect(restored.normalized?.avrs?.[0][key]).toBe(nonDefaultParsed(key));
    expect(validateAvrPayload({ ...AVR, [key]: 42 }).errors).toEqual([ENTITY_OPTIONS[key].error]);
  });
});

describe("auto-detect entity options", () => {
  const autoDetectKeys = ENTITY_OPTION_KEYS.filter((key) => ENTITY_OPTIONS[key].default === "auto");

  it("are the seven sound setting options", () => {
    expect(autoDetectKeys).toHaveLength(7);
  });

  it.each(["auto", "yes", "no", "discovered-yes", "discovered-no"])("keep '%s' through a restart (normalized load) and a backup restore", (value) => {
    const avr = { ...AVR, ...Object.fromEntries(autoDetectKeys.map((key) => [key, value])) } as AvrConfig;

    const loaded = normalizeAvrConfig(avr);
    const restored = validateConfigPayload({ config: { avrs: [avr] } });

    expect(restored.errors).toEqual([]);
    for (const key of autoDetectKeys) {
      expect(loaded[key]).toBe(value);
      expect(restored.normalized?.avrs?.[0][key]).toBe(value);
    }
  });
});
