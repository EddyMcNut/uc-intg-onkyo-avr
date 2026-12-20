// AVR state query service — manages protocol-level queries (system-power, volume, etc.) and debounce to prevent redundant queries.
import { EiscpDriver } from "./eiscp.js";
import log from "./loggers.js";
import { delay } from "./utils.js";
import { QUERY_DEFAULT_DELAY, WAIT_FOR_CONNECT_TIMEOUT } from "./constants.js";
import { BLUETOOTH_TX_COMMAND } from "./bluetoothTransmitter.js";

const logSource = "avrStateQuery:";

// ms — minimum time between queries for the same entity
const QUERY_TTL = WAIT_FOR_CONNECT_TIMEOUT;

// One instance per driver (owned by Driver and passed to SubscriptionHandler), so the debounce state is not global.
export class AvrStateQueryService {
  private readonly lastQueries: Map<string, number> = new Map();

  // Returns true when enough time has passed since the last query for this entity.
  shouldQuery(entityId: string): boolean {
    const now = Date.now();
    const last = this.lastQueries.get(entityId) ?? 0;
    if (now - last > QUERY_TTL) {
      // Prune stale entries so the map stays bounded over long sessions.
      this.lastQueries.delete(entityId);
      return true;
    }
    return false;
  }

  // Record that the given entity was just queried.
  recordQuery(entityId: string): void {
    this.lastQueries.set(entityId, Date.now());
  }

  // Forget the last query of the given entity, so the next one is not skipped as redundant.
  forgetQuery(entityId: string): void {
    this.lastQueries.delete(entityId);
  }

  // Record multiple queries at once (used by batch operations).
  recordQueries(avrEntries: Iterable<string>): void {
    const now = Date.now();
    for (const e of avrEntries) {
      this.lastQueries.set(e, now);
    }
  }

  // Send the full set of EISCP state-query commands for one AVR zone. Includes debounce: returns early if the entity was queried too recently.
  // `extraCommands`: further commands to query, after the fixed set (the sound settings this zone has entities for).
  async queryAvrState(entityId: string, eiscpInstance: EiscpDriver, zone: string, context: string, queueThreshold?: number, extraCommands: readonly string[] = []): Promise<void> {
    if (!eiscpInstance || !zone || !entityId) return;

    if (!this.shouldQuery(entityId)) {
      log.debug(`${logSource} [%s] skipping redundant query (%s)`, entityId, context);
      return;
    }
    this.recordQuery(entityId);

    const threshold = queueThreshold ?? (typeof eiscpInstance.eiscpConfig?.sendDelay === "number" ? eiscpInstance.eiscpConfig.sendDelay : QUERY_DEFAULT_DELAY);

    log.info(`${logSource} [%s] Querying AVR state for zone %s (%s)...`, entityId, zone, context);
    try {
      await eiscpInstance.command({ zone, command: "system-power", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "input-selector", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "volume", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "audio-muting", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "listening-mode", args: "query" });
      await delay(threshold * 3);
      await eiscpInstance.command({ zone, command: "fp-display", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "tone-front", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "vocal", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "center-temporary-level", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "subwoofer-temporary-level", args: "query" });
      await delay(threshold);
      await eiscpInstance.command({ zone, command: "dirac", args: "query" });
      if (zone === "main") {
        await delay(threshold);
        await eiscpInstance.command({ zone, command: BLUETOOTH_TX_COMMAND, args: "query" });
      }
      for (const command of extraCommands) {
        await delay(threshold);
        await eiscpInstance.command({ zone, command, args: "query" });
      }
    } catch (err) {
      log.warn(`${logSource} [%s] Failed to query AVR state (%s):`, entityId, context, err);
    }
  }
}
