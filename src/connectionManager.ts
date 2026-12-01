/*jslint node:true nomen:true*/
"use strict";
import type { ConfigSource } from "./configManager.js";
import log from "./loggers.js";
import { ReconnectionManager } from "./reconnectionManager.js";
import { AvrConfig, IntegrationConfig, DEFAULT_QUEUE_THRESHOLD } from "./configConstants.js";
import EiscpDriver from "./eiscp.js";
import { PhysicalConnection, CreateCommandReceiverFn, QueryAllZonesStateFn, EiscpDriverFactory, type AvrStateApi } from "./types.js";
import { CONNECTION_TIMEOUT } from "./constants.js";
import type { AvrContextRegistry } from "./avrContext.js";

const logSource = "connectionManager:";

export type AvailabilityChangeFn = (physicalAVR: string, available: boolean) => void;

export interface ConnectionManagerOptions {
  // Creates the eISCP connection of an AVR (default: a real EiscpDriver).
  createEiscpDriver?: EiscpDriverFactory;
  // Current AVR state, for the command resolver of each connection.
  stateReader?: AvrStateApi;
  // Called with false when the TCP connection to an AVR is lost and with true when it is (re)established.
  onAvailabilityChange?: AvailabilityChangeFn;
}

export default class ConnectionManager {
  private reconnectionManager: ReconnectionManager;
  private queryAllZonesState: QueryAllZonesStateFn;
  private physicalConnections: Map<string, PhysicalConnection> = new Map();
  private readonly createEiscpDriver: EiscpDriverFactory;
  private readonly stateReader?: AvrStateApi;
  private readonly onAvailabilityChange?: AvailabilityChangeFn;
  // AVRs whose reconnect waits until another client is done with them (see whileReconnectHeld).
  private readonly reconnectHeld = new Set<string>();
  // AVRs whose entities were reported unavailable and not reported available again since.
  private readonly unavailable = new Set<string>();

  constructor(
    reconnectionManager: ReconnectionManager,
    queryAllZonesState: (physicalAvr: string, eiscp: EiscpDriver, context: string) => Promise<void>,
    private readonly avrContexts: AvrContextRegistry,
    private readonly configSource: ConfigSource,
    options: ConnectionManagerOptions = {}
  ) {
    this.onAvailabilityChange = options.onAvailabilityChange;
    this.reconnectionManager = reconnectionManager;
    this.queryAllZonesState = queryAllZonesState;
    this.stateReader = options.stateReader;
    // The concrete EiscpDriver by default; tests inject a fake factory to avoid opening real TCP sockets.
    this.createEiscpDriver = options.createEiscpDriver ?? ((config) => new EiscpDriver(config, this.avrContexts, this.configSource, this.stateReader));
  }

  getPhysicalConnection(physicalAVR: string): PhysicalConnection | undefined {
    return this.physicalConnections.get(physicalAVR);
  }

  setPhysicalConnection(physicalAVR: string, connection: PhysicalConnection): void {
    this.physicalConnections.set(physicalAVR, connection);
  }

  updateConnectionConfig(physicalAVR: string, avrConfig: AvrConfig, configuredZones?: string[], runtimeConfig?: IntegrationConfig): void {
    const connection = this.physicalConnections.get(physicalAVR);
    if (connection) {
      // Update the stored config
      connection.avrConfig = avrConfig;
      // Update the EISCP driver's config for runtime settings like tuneinPresetPosition
      connection.eiscp.updateConfig({
        netMenuDelay: avrConfig.netMenuDelay,
        tuneinPresetPosition: avrConfig.tuneinPresetPosition,
        sendDelay: avrConfig.queueThreshold ?? DEFAULT_QUEUE_THRESHOLD,
        configuredZones: configuredZones,
        idInputSources: avrConfig.idInputSources,
        networkNavigationMode: avrConfig.networkNavigationMode
      });
      if (runtimeConfig) {
        connection.commandReceiver.updateConfig(runtimeConfig);
      }
      log.info(
        `${logSource} [${physicalAVR}] Updated connection config (netMenuDelay: ${avrConfig.netMenuDelay}, tuneinPresetPosition: ${avrConfig.tuneinPresetPosition}, zones: ${configuredZones?.join(", ") || "default"})`
      );
    }
  }

