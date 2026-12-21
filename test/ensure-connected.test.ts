import { testAvrContexts } from "./helpers/contexts.js";
import { testConfigStore } from "./helpers/configStore.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConnectionManager from "../src/connectionManager.js";
import { ReconnectionManager } from "../src/reconnectionManager.js";

// Everything that needs the connection of an AVR back (the Remote connecting or waking, a subscription, a command)
// goes through ConnectionManager.ensureConnected.
const AVR = "TX-RZ50 192.168.2.103";
const ENTITY = `${AVR} main`;

function setup() {
  let reachable = false;
  const eiscp = {
    connected: false,
    connect: vi.fn(async () => ({ model: "TX-RZ50" })),
    // An unreachable host fails at once.
    waitForConnect: vi.fn(async () => {
      if (!reachable) throw new Error("connect EHOSTDOWN");
      eiscp.connected = true;
    }),
    abandonConnect: vi.fn(),
    disconnect: vi.fn()
  };
  const reconnection = new ReconnectionManager();
  const queryAllZones = vi.fn(async () => {});
  const manager = new ConnectionManager(reconnection, queryAllZones, testAvrContexts, testConfigStore);
  const avrConfig = { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" };
  manager.setPhysicalConnection(AVR, { eiscp, commandReceiver: {}, avrConfig } as never);
  return { manager, reconnection, eiscp, queryAllZones, setReachable: () => (reachable = true) };
}

describe("ConnectionManager.ensureConnected", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("does nothing when the connection is up", async () => {
    const { manager, eiscp, queryAllZones } = setup();
    eiscp.connected = true;
    await expect(manager.ensureConnected(AVR, "test")).resolves.toBe(true);
    await expect(manager.ensureConnectedForCommand(AVR, ENTITY)).resolves.toBe(true);
    expect(eiscp.connect).not.toHaveBeenCalled();
    expect(queryAllZones).not.toHaveBeenCalled();
  });

  it("returns false for an AVR without a connection", async () => {
    const { manager } = setup();
    await expect(manager.ensureConnected("other 1.2.3.4", "test")).resolves.toBe(false);
  });

  it("a wake, a subscription and a command at the same time share one connection and one state query", async () => {
    const { manager, reconnection, eiscp, queryAllZones, setReachable } = setup();
    setReachable();
    const results = await Promise.all([manager.ensureConnected(AVR, "Remote connect"), manager.ensureConnected(AVR, "subscription"), manager.ensureConnectedForCommand(AVR, ENTITY)]);
    expect(results).toEqual([true, true, true]);
    expect(eiscp.connect).toHaveBeenCalledOnce();
    expect(queryAllZones).toHaveBeenCalledOnce();
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(false);
  });

  it("a command that brings the connection back does not wait for the state query, but it is sent", async () => {
    const { manager, queryAllZones, setReachable } = setup();
    setReachable();
    let queried = () => {};
    queryAllZones.mockImplementation(() => new Promise<void>((resolve) => (queried = resolve)));
    await expect(manager.ensureConnectedForCommand(AVR, ENTITY)).resolves.toBe(true);
    expect(queryAllZones).toHaveBeenCalledOnce();

    let done = false;
    const waiting = manager.stateQueried(AVR).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    queried();
    await waiting;
  });

  it("a command keeps trying quickly and gives up after about 8 s; retries go on after that", async () => {
    const { manager, reconnection, eiscp } = setup();
    const start = Date.now();
    let answeredAfter = 0;
    const command = manager.ensureConnectedForCommand(AVR, ENTITY).finally(() => (answeredAfter = Date.now() - start));
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(command).resolves.toBe(false);
    expect(answeredAfter).toBe(8000);
    expect(eiscp.connect.mock.calls.length).toBeGreaterThanOrEqual(15);
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(true);
  });

  it("a command speeds up a round that is waiting for its next attempt", async () => {
    const { manager, setReachable } = setup();
    const wake = manager.ensureConnected(AVR, "Remote connect");
    await vi.advanceTimersByTimeAsync(3200); // the second attempt just failed, the third would come at 8 s
    const command = manager.ensureConnectedForCommand(AVR, ENTITY);
    await vi.advanceTimersByTimeAsync(300);
    setReachable(); // the Remote's Wi-Fi is back
    await vi.advanceTimersByTimeAsync(1000);
    await expect(Promise.race([command, Promise.resolve("still waiting")])).resolves.toBe(true);
    await expect(wake).resolves.toBe(true);
  });

  it("a failed command leaves a retry that was already scheduled as it is", async () => {
    const { manager, reconnection } = setup();
    const first = manager.ensureConnected(AVR, "Remote connect");
    await vi.advanceTimersByTimeAsync(8100);
    await first;
    const schedule = vi.spyOn(reconnection, "scheduleReconnection");
    const second = manager.ensureConnected(AVR, "subscription");
    await vi.advanceTimersByTimeAsync(2500); // before the scheduled attempt (3 s)
    expect(schedule).not.toHaveBeenCalled();
    reconnection.cancelAllScheduledReconnections();
    await vi.advanceTimersByTimeAsync(10_000);
    await second;
  });

  it("a failed command starts the retries over, so an AVR that is back soon is not missed for half a minute", async () => {
    const { manager, eiscp, setReachable } = setup();
    const first = manager.ensureConnected(AVR, "Remote connect");
    await vi.advanceTimersByTimeAsync(8100); // failed; the first retry is scheduled in 3 s
    await first;
    const command = manager.ensureConnectedForCommand(AVR, ENTITY); // that retry falls in this command's attempts
    await vi.advanceTimersByTimeAsync(9000);
    await expect(command).resolves.toBe(false);
    setReachable();
    await vi.advanceTimersByTimeAsync(3000);
    expect(eiscp.connected).toBe(true);
  });

  it("stops when the Remote enters standby, also for a command that waits", async () => {
    const { manager, reconnection, eiscp } = setup();
    const command = manager.ensureConnectedForCommand(AVR, ENTITY);
    await vi.advanceTimersByTimeAsync(1200);
    manager.cancelAllScheduledReconnections();
    const attempts = eiscp.connect.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await expect(command).resolves.toBe(false);
    expect(eiscp.connect).toHaveBeenCalledTimes(attempts);
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(false);
  });
});
