import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AvrInfoRefresh } from "../src/avrInfoRefresh.js";

const RZ50 = "TX-RZ50 192.168.2.103";
const NR7 = "TX-NR7100 192.168.2.104";

describe("AvrInfoRefresh", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // `query` records every info query sent, one call per AVR.
  function refreshFor(avrs: string[]) {
    const query = vi.fn(async (_physicalAvr: string) => {});
    return { query, refresh: new AvrInfoRefresh(() => avrs, query) };
  }

  it("asks once when the answer changes nothing (a normal wake-up)", async () => {
    const { query, refresh } = refreshFor([RZ50]);
    await refresh.start();
    refresh.noteReply(RZ50, false);

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(query).toHaveBeenCalledTimes(1);
  });

  it("asks again after 10 s while the answer keeps changing (presets still settling), at most twice", async () => {
    const { query, refresh } = refreshFor([RZ50]);
    await refresh.start();
    refresh.noteReply(RZ50, true); // first answer: incomplete preset list

    await vi.advanceTimersByTimeAsync(10_000);
    expect(query).toHaveBeenCalledTimes(2);
    refresh.noteReply(RZ50, true); // complete list: changed again

    await vi.advanceTimersByTimeAsync(10_000);
    expect(query).toHaveBeenCalledTimes(3);
    refresh.noteReply(RZ50, true);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it("stops as soon as an answer no longer changes anything", async () => {
    const { query, refresh } = refreshFor([RZ50]);
    await refresh.start();
    refresh.noteReply(RZ50, true);
    await vi.advanceTimersByTimeAsync(10_000);
    refresh.noteReply(RZ50, false);

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(query).toHaveBeenCalledTimes(2);
  });

  it("asks again an AVR that did not answer (not connected yet, reply lost), and only that one", async () => {
    const { query, refresh } = refreshFor([RZ50, NR7]);
    await refresh.start();
    refresh.noteReply(NR7, false);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(query.mock.calls.map(([avr]) => avr)).toEqual([RZ50, NR7, RZ50]);
  });

  it("a new start (another setup save) replaces the running series", async () => {
    const { query, refresh } = refreshFor([RZ50]);
    await refresh.start();
    await vi.advanceTimersByTimeAsync(5_000);
    await refresh.start();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(query).toHaveBeenCalledTimes(3); // two starts, one follow-up (of the second series)
    await vi.advanceTimersByTimeAsync(10_000);
    expect(query).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(query).toHaveBeenCalledTimes(4);
  });

  it("cancel (standby, config cleared) stops the follow-ups", async () => {
    const { query, refresh } = refreshFor([RZ50]);
    await refresh.start();
    refresh.cancel();

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(query).toHaveBeenCalledTimes(1);
  });

  it("ignores answers it did not ask for", async () => {
    const { query, refresh } = refreshFor([RZ50]);
    refresh.noteReply(RZ50, true);

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(query).not.toHaveBeenCalled();
  });

  it("counts an answer that arrives before the query has been sent completely (the AVR is faster than send pacing)", async () => {
    let refresh!: AvrInfoRefresh;
    const ask = vi.fn(async (physicalAvr: string) => {
      refresh.noteReply(physicalAvr, false); // the NRI reply, while the send still waits for its pacing
    });
    refresh = new AvrInfoRefresh(() => [RZ50], ask);

    await refresh.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("overlapping starts leave one follow-up series", async () => {
    const ask = vi.fn(async () => {});
    const refresh = new AvrInfoRefresh(() => [RZ50], ask);

    await Promise.all([refresh.start(), refresh.start()]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(ask).toHaveBeenCalledTimes(2 + 2); // two starts, then at most two follow-ups
  });
});
