// Whether the AVR is still starting up after power-on, so NET commands have to wait.
//
// From standby a TX-RZ50 answers nothing useful until 14–19 s after PWR01. It reports power on anywhere from 0.2 s
// to 4.2 s after PWR01, so how fast it reports says nothing about whether it is ready. An input selection sent
// meanwhile is applied only at the end; a service selection (NSV) is dropped. Its NET connection status (NDS) comes at
// the end of the start-up, and NET works from then on. An AVR that was already on takes a power-on at once and sends
// no NDS.
//
// So a power-on command sent while the AVR is known to be in standby makes NET commands wait until NDS (at most
// MAX_STARTUP_MS). Only for an AVR that has sent NDS (the integration asks for it after connecting): for one that never
// sends it (older models), waiting for it would cost the full time after every power-on. When the power state is
// unknown, nothing waits.
import { waitUntil } from "./utils.js";

const MAX_STARTUP_MS = 30_000;

export class NetStartup {
  // Last reported power state per zone (PWR, ZPW, PW3, PW4).
  private readonly zonePower = new Map<string, boolean>();
  private startedAt: number | undefined;
  private sendsNetStatus = false;

  constructor(private readonly now: () => number = () => Date.now()) {}

  // A new connection: the power state is unknown until the AVR reports it. Whether it sends NDS stays known: that is
  // its model's.
  connected(): void {
    this.zonePower.clear();
    this.startedAt = undefined;
  }

  powerReported(zone: string, on: boolean): void {
    this.zonePower.set(zone, on);
  }

  powerOnSent(): void {
    if (this.isStarting() || !this.inStandby()) return;
    this.startedAt = this.now();
  }

  netStatusReported(): void {
    this.sendsNetStatus = true;
    this.startedAt = undefined;
  }

  isStarting(): boolean {
    return this.sendsNetStatus && this.startedAt !== undefined && this.now() - this.startedAt < MAX_STARTUP_MS;
  }

  // Resolves once the AVR is no longer starting up; true when it had to wait.
  async ready(): Promise<boolean> {
    if (!this.isStarting()) return false;
    await waitUntil(() => !this.isStarting(), MAX_STARTUP_MS);
    return true;
  }

  private inStandby(): boolean {
    return this.zonePower.size > 0 && ![...this.zonePower.values()].includes(true);
  }
}
