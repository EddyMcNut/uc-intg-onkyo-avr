import { testMediaBrowser } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { testConfigStore } from "./helpers/configStore.js";
import { describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { NUMBER_SETTINGS, NumberEntityHandler, createNumberEntities, encodeSignedLevel, normalizeValue } from "../src/numberEntities.js";
import { NUMBER_SUFFIXES, baseEntityIdOf } from "../src/sensorSuffixes.js";
import { EntityRegistrationCoordinator } from "../src/entityRegistrationCoordinator.js";
import { setZoneEntitiesAvailability } from "../src/entityAvailability.js";

const ZONE = "TX-RZ50 192.168.2.103 main";
const setting = (suffix: string) => NUMBER_SETTINGS.find((s) => s.suffix === suffix)!;

describe("eISCP encoding of the number values", () => {
  it("tone: sign and one hex digit per dB, zero as 00", () => {
    expect(setting("_bass_number").encode(10)).toBe("TFRB+A");
    expect(setting("_bass_number").encode(0)).toBe("TFRB00");
    expect(setting("_treble_number").encode(-3)).toBe("TFRT-3");
    expect(encodeSignedLevel(-10, 1, 1)).toBe("-A");
  });

  it("center and subwoofer: sign and two hex digits per 0.5 dB, zero as 000 (as the TX-RZ50 reports them)", () => {
    expect(setting("_temp_center_number").encode(6.5)).toBe("CTL+0D");
    expect(setting("_temp_center_number").encode(-12)).toBe("CTL-18");
    expect(setting("_temp_subwoofer_number").encode(0)).toBe("SWL000");
    expect(setting("_temp_subwoofer_number").encode(-15)).toBe("SWL-1E");
    expect(setting("_temp_subwoofer_number").encode(12)).toBe("SWL+18");
  });

  it("vocal: two decimal digits", () => {
    expect(setting("_vocal_number").encode(3)).toBe("VOC03");
  });
});

describe("ranges and steps", () => {
  it("follow the eISCP documentation: tone and vocal in steps of 1, center and subwoofer in steps of 0.5", () => {
    expect(NUMBER_SETTINGS.map((s) => [s.suffix, s.min, s.max, s.step])).toEqual([
      ["_bass_number", -10, 10, 1],
      ["_treble_number", -10, 10, 1],
      ["_vocal_number", 0, 5, 1],
      ["_temp_center_number", -12, 12, 0.5],
      ["_temp_subwoofer_number", -15, 12, 0.5]
    ]);
  });

  it("a value is clamped to the range and snapped to the step", () => {
    expect(normalizeValue(setting("_bass_number"), 11)).toBe(10);
    expect(normalizeValue(setting("_temp_center_number"), 6.3)).toBe(6.5);
    expect(normalizeValue(setting("_temp_subwoofer_number"), -20)).toBe(-15);
  });

  it("the suffixes are the zone suffixes, so a subscribed number entity finds its zone", () => {
    expect(NUMBER_SETTINGS.map((s) => s.suffix)).toEqual([...NUMBER_SUFFIXES]);
    for (const suffix of NUMBER_SUFFIXES) expect(baseEntityIdOf(`${ZONE}${suffix}`)).toBe(ZONE);
  });
});

describe("number entity definitions", () => {
  it("one entity per setting, with its range, unit class and a name next to the sensor's", () => {
    const entities = createNumberEntities(ZONE, "TX-RZ50", vi.fn());
    expect(entities.map((e) => e.id)).toEqual(NUMBER_SUFFIXES.map((s) => `${ZONE}${s}`));
    const center = entities[3] as any;
    expect(center.entity_type).toBe(uc.EntityType.Number);
    expect(center.options).toMatchObject({ min: -12, max: 12, step: 0.5 });
    expect(center.device_class).toBe(uc.NumberDeviceClasses.AudioLevel);
    expect(center.name).toEqual({ en: "TX-RZ50 Center level control" });
  });
});

describe("NumberEntityHandler", () => {
  function handlerWith(eiscp: Record<string, unknown>) {
    const connectionManager = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: { connected: true, ...eiscp } }) };
    const instances = new Map([[ZONE, { config: { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" } }]]);
    return new NumberEntityHandler(connectionManager as never, instances as never);
  }
  const entity = (suffix: string, value?: number) => ({ id: `${ZONE}${suffix}`, attributes: value === undefined ? {} : { value } }) as never;

  it("set_value sends the absolute value; only the latest of a slider drag is kept, per setting", async () => {
    const rawLatest = vi.fn().mockResolvedValue(undefined);
    const handler = handlerWith({ rawLatest });

    await expect(handler.handle(entity("_temp_subwoofer_number"), uc.NumberCommands.SetValue, { value: -2.5 })).resolves.toBe(uc.StatusCodes.Ok);
    await handler.handle(entity("_bass_number"), uc.NumberCommands.SetValue, { value: 4 });
    await handler.handle(entity("_treble_number"), uc.NumberCommands.SetValue, { value: -4 });

    expect(rawLatest.mock.calls).toEqual([
      ["SWL-05", "SWL"],
      ["TFRB+4", "TFRB"],
      ["TFRT-4", "TFRT"]
    ]);
  });

  it("increment and decrement step from the current value, also by a given step", async () => {
    const rawLatest = vi.fn().mockResolvedValue(undefined);
    const handler = handlerWith({ rawLatest });

    await handler.handle(entity("_temp_center_number", 6.5), uc.NumberCommands.Increment);
    await handler.handle(entity("_vocal_number", 0), uc.NumberCommands.Decrement);
    await handler.handle(entity("_bass_number", 2), uc.NumberCommands.Increment, { step: 3 });

    expect(rawLatest.mock.calls.map((c) => c[0])).toEqual(["CTL+0E", "VOC00", "TFRB+5"]);
  });

  it("increment without a known value sends the AVR's own up command", async () => {
    const rawLatest = vi.fn().mockResolvedValue(undefined);
    await handlerWith({ rawLatest }).handle(entity("_bass_number"), uc.NumberCommands.Increment);
    expect(rawLatest).toHaveBeenCalledWith("TFRBUP", "TFRB");
  });

  it("rejects a value that is not a number and an unknown command, and reports a failed send", async () => {
    const handler = handlerWith({ rawLatest: vi.fn().mockRejectedValue(new Error("Send command while not connected")) });
    await expect(handler.handle(entity("_bass_number"), uc.NumberCommands.SetValue, { value: "loud" })).resolves.toBe(uc.StatusCodes.BadRequest);
    await expect(handler.handle(entity("_bass_number"), "toggle")).resolves.toBe(uc.StatusCodes.BadRequest);
    await expect(handler.handle(entity("_bass_number"), uc.NumberCommands.SetValue, { value: 1 })).resolves.toBe(uc.StatusCodes.ServerError);
  });
});

describe("AVR reports and availability", () => {
  async function receiver() {
    const { CommandReceiver } = (await import("../src/commandReceiver.js")) as any;
    const driver = { updateEntityAttributes: vi.fn(), getConfigDirPath: vi.fn() };
    const state = { isEntityOn: vi.fn().mockReturnValue(true), getSource: vi.fn().mockReturnValue("unknown"), getAudioFormat: vi.fn().mockReturnValue("unknown") };
    const config = { avrs: [{ model: "TX-RZ50", ip: "192.168.2.103", zone: "main" }], model: "TX-RZ50", ip: "192.168.2.103" };
    const r = new CommandReceiver(driver, config, { on: vi.fn(), command: vi.fn(), raw: vi.fn() }, state, testAvrContexts, testMediaBrowser(state as never), testConfigStore);
    return { handlers: (r as any).eventHandlers, driver };
  }
  const update = (command: string, argument: unknown) => ({ command, argument, zone: "main", iscpCommand: "", host: "192.168.2.103", port: 60128, model: "TX-RZ50" });

  it("a report updates the sensor as before and the number entity with the same value", async () => {
    const { handlers, driver } = await receiver();
    await handlers["tone-front"](update("tone-front", { bass: "2", treble: "-4" }), ZONE, "main");
    await handlers["center-temporary-level"](update("center-temporary-level", 6.5), ZONE, "main");
    await handlers.vocal(update("vocal", 3), ZONE, "main");

    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_bass_sensor`, expect.objectContaining({ [uc.SensorAttributes.Value]: "2" }));
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_bass_number`, { state: uc.NumberStates.On, value: 2 });
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_treble_number`, { state: uc.NumberStates.On, value: -4 });
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_temp_center_sensor`, expect.objectContaining({ [uc.SensorAttributes.Value]: "6.5 dB" }));
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_temp_center_number`, { state: uc.NumberStates.On, value: 6.5 });
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_vocal_number`, { state: uc.NumberStates.On, value: 3 });
  });

  it("number entities go unavailable and back with the AVR connection", () => {
    const driver = { updateEntityAttributes: vi.fn() };
    const state = { applyMediaPlayerState: vi.fn(), applyRemoteState: vi.fn() };
    setZoneEntitiesAvailability(driver as never, [ZONE], false, state as never);
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_bass_number`, { state: uc.NumberStates.Unavailable });
    setZoneEntitiesAvailability(driver as never, [ZONE], true, state as never);
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_temp_subwoofer_number`, { state: uc.NumberStates.On });
  });
});

