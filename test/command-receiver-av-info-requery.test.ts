import { testMediaBrowser } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { testConfigStore } from "./helpers/configStore.js";
import { AV_INFO_REQUERY_DELAY, AV_INFO_REQUERY_MAX } from "../src/constants.js";

// The re-query after a transient audio format ('N/A', 'unknown', ...). Found on a TX-RZ50 (recording 2026-11-22):
// NET sources report 'N/A' for as long as they play, and every 'N/A' reply scheduled the next query, so 1.0.0 kept
// sending IFAQSTN + IFVQSTN every 4 s for as long as a NET source played.

const ENTITY = "TX-RZ50 1.2.3.4 main";

async function makeReceiver() {
  const { CommandReceiver } = (await import("../src/commandReceiver.js")) as any;
  const driverMock = { updateEntityAttributes: vi.fn(), getConfigDirPath: vi.fn() };
  const config = { avrs: [{ model: "TX-RZ50", ip: "1.2.3.4", zone: "main", volumeScale: 100 }], model: "TX-RZ50", ip: "1.2.3.4" };
  const eiscpMock = { on: vi.fn(), command: vi.fn().mockResolvedValue(undefined), raw: vi.fn() };
  const avrStateApiMock = {
    getSubSource: vi.fn(() => "unknown"),
    setSource: vi.fn(),
    getSource: vi.fn().mockReturnValue("unknown"),
    getAudioFormat: vi.fn().mockReturnValue("unknown"),
    isEntityOn: vi.fn().mockReturnValue(true),
    getEntitiesByPhysicalAvrAndSource: vi.fn().mockReturnValue([])
  };
  const receiver = new CommandReceiver(driverMock, config, eiscpMock, avrStateApiMock, testAvrContexts, testMediaBrowser(avrStateApiMock), testConfigStore);
  return { receiver, eiscpMock };
}

// Feed an IFA value the way the IFA handler does, and let the scheduled re-query (if any) fire.
async function ifa(receiver: any, value: string): Promise<void> {
  receiver.maybeScheduleAvInfoRequery(value, "main");
  await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);
}

const audioQueries = (eiscpMock: any) => eiscpMock.command.mock.calls.filter(([c]: any[]) => c.command === "audio-information").length;

describe("AV info re-query after a transient format", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-queries audio and video info once the delay has passed", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    receiver.maybeScheduleAvInfoRequery("N/A", "main");
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY - 1);
    expect(eiscpMock.command).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(eiscpMock.command).toHaveBeenCalledWith({ zone: "main", command: "audio-information", args: "query" });
    expect(eiscpMock.command).toHaveBeenCalledWith({ zone: "main", command: "video-information", args: "query" });
  });

  it("stops after AV_INFO_REQUERY_MAX re-queries when every reply stays 'N/A' (NET source)", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    for (let i = 0; i < AV_INFO_REQUERY_MAX + 5; i++) await ifa(receiver, "N/A");

    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);
  });

  it("a burst of 'N/A' frames before the timer fires counts as one re-query", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    for (let i = 0; i < 10; i++) receiver.maybeScheduleAvInfoRequery("N/A", "main");
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);

    expect(audioQueries(eiscpMock)).toBe(1);
    for (let i = 0; i < AV_INFO_REQUERY_MAX + 2; i++) await ifa(receiver, "N/A");
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);
  });

  it("a known format cancels a pending re-query and allows new ones later", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    for (let i = 0; i < AV_INFO_REQUERY_MAX; i++) await ifa(receiver, "N/A");
    receiver.maybeScheduleAvInfoRequery("N/A", "main"); // limit reached: nothing scheduled
    await ifa(receiver, "PCM");
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);

    receiver.maybeScheduleAvInfoRequery("unknown", "main");
    await ifa(receiver, "Dolby Atmos"); // arrives within the delay: the pending re-query is cancelled
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);

    await ifa(receiver, "N/A");
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX + 1);
  });

  it("an input change allows new re-queries after the limit was reached", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    for (let i = 0; i < AV_INFO_REQUERY_MAX + 1; i++) await ifa(receiver, "N/A");
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);

    const update = { command: "input-selector", argument: ["dab"], zone: "main", iscpCommand: "SLI33", host: "1.2.3.4", port: 60128, model: "TX-RZ50" };
    await receiver.eventHandlers["input-selector"](update, ENTITY, "main");
    await ifa(receiver, "N/A");

    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX + 1);
  });

  it("cleanup cancels a pending re-query", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    receiver.maybeScheduleAvInfoRequery("N/A", "main");
    receiver.cleanup();
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY * 2);

    expect(eiscpMock.command).not.toHaveBeenCalled();
  });
});
