import EiscpDriver from "./eiscp.js";
import log from "./loggers.js";
import { delay, waitUntil } from "./utils.js";
import { COMMAND_CONNECT_RETRY_PAUSE, CONNECTION_TIMEOUT } from "./constants.js";

const logSource = "reconnectionManager:";

// Configuration for reconnection behavior
export interface ReconnectionConfig {
  // Progressive timeouts for each attempt (ms)
  timeouts: readonly number[];
  // Delay before scheduled reconnection (ms)
  scheduleDelay: number;
  // Optional delay before the first scheduled attempt (ms); the backoff from scheduleDelay starts after it. A dropped
  // connection is often back within seconds (a Wi-Fi blip, the AVR closing it for another client), and every second
  // without a connection shows all entities of that AVR as unavailable.
  firstDelay?: number;
  // Optional cap for the exponential backoff between consecutive scheduled reconnect failures (ms).
  maxDelay?: number;
  // Optional exponent cap for the backoff growth (delay = scheduleDelay * 2^min(attempt, maxBackoffExponent)).
  maxBackoffExponent?: number;
}

// Default reconnection configuration
export const DEFAULT_RECONNECTION_CONFIG: ReconnectionConfig = {
  timeouts: [3000, 5000, 8000],
  scheduleDelay: 30000,
  firstDelay: 3000
};

// Cap for the exponential backoff (5 minutes) so long outages don't busy-poll the network.
export const DEFAULT_MAX_RECONNECTION_DELAY = 300000;
// How far the backoff can grow: (first attempt after 3s) 30s → 60s → 120s → 240s before hitting the cap.
const DEFAULT_MAX_BACKOFF_EXPONENT = 3;

// Connection info needed for reconnection attempts
export interface ConnectionInfo {
  model: string;
  host: string;
  port: number;
}

// Result of a reconnection attempt
export interface ReconnectionResult {
  success: boolean;
  attempts: number;
}

// Callback invoked after successful reconnection
export type OnReconnectedCallback = (physicalAVR: string) => Promise<void>;

// Callback to check if reconnection should be skipped
export type ShouldSkipCallback = () => boolean;

// Manages reconnection logic: progressive timeouts, scheduled retries, and timer management.
export class ReconnectionManager {
  private readonly config: ReconnectionConfig;
  private readonly timers: Map<string, NodeJS.Timeout> = new Map();
  private readonly retryCounts: Map<string, number> = new Map();
  // Raised by every cancel. A round that already started (clearing timers does not reach it) compares it after each
  // await and stops: otherwise it reconnected, or armed the next timer, after the
  // Remote had asked for the opposite (standby).
  private readonly generations: Map<string, number> = new Map();
  private allGeneration = 0;
  // The reconnection round running per AVR (see attemptReconnection).
  private readonly inFlight: Map<string, { result: Promise<ReconnectionResult>; isCancelled: () => boolean }> = new Map();
  // Until when a command waits for the connection, per AVR (see hurry).
  private readonly urgentUntil: Map<string, number> = new Map();

  constructor(config: ReconnectionConfig = DEFAULT_RECONNECTION_CONFIG) {
    this.config = config;
  }

  // Exponential backoff between consecutive scheduled failures: each further failure waits
  // longer, capped by maxDelay. A successful reconnect or an explicit cancel resets the count.
  private getBackoffDelay(attempt: number): number {
    if (this.config.firstDelay !== undefined) {
      if (attempt === 0) return this.config.firstDelay;
      attempt--;
    }
    const exponent = Math.min(attempt, this.config.maxBackoffExponent ?? DEFAULT_MAX_BACKOFF_EXPONENT);
    const delay = this.config.scheduleDelay * 2 ** exponent;
    return Math.min(delay, this.config.maxDelay ?? DEFAULT_MAX_RECONNECTION_DELAY);
  }

  // Whether a reconnection round (attemptReconnection) is running for this AVR right now.
  isReconnecting(physicalAVR: string): boolean {
    return this.inFlight.has(physicalAVR);
  }

