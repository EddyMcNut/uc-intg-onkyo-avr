import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mod = await import("../src/reconnectionManager.js");
const { ReconnectionManager, DEFAULT_RECONNECTION_CONFIG } = mod as any;

function mockEiscp() {
  return {
    connect: vi.fn(),
    waitForConnect: vi.fn(),
    get connected() {
      return false;
    },
    disconnect: vi.fn(),
    abandonConnect: vi.fn()
  };
}

it("constructor uses default config when none provided", async () => {
  const rm = new ReconnectionManager();
  expect(rm.config.timeouts).toEqual([3000, 5000, 8000]);
  expect(rm.config.scheduleDelay).toBe(30000);
  expect(rm.config.firstDelay).toBe(3000);
});

it("constructor accepts custom config", async () => {
  const rm = new ReconnectionManager({ timeouts: [1000], scheduleDelay: 5000 });
  expect(rm.config.timeouts).toEqual([1000]);
  expect(rm.config.scheduleDelay).toBe(5000);
});

it("attemptReconnection returns success when connect + waitForConnect succeed on first attempt", async () => {
  const rm = new ReconnectionManager({ timeouts: [1000, 2000], scheduleDelay: 5000 });
  const eiscp = mockEiscp();
  eiscp.connect.mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 });
  eiscp.waitForConnect.mockResolvedValue(undefined);

  const result = await rm.attemptReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 });

  expect(result.success).toBe(true);
  expect(result.attempts).toBe(1);
  expect(eiscp.connect).toHaveBeenCalledTimes(1);
  expect(eiscp.connect).toHaveBeenCalledWith({ model: "M", host: "1.2.3.4", port: 60128 }, 1000);
  expect(eiscp.waitForConnect).toHaveBeenCalledWith(1000);
});

it("attemptReconnection returns failure when all attempts exhausted", async () => {
  const rm = new ReconnectionManager({ timeouts: [100, 100], scheduleDelay: 5000 });
  const eiscp = mockEiscp();
  eiscp.connect.mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 });
  eiscp.waitForConnect.mockRejectedValue(new Error("timeout"));

  const result = await rm.attemptReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 });

  expect(result.success).toBe(false);
  expect(result.attempts).toBe(2);
  expect(eiscp.connect).toHaveBeenCalledTimes(2);
});

it("hasScheduledReconnection returns false initially", async () => {
  const rm = new ReconnectionManager();
  expect(rm.hasScheduledReconnection("test")).toBe(false);
});

it("cancelScheduledReconnection returns false when no timer exists", async () => {
  const rm = new ReconnectionManager();
  expect(rm.cancelScheduledReconnection("nonexistent")).toBe(false);
});

it("cancelScheduledReconnection returns true when timer exists", async () => {
  const rm = new ReconnectionManager({ timeouts: [100], scheduleDelay: 60000 });
  const eiscp = mockEiscp();

  rm.scheduleReconnection(
    "M 1.2.3.4",
    eiscp,
    { model: "M", host: "1.2.3.4", port: 60128 },
    () => false,
    async () => {}
  );
  expect(rm.hasScheduledReconnection("M 1.2.3.4")).toBe(true);
  expect(rm.cancelScheduledReconnection("M 1.2.3.4")).toBe(true);
  expect(rm.hasScheduledReconnection("M 1.2.3.4")).toBe(false);
});

it("cancelAllScheduledReconnections clears all timers", async () => {
  const rm = new ReconnectionManager({ timeouts: [100], scheduleDelay: 60000 });
  const eiscp = mockEiscp();

  rm.scheduleReconnection(
    "avr1",
    eiscp,
    { model: "M1", host: "1.1.1.1", port: 60128 },
    () => false,
    async () => {}
  );
  rm.scheduleReconnection(
    "avr2",
    eiscp,
    { model: "M2", host: "2.2.2.2", port: 60128 },
    () => false,
    async () => {}
  );

  expect(rm.hasScheduledReconnection("avr1")).toBe(true);
  expect(rm.hasScheduledReconnection("avr2")).toBe(true);

  rm.cancelAllScheduledReconnections();

  expect(rm.hasScheduledReconnection("avr1")).toBe(false);
  expect(rm.hasScheduledReconnection("avr2")).toBe(false);
});

