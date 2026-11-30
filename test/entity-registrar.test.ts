import * as uc from "@unfoldedcircle/integration-api";
import { testMediaBrowser, testMediaBrowserServices } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { testConfigStore } from "./helpers/configStore.js";

function mkTmpDir(prefix = "onkyo-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

it("EntityRegistrar builds entities correctly", async () => {
  const tmp = mkTmpDir();
  try {
    const cfgModule = await import("../src/configManager.js");
    const configStore = new (cfgModule as any).ConfigStore((cfgModule as any).configPathFor(tmp));

    // Import compiled module from dist
    const module = await import("../src/entityRegistrar.js");
    const EntityRegistrar = module.default as any;
    const { avrStateManager } = await import("./helpers/avrState.js");
    const registrar = new EntityRegistrar(avrStateManager, testAvrContexts, testMediaBrowser(avrStateManager), configStore);

    const avrEntry = "Model_192.168.1.2_main";

    const mp = registrar.createMediaPlayerEntity(avrEntry, 80, async () => {});
    expect(mp).toBeTruthy();
    expect((mp as any).options?.volume_steps).toBe(80);
    expect((mp as any).options?.stable_id_support).toBe(1); // browse always returns title-path ids
    expect(Array.isArray((mp as any).options?.simple_commands)).toBe(true);
    expect((mp as any).options?.simple_commands.length > 0).toBe(true);
    expect((mp as any).name?.en).toBe("Model_192.168.1.2_main");

    const sensors = registrar.createSensorEntities(avrEntry);
    expect(sensors).toBeTruthy();
    expect(Array.isArray(sensors)).toBe(true);
    expect(sensors.length > 0).toBe(true);
    expect((sensors[0] as any).id.startsWith(avrEntry)).toBe(true);

    const select = registrar.createListeningModeSelectEntity(avrEntry, async () => {});
    expect(select).toBeTruthy();
    const attrs = (select as any).attributes || {};
    expect(Array.isArray(attrs.options)).toBe(true);
    expect(attrs.options.length > 0).toBe(true);
    expect((select as any).id.endsWith("_listening_mode")).toBe(true);
    expect((select as any).name?.en).toBe("Model_192.168.1.2_main Listening Mode");

    // Current configuration stores one preference per AVR listening-mode code.
    const userList = ["full-mono", "neural-thx", "stereo", "straight-decode"];
    configStore.save({
      avrs: [
        {
          model: "Model",
          ip: "192.168.1.2",
          port: 60128,
          zone: "main",
          listeningModes: {
            "00": { name: "stereo", setting: "stereo" },
            "40": { name: "straight-decode", setting: "straight-decode" },
            "88": { name: "neural-thx", setting: "neural-thx" },
            "13": { name: "full-mono", setting: "full-mono" }
          },
          entityNameStyle: "long"
        }
      ]
    });
    const avrStateModule2 = await import("../src/avrState.js");
    const registrar2Module = await import("../src/entityRegistrar.js");
    const Registrar2 = registrar2Module.default as any;
    // A second, independent state manager.
    const avrStateManager2 = new (avrStateModule2 as any).AvrStateManager();
    const registrar2 = new Registrar2(avrStateManager2, testAvrContexts, testMediaBrowser(avrStateManager2), configStore);
    const select2 = registrar2.createListeningModeSelectEntity("Model 192.168.1.2 main", async () => {});
    const attrs2 = (select2 as any).attributes || {};
    expect(attrs2.options).toEqual(userList);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

it("EntityRegistrar sensor names omit host from display name", async () => {
  const tmp = mkTmpDir();
  try {
    const cfgModule = await import("../src/configManager.js");
    const configStore = new (cfgModule as any).ConfigStore((cfgModule as any).configPathFor(tmp));
    configStore.save({ avrs: [{ model: "TX-RZ50", ip: "192.168.1.2", port: 60128, zone: "main", entityNameStyle: "short" }] });
    const module = await import("../src/entityRegistrar.js");
    const avrStateModule = await import("../src/avrState.js");
    const EntityRegistrar = module.default as any;
    const { avrStateManager } = await import("./helpers/avrState.js");
    const registrar = new EntityRegistrar(avrStateManager, testAvrContexts, testMediaBrowser(avrStateManager), configStore);

    const avrEntry = "TX-RZ50 192.168.1.2 main";
    const sensors = registrar.createSensorEntities(avrEntry);

    expect(Array.isArray(sensors)).toBe(true);
    expect(sensors.length > 0).toBe(true);
    expect((sensors[0] as any).id).toBe(`${avrEntry}_volume_sensor`);
    expect((sensors[0] as any).name?.en).toBe("TX-RZ50 Main Volume");

    const mp = registrar.createMediaPlayerEntity(avrEntry, 100, async () => {});
    expect((mp as any).name?.en).toBe("TX-RZ50 Main");

    const listeningMode = registrar.createListeningModeSelectEntity(avrEntry, async () => {});
    expect((listeningMode as any).name?.en).toBe("TX-RZ50 Main Listening Mode");

    const inputSelector = registrar.createInputSelectorSelectEntity(avrEntry, async () => {});
    expect((inputSelector as any).name?.en).toBe("TX-RZ50 Main Input Selector");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

it("EntityRegistrar long entity names include host when configured", async () => {
  const tmp = mkTmpDir();
  try {
    const cfgModule = await import("../src/configManager.js");
    const configStore = new (cfgModule as any).ConfigStore((cfgModule as any).configPathFor(tmp));
    configStore.save({ avrs: [{ model: "TX-RZ50", ip: "192.168.1.2", port: 60128, zone: "main", entityNameStyle: "long" }] });

    const module = await import("../src/entityRegistrar.js");
    const EntityRegistrar = module.default as any;
    const avrStateModule = await import("../src/avrState.js");
    const { avrStateManager } = await import("./helpers/avrState.js");
    const registrar = new EntityRegistrar(avrStateManager, testAvrContexts, testMediaBrowser(avrStateManager), configStore);
    const avrEntry = "TX-RZ50 192.168.1.2 main";

    const mp = registrar.createMediaPlayerEntity(avrEntry, 100, async () => {});
    expect((mp as any).name?.en).toBe(avrEntry);

    const sensor = registrar.createSensorEntities(avrEntry)[0];
    expect((sensor as any).name?.en).toBe(`${avrEntry} Volume`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

it("EntityRegistrar builds remote entity with features, buttons, pages and simple commands", async () => {
  const tmp = mkTmpDir();
  try {
    const cfgModule = await import("../src/configManager.js");
    const configStore = new (cfgModule as any).ConfigStore((cfgModule as any).configPathFor(tmp));
    configStore.save({ avrs: [{ model: "TX-RZ50", ip: "192.168.1.2", port: 60128, zone: "main", entityNameStyle: "short" }] });

    const module = await import("../src/entityRegistrar.js");
    const EntityRegistrar = module.default as any;
    const avrStateModule = await import("../src/avrState.js");
    const { avrStateManager } = await import("./helpers/avrState.js");
    const registrar = new EntityRegistrar(avrStateManager, testAvrContexts, testMediaBrowser(avrStateManager), configStore);
    const avrEntry = "TX-RZ50 192.168.1.2 main";

    const remote = registrar.createRemoteEntity(avrEntry, async () => 0);
    expect(remote).toBeTruthy();
    expect(remote.id.endsWith("_remote")).toBe(true);
    expect((remote as any).name?.en).toBe("TX-RZ50 Main Remote");

    expect(Array.isArray((remote as any).features)).toBe(true);
    expect((remote as any).features).toContain("on_off");
    expect((remote as any).features).toContain("toggle");

    const options = (remote as any).options || {};
    expect(Array.isArray(options.simple_commands)).toBe(true);
    expect(options.simple_commands.length > 0).toBe(true);
    expect(Array.isArray(options.button_mapping)).toBe(true);
    expect(Array.isArray(options.user_interface?.pages)).toBe(true);
    expect(options.user_interface.pages.length).toBeGreaterThan(0);
    expect((remote as any).attributes?.state).toBe("UNKNOWN");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

it("Remote entity UI is a static set of command pages", async () => {
  const tmp = mkTmpDir();
  try {
    const cfgModule = await import("../src/configManager.js");
    const configStore = new (cfgModule as any).ConfigStore((cfgModule as any).configPathFor(tmp));
    const inputOptions = ["bd", "tv", "net"];
    const lmdOptions = ["stereo", "direct"];
    configStore.save({
      avrs: [{ model: "TX-RZ50", ip: "192.168.1.2", port: 60128, zone: "main", inputSelectorOptions: inputOptions, listeningModeOptions: lmdOptions, entityNameStyle: "short" }]
    });

    const module = await import("../src/entityRegistrar.js");
    const avrStateModule = await import("../src/avrState.js");
    const EntityRegistrar = module.default as any;
    const { avrStateManager } = await import("./helpers/avrState.js");
    const registrar = new EntityRegistrar(avrStateManager, testAvrContexts, testMediaBrowser(avrStateManager), configStore);
    const avrEntry = "TX-RZ50 192.168.1.2 main";

    const remote = registrar.createRemoteEntity(avrEntry, async () => 0);
    const pages = (remote as any).options?.user_interface?.pages;
    expect(Array.isArray(pages)).toBe(true);

    const avrPage = pages[0];
    expect(avrPage.grid).toEqual({ width: 7, height: 8 });
    expect(avrPage.items.filter((item: any) => item.type === "text").map((i: any) => i.text)).not.toContain("BD");

    // Configured options no longer generate dedicated UI pages
    const inputPage = pages.find((p: any) => p.name === "Source");
    expect(inputPage).toBeUndefined();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

it("Remote entity UI stays static regardless of configured options", async () => {
  const tmp = mkTmpDir();
  try {
    const cfgModule = await import("../src/configManager.js");
    const configStore = new (cfgModule as any).ConfigStore((cfgModule as any).configPathFor(tmp));
    const inputOptions = ["bd", "tv", "net", "game", "pc", "cbl", "aux"];
    const lmdOptions = ["stereo", "direct", "movie", "music", "game", "thx", "straight-decode", "pure-audio", "neural-thx"];
    configStore.save({
      avrs: [{ model: "TX-RZ50", ip: "192.168.1.2", port: 60128, zone: "main", inputSelectorOptions: inputOptions, listeningModeOptions: lmdOptions, entityNameStyle: "short" }]
    });

    const module = await import("../src/entityRegistrar.js");
    const avrStateModule = await import("../src/avrState.js");
    const EntityRegistrar = module.default as any;
    const { avrStateManager } = await import("./helpers/avrState.js");
    const registrar = new EntityRegistrar(avrStateManager, testAvrContexts, testMediaBrowser(avrStateManager), configStore);
    const avrEntry = "TX-RZ50 192.168.1.2 main";

    const remote = registrar.createRemoteEntity(avrEntry, async () => 0);
    const pages = (remote as any).options?.user_interface?.pages;

    const lmPage = pages.find((p: any) => p.name === "Listening Mode");
    expect(lmPage).toBeUndefined();
    const sourcePage = pages.find((p: any) => p.name === "Source");
    expect(sourcePage).toBeUndefined();
    expect(pages.length).toBe(4);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

it("EntityRegistrar creates treble, bass, vocal, center and subwoofer sensors", async () => {
  const tmp = mkTmpDir();
  try {
    const cfgModule = await import("../src/configManager.js");
    const configStore = new (cfgModule as any).ConfigStore((cfgModule as any).configPathFor(tmp));
    configStore.save({ avrs: [{ model: "TX-RZ50", ip: "192.168.1.2", port: 60128, zone: "main", entityNameStyle: "short" }] });
    const module = await import("../src/entityRegistrar.js");
    const avrStateModule = await import("../src/avrState.js");
    const EntityRegistrar = module.default as any;
    const { avrStateManager } = await import("./helpers/avrState.js");
    const registrar = new EntityRegistrar(avrStateManager, testAvrContexts, testMediaBrowser(avrStateManager), configStore);

    const avrEntry = "TX-RZ50 192.168.1.2 main";
    const sensors = registrar.createSensorEntities(avrEntry) as any[];

    const expectedSensors = [
      { suffix: "_treble_sensor", label: "Treble" },
      { suffix: "_bass_sensor", label: "Bass" },
      { suffix: "_vocal_sensor", label: "Vocal" },
      { suffix: "_temp_center_sensor", label: "Center" },
      { suffix: "_temp_subwoofer_sensor", label: "Subwoofer" }
    ];
    for (const { suffix, label } of expectedSensors) {
      const sensor = sensors.find((s) => s.id === `${avrEntry}${suffix}`);
      expect(sensor).toBeTruthy();
      expect(sensor.name?.en).toBe(`TX-RZ50 Main ${label}`);
    }
    expect(sensors.length).toBe(14);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

it("media player browse answers ServerError instead of rejecting when browsing fails", async () => {
  const module = await import("../src/entityRegistrar.js");
  const EntityRegistrar = module.default as any;
  const { avrStateManager } = await import("./helpers/avrState.js");
  const mediaBrowser = testMediaBrowser(avrStateManager);
  mediaBrowser.browseMedia = async () => {
    throw new Error("Send command while not connected");
  };
  const registrar = new EntityRegistrar(avrStateManager, testAvrContexts, mediaBrowser, testConfigStore);

  const mp = registrar.createMediaPlayerEntity("TX-RZ50 192.168.2.103 main", 80, async () => uc.StatusCodes.Ok);

  await expect(mp.browse({ media_id: "", paging: new uc.Paging(1, 10) })).resolves.toBe(uc.StatusCodes.ServerError);
});
