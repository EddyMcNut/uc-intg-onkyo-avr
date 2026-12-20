import { describe, it, expect, vi, beforeEach } from "vitest";
import { soundSettingCommands } from "../src/soundSettings.js";

function makeMockEiscp(connected = true) {
  return {
    get connected() {
      return connected;
    },
    connect: vi.fn().mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 }),
    waitForConnect: vi.fn().mockResolvedValue(undefined),
    command: vi.fn()
  };
}

const avrQMod = await import("../src/avrStateQuery.js");
const avrStateQueryService = new (avrQMod as any).AvrStateQueryService();
const querySpy = vi.spyOn(avrStateQueryService, "queryAvrState");

beforeEach(() => {
  querySpy.mockClear();
});

it("handle returns early when no instance found for entity", async () => {
  const subMod = await import("../src/subscriptionHandler.js");
  const SubHandler = subMod.default as any;

  const connectionManager = { getPhysicalConnection: vi.fn(), scheduleReconnect: vi.fn() };
  const avrInstances = new Map();

  const handler = new SubHandler(connectionManager, avrInstances, avrStateQueryService);

  await handler.handle("nonexistent_main");

  expect(querySpy).not.toHaveBeenCalled();
});

it("handle returns early when shouldQuery returns false", async () => {
  const subMod = await import("../src/subscriptionHandler.js");
  const SubHandler = subMod.default as any;

  const eid = "sh-sq-" + Date.now();
  avrStateQueryService.recordQuery(eid);

  const connectionManager = { getPhysicalConnection: vi.fn(), scheduleReconnect: vi.fn() };
  const avrInstances = new Map([[eid, { config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }]]);

  const handler = new SubHandler(connectionManager, avrInstances, avrStateQueryService);

  await handler.handle(eid);

  expect(querySpy).not.toHaveBeenCalled();
});

it("handle returns early when no physical connection found", async () => {
  const subMod = await import("../src/subscriptionHandler.js");
  const SubHandler = subMod.default as any;
  const cfgMod = await import("../src/configConstants.js");
  const { buildPhysicalAvrId } = cfgMod as any;

  const eid = "sh-noconn-" + Date.now();
  const model = "M";
  const ip = "1.2.3.4";

  const connectionManager = { getPhysicalConnection: vi.fn().mockReturnValue(undefined), scheduleReconnect: vi.fn() };
  const avrInstances = new Map([[eid, { config: { model, ip, port: 60128, zone: "main" } }]]);

  const handler = new SubHandler(connectionManager, avrInstances, avrStateQueryService);

  await handler.handle(eid);

  expect(querySpy).not.toHaveBeenCalled();
  expect(connectionManager.getPhysicalConnection).toHaveBeenCalledWith(buildPhysicalAvrId(model, ip));
});

it("handle queries AVR state when connected", async () => {
  const subMod = await import("../src/subscriptionHandler.js");
  const SubHandler = subMod.default as any;

  const eid = "sh-conn-" + Date.now();
  const model = "M";
  const ip = "1.2.3.4";
  const mockEiscp = makeMockEiscp(true);

  const connectionManager = {
    getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp, commandReceiver: {} }),
    scheduleReconnect: vi.fn()
  };
  const avrInstances = new Map([[eid, { config: { model, ip, port: 60128, zone: "main", queueThreshold: 100 } }]]);

  const handler = new SubHandler(connectionManager, avrInstances, avrStateQueryService);

  await handler.handle(eid);

  expect(querySpy).toHaveBeenCalledWith(eid, mockEiscp, "main", "on subscribe", 100, soundSettingCommands({ zone: "main" }));
});

// A connection manager stand-in for an AVR that is not connected; `reconnected` is what ensureConnected resolves to.
function disconnectedManager(mockEiscp: unknown, reconnected: boolean, pending = { running: false, scheduled: false }) {
  return {
    getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp, commandReceiver: {} }),
    ensureConnected: vi.fn().mockResolvedValue(reconnected),
    isReconnectPending: vi.fn().mockReturnValue(pending)
  };
}

it("asks for the connection when it is down; the query after a reconnect is not its own", async () => {
  const subMod = await import("../src/subscriptionHandler.js");
  const SubHandler = subMod.default as any;

  const eid = "sh-reconn-" + Date.now();
  const model = "M";
  const ip = "1.2.3.4";
  const mockEiscp = makeMockEiscp(false);
  const connectionManager = disconnectedManager(mockEiscp, true);
  const avrInstances = new Map([[eid, { config: { model, ip, port: 60128, zone: "main", queueThreshold: 50 } }]]);

  const handler = new SubHandler(connectionManager, avrInstances, avrStateQueryService);

  await handler.handle(eid);

  expect(connectionManager.ensureConnected).toHaveBeenCalledWith(`${model} ${ip}`, "subscription");
  expect(querySpy).not.toHaveBeenCalled();
});

it("does not try again when a reconnect already waits for its timer", async () => {
  const subMod = await import("../src/subscriptionHandler.js");
  const SubHandler = subMod.default as any;

  const eid = "sh-scheduled-" + Date.now();
  const connectionManager = disconnectedManager(makeMockEiscp(false), false, { running: false, scheduled: true });
  const avrInstances = new Map([[eid, { config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main" } }]]);
  const handler = new SubHandler(connectionManager, avrInstances, avrStateQueryService);

  await handler.handle(eid);

  expect(connectionManager.ensureConnected).not.toHaveBeenCalled();
});

it("joins a reconnect that is running instead of skipping it", async () => {
  const subMod = await import("../src/subscriptionHandler.js");
  const SubHandler = subMod.default as any;

  const eid = "sh-running-" + Date.now();
  const mockEiscp = makeMockEiscp(false);
  const connectionManager = disconnectedManager(mockEiscp, true, { running: true, scheduled: true });
  const avrInstances = new Map([[eid, { config: { model: "M", ip: "1.2.3.4", port: 60128, zone: "main", queueThreshold: 50 } }]]);
  const handler = new SubHandler(connectionManager, avrInstances, avrStateQueryService);

  await handler.handle(eid);

  expect(connectionManager.ensureConnected).toHaveBeenCalledOnce();
});

it.each(["_tuner_presets", "_input_selector", "_remote", "_volume_sensor", "_listening_mode"])("a subscribed sub-entity (%s) finds its zone instance and queries the zone", async (suffix) => {
  const subMod = await import("../src/subscriptionHandler.js");
  const SubHandler = subMod.default as any;

  // Real entity id format: "<model> <ip> <zone>" + suffix. Stripping the suffix without its "_" leaves
  // "... main_", so every sub-entity logs "no instance yet" and gets no state on subscribe.
  // Unique zone id per case, so the query throttle from an earlier case does not skip this one.
  const zone = `TX-RZ50 1.2.3.4 main-${suffix}-${Date.now()}`;
  const mockEiscp = makeMockEiscp(true);
  const connectionManager = { getPhysicalConnection: vi.fn().mockReturnValue({ eiscp: mockEiscp, commandReceiver: {} }), scheduleReconnect: vi.fn() };
  const avrInstances = new Map([[zone, { config: { model: "TX-RZ50", ip: "1.2.3.4", port: 60128, zone: "main", queueThreshold: 100 } }]]);
  const handler = new SubHandler(connectionManager, avrInstances, avrStateQueryService);

  await handler.handle(`${zone}${suffix}`);

  expect(querySpy).toHaveBeenCalledWith(zone, mockEiscp, "main", "on subscribe", 100, soundSettingCommands({ zone: "main" }));
});