describe("registration (opt-in, next to everything that is there already)", () => {
  function register(overrides: Record<string, unknown>) {
    const registered: string[] = [];
    const id = (suffix: string) => (zone: string) => ({ id: `${zone}${suffix}` });
    const registrar = {
      createMediaPlayerEntity: vi.fn(id("")),
      createSensorEntities: vi.fn((zone: string) => [{ id: `${zone}_bass_sensor` }, { id: `${zone}_temp_center_sensor` }]),
      createRemoteEntity: vi.fn(id("_remote")),
      createListeningModeSelectEntity: vi.fn(id("_listening_mode")),
      createInputSelectorSelectEntity: vi.fn(id("_input_selector")),
      createTunerPresetsSelectEntity: vi.fn(id("_tuner_presets")),
      createDiracSelectEntity: vi.fn(id("_dirac")),
      createBluetoothTxSelectEntity: vi.fn(id("_bluetooth_tx")),
      createNumberEntities: vi.fn((zone: string) => NUMBER_SUFFIXES.map((s) => ({ id: `${zone}${s}` }))),
      getInputSelectorOptions: vi.fn(() => []),
      getListeningModeOptions: vi.fn(() => []),
      getTunerPresetOptions: vi.fn(() => [])
    };
    const handler = { handle: vi.fn() } as never;
    const coordinator = new EntityRegistrationCoordinator({
      entityRegistrar: registrar as never,
      listeningModeHandler: handler,
      inputSelectorHandler: handler,
      tunerPresetsHandler: handler,
      diracHandler: handler,
      bluetoothTxHandler: handler,
      numberHandler: handler,
      soundSwitchHandler: handler,
      soundSelectHandlers: new Map(),
      remoteEntityCommandHandler: handler,
      sharedCommandHandler: vi.fn(),
      registerEntity: (entity: uc.Entity) => registered.push(entity.id),
      logDisabled: vi.fn(),
      updateEntityAttributes: vi.fn()
    });
    const config = {
      model: "TX-RZ50",
      ip: "192.168.2.103",
      port: 60128,
      zone: "main",
      volumeScale: 100,
      createSensors: true,
      createRemoteEntity: true,
      createTunerPresets: "alphabetical",
      createDiracSelectEntity: true,
      createMusicOptimizerSwitchEntity: false,
      createCinemaFilterSwitchEntity: false,
      createDynamicEqSwitchEntity: false,
      createLoudnessManagementSwitchEntity: false,
      createDolbyVolumeSelectEntity: false,
      createDynamicVolumeSelectEntity: false,
      createLateNightSelectEntity: false,
      ...overrides
    };
    coordinator.register(
      [config as never],
      (c) => `TX-RZ50 192.168.2.103 ${c.zone}`,
      () => vi.fn()
    );
    return registered;
  }
  const existing = ["", "_bass_sensor", "_temp_center_sensor", "_remote", "_listening_mode", "_input_selector", "_tuner_presets", "_dirac", "_bluetooth_tx"].map((s) => `${ZONE}${s}`);

  it("on by default: the number entities are added, every sensor, select and the remote stay", () => {
    expect(register({})).toEqual([...existing, ...NUMBER_SUFFIXES.map((s) => `${ZONE}${s}`)]);
  });

  it("off: exactly the entities of before", () => {
    expect(register({ createNumberEntities: false })).toEqual(existing);
  });

  it("only for the main zone", () => {
    expect(register({ createNumberEntities: true, zone: "zone2" }).some((id) => id.endsWith("_number"))).toBe(false);
  });
});

