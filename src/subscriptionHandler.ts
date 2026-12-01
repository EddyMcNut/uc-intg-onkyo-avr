import { AvrInstance } from "./types.js";
import ConnectionManager from "./connectionManager.js";
import type { AvrStateQueryService } from "./avrStateQuery.js";
import { buildPhysicalAvrId } from "./configConstants.js";
import { baseEntityIdOf } from "./sensorSuffixes.js";
import log from "./loggers.js";

const logSource = "subscriptionHandler:";

export default class SubscriptionHandler {
  constructor(
    private connectionManager: ConnectionManager,
    private avrInstances: ReadonlyMap<string, AvrInstance>,
    private readonly avrStateQuery: AvrStateQueryService
  ) {}

  public async handle(entityId: string): Promise<void> {
    // Normalize to base AVR entry (remove sensor/select suffix)
    const baseEntityId = baseEntityIdOf(entityId);

    const instance = this.avrInstances.get(baseEntityId);
    if (!instance) {
      log.info("%s [%s] Subscribed entity has no instance yet, waiting for Connect event", logSource, entityId);
      return;
    }

    if (!this.avrStateQuery.shouldQuery(baseEntityId)) {
      log.debug("%s [%s] Subscription received shortly after recent query, skipping", logSource, baseEntityId);
      return;
    }

    const physicalAVR = buildPhysicalAvrId(instance.config.model, instance.config.ip);
    const physicalConnection = this.connectionManager.getPhysicalConnection(physicalAVR);

    if (!physicalConnection) {
      log.info("%s [%s] Subscribed entity has no connection yet, waiting for Connect event", logSource, entityId);
      return;
    }

    if (physicalConnection.eiscp.connected) {
      const queueThreshold = instance.config.queueThreshold ?? 0;
      log.info("%s [%s] Subscribed entity connected, querying state (threshold: %dms)", logSource, entityId, queueThreshold);
      await this.avrStateQuery.queryAvrState(baseEntityId, physicalConnection.eiscp, instance.config.zone, "on subscribe", queueThreshold);
      return;
    }

    // The Remote subscribes every entity of a zone, one after the other, and does so again on each reconnect. A
    // reconnect that already waits for its timer covers all of them: trying again for each entity only adds failed
    // attempts while the AVR is unreachable. A reconnect that is running is joined (attemptReconnection), not repeated.
    const pending = this.connectionManager.isReconnectPending(physicalAVR);
    if (pending.scheduled && !pending.running) {
      log.debug("%s [%s] Subscribed entity not connected, a reconnect is already scheduled", logSource, entityId);
      return;
    }

    log.info("%s [%s] Subscribed entity not connected, attempting reconnection...", logSource, entityId);
    const result = await this.connectionManager.attemptReconnection(physicalAVR, "Reconnection on subscription");
    if (result.success) {
      log.info("%s [%s] Reconnected on subscription", logSource, physicalAVR);
      await this.avrStateQuery.queryAvrState(baseEntityId, physicalConnection.eiscp, instance.config.zone, "after subscription reconnection", instance.config.queueThreshold ?? 0);
      return;
    }
    log.warn("%s [%s] Failed to reconnect on subscription", logSource, physicalAVR);
    if (!this.connectionManager.isReconnectPending(physicalAVR).scheduled) {
      this.connectionManager.scheduleReconnect(physicalAVR, physicalConnection, instance.config);
    }
  }
}
