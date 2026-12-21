import { testAvrContexts } from "./helpers/contexts.js";
import { testConfigStore } from "./helpers/configStore.js";
import { EventEmitter } from "node:events";
import net from "net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EiscpDriver from "../src/eiscp.js";
import ConnectionManager from "../src/connectionManager.js";
import { ReconnectionManager } from "../src/reconnectionManager.js";
import ConnectCoordinator from "../src/connectCoordinator.js";
import SubscriptionHandler from "../src/subscriptionHandler.js";
import { AvrStateQueryService } from "../src/avrStateQuery.js";

// Reconnecting to an AVR that cannot be reached (network cable out, mains off): every attempt fails, often at once
// ("host down"), and the Remote keeps (re)connecting and subscribing meanwhile.

const AVR = "TX-RZ50 192.168.2.103";

// A socket that never connects by itself; the test decides when it times out, fails or closes.
class PendingSocket extends EventEmitter {
  timeoutMs: number | undefined;
  destroyed = false;
  setTimeout(ms: number) {
    this.timeoutMs = ms;
    return this;
  }
  destroy() {
    if (this.destroyed) return this;
    this.destroyed = true;
    setImmediate(() => this.emit("close"));
    return this;
  }
  write() {
    return true;
  }
}

describe("EiscpDriver connection attempts", () => {
  afterEach(() => vi.restoreAllMocks());

  function driverWithPendingSockets() {
    const sockets: PendingSocket[] = [];
    vi.spyOn(net, "connect").mockImplementation((() => {
      const socket = new PendingSocket();
      sockets.push(socket);
      return socket;
    }) as never);
    const driver = new EiscpDriver({ model: "TX-RZ50", host: "192.168.2.103", port: 60128 }, testAvrContexts, testConfigStore);
    return { driver, sockets };
  }

  it("bounds the connection establishment by the timeout of the attempt", async () => {
    const { driver, sockets } = driverWithPendingSockets();

    await driver.connect(undefined, 8000);

    expect(sockets[0].timeoutMs).toBe(8000);
  });

  it("an abandoned attempt does not cut off the next one", async () => {
    const { driver, sockets } = driverWithPendingSockets();
    const closes = vi.fn();
    driver.on("close", closes);

    await driver.connect(undefined, 3000);
    driver.abandonConnect();
    await driver.connect(undefined, 5000);
    const next = driver.waitForConnect(5000);
    // The abandoned socket reports its timeout and close only now.
    sockets[0].emit("timeout");
    sockets[0].emit("error", new Error("connect EHOSTDOWN"));
    await new Promise((resolve) => setImmediate(resolve));

    expect(sockets).toHaveLength(2);
    expect(closes).not.toHaveBeenCalled();
    sockets[1].emit("connect");
    await expect(next).resolves.toBeUndefined();
    expect(driver.connected).toBe(true);
    driver.disconnect();
  });

  it("tells a failed attempt apart from a dropped connection in its close event", async () => {
    const { driver, sockets } = driverWithPendingSockets();
    const closes: unknown[] = [];
    driver.on("close", (wasConnected) => closes.push(wasConnected));

    await driver.connect();
    sockets[0].destroy();
    await new Promise((resolve) => setImmediate(resolve));
    await driver.connect();
    sockets[1].emit("connect");
    sockets[1].destroy();
    await new Promise((resolve) => setImmediate(resolve));

    expect(closes).toEqual([false, true]);
  });
});

// A driver stand-in for an unreachable AVR: connect() starts an attempt, waitForConnect() fails at once.
class UnreachableEiscp extends EventEmitter {
  connected = false;
  connect = vi.fn(async () => ({ model: "TX-RZ50", host: "192.168.2.103", port: 60128 }));
  waitForConnect = vi.fn(async () => {
    this.emit("close", false);
    throw new Error("connect EHOSTDOWN");
  });
  abandonConnect = vi.fn();
  disconnect = vi.fn();
  updateConfig = vi.fn();
}

