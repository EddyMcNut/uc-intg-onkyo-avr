import { testMediaBrowser } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { memoryConfigStore, testConfigStore } from "./helpers/configStore.js";
import { describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import {
  SOUND_SELECTS,
  SOUND_SWITCHES,
  SoundSwitchHandler,
  createSoundSelectEntity,
  createSoundSwitchEntity,
  lateNightOptionsFor,
  soundSelectSpec,
  soundSettingCommands,
  type SoundSelect,
  type SoundSetting
} from "../src/soundSettings.js";
import { SelectEntityHandler } from "../src/selectEntityHandler.js";
import { EntityRegistrationCoordinator } from "../src/entityRegistrationCoordinator.js";
import { setZoneEntitiesAvailability } from "../src/entityAvailability.js";
import { IscpCommandParser } from "../src/eiscp-command-parser.js";
import { resolveIscpCommand } from "../src/iscpCommandResolver.js";
import { CommandReceiver } from "../src/commandReceiver.js";
import { AvrContextRegistry } from "../src/avrContext.js";

const ZONE = "TX-RZ50 192.168.2.103 main";
const config = { model: "TX-RZ50", ip: "192.168.2.103", zone: "main" };

function iscp({ command, args }: { command: string; args: string }): string {
  return resolveIscpCommand(command, args, "main", { config: {}, stateReader: {}, avrContexts: testAvrContexts, configSource: testConfigStore } as never);
}

// Connection stand-ins that record the ISCP messages sent.
function connection(send: () => Promise<void> = async () => {}, connected = true) {
  const sent: string[] = [];
  const eiscp = {
    command: vi.fn(async (input: { command: string; args: string }) => {
      sent.push(iscp(input));
      await send();
    })
  };
  const manager = { getPhysicalConnection: () => ({ eiscp }), ensureConnectedForCommand: async () => connected } as never;
  const instances = { get: (entry: string) => (entry === ZONE ? { config } : undefined) } as never;
  return { sent, manager, instances };
}

const switchEntity = (suffix: string, state?: string) => ({ id: `${ZONE}${suffix}`, attributes: { state } }) as never;

describe("sound switches", () => {
  it.each([
    ["_music_optimizer_switch", "MOT"],
    ["_cinema_filter_switch", "RAS"],
    ["_dynamic_eq_switch", "ADQ"],
    ["_loudness_management_switch", "LDM"]
  ])("%s sends its command and then asks the setting", async (suffix, code) => {
    const { sent, manager, instances } = connection();
    const handler = new SoundSwitchHandler(manager, instances);
    await expect(handler.handle(switchEntity(suffix), uc.SwitchCommands.On)).resolves.toBe(uc.StatusCodes.Ok);
    await handler.handle(switchEntity(suffix), uc.SwitchCommands.Off);
    expect(sent).toEqual([`${code}01`, `${code}QSTN`, `${code}00`, `${code}QSTN`]);
  });

  it("toggle follows the known state, and leaves it to the AVR while the state is unknown", async () => {
    const { sent, manager, instances } = connection();
    const handler = new SoundSwitchHandler(manager, instances);
    for (const state of ["ON", "OFF", "UNKNOWN"]) await handler.handle(switchEntity("_music_optimizer_switch", state), uc.SwitchCommands.Toggle);
    expect(sent.filter((message) => message !== "MOTQSTN")).toEqual(["MOT00", "MOT01", "MOTUP"]);
  });

  it("reports an unknown command, an unknown zone, no connection and a failed send", async () => {
    const ok = connection();
    const handler = new SoundSwitchHandler(ok.manager, ok.instances);
    await expect(handler.handle(switchEntity("_music_optimizer_switch"), "dim")).resolves.toBe(uc.StatusCodes.BadRequest);
    await expect(handler.handle({ id: "other main_music_optimizer_switch" } as never, "on")).resolves.toBe(uc.StatusCodes.NotFound);
    expect(ok.sent).toEqual([]);

    const offline = connection(undefined, false);
    await expect(new SoundSwitchHandler(offline.manager, offline.instances).handle(switchEntity("_music_optimizer_switch"), "on")).resolves.toBe(uc.StatusCodes.Timeout);

    const failing = connection(() => Promise.reject(new Error("Send command while not connected")));
    await expect(new SoundSwitchHandler(failing.manager, failing.instances).handle(switchEntity("_music_optimizer_switch"), "on")).resolves.toBe(uc.StatusCodes.ServerError);
  });
});

describe("sound selects", () => {
  const codes: Record<string, Record<string, string>> = {
    "dolby-volume": { Off: "DVL00", "Low / On": "DVL01", Mid: "DVL02", High: "DVL03" },
    "audyssey-dynamic-volume": { Off: "ADV00", Light: "ADV01", Medium: "ADV02", Heavy: "ADV03" },
    "late-night": { Off: "LTN00", "Low / On": "LTN01", High: "LTN02", Auto: "LTN03" }
  };

  it.each(SOUND_SELECTS)("$label sends the code of each option, asks the setting, and shows nothing before the AVR reports it", async (setting) => {
    const { sent, manager, instances } = connection();
    const driver = { updateEntityAttributes: vi.fn() };
    const handler = new SelectEntityHandler(driver as never, manager, instances, soundSelectSpec(setting));
    expect(Object.values(setting.options)).toEqual(Object.keys(codes[setting.command]));
    for (const [option, code] of Object.entries(codes[setting.command])) {
      sent.length = 0;
      await expect(handler.handle({ id: `${ZONE}${setting.suffix}`, attributes: {} } as never, uc.SelectCommands.SelectOption, { option })).resolves.toBe(uc.StatusCodes.Ok);
      expect(sent).toEqual([code, `${code.slice(0, 3)}QSTN`]);
    }
    expect(driver.updateEntityAttributes).not.toHaveBeenCalled();
  });

  it("sends nothing for an option it does not have", async () => {
    const { sent, manager, instances } = connection();
    const handler = new SelectEntityHandler({ updateEntityAttributes: vi.fn() } as never, manager, instances, soundSelectSpec(SOUND_SELECTS[0]));
    await expect(handler.handle({ id: `${ZONE}_dolby_volume`, attributes: {} } as never, uc.SelectCommands.SelectOption, { option: "Loud" })).resolves.toBe(uc.StatusCodes.ServerError);
    expect(sent).toEqual([]);
  });
});

describe("AVR reports", () => {
  // From the message as the AVR sends it to the entity attributes.
  async function report(
    message: string,
    configStore = testConfigStore,
    onDiscovered?: (entityId: string, command: string) => void,
    driver: { updateEntityAttributes: ReturnType<typeof vi.fn> } = { updateEntityAttributes: vi.fn() }
  ) {
    const state = { isEntityOn: () => true, getSource: () => "unknown", getSubSource: () => "unknown", getAudioFormat: () => "unknown" };
    const receiver = new CommandReceiver(
      driver as never,
      { avrs: [config] } as never,
      { on: vi.fn(), command: vi.fn(), raw: vi.fn() } as never,
      state as never,
      testAvrContexts,
      testMediaBrowser(state as never),
      configStore,
      undefined,
      undefined,
      undefined,
      onDiscovered
    );
    const parsed = new IscpCommandParser(() => ZONE, state, {} as never, testAvrContexts).parse(message.slice(0, 3), message.slice(3))!;
    await (receiver as any).eventHandlers[parsed.command]({ ...parsed, iscpCommand: message }, ZONE, "main");
    return driver.updateEntityAttributes.mock.calls;
  }

  it.each([
    ["MOT01", "_music_optimizer_switch", { state: "ON" }],
    ["MOT00", "_music_optimizer_switch", { state: "OFF" }],
    ["RAS01", "_cinema_filter_switch", { state: "ON" }],
    ["ADQ01", "_dynamic_eq_switch", { state: "ON" }],
    ["LDM00", "_loudness_management_switch", { state: "OFF" }],
    ["LDMN/A", "_loudness_management_switch", { state: "UNKNOWN" }],
    ["DVL01", "_dolby_volume", { current_option: "Low / On" }],
    ["ADV03", "_dynamic_volume", { current_option: "Heavy" }],
    ["LTN01", "_late_night", { current_option: "Low / On" }],
    ["LTN02", "_late_night", { current_option: "High" }],
    ["LTN03", "_late_night", { current_option: "Auto" }],
    ["LTNN/A", "_late_night", { current_option: "" }]
  ])("%s updates %s", async (message, suffix, attributes) => {
    expect(await report(message)).toEqual([[`${ZONE}${suffix}`, attributes]]);
  });

  it("a value that is not a setting changes nothing", async () => {
    expect(await report("MOTUP")).toEqual([]);
    expect(await report("DVLUP")).toEqual([]);
  });

  describe("a reported value marks a sound setting option on Auto as discovered", () => {
    const stored = (options: Record<string, unknown>) => memoryConfigStore({ avrs: [{ ...config, port: 60128, ...options } as never] });

    it.each([
      ["MOT01", "createMusicOptimizerSwitchEntity"],
      ["RAS00", "createCinemaFilterSwitchEntity"],
      ["ADQ01", "createDynamicEqSwitchEntity"],
      ["LDM00", "createLoudnessManagementSwitchEntity"],
      ["DVL01", "createDolbyVolumeSelectEntity"],
      ["ADV00", "createDynamicVolumeSelectEntity"],
      ["LTN03", "createLateNightSelectEntity"]
    ])("%s stores %s once", async (message, option) => {
      const store = stored({ [option]: "auto" });

      await report(message, store);
      await report(message, store);

      expect(store.get().avrs![0]).toMatchObject({ [option]: "discovered-yes" });
      expect(store.patchAvr).toHaveBeenCalledOnce();
    });

    it("asks for the entity to be created before its value is sent, so the new entity gets that value", async () => {
      const store = stored({ createLateNightSelectEntity: "auto" });
      const order: string[] = [];
      const onDiscovered = vi.fn(() => order.push("entity created"));
      const driver = { updateEntityAttributes: vi.fn(() => order.push("value sent")) };

      const updates = await report("LTN03", store, onDiscovered, driver);

      expect(onDiscovered).toHaveBeenCalledExactlyOnceWith(ZONE, "late-night");
      expect(updates).toEqual([[`${ZONE}_late_night`, { current_option: "Auto" }]]);
      expect(order).toEqual(["entity created", "value sent"]);
    });

    it("also for a config written before the option existed", async () => {
      const store = stored({});

      await report("MOT01", store);

      expect(store.get().avrs![0]).toMatchObject({ createMusicOptimizerSwitchEntity: "discovered-yes" });
    });

    it.each(["yes", "no", "discovered-no"])("keeps the option '%s'", async (value) => {
      const store = stored({ createMusicOptimizerSwitchEntity: value });

      await report("MOT01", store);

      expect(store.patchAvr).not.toHaveBeenCalled();
    });

    it.each(["MOTN/A", "MOTUP", "DVLN/A", "LTNN/A", "ADVUP"])("%s tells nothing", async (message) => {
      const store = stored({ createMusicOptimizerSwitchEntity: "auto", createDolbyVolumeSelectEntity: "auto", createDynamicVolumeSelectEntity: "auto", createLateNightSelectEntity: "auto" });

      await report(message, store);

      expect(store.patchAvr).not.toHaveBeenCalled();
    });
  });
});

describe("Late Night options follow the audio format", () => {
  const ifa = (format: string) => ({ command: "IFA", argument: { audioInputValue: format }, iscpCommand: "" });

  async function setup(inUse = true) {
    const contexts = new AvrContextRegistry();
    const driver = { updateEntityAttributes: vi.fn((_id: string, _attributes: Record<string, unknown>) => inUse) };
    const state = { getSource: () => "bd", getSubSource: () => "unknown", getAudioFormat: () => "unknown", setAudioFormat: () => false, getEntitiesByPhysicalAvrAndSource: () => [ZONE] };
    const eiscp = { on: vi.fn(), raw: vi.fn(), command: vi.fn(async (_input: { command: string }) => {}) };
    const receiver = new CommandReceiver(driver as never, { avrs: [config] } as never, eiscp as never, state as never, contexts, testMediaBrowser(state as never), testConfigStore) as any;
    const updates = () => driver.updateEntityAttributes.mock.calls.filter(([id]) => id === `${ZONE}_late_night`).map(([, attributes]) => attributes);
    const queries = () => eiscp.command.mock.calls.filter(([input]) => input.command === "late-night").length;
    const play = (format: string) => receiver.zoneAgnosticHandlers.IFA(ifa(format), ZONE, "main");
    const reportValue = (argument: unknown) => receiver.eventHandlers["late-night"]({ command: "late-night", argument }, ZONE, "main");
    return { contexts, updates, queries, play, reportValue };
  }

  it.each([
    ["Dolby Digital | 48 kHz 5.1 ch", ["Off", "Low", "High"], "Low"],
    ["Dolby TrueHD | 48 kHz 7.1 ch", ["Off", "On", "Auto"], "On"],
    ["Dolby Atmos | 48 kHz", ["Off", "Low / On", "High", "Auto"], "Low / On"],
    ["PCM | 48 kHz 2.0 ch", ["Off", "Low / On", "High", "Auto"], "Low / On"]
  ])("%s", async (format, options, label) => {
    const { updates, queries, play, reportValue } = await setup();
    await play(format);
    expect(updates()).toEqual([{ options }]);
    expect(queries()).toBe(1);
    await reportValue(["low-dolbydigital", "on-dolby-truehd"]);
    expect(updates().at(-1)).toEqual({ current_option: label });
  });

  it("asks the setting once per change of options, and ignores the unknown format while switching", async () => {
    const { updates, queries, play } = await setup();
    await play("Dolby Digital | 48 kHz 5.1 ch");
    await play("N/A");
    await play("Dolby Digital | 48 kHz 2.0 ch");
    expect(queries()).toBe(1);
    expect(updates().every((update) => JSON.stringify(update) === JSON.stringify({ options: ["Off", "Low", "High"] }))).toBe(true);
    await play("Dolby TrueHD | 48 kHz 7.1 ch");
    expect(queries()).toBe(2);
  });

  it("asks nothing when the Remote does not use the select", async () => {
    const { queries, play } = await setup(false);
    await play("Dolby TrueHD | 48 kHz 7.1 ch");
    expect(queries()).toBe(0);
  });

  it("next steps through the options of the format; an option saved during another format is still sent", async () => {
    const { sent, manager, instances } = connection();
    const lateNight = SOUND_SELECTS.find((s) => s.command === "late-night")!;
    const handler = new SelectEntityHandler(
      { updateEntityAttributes: vi.fn() } as never,
      manager,
      instances,
      soundSelectSpec(lateNight, () => lateNightOptionsFor("Dolby TrueHD"))
    );
    const entity = { id: `${ZONE}_late_night`, attributes: { current_option: "On" } } as never;
    await handler.handle(entity, uc.SelectCommands.SelectNext);
    for (const option of ["Low", "On", "Low / On", "High"]) await handler.handle(entity, uc.SelectCommands.SelectOption, { option });
    expect(sent.filter((message) => message !== "LTNQSTN")).toEqual(["LTN03", "LTN01", "LTN01", "LTN01", "LTN02"]);
  });
});

describe("availability", () => {
  it("a switch is unknown, not on, until the query after a reconnect is answered", () => {
    const driver = { updateEntityAttributes: vi.fn() };
    const state = { applyMediaPlayerState: vi.fn(), applyRemoteState: vi.fn() };
    setZoneEntitiesAvailability(driver as never, [ZONE], false, state as never);
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_music_optimizer_switch`, { state: "UNAVAILABLE" });
    setZoneEntitiesAvailability(driver as never, [ZONE], true, state as never);
    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_music_optimizer_switch`, { state: "UNKNOWN" });
  });
});

