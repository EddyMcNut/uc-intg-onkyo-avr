import { testAvrContexts } from "./helpers/contexts.js";
import { describe, it, expect } from "vitest";
import path from "path";
import { testConfigStore } from "./helpers/configStore.js";

// Helpers
function mkConn(connected = false) {
  return {
    connected,
    connect: async () => {
      return { model: "X" };
    },
    waitForConnect: async (_ms?: number) => {
      if (!connected) throw new Error("not connected");
    },
    disconnect: () => {}
  } as any;
}

it("schedule and cancel scheduled reconnection", async () => {
  const module = await import("../src/connectionManager.js");
  const ConnectionManager = module.default as any;
  const reconModule = await import("../src/reconnectionManager.js");
  const ReconnectionManager = reconModule.ReconnectionManager as any;

  const reconMgr = new ReconnectionManager();
  const cm = new ConnectionManager(reconMgr, async () => {}, testAvrContexts, testConfigStore, { createEiscpDriver: () => "v" });

  const physicalAVR = "model_1";
  const fakeEiscp = mkConn(false);
  const avrCfg = { model: "M", ip: "1.2.3.4", port: 60128 };
  const fakeConn = { eiscp: fakeEiscp, commandReceiver: { getConfig: () => avrCfg }, avrConfig: avrCfg };

  cm.scheduleReconnect(physicalAVR, fakeConn, avrCfg);
  // ReconnectionManager tracks timers; ensure it's scheduled
  expect(reconMgr.hasScheduledReconnection(physicalAVR)).toBe(true);

  // Cancel
  reconMgr.cancelScheduledReconnection(physicalAVR);
  expect(reconMgr.hasScheduledReconnection(physicalAVR)).toBe(false);
});

it("clearAllConnections removes stored connections", async () => {
  const module = await import("../src/connectionManager.js");
  const ConnectionManager = module.default as any;
  const reconModule = await import("../src/reconnectionManager.js");
  const ReconnectionManager = reconModule.ReconnectionManager as any;

  const reconMgr = new ReconnectionManager();
  const cm = new ConnectionManager(reconMgr, async () => {}, testAvrContexts, testConfigStore, { createEiscpDriver: () => "v" });

  const physicalAVR = "model_3";
  const avrCfg = { model: "M3", ip: "3.3.3.3", port: 60128 };
  const fakeEiscp = mkConn(false);
  cm.setPhysicalConnection(physicalAVR, { eiscp: fakeEiscp, commandReceiver: { cleanup: () => {} }, avrConfig: avrCfg });

  expect(cm.getPhysicalConnection(physicalAVR)).toBeTruthy();
  cm.clearAllConnections();
  expect(cm.getPhysicalConnection(physicalAVR)).toBeFalsy();
});
