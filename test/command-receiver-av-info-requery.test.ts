import { testMediaBrowser } from "./helpers/mediaBrowserServices.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { testConfigStore } from "./helpers/configStore.js";
import { AV_INFO_REQUERY_DELAY, AV_INFO_REQUERY_MAX, AV_INFO_REQUERY_PLAYBACK_DELAY } from "../src/constants.js";

// The re-query after a changed or transient format ('N/A', 'unknown', ...). On a TX-RZ50 NET sources report 'N/A' for as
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
    setAudioFormat: vi.fn().mockReturnValue(false),
    isEntityOn: vi.fn().mockReturnValue(true),
    getEntitiesByPhysicalAvrAndSource: vi.fn().mockReturnValue([])
  };
  const receiver = new CommandReceiver(driverMock, config, eiscpMock, avrStateApiMock, testAvrContexts, testMediaBrowser(avrStateApiMock), testConfigStore);
  return { receiver, eiscpMock, avrStateApiMock };
}

const report = (command: string, value: string, argument: Record<string, string>) => ({
  command,
  argument,
  zone: "main",
  iscpCommand: `${command}${value}`,
  host: "1.2.3.4",
  port: 60128,
  model: "TX-RZ50"
});

// The AVR reports this audio input (IFA) or video output (IFV).
const reportAudio = (receiver: any, value: string) => receiver.zoneAgnosticHandlers.IFA(report("IFA", value, { audioInputValue: value }), ENTITY, "main");
const reportVideo = (receiver: any, value: string) => receiver.eventHandlers.IFV(report("IFV", value, { videoOutputValue: value }), ENTITY, "main");

// Report an audio input and let the scheduled re-query (if any) fire.
async function ifa(receiver: any, value: string): Promise<void> {
  await reportAudio(receiver, value);
  await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);
}

const audioQueries = (eiscpMock: any) => eiscpMock.command.mock.calls.filter(([c]: any[]) => c.command === "audio-information").length;

describe("AV info re-query after a changed or transient format", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-queries audio and video info once the delay has passed", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    await reportAudio(receiver, "N/A");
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

    for (let i = 0; i < 10; i++) await reportAudio(receiver, "N/A");
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);

    expect(audioQueries(eiscpMock)).toBe(1);
    for (let i = 0; i < AV_INFO_REQUERY_MAX + 2; i++) await ifa(receiver, "N/A");
    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);
  });

  it("checks a changed format once more, and stops when the answer is the same", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    await ifa(receiver, "PCM");
    expect(audioQueries(eiscpMock)).toBe(1);
    await ifa(receiver, "PCM"); // the answer
    await ifa(receiver, "PCM");
    expect(audioQueries(eiscpMock)).toBe(1);

    await ifa(receiver, "Dolby Atmos");
    expect(audioQueries(eiscpMock)).toBe(2);
  });

  it("a video change asks for audio and video, also when the audio format is known and unchanged", async () => {
    const { receiver, eiscpMock } = await makeReceiver();
    await ifa(receiver, "PCM");
    await ifa(receiver, "PCM");
    eiscpMock.command.mockClear();

    await reportVideo(receiver, "4K(0x0)");
    await reportVideo(receiver, "4K(0x0)"); // the AVR sends its answers twice
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);

    expect(eiscpMock.command.mock.calls.map(([c]: any[]) => c.command)).toEqual(["audio-information", "video-information"]);
  });

  it("stops when the video info is different in every answer", async () => {
    const { receiver, eiscpMock } = await makeReceiver();
    await ifa(receiver, "PCM");
    await ifa(receiver, "PCM");
    eiscpMock.command.mockClear();

    for (let i = 0; i < 20; i++) {
      await reportAudio(receiver, "PCM");
      await reportVideo(receiver, `resolution ${i}`);
      await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);
    }

    expect(audioQueries(eiscpMock)).toBe(AV_INFO_REQUERY_MAX);
  });

  // Right after a listening-mode change the AVR can still answer with the format from before it.
  it("checks the first answer after a listening-mode change once more, also when it is the old format", async () => {
    const { receiver, eiscpMock } = await makeReceiver();
    await ifa(receiver, "PCM");
    await ifa(receiver, "PCM");

    const lmd = { command: "listening-mode", argument: ["stereo"], zone: "main", iscpCommand: "LMD00", host: "1.2.3.4", port: 60128, model: "TX-RZ50" };
    await receiver.eventHandlers["listening-mode"](lmd, ENTITY, "main");
    eiscpMock.command.mockClear();
    await ifa(receiver, "PCM");

    expect(audioQueries(eiscpMock)).toBe(1);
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

    await reportAudio(receiver, "N/A");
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
    await ifa(receiver, "NETWORK");
    eiscpMock.command.mockClear();

    await receiver.zoneAgnosticHandlers.NST({ command: "NST", argument: "playing", zone: "main", iscpCommand: "NSTPxx1", host: "1.2.3.4", port: 60128, model: "TX-RZ50" }, ENTITY, "main");
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY);

    expect(audioQueries(eiscpMock)).toBe(0);
  });

  it("cleanup cancels a pending re-query", async () => {
    const { receiver, eiscpMock } = await makeReceiver();

    await reportAudio(receiver, "N/A");
    receiver.cleanup();
    await vi.advanceTimersByTimeAsync(AV_INFO_REQUERY_DELAY * 2);

    expect(eiscpMock.command).not.toHaveBeenCalled();
  });
});
