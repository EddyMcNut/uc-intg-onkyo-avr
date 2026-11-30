// ConfigStore against a real config directory: how config.json is written and what happens to a damaged file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ConfigStore } from "../src/configManager.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "onkyo-config-"));
  file = path.join(dir, "config.json");
});

afterEach(() => {
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

const avr = { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" as const };

it("writes config.json in one step and leaves no temporary file behind", () => {
  const store = new ConfigStore(file);
  store.load();

  expect(store.save({ logLevel: "debug" })).toBe(true);
  store.addAvr(avr);

  expect(fs.readdirSync(dir)).toEqual(["config.json"]);
  expect(JSON.parse(fs.readFileSync(file, "utf-8"))).toMatchObject({ logLevel: "debug", avrs: [{ ip: "192.168.2.103", zone: "main" }] });
});

it("moves a config.json that cannot be parsed aside, so the next save does not overwrite what is left of it", () => {
  // A file cut off halfway, e.g. the Remote lost power while an older version wrote it in place.
  const damaged = '{\n  "avrs": [\n    {\n      "model": "TX-RZ50",\n      "ip": "192.168';
  fs.writeFileSync(file, damaged);
  const store = new ConfigStore(file);

  expect(store.load()).toEqual({});
  store.save({ logLevel: "warn" });

  const aside = fs.readdirSync(dir).filter((name) => name.startsWith("config.json.corrupt-"));
  expect(aside).toHaveLength(1);
  expect(fs.readFileSync(path.join(dir, aside[0]), "utf-8")).toBe(damaged);
  expect(JSON.parse(fs.readFileSync(file, "utf-8"))).toEqual({ logLevel: "warn" });
});

it("reports a write that failed, also through patchAvr", () => {
  const store = new ConfigStore(file);
  store.load();
  store.addAvr(avr);
  fs.chmodSync(dir, 0o500); // read-only directory: neither the temporary file nor the rename can be written

  expect(store.save({ logLevel: "debug" })).toBe(false);
  expect(store.patchAvr(avr.ip, avr.zone, { volumeScale: 80 })).toBe(false);
  // The previous file is untouched.
  expect(JSON.parse(fs.readFileSync(file, "utf-8")).avrs[0].volumeScale).not.toBe(80);
});
