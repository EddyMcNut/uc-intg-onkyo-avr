import { describe, it, expect, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";

function makeMockEiscp(connected = true) {
  return {
    get connected() {
      return connected;
    },
    connect: vi.fn().mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 }),
    waitForConnect: vi.fn().mockResolvedValue(undefined),
    command: vi.fn().mockResolvedValue(undefined)
  };
}

function makeHandler() {
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = {
    getPhysicalConnection: vi.fn()
  };
  const avrMgr = {
    get: vi.fn()
  };
  const getOptions = vi.fn().mockReturnValue(["stereo", "direct", "mono", "dolby-digital"]);
  const handler = new (class {})();
  return { driver, connMgr, avrMgr, getOptions };
}

it("constructor derives logSource from entitySuffix", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const handler = new SelectEntityHandler(
    {},
    {},
    { get: () => undefined },
    { entitySuffix: "_listening_mode", eiscpCommand: "listening-mode", logLabel: "Listening Mode", getOptions: () => ["stereo"] }
  );

  expect(handler.logSource).toBe("listeningModeHandler:");
});

it("handle returns NotFound when no AVR instance found", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn() };
  const avrMgr = { get: vi.fn().mockReturnValue(undefined) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, { entitySuffix: "_listening_mode", eiscpCommand: "listening-mode", logLabel: "Listening Mode", getOptions: () => ["stereo"] });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: {} };
  const result = await handler.handle(entity, uc.SelectCommands.SelectOption, { option: "stereo" });

  expect(result).toBe(uc.StatusCodes.NotFound);
  expect(driver.updateEntityAttributes).not.toHaveBeenCalled();
});

it("handle returns ServiceUnavailable when no physical connection found", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;
  const cfgMod = await import("../src/configConstants.js");
  const { buildPhysicalAvrId } = cfgMod as any;

  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue(undefined) };

  const model = "TX-RZ50";
  const ip = "192.168.1.100";
  const avrEntry = "TX-RZ50 192.168.1.100 main";

  const avrMgr = {
    get: vi.fn().mockReturnValue({ config: { model, ip, port: 60128, zone: "main" } })
  };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, { entitySuffix: "_listening_mode", eiscpCommand: "listening-mode", logLabel: "Listening Mode", getOptions: () => ["stereo"] });

  const entity = { id: `${avrEntry}_listening_mode`, attributes: {} };
  const result = await handler.handle(entity, uc.SelectCommands.SelectOption, { option: "stereo" });

  expect(result).toBe(uc.StatusCodes.ServiceUnavailable);
  expect(connMgr.getPhysicalConnection).toHaveBeenCalledWith(buildPhysicalAvrId(model, ip));
});

it("handle returns BadRequest for unknown command", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_listening_mode",
    eiscpCommand: "listening-mode",
    logLabel: "Listening Mode",
    getOptions: () => ["stereo", "direct"]
  });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: {} };
  const result = await handler.handle(entity, "unknown-command" as any, {});

  expect(result).toBe(uc.StatusCodes.BadRequest);
  expect(mockEiscp.command).not.toHaveBeenCalled();
});

function makeCycleHandler() {
  return import("../src/selectEntityHandler.js").then((mod) => {
    const { SelectEntityHandler } = mod as any;
    const mockEiscp = makeMockEiscp(true);
    const driver = { updateEntityAttributes: vi.fn() };
    const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
    const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };
    const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
      entitySuffix: "_listening_mode",
      eiscpCommand: "listening-mode",
      logLabel: "Listening Mode",
      getOptions: () => ["stereo", "direct"]
    });
    return { handler, mockEiscp };
  });
}

it("handle returns BadRequest when SelectNext reaches end with cycle=false", async () => {
  const { handler, mockEiscp } = await makeCycleHandler();
  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "direct" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectNext, { cycle: false });

  expect(result).toBe(uc.StatusCodes.BadRequest);
  expect(mockEiscp.command).not.toHaveBeenCalled();
});

// UC select spec: `cycle` defaults to true when the parameter is omitted.
it("handle wraps SelectNext to the first option when cycle is omitted", async () => {
  const { handler, mockEiscp } = await makeCycleHandler();
  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "direct" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectNext, {});

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "stereo" });
});

it("handle wraps SelectPrevious to the last option when cycle is omitted", async () => {
  const { handler, mockEiscp } = await makeCycleHandler();
  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "stereo" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectPrevious);

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "direct" });
});

it("handle returns Ok for SelectOption (stereo)", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_listening_mode",
    eiscpCommand: "listening-mode",
    logLabel: "Listening Mode",
    getOptions: () => ["stereo", "direct", "mono"]
  });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "direct" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectOption, { option: "stereo" });

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "stereo" });
  expect(driver.updateEntityAttributes).toHaveBeenCalledWith(entity.id, { [uc.SelectAttributes.CurrentOption]: "stereo" });
});

it("handle returns Ok for SelectFirst", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_listening_mode",
    eiscpCommand: "listening-mode",
    logLabel: "Listening Mode",
    getOptions: () => ["stereo", "direct", "mono"]
  });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "direct" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectFirst, {});

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "stereo" });
});

it("handle returns Ok for SelectLast", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_listening_mode",
    eiscpCommand: "listening-mode",
    logLabel: "Listening Mode",
    getOptions: () => ["stereo", "direct", "mono"]
  });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "direct" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectLast, {});

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "mono" });
});

it("handle returns Ok for SelectNext", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_listening_mode",
    eiscpCommand: "listening-mode",
    logLabel: "Listening Mode",
    getOptions: () => ["stereo", "direct", "mono"]
  });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "stereo" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectNext, {});

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "direct" });
});

