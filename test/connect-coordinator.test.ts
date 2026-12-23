import { describe, it, expect, vi } from "vitest";
import path from "path";

it("connect returns false when no avrs configured", async () => {
  const mod = await import("../src/connectCoordinator.js");
  const ConnectCoordinator = mod.default as any;

  // Stubs
  const connMgr = {
    getPhysicalConnection: () => undefined,
    createAndConnect: async () => {},
    reconnectCancellationCheck: () => () => false,
    cancelAllScheduledReconnections: () => {},
    disconnectAll: () => {}
  };
  const avrMgr = { ensureZoneInstances: async () => {}, entries: () => [] as any[] };

  const coordinator = new ConnectCoordinator(connMgr as any, avrMgr as any, async () => {});

  const res = await coordinator.connect(
    { avrs: [] },
    async () => {},
    async () => {}
  );
  expect(res).toBe(false);
});

it("connect creates physical connections and zone instances when missing", async () => {
  const mod = await import("../src/connectCoordinator.js");
  const ConnectCoordinator = mod.default as any;

  let createAndConnectCalled = false;
  const fakePhysicalConn = { eiscp: { connected: true, raw: async () => {} }, commandReceiver: {}, avrConfig: { model: "M", ip: "1.2.3.4", port: 60128 } };
  let storedConn: any = undefined;
  const connMgr = {
    getPhysicalConnection: () => storedConn,
    createAndConnect: async (_physicalAVR: string, _avrCfg: any, _cb: any) => {
      createAndConnectCalled = true;
      storedConn = fakePhysicalConn;
      return fakePhysicalConn;
    },
    reconnectCancellationCheck: () => () => false,
    cancelAllScheduledReconnections: () => {},
    disconnectAll: () => {}
  };

  const avrInstances = new Map<string, any>();

  const coordinator = new ConnectCoordinator(connMgr as any, avrInstances, async (_avrEntry: string, _eiscp: any, _ctx: string) => {});

  const config = { avrs: [{ model: "M", ip: "1.2.3.4", port: 60128, zone: "main" }] } as any;
  const res = await coordinator.connect(
    config,
    async (_avrCfg: any, _eiscp: any) => ({}),
    async () => ({})
  );

  expect(createAndConnectCalled).toBe(true);
  expect(avrInstances.size).toBe(1);
  expect(res).toBe(true);
});

it("connect reconnects an existing, disconnected AVR in the background and leaves its state query to that reconnect", async () => {
  const mod = await import("../src/connectCoordinator.js");
  const ConnectCoordinator = mod.default as any;

  const fakePhysicalConn = { eiscp: { connected: false }, commandReceiver: {}, avrConfig: { model: "M", ip: "1.2.3.4", port: 60128 } };
  const reconnectForRemote = vi.fn(() => new Promise<boolean>(() => {})); // the AVR does not answer yet
  const connMgr = {
    getPhysicalConnection: () => fakePhysicalConn,
    createAndConnect: async () => fakePhysicalConn,
    updateConnectionConfig: () => {},
    reconnectForRemote,
    reconnectCancellationCheck: () => () => false,
    cancelAllScheduledReconnections: () => {},
    disconnectAll: () => {}
  } as any;

  const avrInstances = new Map<string, any>();
  const queryAvrState = vi.fn(async () => {});
  const coordinator = new ConnectCoordinator(connMgr as any, avrInstances, queryAvrState);

  const config = { avrs: [{ model: "M", ip: "1.2.3.4", port: 60128, zone: "main" }] } as any;
  const res = await coordinator.connect(
    config,
    async () => ({}),
    async () => ({})
  );

  expect(reconnectForRemote).toHaveBeenCalledWith("M 1.2.3.4");
  expect(avrInstances.size).toBe(1);
  expect(queryAvrState).not.toHaveBeenCalled();
  expect(res).toBe(true);
});