  // Attempt to reconnect with progressive timeouts. returns Result indicating success and number of attempts made
  // Stops early (unsuccessful) when `isCancelled` turns true between attempts.
  // One round per AVR at a time: a caller that comes while a round runs gets that round's result instead of starting
  // its own. Every Remote (re)connect and every subscribed entity asks for a reconnect, and a Remote that reconnects
  // dozens of times per second would otherwise start a round, with its own sockets, for each of them.
  async attemptReconnection(
    physicalAVR: string,
    eiscp: EiscpDriver,
    connectionInfo: ConnectionInfo,
    context: string = "reconnection",
    isCancelled: () => boolean = this.cancellationCheck(physicalAVR)
  ): Promise<ReconnectionResult> {
    for (let running = this.inFlight.get(physicalAVR); running; running = this.inFlight.get(physicalAVR)) {
      log.debug("%s [%s] %s: a reconnection is already running, waiting for its result", logSource, physicalAVR, context);
      const result = await running.result;
      // A cancelled round says nothing about the AVR: the Remote woke up again before the round of before its standby
      // had ended. Start a new one.
      if (result.success || !running.isCancelled()) return result;
    }
    const result = this.runAttempts(physicalAVR, eiscp, connectionInfo, context, isCancelled).finally(() => this.inFlight.delete(physicalAVR));
    this.inFlight.set(physicalAVR, { result, isCancelled });
    return result;
  }

  // A command waits for the connection for the next `ms`: until then, attempts follow each other quickly, also in a
  // round that is already running, and a round goes on after its last regular attempt. Right after the Remote woke up,
  // its Wi-Fi is often back within seconds.
  hurry(physicalAVR: string, ms: number): void {
    this.urgentUntil.set(physicalAVR, Date.now() + ms);
  }

  private urgentMsLeft(physicalAVR: string): number {
    return Math.max(0, (this.urgentUntil.get(physicalAVR) ?? 0) - Date.now());
  }

  private async runAttempts(physicalAVR: string, eiscp: EiscpDriver, connectionInfo: ConnectionInfo, context: string, isCancelled: () => boolean): Promise<ReconnectionResult> {
    const attempts = this.config.timeouts.length;
    let attempt = 0;
    for (; attempt < attempts || this.urgentMsLeft(physicalAVR) > 0; attempt++) {
      if (isCancelled()) {
        log.info("%s [%s] %s cancelled", logSource, physicalAVR, context);
        return { success: false, attempts: attempt };
      }
      const timeout = this.config.timeouts[attempt] ?? Math.min(CONNECTION_TIMEOUT, this.urgentMsLeft(physicalAVR));
      const startedAt = Date.now();
      try {
        log.info("%s [%s] %s attempt %d (timeout: %dms)...", logSource, physicalAVR, context, attempt + 1, timeout);

        await eiscp.connect(
          {
            model: connectionInfo.model,
            host: connectionInfo.host,
            port: connectionInfo.port
          },
          timeout
        );

        await eiscp.waitForConnect(timeout);

        log.info("%s [%s] Successfully reconnected to AVR (%s)", logSource, physicalAVR, context);
        return { success: true, attempts: attempt + 1 };
      } catch (err) {
        log.warn("%s [%s] %s attempt %d failed: %s", logSource, physicalAVR, context, attempt + 1, err);
        // A socket still connecting would be reused by the next attempt and close under it.
        eiscp.abandonConnect();
        // An unreachable host fails at once ("host down"); without this wait all attempts of a round are over within
        // milliseconds, and the longer timeouts of the later attempts never give the AVR more time to come back.
        const nextAttemptAt = startedAt + timeout;
        if (attempt < attempts - 1) await waitUntil(() => isCancelled() || this.urgentMsLeft(physicalAVR) > 0, nextAttemptAt - Date.now());
        if (!isCancelled() && this.urgentMsLeft(physicalAVR) > 0) await delay(COMMAND_CONNECT_RETRY_PAUSE);
      }
    }

    log.error("%s [%s] Failed to reconnect after all attempts (%s)", logSource, physicalAVR, context);
    return { success: false, attempts: attempt };
  }

