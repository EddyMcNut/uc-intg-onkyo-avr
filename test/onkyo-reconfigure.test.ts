import { testMediaBrowser } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { completeDriverShell } from "./helpers/driverShell.js";
import { describe, it, expect } from "vitest";
import type { IntegrationAPI } from "@unfoldedcircle/integration-api";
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

    // Create a driver-like object without invoking constructor
    interface DriverLike {
      configStore?: unknown;
      driver?: Partial<IntegrationAPI>;
      config?: any;
      entityRegistrar?: any;
      avrStateApi?: any;
      registerAvailableEntities?: () => Promise<void>;
      handleDriverSetup?: Function; // present on real driver instances
    }
    const drv = Object.create(OnkyoDriver.prototype) as DriverLike;

    // record attribute updates with correct typing
    const updates: Array<{ id: string; attrs: { [key: string]: string | number | boolean } }> = [];
    drv.driver = {
      addAvailableEntity: () => {},
      getConfigDirPath: () => tmp,
      setDeviceState: async () => {},
      getConfiguredEntities: () => ({}),
      updateEntityAttributes: (id: string, attrs: { [key: string]: string | number | boolean }) => {
        updates.push({ id, attrs });
        return true;
      }
    } as unknown as Partial<IntegrationAPI>;

    drv.config = configStore.load();

    drv.configStore = configStore;
    drv.entityRegistrar = new (await import("../src/entityRegistrar.js")).default(drv.avrStateApi, testAvrContexts, testMediaBrowser(drv.avrStateApi), configStore);
    drv.registerAvailableEntities = (OnkyoDriver.prototype as any).registerAvailableEntities.bind(drv);
    completeDriverShell(drv, OnkyoDriver);

    // First registration should push the initial options
    await drv.registerAvailableEntities?.();
    const first = updates.find((u) => u.id.endsWith("_listening_mode"));
    expect(first).toBeTruthy();
    expect(first!.attrs.options).toContain("stereo");

    // Now simulate reconfigure: update config to new list B and re-register
    configStore.save({
      avrs: [{ model: "M", ip: "1.2.3.4", port: 60128, zone: "main", listeningModes: { "00": { name: "stereo", setting: "stereo" }, "40": { name: "straight-decode", setting: "straight-decode" } } }]
    });
    drv.config = configStore.load();
    drv.configStore = configStore;

    await drv.registerAvailableEntities?.();
    const last = updates.reverse().find((u) => u.id.endsWith("_listening_mode"));
    expect(last).toBeTruthy();
    expect(last!.attrs.options).toContain("stereo");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
