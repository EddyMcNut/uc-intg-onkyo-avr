// Matches the AVR's list pages (NLAX) to the requests (NLAL) that asked for them, per connection (review item 15 B1).
//
// A page request in flight when the integration navigates (select, Back, another service) is still answered by the
// AVR, after the navigation. That late page belongs to the list before the navigation; taken in, it replaced the new
// list (modern: ABBA showed artists) or was appended to it (legacy: 2 Brothers, 5 tracks + 13 artists; virtual AVR
// session-3 finding 2). Every navigation command opens a new epoch; a page whose request was sent in an older epoch is
// stale. A reply to a sequence number this tracker did not see sent is not judged (passes as before).

// Commands that change what the AVR's list shows. Queries ("…QSTN") do not.
const NAVIGATION = /^(NLSI|NLAI|NTC|NSV|SLI)/;
// Kept per connection; the oldest entries go first (sequence numbers wrap at FFFF).
const MAX_TRACKED = 256;

export class ListRequestTracker {
  private epoch = 0;
  private readonly sentIn = new Map<string, number>(); // NLAL sequence number -> epoch it was sent in

  // Call for every message as it is written to the AVR (without the "!1" prefix).
  noteSent(message: string): void {
    if (message.startsWith("NLAL") && message.length >= 8) {
      const seq = message.slice(4, 8).toUpperCase();
      this.sentIn.delete(seq);
      this.sentIn.set(seq, this.epoch);
      if (this.sentIn.size > MAX_TRACKED) this.sentIn.delete(this.sentIn.keys().next().value as string);
      return;
    }
    if (NAVIGATION.test(message) && !message.endsWith("QSTN")) this.epoch++;
  }

  // True for an NLA reply ("X<seq>…", the value after "NLA") whose request was sent before the last navigation.
  isStale(nlaValue: string): boolean {
    if (!nlaValue.startsWith("X") || nlaValue.length < 5) return false;
    const seq = nlaValue.slice(1, 5).toUpperCase();
    const sentIn = this.sentIn.get(seq);
    if (sentIn === undefined) return false;
    this.sentIn.delete(seq);
    return sentIn < this.epoch;
  }

  // A new connection: nothing in flight any more.
  reset(): void {
    this.sentIn.clear();
  }
}
