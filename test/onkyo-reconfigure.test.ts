import { fakeIntegrationApi } from "./helpers/fakeIntegrationApi.js";
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { ConfigStore, configPathFor } from "../src/configManager.js";

function mkTmpDir(prefix = "onkyo-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Ensure registerAvailableEntities re-applies listening-mode options after config change
it("registerAvailableEntities refreshes listening_mode options on reconfigure", async () => {
  const tmp = mkTmpDir();
  try {
    const configStore = new ConfigStore(configPathFor(tmp));

    // Initial config with user list A
    configStore.save({ avrs: [{ model: "M", ip: "1.2.3.4", port: 60128, zone: "main", listeningModes: { "00": { name: "stereo", setting: "stereo" } } }] });

    const driverModule = await import("../src/driver.js");
    const OnkyoDriver = driverModule.default as any;

    // record attribute updates with correct typing
    const updates: Array<{ id: string; attrs: { [key: string]: string | number | boolean } }> = [];
    // The real driver on a stand-in Integration API (no server); it registers the configured entities on start.
    const drv = new OnkyoDriver(
      fakeIntegrationApi(tmp, {
        updateEntityAttributes: (id: string, attrs: { [key: string]: string | number | boolean }) => {
          updates.push({ id, attrs });
          return true;
        }
      })
    );

    // The registration at start should push the initial options
    const first = updates.find((u) => u.id.endsWith("_listening_mode"));
    expect(first).toBeTruthy();
    expect(first!.attrs.options).toContain("stereo");

    // Now simulate reconfigure: update config to new list B and re-register
    configStore.save({
      avrs: [{ model: "M", ip: "1.2.3.4", port: 60128, zone: "main", listeningModes: { "00": { name: "stereo", setting: "stereo" }, "40": { name: "straight-decode", setting: "straight-decode" } } }]
    });
    drv.config = configStore.load();

    await drv.registerAvailableEntities();
    const last = updates.reverse().find((u) => u.id.endsWith("_listening_mode"));
    expect(last).toBeTruthy();
    expect(last!.attrs.options).toContain("stereo");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Switching an entity option off in a reconfigure must take its entities away right away, not only after a restart.
it("a reconfigure that switches an entity option off removes those entities, and switching it on brings them back", async () => {
  const tmp = mkTmpDir();
  try {
    const configStore = new ConfigStore(configPathFor(tmp));
    const avr = { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" as const };
    configStore.save({ avrs: [{ ...avr, createNumberEntities: true, createSensors: true }] });
    const OnkyoDriver = (await import("../src/driver.js")).default as any;
    const api = fakeIntegrationApi(tmp);
    const drv = new OnkyoDriver(api);
    const available = (id: string) => api.getAvailableEntities().contains(`TX-RZ50 192.168.2.103 main${id}`);
    expect(available("_bass_number")).toBe(true);
    expect(available("_bass_sensor")).toBe(true);

    configStore.save({ avrs: [{ ...avr, createNumberEntities: false, createSensors: true }] });
    drv.config = configStore.load();
    drv.registerAvailableEntities();
    expect(["_bass_number", "_treble_number", "_vocal_number", "_temp_center_number", "_temp_subwoofer_number"].some(available)).toBe(false);
    expect(available("")).toBe(true);
    expect(available("_bass_sensor")).toBe(true);
    expect(available("_input_selector")).toBe(true);

    configStore.save({ avrs: [{ ...avr, createNumberEntities: true, createSensors: true }] });
    drv.config = configStore.load();
    drv.registerAvailableEntities();
    expect(available("_bass_number")).toBe(true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Entities the Remote already uses are also in the configured pool, which answers its state requests: switched off,
// they kept showing ON with their values and working until a restart.
it("a reconfigure that switches an entity option off marks the entities the Remote uses unavailable and drops them", async () => {
  const tmp = mkTmpDir();
  try {
    const configStore = new ConfigStore(configPathFor(tmp));
    const avr = { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" as const };
    configStore.save({ avrs: [{ ...avr, createNumberEntities: true }] });
    const zone = "TX-RZ50 192.168.2.103 main";
    const configured = new Set([`${zone}_bass_number`, `${zone}_vocal_number`, `${zone}_bass_sensor`]);
    const updates: Array<[string, Record<string, unknown>]> = [];
    const api = fakeIntegrationApi(tmp, {
      getConfiguredEntities: () => ({ getEntity: () => undefined, contains: (id: string) => configured.has(id), removeEntity: (id: string) => configured.delete(id) }),
      updateEntityAttributes: (id: string, attrs: Record<string, unknown>) => (updates.push([id, attrs]), configured.has(id))
    });
    const OnkyoDriver = (await import("../src/driver.js")).default as any;
    const drv = new OnkyoDriver(api);

    configStore.save({ avrs: [{ ...avr, createNumberEntities: false }] });
    drv.config = configStore.load();
    updates.length = 0;
    drv.registerAvailableEntities();

    expect(updates.filter(([, attrs]) => attrs.state === "UNAVAILABLE")).toEqual([
      [`${zone}_bass_number`, { state: "UNAVAILABLE" }],
      [`${zone}_vocal_number`, { state: "UNAVAILABLE" }]
    ]);
    expect([...configured]).toEqual([`${zone}_bass_sensor`]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