  async createAndConnect(physicalAVR: string, avrConfig: AvrConfig, createCommandReceiver: CreateCommandReceiverFn, configuredZones?: string[]): Promise<PhysicalConnection> {
    log.info(`${logSource} [${physicalAVR}] Connecting to AVR at ${avrConfig.ip}:${avrConfig.port}`);

    const eiscpInstance = this.createEiscpDriver({
      host: avrConfig.ip,
      port: avrConfig.port,
      model: avrConfig.model,
      sendDelay: avrConfig.queueThreshold ?? DEFAULT_QUEUE_THRESHOLD,
      netMenuDelay: avrConfig.netMenuDelay,
      tuneinPresetPosition: avrConfig.tuneinPresetPosition,
      configuredZones: configuredZones,
      idInputSources: avrConfig.idInputSources,
      networkNavigationMode: avrConfig.networkNavigationMode
    });

    const commandReceiver = createCommandReceiver(eiscpInstance);
    commandReceiver.setupEiscpListener();

    const physicalConnection: PhysicalConnection = { eiscp: eiscpInstance, commandReceiver, avrConfig };
    this.setPhysicalConnection(physicalAVR, physicalConnection);

    eiscpInstance.on("error", (err: Error) => {
      log.error(`${logSource} [${physicalAVR}] EiscpDriver error:`, err);
    });

    // Every failed reconnect attempt closes its socket as well; only the first close of an outage is news. Repeating it
    // logged the loss again and sent every entity of the AVR to the Remote as unavailable again, three times per round.
    eiscpInstance.on("close", () => {
      // A removed connection's socket may still close after it was removed (or replaced by a new one for the same AVR).
      if (this.physicalConnections.get(physicalAVR) !== physicalConnection) return;
      if (this.unavailable.has(physicalAVR)) return;
      this.unavailable.add(physicalAVR);
      log.warn(`${logSource} [${physicalAVR}] Connection to AVR lost`);
      this.onAvailabilityChange?.(physicalAVR, false);
    });

    // Reconnect by ourselves when the AVR drops a live connection; without this the entities stayed unavailable
    // until the Remote happened to subscribe or reconnect. Not for our own disconnect() (e.g. Remote standby).
    eiscpInstance.on("connectionLost", () => {
      if (this.reconnectHeld.has(physicalAVR)) {
        log.info(`${logSource} [${physicalAVR}] Connection taken over by another client, reconnecting once it is done`);
        return;
      }
      this.scheduleReconnect(physicalAVR, physicalConnection, physicalConnection.avrConfig ?? avrConfig);
    });

    eiscpInstance.on("connect", () => {
      this.unavailable.delete(physicalAVR);
      this.onAvailabilityChange?.(physicalAVR, true);
    });

    try {
      const result = await eiscpInstance.connect({ model: avrConfig.model, host: avrConfig.ip, port: avrConfig.port });
      if (!result || !result.model) {
        throw new Error("AVR connection failed or returned null");
      }

      await eiscpInstance.waitForConnect(CONNECTION_TIMEOUT);
      log.info(`${logSource} [${physicalAVR}] Connected to AVR`);
      return physicalConnection;
    } catch (err) {
      log.error(`${logSource} [${physicalAVR}] Failed to connect to AVR:`, err);
      log.info(`${logSource} [${physicalAVR}] Zone instances will be created but unavailable until connection succeeds`);
      // schedule reconnect
      this.scheduleReconnect(physicalAVR, physicalConnection, avrConfig);
      return physicalConnection;
    }
  }

  scheduleReconnect(physicalAVR: string, physicalConnection: PhysicalConnection, avrConfig: AvrConfig): void {
    this.reconnectionManager.scheduleReconnection(
      physicalAVR,
      physicalConnection.eiscp,
      { model: avrConfig.model, host: avrConfig.ip, port: avrConfig.port },
      // Keep retrying until success (calling code cancels if appropriate); skip when something else reconnected first.
      () => physicalConnection.eiscp.connected,
      async (avr) => this.queryAllZonesState(avr, physicalConnection.eiscp, "after scheduled reconnection")
    );
  }

