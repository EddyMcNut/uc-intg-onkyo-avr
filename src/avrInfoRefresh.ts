// When to ask the AVRs for their info document (NRI) again after a connect or a setup save.
//
// The document is collected right away. Some AVRs answer that first request with an incomplete preset list while
// their tuner database is still settling (seen after a setup save), and a query sent while the connection is still
// being set up gets no answer at all. There is no field that says "incomplete", but a document that is still settling
// keeps changing: so an AVR is asked again after a pause only while its last answer changed what the integration knows
// (presets, inputs, a resolved setting), or while it has not answered. An AVR whose answer changed nothing is done.
// On a normal wake-up, where nothing changed since the last time, that is a single query instead of a fixed series.

export const AVR_INFO_FOLLOW_UP_DELAY = 10_000;
export const AVR_INFO_MAX_FOLLOW_UPS = 2;

type AvrInfoState = "waiting" | "changed" | "done";

export interface AvrInfoRefreshOptions {
  followUpDelay?: number;
  maxFollowUps?: number;
}

export class AvrInfoRefresh {
  private readonly states = new Map<string, AvrInfoState>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private followUps = 0;
  private readonly followUpDelay: number;
  private readonly maxFollowUps: number;

  // `listAvrs`: the configured physical AVRs. `ask`: send the info query to one of them (an AVR it cannot reach counts
  // as not answered).
  constructor(
    private readonly listAvrs: () => string[],
    private readonly ask: (physicalAvr: string) => Promise<void>,
    options: AvrInfoRefreshOptions = {}
  ) {
    this.followUpDelay = options.followUpDelay ?? AVR_INFO_FOLLOW_UP_DELAY;
    this.maxFollowUps = options.maxFollowUps ?? AVR_INFO_MAX_FOLLOW_UPS;
  }

  // Collect from every AVR now; replaces a series that is still running.
  async start(): Promise<void> {
    this.cancel();
    this.followUps = 0;
    await this.run(undefined);
  }

  // An AVR answered. `changed`: the answer changed what the integration knows about it.
  noteReply(physicalAvr: string, changed: boolean): void {
    if (this.states.has(physicalAvr)) this.states.set(physicalAvr, changed ? "changed" : "done");
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.states.clear();
  }

  private async run(physicalAvrs: ReadonlySet<string> | undefined): Promise<void> {
    const asked = physicalAvrs ? [...physicalAvrs] : this.listAvrs();
    // Waiting before the query goes out: the AVR answers within ~50 ms, sooner than sending returns (send pacing).
    for (const physicalAvr of asked) this.states.set(physicalAvr, "waiting");
    for (const physicalAvr of asked) await this.ask(physicalAvr);
    if (asked.length > 0 && this.followUps < this.maxFollowUps) {
      // One follow-up at a time, also when two starts overlap (a connect event during the startup connect).
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.followUp(), this.followUpDelay);
    }
  }

  private async followUp(): Promise<void> {
    this.timer = null;
    const again = new Set([...this.states].filter(([, state]) => state !== "done").map(([physicalAvr]) => physicalAvr));
    if (again.size === 0) return;
    this.followUps++;
    await this.run(again);
  }
}