it("handle wraps around for SelectNext with cycle at end", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_listening_mode",
    eiscpCommand: "listening-mode",
    logLabel: "Listening Mode",
    getOptions: () => ["stereo", "direct", "mono"]
  });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "mono" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectNext, { cycle: true });

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "stereo" });
});

it("handle returns Ok for SelectPrevious", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_listening_mode",
    eiscpCommand: "listening-mode",
    logLabel: "Listening Mode",
    getOptions: () => ["stereo", "direct", "mono"]
  });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "direct" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectPrevious, {});

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "stereo" });
});

it("handle wraps around for SelectPrevious with cycle at beginning", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_listening_mode",
    eiscpCommand: "listening-mode",
    logLabel: "Listening Mode",
    getOptions: () => ["stereo", "direct", "mono"]
  });

  const entity = { id: "M_1.2.3.4_main_listening_mode", attributes: { [uc.SelectAttributes.CurrentOption]: "stereo" } };
  const result = await handler.handle(entity, uc.SelectCommands.SelectPrevious, { cycle: true });

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(mockEiscp.command).toHaveBeenCalledWith({ zone: "main", command: "listening-mode", args: "mono" });
});

it("handle uses the custom send path instead of eiscp.command when one is given", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };
  const sendOptionToAvr = vi.fn().mockResolvedValue(undefined);

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_tuner_presets",
    eiscpCommand: "preset",
    logLabel: "Tuner Presets",
    getOptions: () => ["NPO FunX", "STRKSTAD"],
    sendOptionToAvr: sendOptionToAvr
  });

  const entity = { id: "M_1.2.3.4_main_tuner_presets", attributes: {} };
  const result = await handler.handle(entity, uc.SelectCommands.SelectOption, { option: "STRKSTAD" });

  expect(result).toBe(uc.StatusCodes.Ok);
  expect(sendOptionToAvr).toHaveBeenCalledWith(mockEiscp, "M_1.2.3.4_main", "main", "STRKSTAD");
  expect(mockEiscp.command).not.toHaveBeenCalled();
  expect(driver.updateEntityAttributes).toHaveBeenCalledWith("M_1.2.3.4_main_tuner_presets", {
    [uc.SelectAttributes.CurrentOption]: "STRKSTAD"
  });
});

// An activity saved with the tuner preset "STRKSTAD" before names on two bands got one: the sender resolves it to
// the option it recalled, and the select shows that option rather than a name that is no option.
it("handle shows the option the sender resolved the selection to", async () => {
  const { SelectEntityHandler } = (await import("../src/selectEntityHandler.js")) as any;
  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };
  const sendOptionToAvr = vi.fn().mockResolvedValue("STRKSTAD (DAB)");
  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_tuner_presets",
    eiscpCommand: "preset",
    logLabel: "Tuner Presets",
    getOptions: () => ["STRKSTAD (DAB)", "STRKSTAD (FM)"],
    sendOptionToAvr: sendOptionToAvr
  });

  await handler.handle({ id: "M_1.2.3.4_main_tuner_presets", attributes: {} }, uc.SelectCommands.SelectOption, { option: "STRKSTAD" });

  expect(driver.updateEntityAttributes).toHaveBeenCalledWith("M_1.2.3.4_main_tuner_presets", { [uc.SelectAttributes.CurrentOption]: "STRKSTAD (DAB)" });
});

it("handle walks the station list with SelectNext and SelectFirst", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };
  const sendOptionToAvr = vi.fn().mockResolvedValue(undefined);

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, {
    entitySuffix: "_tuner_presets",
    eiscpCommand: "preset",
    logLabel: "Tuner Presets",
    getOptions: () => ["R10 80s", "NPO FunX"],
    sendOptionToAvr: sendOptionToAvr
  });

  const entity = { id: "M_1.2.3.4_main_tuner_presets", attributes: { [uc.SelectAttributes.CurrentOption]: "R10 80s" } };
  expect(await handler.handle(entity, uc.SelectCommands.SelectNext, {})).toBe(uc.StatusCodes.Ok);
  expect(sendOptionToAvr).toHaveBeenLastCalledWith(mockEiscp, "M_1.2.3.4_main", "main", "NPO FunX");

  expect(await handler.handle(entity, uc.SelectCommands.SelectFirst, {})).toBe(uc.StatusCodes.Ok);
  expect(sendOptionToAvr).toHaveBeenLastCalledWith(mockEiscp, "M_1.2.3.4_main", "main", "R10 80s");
});

it("handle returns BadRequest and sends nothing when no station is known", async () => {
  const mod = await import("../src/selectEntityHandler.js");
  const { SelectEntityHandler } = mod as any;

  const mockEiscp = makeMockEiscp(true);
  const driver = { updateEntityAttributes: vi.fn() };
  const connMgr = { ensureConnectedForCommand: async () => true, getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp }) };
  const avrMgr = { get: vi.fn().mockReturnValue({ config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }) };

  const handler = new SelectEntityHandler(driver, connMgr, avrMgr, { entitySuffix: "_tuner_presets", eiscpCommand: "preset", logLabel: "Tuner Presets", getOptions: () => [] });

  const entity = { id: "M_1.2.3.4_main_tuner_presets", attributes: {} };
  expect(await handler.handle(entity, uc.SelectCommands.SelectFirst, {})).toBe(uc.StatusCodes.BadRequest);
  expect(mockEiscp.command).not.toHaveBeenCalled();
});