it("scheduleReconnection skips when shouldSkip returns true", async () => {
  vi.useFakeTimers();
  const rm = new ReconnectionManager({ timeouts: [100], scheduleDelay: 5000 });
  const eiscp = mockEiscp();
  const onReconnected = vi.fn();

  rm.scheduleReconnection(
    "M 1.2.3.4",
    eiscp,
    { model: "M", host: "1.2.3.4", port: 60128 },
    () => true, // skip
    onReconnected
  );

  await vi.advanceTimersByTimeAsync(6000);

  expect(eiscp.connect).not.toHaveBeenCalled();
  expect(onReconnected).not.toHaveBeenCalled();
  expect(rm.hasScheduledReconnection("M 1.2.3.4")).toBe(false);
  vi.useRealTimers();
});

it("scheduleReconnection calls onReconnected on success", async () => {
  vi.useFakeTimers();
  const rm = new ReconnectionManager({ timeouts: [100], scheduleDelay: 5000 });
  const eiscp = mockEiscp();
  eiscp.connect.mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 });
  eiscp.waitForConnect.mockResolvedValue(undefined);
  const onReconnected = vi.fn();

  rm.scheduleReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 }, () => false, onReconnected);

  await vi.advanceTimersByTimeAsync(6000);

  expect(eiscp.connect).toHaveBeenCalled();
  expect(onReconnected).toHaveBeenCalledWith("M 1.2.3.4");
  expect(rm.hasScheduledReconnection("M 1.2.3.4")).toBe(false);
  vi.useRealTimers();
});

it("scheduleReconnection reschedules on failure", async () => {
  vi.useFakeTimers();
  const rm = new ReconnectionManager({ timeouts: [100], scheduleDelay: 5000 });
  const eiscp = mockEiscp();
  eiscp.connect.mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 });
  eiscp.waitForConnect.mockRejectedValue(new Error("timeout"));
  const onReconnected = vi.fn();

  rm.scheduleReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 }, () => false, onReconnected);

  // First scheduled attempt fires
  await vi.advanceTimersByTimeAsync(6000);
  expect(eiscp.connect).toHaveBeenCalledTimes(1);
  expect(onReconnected).not.toHaveBeenCalled();
  // Should have rescheduled - timer should still exist
  expect(rm.hasScheduledReconnection("M 1.2.3.4")).toBe(true);
  vi.useRealTimers();
});

it("does not leak callback failures as unhandled rejections", async () => {
  vi.useFakeTimers();
  const rm = new ReconnectionManager({ timeouts: [100], scheduleDelay: 5000 });
  const eiscp = mockEiscp();
  eiscp.connect.mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 });
  eiscp.waitForConnect.mockResolvedValue(undefined);
  const onReconnected = vi.fn().mockRejectedValue(new Error("state refresh failed"));

  rm.scheduleReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 }, () => false, onReconnected);

  await vi.advanceTimersByTimeAsync(6000);
  expect(onReconnected).toHaveBeenCalledOnce();
  expect(rm.hasScheduledReconnection("M 1.2.3.4")).toBe(true);
  rm.cancelAllScheduledReconnections();
  vi.useRealTimers();
});