async function setUp() {
  const reconnection = new ReconnectionManager({ timeouts: [3000, 5000, 8000], scheduleDelay: 30_000, firstDelay: 3000 });
  const eiscp = new UnreachableEiscp();
  // Connected at first, so createAndConnect sets up the listeners without a failed attempt of its own.
  eiscp.connected = true;
  eiscp.waitForConnect.mockResolvedValueOnce(undefined as never);
  const availability = vi.fn();
  const manager = new ConnectionManager(
    reconnection,
    vi.fn(async () => {}),
    testAvrContexts,
    testConfigStore,
    {
      createEiscpDriver: (() => eiscp) as never,
      onAvailabilityChange: availability
    }
  );
  const avrConfig = { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" } as never;
  await manager.createAndConnect(AVR, avrConfig, () => ({ setupEiscpListener: vi.fn(), updateConfig: vi.fn() }) as never);
  eiscp.connect.mockClear();
  return { reconnection, eiscp, availability, manager };
}

describe("reconnecting while the AVR cannot be reached", () => {
  afterEach(() => vi.useRealTimers());

  it("waits out each attempt's timeout before the next attempt, also when an attempt fails at once", async () => {
    vi.useFakeTimers();
    const { manager, eiscp } = await setUp();
    eiscp.connected = false;
    const startedAt: number[] = [];
    eiscp.connect.mockImplementation(async () => {
      startedAt.push(Date.now());
      return { model: "TX-RZ50", host: "192.168.2.103", port: 60128 };
    });

    const round = manager.ensureConnected(AVR, "test");
    await vi.advanceTimersByTimeAsync(10_000); // before the first scheduled retry

    await expect(round).resolves.toBe(false);
    expect(startedAt.map((t) => t - startedAt[0])).toEqual([0, 3000, 8000]);
    expect(eiscp.connect.mock.calls.map((call) => (call as unknown[])[1])).toEqual([3000, 5000, 8000]);
    expect(eiscp.abandonConnect).toHaveBeenCalledTimes(3);
  });

  it("callers that come while a round runs get its result instead of starting their own", async () => {
    vi.useFakeTimers();
    const { manager, eiscp } = await setUp();
    eiscp.connected = false;

    const rounds = [manager.ensureConnected(AVR, "test"), manager.ensureConnected(AVR, "test"), manager.ensureConnected(AVR, "test")];
    await vi.advanceTimersByTimeAsync(10_000); // before the first scheduled retry

    for (const round of rounds) await expect(round).resolves.toBe(false);
    expect(eiscp.connect).toHaveBeenCalledTimes(3);
  });

  it("reports the AVR unavailable once per outage, not after every failed attempt", async () => {
    vi.useFakeTimers();
    const { manager, eiscp, availability } = await setUp();
    availability.mockClear();

    eiscp.connected = false;
    eiscp.emit("close", true);
    const round = manager.ensureConnected(AVR, "test");
    await vi.advanceTimersByTimeAsync(20_000);
    await round;
    expect(availability.mock.calls).toEqual([[AVR, false]]);

    eiscp.emit("connect");
    eiscp.emit("close", true);
    expect(availability.mock.calls).toEqual([
      [AVR, false],
      [AVR, true],
      [AVR, false]
    ]);
  });

  // The Remote may connect, subscribe all entities and disconnect again many times per second (seen after a Remote
  // reboot). Each connect asks for a reconnect and each subscribed entity did so as well.
  it("a Remote that reconnects again and again does not multiply the connection attempts", async () => {
    vi.useFakeTimers();
    const { manager, reconnection, eiscp } = await setUp();
    const zone = `${AVR} main-${Date.now()}`;
    const instances = new Map([[zone, { config: { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main", queueThreshold: 100 } }]]);
    const subscriptions = new SubscriptionHandler(manager, instances as never, new AvrStateQueryService());
    const entities = ["", "_volume_sensor", "_mute_sensor", "_source_sensor", "_input_selector", "_tuner_presets", "_remote", "_listening_mode"].map((suffix) => `${zone}${suffix}`);

    // The connection dropped earlier; its reconnect waits for its timer.
    eiscp.connected = false;
    eiscp.emit("close", true);
    eiscp.emit("connectionLost");
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(true);

    // 20 Remote connects within a second: each subscribes all entities, one after the other, and connects.
    const remoteConnects: Promise<unknown>[] = [];
    for (let i = 0; i < 20; i++) {
      remoteConnects.push(
        (async () => {
          for (const entity of entities) await subscriptions.handle(entity);
        })()
      );
      remoteConnects.push(manager.ensureConnected(AVR, "test"));
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all(remoteConnects);

    // One round of three attempts (from the first Remote connect) plus the scheduled one that was already waiting.
    expect(eiscp.connect.mock.calls.length).toBeLessThanOrEqual(6);
    reconnection.cancelAllScheduledReconnections();
  });
});

// The Remote wakes up (or connects) while the AVR cannot be reached.
describe("Remote wakes while the AVR cannot be reached", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const avr = (ip: string) => ({ model: "TX-RZ50", ip, port: 60128, zone: "main" });

  async function wake(avrs = [avr("192.168.2.103")]) {
    const { manager, reconnection, eiscp } = await setUp();
    eiscp.connected = false;
    const coordinator = new ConnectCoordinator(
      manager,
      new Map(),
      vi.fn(async () => {})
    );
    const connect = () =>
      coordinator.connect(
        { avrs } as never,
        () => () => ({ setupEiscpListener: vi.fn(), updateConfig: vi.fn() }) as never,
        () => ({ updateConfig: vi.fn() }) as never
      );
    return { manager, reconnection, eiscp, connect, connecting: connect() };
  }

  it("the Remote's connect is over at once, the AVR connects in the background", async () => {
    const { reconnection, eiscp, connecting } = await wake();
    let done = false;
    void connecting.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(eiscp.connect).toHaveBeenCalledOnce();
    reconnection.cancelAllScheduledReconnections();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
  });

  it("retries every quarter second right after the wake, so a network that is back soon is used at once", async () => {
    const { reconnection, eiscp } = await wake();
    await vi.advanceTimersByTimeAsync(1100); // the Remote's Wi-Fi is not back yet
    expect(eiscp.connect).toHaveBeenCalledTimes(5);
    eiscp.waitForConnect.mockImplementation((async () => {
      eiscp.connected = true;
    }) as never);
    await vi.advanceTimersByTimeAsync(250);
    expect(eiscp.connected).toBe(true);
    expect(eiscp.connect).toHaveBeenCalledTimes(6);
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(false);
  });

  it("keeps retrying after the quick attempts failed, until the AVR is back", async () => {
    const { reconnection, eiscp } = await wake();
    await vi.advanceTimersByTimeAsync(8500);
    const quickAttempts = eiscp.connect.mock.calls.length;
    expect(quickAttempts).toBeGreaterThanOrEqual(15);
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(true);

    eiscp.waitForConnect.mockImplementation((async () => {
      eiscp.connected = true;
    }) as never);
    await vi.advanceTimersByTimeAsync(3000);
    expect(eiscp.connect).toHaveBeenCalledTimes(quickAttempts + 1);
    expect(eiscp.connected).toBe(true);

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(eiscp.connect).toHaveBeenCalledTimes(quickAttempts + 1);
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(false);
  });

  it("stops when the Remote enters standby during the quick attempts", async () => {
    const { manager, reconnection, eiscp } = await wake();
    await vi.advanceTimersByTimeAsync(1000);
    manager.cancelAllScheduledReconnections();
    const attempts = eiscp.connect.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);

    expect(eiscp.connect).toHaveBeenCalledTimes(attempts);
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(false);
  });

  it("starts over after a standby and a new wake that follow each other during the quick attempts", async () => {
    const { manager, reconnection, eiscp, connect } = await wake();
    await vi.advanceTimersByTimeAsync(1000);
    manager.cancelAllScheduledReconnections();
    const beforeStandby = eiscp.connect.mock.calls.length;
    await connect();
    await vi.advanceTimersByTimeAsync(8500);

    expect(eiscp.connect.mock.calls.length - beforeStandby).toBeGreaterThanOrEqual(15);
    expect(reconnection.hasScheduledReconnection(AVR)).toBe(true);
    reconnection.cancelAllScheduledReconnections();
  });
});
