import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SetupInputSourceProbe } from "../src/setupInputSourceProbe.js";

class FakeEiscpDriver extends EventEmitter {
  disconnect = vi.fn();
  discover = vi.fn();
  connect = vi.fn();
  waitForConnect = vi.fn();
  command = vi.fn();
}

describe("SetupInputSourceProbe", () => {
  it("returns unavailable and disconnects when connection fails", async () => {
    const driver = new FakeEiscpDriver();
    driver.connect.mockResolvedValue(false);
    const probe = new SetupInputSourceProbe(() => driver as never);

    await expect(probe.query("TX-RZ50", "192.168.1.20", 60128)).resolves.toEqual({
      inputs: [],
      available: false,
      model: "TX-RZ50",
      ip: "192.168.1.20",
      port: 60128
    });
    expect(driver.disconnect).toHaveBeenCalledOnce();
    expect(driver.command).not.toHaveBeenCalled();
  });

  it("returns unavailable when discovery finds no AVR", async () => {
    const driver = new FakeEiscpDriver();
    driver.discover.mockResolvedValue([]);
    const probe = new SetupInputSourceProbe(() => driver as never);

    await expect(probe.query("", "", 60128)).resolves.toEqual({ inputs: [], available: false });
    expect(driver.discover).toHaveBeenCalledWith({ address: "255.255.255.255", timeout: 3, devices: 1 });
    expect(driver.disconnect).toHaveBeenCalledOnce();
  });

  describe("sound settings", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    // An AVR that answers the given queries; a command without an entry stays unanswered.
    function answeringDriver(answers: Record<string, unknown>) {
      const driver = new FakeEiscpDriver();
      driver.connect.mockResolvedValue(true);
      driver.command.mockImplementation(async ({ command }: { command: string }) => {
        if (command === "avr-info") return void setTimeout(() => driver.emit("data", { command: "avr-info" }), 0);
        if (Object.hasOwn(answers, command)) setTimeout(() => driver.emit("data", { command, argument: answers[command] }), 50);
      });
      return driver;
    }

    async function run(driver: FakeEiscpDriver) {
      vi.useFakeTimers();
      const result = new SetupInputSourceProbe(() => driver as never).query("TX-RZ50", "192.168.1.20", 60128);
      await vi.advanceTimersByTimeAsync(20_000);
      return result;
    }

    it("tells an answered setting as present and an unanswered one as absent; N/A tells nothing", async () => {
      const driver = answeringDriver({
        "system-power": "on",
        "music-optimizer": "on",
        "cinema-filter": undefined, // the parser's form of N/A
        "loudness-management": "off",
        "dolby-volume": ["low", "on"],
        "late-night": undefined
      });

      const result = await run(driver);

      expect(result.soundSettings).toEqual({
        "music-optimizer": true,
        "audyssey-dynamic-eq": false,
        "loudness-management": true,
        "dolby-volume": true,
        "audyssey-dynamic-volume": false
      });
      expect(driver.listenerCount("data")).toBe(1); // only the probe's own avr-info listener is left
    });

    it("does not ask while the AVR is in standby", async () => {
      const driver = answeringDriver({ "system-power": "standby" });

      const result = await run(driver);

      expect(result.soundSettings).toBeUndefined();
      expect(driver.command.mock.calls.map(([call]) => call.command)).toEqual(["avr-info", "system-power"]);
    });
  });
});