describe("cancelling a scheduled reconnection that already started (Remote enters standby during the attempt)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // An attempt that hangs in waitForConnect until the test lets it fail or succeed.
  function hangingEiscp() {
    const eiscp = mockEiscp();
    const pending: { resolve: () => void; reject: (err: Error) => void }[] = [];
    eiscp.connect.mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 });
    eiscp.waitForConnect.mockImplementation(() => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })));
    return { eiscp, pending };
  }

  for (const cancel of ["cancelAllScheduledReconnections", "cancelScheduledReconnection"] as const) {
    it(`${cancel}: a failing attempt neither tries again nor schedules the next one`, async () => {
      const rm = new ReconnectionManager({ timeouts: [1000, 1000, 1000], scheduleDelay: 5000 });
      const { eiscp, pending } = hangingEiscp();
      const onReconnected = vi.fn();
      rm.scheduleReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 }, () => false, onReconnected);

      await vi.advanceTimersByTimeAsync(5000); // timer fires, first attempt is waiting
      expect(eiscp.connect).toHaveBeenCalledTimes(1);
      rm[cancel]("M 1.2.3.4");
      pending[0].reject(new Error("closed"));
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect(eiscp.connect).toHaveBeenCalledTimes(1);
      expect(rm.hasScheduledReconnection("M 1.2.3.4")).toBe(false);
      expect(onReconnected).not.toHaveBeenCalled();
    });
  }

  it("a succeeding attempt does not run the reconnected callback (no state queries after the cancel)", async () => {
    const rm = new ReconnectionManager({ timeouts: [1000], scheduleDelay: 5000 });
    const { eiscp, pending } = hangingEiscp();
    const onReconnected = vi.fn();
    rm.scheduleReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 }, () => false, onReconnected);

    await vi.advanceTimersByTimeAsync(5000);
    rm.cancelAllScheduledReconnections();
    pending[0].resolve();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(onReconnected).not.toHaveBeenCalled();
    expect(rm.hasScheduledReconnection("M 1.2.3.4")).toBe(false);
  });

  it("a reconnection scheduled after the cancel runs normally", async () => {
    const rm = new ReconnectionManager({ timeouts: [1000], scheduleDelay: 5000 });
    const eiscp = mockEiscp();
    eiscp.connect.mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 });
    eiscp.waitForConnect.mockResolvedValue(undefined);
    const onReconnected = vi.fn();
    rm.cancelAllScheduledReconnections();
    rm.scheduleReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 }, () => false, onReconnected);

    await vi.advanceTimersByTimeAsync(5000);

    expect(onReconnected).toHaveBeenCalledWith("M 1.2.3.4");
  });
});

it("default schedule: first attempt after 3 s, then 30, 60, 120, 240 s and at most 5 minutes", async () => {
  vi.useFakeTimers();
  try {
    const rm = new ReconnectionManager();
    const eiscp = mockEiscp();
    eiscp.connect.mockResolvedValue({ model: "M", host: "1.2.3.4", port: 60128 });
    eiscp.waitForConnect.mockRejectedValue(new Error("unreachable"));
    const attemptsAt: number[] = [];
    const start = Date.now();
    eiscp.connect.mockImplementation(async () => {
      attemptsAt.push(Date.now() - start);
      return { model: "M", host: "1.2.3.4", port: 60128 };
    });
    rm.scheduleReconnection("M 1.2.3.4", eiscp, { model: "M", host: "1.2.3.4", port: 60128 }, () => false, vi.fn());

    await vi.advanceTimersByTimeAsync(20 * 60_000);

    // Each scheduled run makes three attempts (timeouts 3 + 5 + 8 s). They are rejected at once here, as with an
    // unreachable host, so each attempt still waits out its timeout before the next: 0, 3 and 8 s into the run.
    expect(attemptsAt.slice(0, 3).map((t) => t - attemptsAt[0])).toEqual([0, 3000, 8000]);
    // The next run is scheduled when a run is over, 8 s after its first attempt; keep the first attempt of each run.
    const runs = attemptsAt.filter((_, i) => i % 3 === 0);
    const gaps = runs.map((t, i) => t - (i === 0 ? 0 : runs[i - 1] + 8000));
    expect(gaps.slice(0, 7)).toEqual([3000, 30000, 60000, 120000, 240000, 240000, 240000]);
    rm.cancelAllScheduledReconnections();
  } finally {
    vi.useRealTimers();
  }
});