describe("setup", () => {
  it("the manual configuration's last page offers the option, on by default", async () => {
    const { SetupFormBuilder } = (await import("../src/setupFormBuilder.js")) as any;
    const { ManualConfigParser } = (await import("../src/manualConfigParser.js")) as any;
    const parsed = new ManualConfigParser().parse({ model: "TX-RZ50", ipAddress: "192.168.2.103" });
    expect(parsed.createNumberEntitiesValue).toBe(true);
    const page = new SetupFormBuilder().buildManualConfigPage3(parsed) as any;
    const field = page.settings.find((s: any) => s.id === "createNumberEntities");
    expect(field.field.dropdown.value).toBe("true");
    expect(page.settings.map((s: any) => s.id)).toEqual(expect.arrayContaining(["createRemoteEntity", "createSensors", "createTunerPresets", "createDiracSelectEntity", "createNumberEntities"]));
  });

  it("the saved config keeps the choice", async () => {
    const { normalizeAvrConfig } = (await import("../src/configConstants.js")) as any;
    expect(normalizeAvrConfig({ model: "TX-RZ50", ip: "192.168.2.103", zone: "main", createNumberEntities: "false" }).createNumberEntities).toBe(false);
    // A config saved before the option existed gets the default.
    expect(normalizeAvrConfig({ model: "TX-RZ50", ip: "192.168.2.103", zone: "main" }).createNumberEntities).toBe(true);
  });
});
