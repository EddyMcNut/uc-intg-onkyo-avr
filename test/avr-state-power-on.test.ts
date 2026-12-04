import { describe, expect, it, vi } from "vitest";
import { AvrStateManager } from "../src/avrState.js";

// Switched on from standby, the AVR reports power, source, mute and tone by itself, but not the volume, the audio and
// video information or the front panel; without a query those sensors keep "no data". Its first source report after
// switching on (2–3 s later on a TX-RZ50) asks for the full state, also when the source did not change.

const ZONE = "TX-RZ50 192.168.2.103 main";
const driver = { updateEntityAttributes: () => true } as never;
const eiscp = {} as never;

function manager() {
  const state = new AvrStateManager();
  const refresh = vi.spyOn(state, "refreshAvrState").mockResolvedValue(undefined);
  return { state, refresh };
}

describe("state query after switching on", () => {
  it("the first source report after standby → on asks for the full state, once", () => {
    const { state, refresh } = manager();
    state.setPowerState(ZONE, "on", driver);
    state.setSource(ZONE, "dab", eiscp, "main", driver);
    refresh.mockClear();

    state.setPowerState(ZONE, "standby", driver);
    state.setPowerState(ZONE, "on", driver);
    state.setSource(ZONE, "dab", eiscp, "main", driver);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(ZONE, eiscp, "main", driver);

    state.setSource(ZONE, "dab", eiscp, "main", driver);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("switched on with another source: one query, as for any source change", () => {
    const { state, refresh } = manager();
    state.setPowerState(ZONE, "on", driver);
    state.setSource(ZONE, "dab", eiscp, "main", driver);
    state.setPowerState(ZONE, "standby", driver);
    refresh.mockClear();

    state.setPowerState(ZONE, "on", driver);
    state.setSource(ZONE, "fm", eiscp, "main", driver);
    state.setSource(ZONE, "fm", eiscp, "main", driver);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("no extra query when the power state first becomes known (startup), only the usual one for the first source", () => {
    const { state, refresh } = manager();
    state.setPowerState(ZONE, "on", driver);
    state.setSource(ZONE, "dab", eiscp, "main", driver);
    state.setSource(ZONE, "dab", eiscp, "main", driver);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("a repeated power-on report does not ask again", () => {
    const { state, refresh } = manager();
    state.setPowerState(ZONE, "standby", driver);
    state.setSource(ZONE, "dab", eiscp, "main", driver);
    refresh.mockClear();
    state.setPowerState(ZONE, "on", driver);
    state.setPowerState(ZONE, "on", driver);
    state.setSource(ZONE, "dab", eiscp, "main", driver);
    state.setSource(ZONE, "dab", eiscp, "main", driver);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
