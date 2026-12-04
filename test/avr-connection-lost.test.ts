import { testAvrContexts } from "./helpers/contexts.js";
import { EventEmitter } from "node:events";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import EiscpDriver from "../src/eiscp.js";
import ConnectionManager from "../src/connectionManager.js";
import { ReconnectionManager } from "../src/reconnectionManager.js";
import { testConfigStore } from "./helpers/configStore.js";

// When the AVR closes a live connection (AVR reboot, network drop, or the AVR closing it because setup's input-source
// probe connected), the integration must reconnect by itself; marking the entities unavailable and waiting for the
// Remote to subscribe or reconnect left them unavailable.

async function startServer(onConnection: (socket: net.Socket) => void): Promise<{ server: net.Server; port: number }> {
  const server = net.createServer(onConnection);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: (server.address() as net.AddressInfo).port };
}
const closeServer = (server: net.Server) => new Promise<void>((resolve) => server.close(() => resolve()));

describe("EiscpDriver connectionLost", () => {
  it("is emitted when the AVR closes a live connection", async () => {
    let peer: net.Socket | undefined;
    const { server, port } = await startServer((socket) => (peer = socket));
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const lost = vi.fn();
    driver.on("connectionLost", lost);
    const closed = new Promise<void>((resolve) => driver.once("close", resolve));

    await driver.connect();
    await driver.waitForConnect(1000);
    peer?.destroy();
    await closed;

    expect(lost).toHaveBeenCalledTimes(1);
    await closeServer(server);
  });

  it("is not emitted for our own disconnect()", async () => {
    const { server, port } = await startServer(() => {});
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const lost = vi.fn();
    driver.on("connectionLost", lost);
    const closed = new Promise<void>((resolve) => driver.once("close", resolve));

    await driver.connect();
    await driver.waitForConnect(1000);
    driver.disconnect();
    await closed;

    expect(lost).not.toHaveBeenCalled();
    await closeServer(server);
  });

  it("is not emitted when a connect attempt fails (nothing was connected)", async () => {
    const { server, port } = await startServer(() => {});
    await closeServer(server); // nothing listens on the port any more
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "127.0.0.1", port }, testAvrContexts, testConfigStore);
    const lost = vi.fn();
    driver.on("connectionLost", lost);
    const closed = new Promise<void>((resolve) => driver.once("close", resolve));

    await driver.connect().catch(() => {});
    await closed;

    expect(lost).not.toHaveBeenCalled();
  });
});

// A driver stand-in that is an EventEmitter, so the manager's listeners really run.
class FakeEiscp extends EventEmitter {
  connected = true;
  connect = vi.fn(async () => {
    this.connected = true;
    return { model: "TX-RZ50", host: "192.168.2.103", port: 60128 };
  });
  waitForConnect = vi.fn(async () => {});
  disconnect = vi.fn();
  abandonConnect = vi.fn();
  updateConfig = vi.fn();
}

describe("ConnectionManager reconnects after connectionLost", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function connected(scheduleDelay: number) {
    const reconnection = new ReconnectionManager({ timeouts: [100], scheduleDelay });
    const queryAllZonesState = vi.fn(async () => {});
    const eiscp = new FakeEiscp();
    const availability = vi.fn();
    const manager = new ConnectionManager(reconnection, queryAllZonesState, testAvrContexts, testConfigStore, { createEiscpDriver: (() => eiscp) as any, onAvailabilityChange: availability });
    const avrConfig = { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" } as any;
    await manager.createAndConnect("TX-RZ50 192.168.2.103", avrConfig, () => ({ setupEiscpListener: vi.fn(), updateConfig: vi.fn() }) as any);
    eiscp.connect.mockClear();
    return { manager, reconnection, queryAllZonesState, eiscp, availability };
  }

  it("schedules a reconnect, reconnects and queries the state again", async () => {
    vi.useFakeTimers();
    const { reconnection, queryAllZonesState, eiscp, availability } = await connected(1000);

    eiscp.connected = false;
    eiscp.emit("close");
    eiscp.emit("connectionLost");

    expect(availability).toHaveBeenCalledWith("TX-RZ50 192.168.2.103", false);
    expect(reconnection.hasScheduledReconnection("TX-RZ50 192.168.2.103")).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);

    expect(eiscp.connect).toHaveBeenCalledWith({ model: "TX-RZ50", host: "192.168.2.103", port: 60128 }, 100);
    expect(queryAllZonesState).toHaveBeenCalledWith("TX-RZ50 192.168.2.103", eiscp, "after scheduled reconnection");
    expect(reconnection.hasScheduledReconnection("TX-RZ50 192.168.2.103")).toBe(false);
  });

  it("skips the scheduled attempt when something else reconnected first (e.g. the Remote)", async () => {
    vi.useFakeTimers();
    const { queryAllZonesState, eiscp } = await connected(1000);

    eiscp.connected = false;
    eiscp.emit("connectionLost");
    eiscp.connected = true; // reconnected meanwhile
    await vi.advanceTimersByTimeAsync(1000);

    expect(eiscp.connect).not.toHaveBeenCalled();
    expect(queryAllZonesState).not.toHaveBeenCalled();
  });

  it("a plain close (our own disconnect) schedules nothing", async () => {
    const { reconnection, eiscp } = await connected(1000);

    eiscp.connected = false;
    eiscp.emit("close");

    expect(reconnection.hasScheduledReconnection("TX-RZ50 192.168.2.103")).toBe(false);
  });

  // The AVR keeps one connection per source address: setup's input-source probe connects from the Remote's address
  // too, so the AVR drops ours, and our reconnect would drop the probe before it got its answer.
  it("does not reconnect while setup's input-source probe talks to the AVR, and does once it is done", async () => {
    vi.useFakeTimers();
    const { manager, reconnection, eiscp } = await connected(1000);
    let probeDone: () => void = () => {};
    const probe = manager.whileReconnectHeld("TX-RZ50 192.168.2.103", () => new Promise<string>((resolve) => (probeDone = () => resolve("inputs"))));

    // The probe connects; the AVR drops our connection.
    eiscp.connected = false;
    eiscp.emit("connectionLost");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reconnection.hasScheduledReconnection("TX-RZ50 192.168.2.103")).toBe(false);
    expect(eiscp.connect).not.toHaveBeenCalled();

    probeDone();
    await expect(probe).resolves.toBe("inputs");
    expect(reconnection.hasScheduledReconnection("TX-RZ50 192.168.2.103")).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(eiscp.connect).toHaveBeenCalledTimes(1);
  });

  it("schedules nothing after the probe when our connection survived it", async () => {
    const { manager, reconnection } = await connected(1000);

    await manager.whileReconnectHeld("TX-RZ50 192.168.2.103", async () => "inputs");

    expect(reconnection.hasScheduledReconnection("TX-RZ50 192.168.2.103")).toBe(false);
  });
});
