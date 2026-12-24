// Answers the commands that walk to TuneIn's My Presets the way a TX-RZ50 does: each one opens a list, whose NLT
// header comes after a time of the AVR's own. Default times as recorded: the NET top list ~300 ms after NTCTOP,
// TuneIn's top list ~1200 ms after NTCSELECT, My Presets ~300 ms after NLSI. A time of undefined: that list never comes.
// Selecting TuneIn as a service (NSV0E0) shows the NET top list at once and TuneIn's top list after `tuneIn`; with
// `dropsFirstService` the first one does nothing, as an AVR that is busy may do. Another service (NSVxx0) shows the
// NET top list at once and its own header after `service` (Spotify, 0A, its playback screen; others their top list).
// NLTQSTN is answered at once with what is shown.
// The replies use setTimeout, so tests with fake timers control them.
import type { AvrContext } from "../../src/avrContext.js";

export interface TuneInMenuTiming {
  top?: number;
  tuneIn?: number;
  myPresets?: number;
  service?: number;
  dropsFirstService?: boolean;
}

type Shown = { service: string; layer: number } | undefined;

export function tuneInMenuReplies(context: AvrContext, timing: TuneInMenuTiming = { top: 300, tuneIn: 1200, myPresets: 300 }): (command: string) => void {
  // What the AVR shows once the replies sent so far have arrived.
  let showing: Shown = context.netList;
  let dropService = timing.dropsFirstService === true;

  const show = (list: Shown, after: number | undefined, service = list?.service ?? showing?.service) => {
    if (after === undefined) return;
    showing = list;
    setTimeout(() => {
      context.netList = list;
      context.netScreen = list ? "list" : "playback";
      context.netService = service;
      context.netHeaderCount += 1;
    }, after);
  };

  return (command) => {
    const service = /^NSV([0-9A-F]{2})0$/.exec(command)?.[1];
    if (service && dropService) dropService = false;
    else if (service && service !== "0E") {
      show({ service: "F3", layer: 0 }, 4);
      show(service === "0A" ? undefined : { service, layer: 1 }, timing.service ?? 500, service);
    } else if (service === "0E") {
      show({ service: "F3", layer: 0 }, 4);
      show({ service: "0E", layer: 1 }, timing.tuneIn);
    } else if (command === "NLTQSTN") {
      setTimeout(() => {
        context.netHeaderCount += 1;
      }, 20);
    } else if (command === "NTCTOP") show({ service: "F3", layer: 0 }, timing.top);
    else if (command === "NTCSELECT" && showing?.service === "F3") show({ service: "0E", layer: 1 }, timing.tuneIn);
    else if (command.startsWith("NLSI") && showing?.service === "0E" && showing.layer === 1) show({ service: "0E", layer: 2 }, timing.myPresets);
    else if (command.startsWith("NLSI") && showing?.service === "0E" && showing.layer === 2) show(undefined, 300); // the station plays
  };
}
