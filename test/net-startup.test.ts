import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetStartup } from "../src/netStartup.js";

// Times as a TX-RZ50 showed them: from standby it reports power on 0.2–4.2 s after PWR01 and its NET status (NDS)
// 14–19 s after it; when it was already on, it takes a power-on at once and sends no NDS.
describe("NetStartup", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // An AVR that has sent NDS before, so it is known to end its start-up with it.
  const knownAvr = () => {
    const startup = new NetStartup();
    startup.netStatusReported();
    return startup;
  };

  const inStandby = () => {
    const startup = knownAvr();
    startup.powerReported("PWR", false);
    return startup;
  };

  it("is starting from a power-on in standby until the AVR reports NDS, however fast it reports power on", () => {
    const startup = inStandby();
    startup.powerOnSent();
    expect(startup.isStarting()).toBe(true);

    vi.advanceTimersByTime(200);
    startup.powerReported("PWR", true);
    vi.advanceTimersByTime(13_000);
    expect(startup.isStarting()).toBe(true);

    startup.netStatusReported();
    expect(startup.isStarting()).toBe(false);
  });

  it("does not wait after a power-on when the AVR is already on", () => {
    const startup = knownAvr();
    startup.powerReported("PWR", true);
    startup.powerOnSent();
    expect(startup.isStarting()).toBe(false);
  });

  it("does not wait when another zone is on", () => {
    const startup = inStandby();
    startup.powerReported("ZPW", true);
    startup.powerOnSent();
    expect(startup.isStarting()).toBe(false);
  });

  it("does not wait while the power state is unknown", () => {
    const startup = knownAvr();
    startup.powerOnSent();
    expect(startup.isStarting()).toBe(false);
  });

  it("never waits for an AVR that has not sent NDS", () => {
    const startup = new NetStartup();
    startup.powerReported("PWR", false);
    startup.powerOnSent();
    expect(startup.isStarting()).toBe(false);
  });

  it("stops waiting 30 s after the power-on when NDS does not come", () => {
    const startup = inStandby();
    startup.powerOnSent();
    vi.advanceTimersByTime(29_999);
    expect(startup.isStarting()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(startup.isStarting()).toBe(false);
  });

  it("counts the start-up from the first power-on: a repeated one does not extend it", () => {
    const startup = inStandby();
    startup.powerOnSent();
    vi.advanceTimersByTime(20_000);
    startup.powerOnSent();
    vi.advanceTimersByTime(10_000);
    expect(startup.isStarting()).toBe(false);
  });

  it("forgets the power state and a start-up on a new connection, but keeps knowing that the AVR sends NDS", () => {
    const startup = inStandby();
    startup.powerOnSent();
    startup.connected();
    expect(startup.isStarting()).toBe(false);
    startup.powerOnSent();
    expect(startup.isStarting()).toBe(false); // power state unknown

    startup.powerReported("PWR", false);
    startup.powerOnSent();
    expect(startup.isStarting()).toBe(true);
  });

  it("ready() resolves at once when not starting, otherwise when NDS comes", async () => {
    const startup = inStandby();
    await expect(startup.ready()).resolves.toBe(false);

    startup.powerOnSent();
    let done = false;
    const ready = startup.ready().then((waited) => {
      done = true;
      return waited;
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(done).toBe(false);

    startup.netStatusReported();
    await vi.advanceTimersByTimeAsync(100);
    await expect(ready).resolves.toBe(true);
  });
});