describe("which entities exist and which settings are asked", () => {
  function registered(overrides: Record<string, unknown>) {
    const { ids, coordinator } = coordinatorRecording();
    const off = { createSensors: false, createRemoteEntity: false, createTunerPresets: "none", createDiracSelectEntity: false, createBluetoothTxSelectEntity: false, createNumberEntities: false };
    coordinator.register(
      [{ ...config, ...off, ...overrides } as never],
      () => ZONE,
      () => vi.fn()
    );
    return ids.filter((id) => id !== "existing");
  }

  function coordinatorRecording() {
    const ids: string[] = [];
    const none = { handle: vi.fn() } as never;
    const single = () => ({ id: "existing" });
    const coordinator = new EntityRegistrationCoordinator({
      entityRegistrar: {
        createMediaPlayerEntity: single,
        createListeningModeSelectEntity: single,
        createInputSelectorSelectEntity: single,
        getInputSelectorOptions: () => [],
        getListeningModeOptions: () => [],
        createSoundSwitchEntity: (setting: SoundSetting, entry: string, handler: uc.CommandHandler) => createSoundSwitchEntity(setting, entry, "TX-RZ50", handler),
        createSoundSelectEntity: (setting: SoundSelect, entry: string, handler: uc.CommandHandler) => createSoundSelectEntity(setting, entry, "TX-RZ50", handler)
      } as never,
      listeningModeHandler: none,
      inputSelectorHandler: none,
      tunerPresetsHandler: none,
      diracHandler: none,
      bluetoothTxHandler: none,
      numberHandler: none,
      soundSwitchHandler: none,
      soundSelectHandlers: new Map(SOUND_SELECTS.map((setting) => [setting.suffix, none])),
      remoteEntityCommandHandler: none,
      sharedCommandHandler: vi.fn(),
      registerEntity: (entity) => ids.push(entity.id),
      logDisabled: vi.fn(),
      updateEntityAttributes: vi.fn()
    });
    return { ids, coordinator };
  }
  const switches = SOUND_SWITCHES.map((s) => `${ZONE}${s.suffix}`);
  const selects = SOUND_SELECTS.map((s) => `${ZONE}${s.suffix}`);
  const options = [...SOUND_SWITCHES, ...SOUND_SELECTS].map((s) => s.entityOption);
  const all = (value: unknown) => Object.fromEntries(options.map((option) => [option, value]));

  it("none by default, but all are asked: Auto creates an entity only once the AVR reported the setting", () => {
    expect(registered({})).toEqual([]);
    expect(soundSettingCommands({ zone: "main" })).toEqual([...SOUND_SWITCHES, ...SOUND_SELECTS].map((s) => s.command));
  });

  it.each(["yes", "discovered-yes", true])("all for '%s'", (value) => {
    expect(registered(all(value))).toEqual([...switches, ...selects]);
    expect(soundSettingCommands({ zone: "main", ...all(value) })).toHaveLength(7);
  });

  it.each(["no", "discovered-no", false])("none, and none asked, for '%s'", (value) => {
    expect(registered(all(value))).toEqual([]);
    expect(soundSettingCommands({ zone: "main", ...all(value) })).toEqual([]);
  });

  it.each([
    ["createMusicOptimizerSwitchEntity", "_music_optimizer_switch", "music-optimizer"],
    ["createCinemaFilterSwitchEntity", "_cinema_filter_switch", "cinema-filter"],
    ["createDynamicEqSwitchEntity", "_dynamic_eq_switch", "audyssey-dynamic-eq"],
    ["createLoudnessManagementSwitchEntity", "_loudness_management_switch", "loudness-management"],
    ["createDolbyVolumeSelectEntity", "_dolby_volume", "dolby-volume"],
    ["createDynamicVolumeSelectEntity", "_dynamic_volume", "audyssey-dynamic-volume"],
    ["createLateNightSelectEntity", "_late_night", "late-night"]
  ])("%s decides only about its own entity", (option, suffix, command) => {
    expect(registered({ ...all("yes"), [option]: "no" })).toEqual([...switches, ...selects].filter((id) => id !== `${ZONE}${suffix}`));
    expect(soundSettingCommands({ zone: "main", ...all("yes"), [option]: "no" })).toEqual([...SOUND_SWITCHES, ...SOUND_SELECTS].map((s) => s.command).filter((c) => c !== command));
    expect(registered({ [option]: "discovered-yes" })).toEqual([`${ZONE}${suffix}`]);
  });

  it.each([
    ["discovered-yes", [`${ZONE}_late_night`]],
    ["auto", []],
    ["discovered-no", []]
  ])("one entity is created while running only when the config creates it ('%s')", (value, expected) => {
    const { ids, coordinator } = coordinatorRecording();

    coordinator.registerSoundEntity(
      { ...config, createLateNightSelectEntity: value } as never,
      SOUND_SELECTS.find((s) => s.command === "late-night")!
    );

    expect(ids).toEqual(expected);
  });

  it("only for the main zone", () => {
    expect(registered({ zone: "zone2", ...all("yes") })).toEqual([]);
    expect(soundSettingCommands({ zone: "zone2" })).toEqual([]);
  });
});