  // Schedule a reconnection attempt after the configured delay. Clears any existing scheduled attempt for this AVR.
  scheduleReconnection(physicalAVR: string, eiscp: EiscpDriver, connectionInfo: ConnectionInfo, shouldSkip: ShouldSkipCallback, onReconnected: OnReconnectedCallback): void {
    // Clear any existing timer (but keep the retry count for backoff purposes)
    this.clearReconnectionTimer(physicalAVR);

    const attemptIndex = this.retryCounts.get(physicalAVR) ?? 0;
    const delayMs = this.getBackoffDelay(attemptIndex);
    const cancelled = this.cancellationCheck(physicalAVR);

    log.info("%s [%s] Scheduling reconnection attempt in %d seconds...", logSource, physicalAVR, Math.round(delayMs / 1000));

    const timer = setTimeout(async () => {
      log.info("%s [%s] Attempting scheduled reconnection...", logSource, physicalAVR);
      try {
        // Check if reconnection should be skipped
        if (shouldSkip()) {
          log.info("%s [%s] Skipping scheduled reconnection (standby or already connected)", logSource, physicalAVR);
          this.timers.delete(physicalAVR);
          this.retryCounts.delete(physicalAVR);
          return;
        }

        const result = await this.attemptReconnection(physicalAVR, eiscp, connectionInfo, "Scheduled reconnection", cancelled);
        if (cancelled()) {
          log.info("%s [%s] Scheduled reconnection was cancelled while it ran, not continuing", logSource, physicalAVR);
          return;
        }

        if (result.success) {
          this.timers.delete(physicalAVR);
          this.retryCounts.delete(physicalAVR);
          await onReconnected(physicalAVR);
        } else {
          this.scheduleAfterFailure(physicalAVR, attemptIndex, eiscp, connectionInfo, shouldSkip, onReconnected);
        }
      } catch (err) {
        // The timer callback is detached from its caller; never allow a callback
        // failure to become an unhandled promise rejection.
        log.warn("%s [%s] Scheduled reconnection callback failed: %s", logSource, physicalAVR, err);
        if (cancelled()) return;
        this.scheduleAfterFailure(physicalAVR, attemptIndex, eiscp, connectionInfo, shouldSkip, onReconnected);
      }
    }, delayMs);

    this.timers.set(physicalAVR, timer);
  }

  private scheduleAfterFailure(
    physicalAVR: string,
    attemptIndex: number,
    eiscp: EiscpDriver,
    connectionInfo: ConnectionInfo,
    shouldSkip: ShouldSkipCallback,
    onReconnected: OnReconnectedCallback
  ): void {
    this.retryCounts.set(physicalAVR, attemptIndex + 1);
    log.info("%s [%s] Reconnection failed, will retry again in %d seconds", logSource, physicalAVR, Math.round(this.getBackoffDelay(attemptIndex + 1) / 1000));
    this.scheduleReconnection(physicalAVR, eiscp, connectionInfo, shouldSkip, onReconnected);
  }

  private clearReconnectionTimer(physicalAVR: string): void {
    const timer = this.timers.get(physicalAVR);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(physicalAVR);
    }
  }

  private generationOf(physicalAVR: string): number {
    return this.generations.get(physicalAVR) ?? 0;
  }

  // Returns a check that turns true once the reconnection of this AVR is cancelled after this call.
  cancellationCheck(physicalAVR: string): () => boolean {
    const generation = this.generationOf(physicalAVR);
    const allGeneration = this.allGeneration;
    return () => this.generationOf(physicalAVR) !== generation || this.allGeneration !== allGeneration;
  }

  // Cancel a scheduled reconnection for a specific AVR, also one that already started.
  cancelScheduledReconnection(physicalAVR: string): boolean {
    this.generations.set(physicalAVR, this.generationOf(physicalAVR) + 1);
    const hadTimer = this.timers.has(physicalAVR);
    if (hadTimer) {
      log.info("%s [%s] Clearing reconnect timer", logSource, physicalAVR);
      this.clearReconnectionTimer(physicalAVR);
    }
    this.retryCounts.delete(physicalAVR);
    return hadTimer;
  }

  // Check if a reconnection is currently scheduled for an AVR.
  hasScheduledReconnection(physicalAVR: string): boolean {
    return this.timers.has(physicalAVR);
  }

  // Cancel all scheduled reconnections, also ones that already started.
  cancelAllScheduledReconnections(): void {
    this.allGeneration++;
    for (const [physicalAVR, timer] of this.timers) {
      log.info("%s [%s] Clearing reconnect timer", logSource, physicalAVR);
      clearTimeout(timer);
    }
    this.timers.clear();
    this.retryCounts.clear();
  }
}
