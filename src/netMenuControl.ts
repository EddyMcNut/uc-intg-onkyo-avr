// Who may walk the AVR's NET menu. An AVR has one menu with one position for all its zones, and most actions take
// several commands with a wait in between (TuneIn preset: top, TuneIn, My Presets, the station). Two of them at the same
// time select lines in each other's lists, and start something the user did not choose.
//
// So there is one sequence at a time per AVR (one NetMenuControl in its AvrContext):
// - an action of the user stops the one that runs, whatever it is: the last choice counts;
// - background work (loading the TuneIn presets) only starts when nothing runs, and any action of the user stops it.
// A stopped sequence ends at its next command: EiscpDriver.raw() calls assertCurrent() for every command.
//
// Sequences are nested (a saved media item opens folders, a preset may select TuneIn first) across modules that only
// share the command handler of the Remote. AsyncLocalStorage tells which sequence the running code belongs to.
import { AsyncLocalStorage } from "node:async_hooks";
import log from "./loggers.js";
import { delay, waitUntil } from "./utils.js";

const logSource = "netMenuControl:";

interface Sequence {
  label: string;
  stopped: boolean;
  background: boolean;
}

// Thrown in a sequence that was stopped; navigate() and runInBackground() catch it.
export class NavigationStopped extends Error {
  constructor(label: string) {
    super(`${label} stopped: another action uses the NET menu`);
  }
}

export class NetMenuControl {
  private current: Sequence | undefined;
  private readonly own = new AsyncLocalStorage<Sequence>();

  // Run an action of the user, stopping the sequence that runs; `interrupted` tells `work` whether there was one, so
  // the menu can be anywhere. Within a sequence, `work` is a part of it. Resolves to undefined when it was stopped.
  async navigate<T>(label: string, work: (interrupted: boolean) => Promise<T>): Promise<T | undefined> {
    if (this.own.getStore()) {
      this.assertCurrent();
      return work(false);
    }
    const interrupted = this.current !== undefined;
    if (this.current) this.current.stopped = true;
    return this.run(label, () => work(interrupted), false);
  }

  // Run `work` unless a sequence runs already.
  async runInBackground(label: string, work: () => Promise<void>): Promise<void> {
    if (!this.current) await this.run(label, work, true);
  }

  // Resolves once no action of the user runs (background work does not count), at most after `timeoutMs`; false when
  // one still runs then.
  async userActionDone(timeoutMs: number): Promise<boolean> {
    return waitUntil(() => !this.current || this.current.background, timeoutMs);
  }

  // Whether the running code is part of a sequence.
  isNavigating(): boolean {
    return this.own.getStore() !== undefined;
  }

  // Throws when the running code is part of a sequence that was stopped.
  assertCurrent(): void {
    const own = this.own.getStore();
    if (own?.stopped) throw new NavigationStopped(own.label);
  }

  // Wait within a sequence; throws when it was stopped meanwhile.
  async wait(ms: number): Promise<void> {
    await delay(ms);
    this.assertCurrent();
  }

  private async run<T>(label: string, work: () => Promise<T>, background: boolean): Promise<T | undefined> {
    const sequence: Sequence = { label, stopped: false, background };
    this.current = sequence;
    try {
      const result = await this.own.run(sequence, work);
      return sequence.stopped ? undefined : result;
    } catch (err) {
      if (!(err instanceof NavigationStopped)) throw err;
      log.info("%s %s", logSource, err.message);
      return undefined;
    } finally {
      if (this.current === sequence) this.current = undefined;
    }
  }
}