  // Whether a reconnect for this AVR is running now or waits for its timer.
  isReconnectPending(physicalAVR: string): { running: boolean; scheduled: boolean } {
    return { running: this.reconnectionManager.isReconnecting(physicalAVR), scheduled: this.reconnectionManager.hasScheduledReconnection(physicalAVR) };
  }

  async attemptReconnection(physicalAVR: string, context: string = "Reconnection"): Promise<{ success: boolean }> {
    const conn = this.physicalConnections.get(physicalAVR);
    if (!conn) {
      return { success: false };
    }
    const avr = conn.avrConfig;
    if (!avr) return { success: false };
    try {
      const result = await this.reconnectionManager.attemptReconnection(physicalAVR, conn.eiscp, { model: avr.model, host: avr.ip, port: avr.port }, context);
      if (result.success) {
        this.reconnectionManager.cancelScheduledReconnection(physicalAVR);
      }
      return result;
    } catch (err) {
      log.warn(`${logSource} [${physicalAVR}] Reconnection attempt failed:`, err);
      return { success: false };
    }
  }

  // Run `fn` while another client talks to the AVR, such as setup's input-source probe. The AVR keeps one connection
  // per source address and the probe connects from the same address, so it drops ours; reconnecting while the probe
  // still waits for its answer would drop the probe in turn (setup would then show no AVR-reported inputs). So no
  // reconnect is scheduled for that AVR until `fn` is done; then it is, if the connection is still down.
  async whileReconnectHeld<T>(physicalAVR: string, fn: () => Promise<T>): Promise<T> {
    this.reconnectHeld.add(physicalAVR);
    this.reconnectionManager.cancelScheduledReconnection(physicalAVR);
    try {
      return await fn();
    } finally {
      this.reconnectHeld.delete(physicalAVR);
      const connection = this.physicalConnections.get(physicalAVR);
      if (connection && connection.avrConfig && !connection.eiscp.connected) {
        this.scheduleReconnect(physicalAVR, connection, connection.avrConfig);
      }
    }
  }

  cancelAllScheduledReconnections(): void {
    this.reconnectionManager.cancelAllScheduledReconnections();
  }

  cancelScheduledReconnection(physicalAVR: string): void {
    this.reconnectionManager.cancelScheduledReconnection(physicalAVR);
  }

  disconnectAll(): void {
    for (const [physicalAVR, connection] of this.physicalConnections) {
      try {
        log.info(`${logSource} [${physicalAVR}] Disconnecting AVR`);
        connection.eiscp.disconnect();
      } catch (err) {
        log.warn(`${logSource} [${physicalAVR}] Error disconnecting AVR:`, err);
      }
    }
  }

  clearAllConnections(): void {
    for (const physicalAvr of [...this.physicalConnections.keys()]) this.removeConnection(physicalAvr);
  }

  // Remove the connections of AVRs that are no longer configured. Returns the physical AVRs removed.
  reconcilePhysicalConnections(desiredPhysicalAvrs: readonly string[]): string[] {
    const desired = new Set(desiredPhysicalAvrs);
    const removed = [...this.physicalConnections.keys()].filter((physicalAvr) => !desired.has(physicalAvr));
    for (const physicalAvr of removed) this.removeConnection(physicalAvr);
    return removed;
  }

  // Stop everything of one connection: its scheduled reconnect, the receiver's timers and the socket.
  private removeConnection(physicalAvr: string): void {
    const connection = this.physicalConnections.get(physicalAvr);
    this.reconnectionManager.cancelScheduledReconnection(physicalAvr);
    connection?.commandReceiver.cleanup();
    connection?.eiscp.disconnect();
    this.physicalConnections.delete(physicalAvr);
    this.unavailable.delete(physicalAvr);
    log.info(`${logSource} [${physicalAvr}] Removed AVR connection`);
  }
}
