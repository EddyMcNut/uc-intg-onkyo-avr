import { testMediaBrowser } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { testConfigStore } from "./helpers/configStore.js";
import { AV_INFO_REQUERY_DELAY, AV_INFO_REQUERY_MAX, AV_INFO_REQUERY_PLAYBACK_DELAY } from "../src/constants.js";

// The re-query after a transient audio format ('N/A', 'unknown', ...). On a TX-RZ50 NET sources report 'N/A' for as
// long as they play; when every 'N/A' reply scheduled the next query, IFAQSTN + IFVQSTN went out every 4 s for as long
// as a NET source played.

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
  return { receiver, eiscpMock, avrStateApiMock };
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

  // TuneIn activity: SLI2B, IFAQSTN → 'N/A' (the stream is not playing yet), then the AVR's answer to SLIQSTN: SLI2B
  // again. That same-input answer cancelled the re-query, so the sensor stayed 'N/A'.
  it("the AVR repeating the current input does not cancel a pending re-query", async () => {
    const { receiver, eiscpMock, avrStateApiMock } = await makeReceiver();
    avrStateApiMock.getSource.mockReturnValue("net");

    receiver.maybeScheduleAvInfoRequery("N/A", "main");
    const sameInput = { command: "input-selector", argument: ["net"], zone: "main", iscpCommand: "SLI2B", host: "1.2.3.4", port: 60128, model: "TX-RZ50" };
    await receiver.eventHandlers["input-selector"](sameInput, ENTITY, "main");
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);

    expect(audioQueries(eiscpMock)).toBe(1);
  });

  // The AVR reports 'NETWORK' only once the stream plays, and sends no IFA by itself then. A station chosen after
  // the re-queries of the input switch were used up left the sensor at 'N/A'.
  it("the start of playback re-queries a transient format, once per start", async () => {
    const { receiver, eiscpMock } = await makeReceiver();
    for (let i = 0; i < AV_INFO_REQUERY_MAX + 1; i++) await ifa(receiver, "N/A");
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);

    const nst = (playback: string) => ({ command: "NST", argument: playback, zone: "main", iscpCommand: "NSTPxx1", host: "1.2.3.4", port: 60128, model: "TX-RZ50" });
    await receiver.zoneAgnosticHandlers.NST(nst("stopped"), ENTITY, "main");
    await receiver.zoneAgnosticHandlers.NST(nst("playing"), ENTITY, "main");
    // Soon after the start (the AVR knows ~0.4 s after NST), not after the 4 s of the transient re-query.
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_PLAYBACK_DELAY - 1);
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);
    await vi.advanceTimersByTimeAsync(1);
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX + 1);

    // The AVR repeats NST while playing: no new query for that.
    await receiver.zoneAgnosticHandlers.NST(nst("playing"), ENTITY, "main");
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX + 1);
  });

  // Event-driven only: even if the AVR kept answering 'N/A' while playing, the queries stop after the limit; only a
  // new event (a known format, another input, a new start of playback) allows more.
  it("does not keep polling while a playing source stays 'N/A'", async () => {
    const { receiver, eiscpMock } = await makeReceiver();
    await ifa(receiver, "N/A");
    await receiver.zoneAgnosticHandlers.NST({ command: "NST", argument: "playing", zone: "main", iscpCommand: "NSTPxx1", host: "1.2.3.4", port: 60128, model: "TX-RZ50" }, ENTITY, "main");
    for (let i = 0; i < 50; i++) await ifa(receiver, "N/A");
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

    expect(audioQueries(eiscpMock)).toBeLessThanOrEqual(2 * AV_INFO_REQUERY_MAX);
    const settled = audioQueries(eiscpMock);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(audioQueries(eiscpMock)).toBe(settled);
  });

  it("the start of playback does not query when the format is already known", async () => {
    const { receiver, eiscpMock } = await makeReceiver();
    await ifa(receiver, "NETWORK");

    await receiver.zoneAgnosticHandlers.NST({ command: "NST", argument: "playing", zone: "main", iscpCommand: "NSTPxx1", host: "1.2.3.4", port: 60128, model: "TX-RZ50" }, ENTITY, "main");
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);

    expect(audioQueries(eiscpMock)).toBe(0);
  });

  it("cleanup cancels a pending re-query", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    receiver.maybeScheduleAvInfoRequery("N/A", "main");
    receiver.cleanup();
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY * 2);

    expect(eiscpMock.command).not.toHaveBeenCalled();
  });
});
