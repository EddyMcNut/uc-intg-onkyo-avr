import { extractNetworkServiceCode, isTuneInPresetCommand } from "../src/eiscpCommandWorkflow.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { describe, it, expect, vi } from "vitest";
import { testConfigStore } from "./helpers/configStore.js";

it("constructor sets default config values", async () => {
  const mod = await import("../src/eiscp.js");
  const { EiscpDriver } = mod as any;

  const driver = new EiscpDriver({ model: "TX-RZ50", host: "1.2.3.4" }, testAvrContexts, testConfigStore);
  const config = driver.eiscpConfig;

  expect(config.model).toBe("TX-RZ50");
  expect(config.host).toBe("1.2.3.4");
  expect(config.port).toBe(60128);
  expect(config.sendDelay).toBe(100);
  expect(config.receiveDelay).toBe(100);
  expect(config.netMenuDelay).toBe(2500);
  expect(config.replyTimeoutMs).toBe(5000);
});

it("connected getter returns false initially", async () => {
  const mod = await import("../src/eiscp.js");
  const { EiscpDriver } = mod as any;

  const driver = new EiscpDriver({ model: "TX-RZ50", host: "1.2.3.4" }, testAvrContexts, testConfigStore);
  expect(driver.connected).toBe(false);
});

it("updateConfig merges patches correctly", async () => {
  const mod = await import("../src/eiscp.js");
  const { EiscpDriver } = mod as any;

  const driver = new EiscpDriver({ model: "TX-RZ50", host: "1.2.3.4", port: 60128 }, testAvrContexts, testConfigStore);
  driver.updateConfig({ port: 60129, netMenuDelay: 1000 });

  expect(driver.eiscpConfig.port).toBe(60129);
  expect(driver.eiscpConfig.netMenuDelay).toBe(1000);
  expect(driver.eiscpConfig.model).toBe("TX-RZ50"); // unchanged
});

it("getCommands returns command mapping keys", async () => {
  const mod = await import("../src/eiscp.js");
  const { EiscpDriver } = mod as any;

  const driver = new EiscpDriver({ model: "TX-RZ50", host: "1.2.3.4" }, testAvrContexts, testConfigStore);
  const commands = driver.getCommands();

  expect(Array.isArray(commands)).toBe(true);
  expect(commands.length).toBeGreaterThan(0);
  expect(commands).toContain("system-power");
  expect(commands).toContain("volume");
  expect(commands).toContain("input-selector");
  expect(commands).toContain("listening-mode");
  expect(commands).toContain("audio-muting");
});

it("getCommandValues returns value keys for a known command", async () => {
  const mod = await import("../src/eiscp.js");
  const { EiscpDriver } = mod as any;

  const driver = new EiscpDriver({ model: "TX-RZ50", host: "1.2.3.4" }, testAvrContexts, testConfigStore);
  const values = driver.getCommandValues("system-power");

  expect(Array.isArray(values)).toBe(true);
  expect(values.length).toBeGreaterThan(0);
  expect(values).toContain("on");
  expect(values).toContain("standby");
});

it("getCommandValues returns empty array for unknown command", async () => {
  const mod = await import("../src/eiscp.js");
  const { EiscpDriver } = mod as any;

  const driver = new EiscpDriver({ model: "TX-RZ50", host: "1.2.3.4" }, testAvrContexts, testConfigStore);
  const values = driver.getCommandValues("nonexistent-command");

  expect(values).toEqual([]);
});

it("isTuneInPresetCommand returns true for TIP with valid hex suffix", () => {
  expect(isTuneInPresetCommand("TIP01")).toBe(true);
  expect(isTuneInPresetCommand("TIPFF")).toBe(true);
  expect(isTuneInPresetCommand("TIP1A2B")).toBe(true);
});

it("isTuneInPresetCommand returns false for non-TIP commands", () => {
  expect(isTuneInPresetCommand("SLI01")).toBe(false);
  expect(isTuneInPresetCommand("PWR01")).toBe(false);
  expect(isTuneInPresetCommand("TIP")).toBe(false);
  expect(isTuneInPresetCommand("TIPXYZ")).toBe(false);
});

it("extractNetworkServiceCode extracts NSS code from command string", () => {
  expect(extractNetworkServiceCode("NSS01")).toBe("NSS01");
  expect(extractNetworkServiceCode("SLINSS02")).toBe("NSS02");
  expect(extractNetworkServiceCode("NSS99")).toBe("NSS99");
});

it("extractNetworkServiceCode returns undefined when no NSS code present", () => {
  expect(extractNetworkServiceCode("PWR00")).toBeUndefined();
  expect(extractNetworkServiceCode("")).toBeUndefined();
  expect(extractNetworkServiceCode("SLI")).toBeUndefined();
});

it("waitForConnect resolves immediately when connected", async () => {
  const mod = await import("../src/eiscp.js");
  const { EiscpDriver } = mod as any;

  const driver = new EiscpDriver({ host: "1.2.3.4" }, testAvrContexts, testConfigStore);
  // Bypass normal connection by setting internal state
  driver.isConnected = true;

  await expect(driver.waitForConnect(100)).resolves.toBeUndefined();
});

it("waitForConnect rejects on timeout when not connected", async () => {
  const mod = await import("../src/eiscp.js");
  const { EiscpDriver } = mod as any;

  const driver = new EiscpDriver({ host: "1.2.3.4" }, testAvrContexts, testConfigStore);

  await expect(driver.waitForConnect(50)).rejects.toThrow("Timeout waiting for AVR connection");
});
