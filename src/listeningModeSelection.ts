// Sends a listening mode chosen in the Listening Mode select entity.
import type { AvrContextRegistry } from "./avrContext.js";
import type { EiscpInstance } from "./types.js";

// The AVR answers a mode it cannot apply to the current signal with the mode that stays active, or with "N/A", which
// does not tell the mode. The selection is noted, so the receiver can ask the mode once after such an "N/A" (and not
// after every "N/A", which the AVR also reports while it switches inputs).
export function createListeningModeSend(avrContexts: AvrContextRegistry) {
  return async (eiscp: EiscpInstance, avrEntry: string, zone: string, option: string): Promise<void> => {
    const selections = avrContexts.forEntity(avrEntry)?.unansweredListeningModeSelections;
    selections?.add(avrEntry);
    try {
      await eiscp.command({ zone, command: "listening-mode", args: option });
    } catch (err) {
      selections?.delete(avrEntry);
      throw err;
    }
  };
}
