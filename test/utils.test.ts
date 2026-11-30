import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

describe("utils", () => {
  let mod: any;

  beforeAll(async () => {
    mod = await import("../src/utils.js");
  });

  describe("delay", () => {
    it("resolves after given ms", async () => {
      const start = Date.now();
      await mod.delay(5);
      expect(Date.now() - start).toBeGreaterThanOrEqual(4);
    });
  });

  describe("toHex", () => {
    it("formats number as uppercase hex with padding", () => {
      expect(mod.toHex(255, 4)).toBe("00FF");
    });

    it("handles zero", () => {
      expect(mod.toHex(0, 2)).toBe("00");
    });

    it("handles large width", () => {
      expect(mod.toHex(16, 6)).toBe("000010");
    });
  });

  describe("ensureEiscpConnected", () => {
    beforeAll(() => {
      vi.useFakeTimers();
    });

    afterAll(() => {
      vi.useRealTimers();
    });

    it("gives up after the command deadline (about 8 s) when the AVR stays unreachable", async () => {
      const eiscp = {
        connected: false,
        connect: vi.fn().mockResolvedValue(undefined),
        waitForConnect: vi.fn().mockRejectedValue(new Error("not connected"))
      };
      const start = Date.now();
      let done = false;
      const promise = mod.ensureEiscpConnected(eiscp, { host: "1.2.3.4" }, "testId", "test").finally(() => (done = true));

      await vi.advanceTimersByTimeAsync(7_000);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);

      expect(await promise).toBe(false);
      expect(Date.now() - start).toBeLessThanOrEqual(9_000);
      expect(eiscp.connect.mock.calls.length).toBeGreaterThan(1); // keeps trying actively, not only waiting
    });

    it("succeeds once the network is back within the deadline (Remote just woke up, Wi-Fi reconnecting)", async () => {
      let networkUp = false;
      setTimeout(() => (networkUp = true), 3_000);
      const eiscp = {
        connected: false,
        connect: vi.fn().mockResolvedValue(undefined),
        waitForConnect: vi.fn(async () => {
          if (!networkUp) throw new Error("ENETUNREACH");
        })
      };

      const promise = mod.ensureEiscpConnected(eiscp, { host: "1.2.3.4" }, "testId", "test");
      await vi.advanceTimersByTimeAsync(4_000);

      expect(await promise).toBe(true);
    });

    it("returns at once when already connected", async () => {
      const eiscp = { connected: true, connect: vi.fn(), waitForConnect: vi.fn() };

      expect(await mod.ensureEiscpConnected(eiscp, { host: "1.2.3.4" }, "testId", "test")).toBe(true);
      expect(eiscp.connect).not.toHaveBeenCalled();
    });
  });
});
