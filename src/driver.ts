/*jslint node:true nomen:true*/
"use strict";
import * as uc from "@unfoldedcircle/integration-api";
import EiscpDriver from "./eiscp.js";
import { ConfigStore, configPathFor } from "./configManager.js";
import { IntegrationConfig, AvrConfig, buildEntityId, buildPhysicalAvrId, physicalAvrIdFromEntityId, DEFAULT_QUEUE_THRESHOLD, normalizeAvrConfig } from "./configConstants.js";
import { CommandSender } from "./commandSender.js";
import { CommandReceiver } from "./commandReceiver.js";
import { ReconnectionManager } from "./reconnectionManager.js";
import { AvrStateManager } from "./avrState.js";
import { AvrStateQueryService } from "./avrStateQuery.js";
import { MediaBrowser } from "./mediaBrowser.js";
import { MediaBrowserServices } from "./mediaBrowserServices.js";
import log, { setLogLevel } from "./loggers.js";
import { logGeneratedCount } from "./simpleCommands.js";
import SetupHandler from "./setupHandler.js";
import EntityRegistrar from "./entityRegistrar.js";
import ConnectionManager from "./connectionManager.js";
import { SelectEntityHandler } from "./selectEntityHandler.js";
import { DIRAC_OPTION_LABELS, diracOptionToServiceKey } from "./diracSelect.js";
import { remoteEntityCommandHandler } from "./remoteEntityCommandHandler.js";
import SubscriptionHandler from "./subscriptionHandler.js";
import { ChangedOnlyIntegrationAPI } from "./changedOnlyIntegrationApi.js";
import { NumberEntityHandler } from "./numberEntities.js";
import { LATE_NIGHT_COMMAND, SOUND_SELECTS, SOUND_SETTINGS, SoundSwitchHandler, soundSelectSpec, soundSettingCommands } from "./soundSettings.js";
import { supportsToggleItem } from "./remoteFirmware.js";
import ConnectCoordinator from "./connectCoordinator.js";
import { AvrInstance, type AvrStateApi } from "./types.js";
import { AvrContextRegistry } from "./avrContext.js";
import { readDriverMetadata } from "./driverMetadata.js";
import { setZoneEntitiesAvailability } from "./entityAvailability.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { delay } from "./utils.js";
import { SetupInputSourceProbe } from "./setupInputSourceProbe.js";
import { EntityRegistrationCoordinator } from "./entityRegistrationCoordinator.js";
import { ALL_SUFFIXES, SELECT_SUFFIXES, baseEntityIdOf } from "./sensorSuffixes.js";
import { AvrInfoRefresh } from "./avrInfoRefresh.js";
import { AvrInfoApplier } from "./avrInfoApplier.js";
import { EntityPublisher } from "./entityPublisher.js";
import { createListeningModeSend } from "./listeningModeSelection.js";
import { createTunerPresetRecall } from "./tunerPresetRecall.js";
import { BLUETOOTH_TX_COMMAND, BLUETOOTH_TX_OPTIONS, createBluetoothTxSend } from "./bluetoothTransmitter.js";

const logSource = "driver:";

export default class Driver {
  private driver: uc.IntegrationAPI;
  private config: IntegrationConfig;
  private reconnectionManager: ReconnectionManager = new ReconnectionManager();
  private connectionManager: ConnectionManager;
  private readonly avrInstances = new Map<string, AvrInstance>();
  private readonly avrStateApi: AvrStateApi = new AvrStateManager();
  // Per-AVR runtime state for every configured AVR. Owned by the driver and passed to every component that needs it.
  private readonly avrContexts = new AvrContextRegistry();
  // The integration config (config.json in the Integration API config dir). The only store on that file.
  private readonly configStore: ConfigStore;
  // Debounces state queries per zone entity; shared by the driver and the subscription handler.
  private readonly avrStateQuery = new AvrStateQueryService();
  // Entities the Remote subscribed (see the SubscribeEntities handler); an entity taken away is forgotten.
  private readonly subscribedEntities = new Set<string>();
  private readonly mediaBrowser: MediaBrowser;
  private driverVersion: string = "unknown";

  // Handler extracted to separate module for clarity/testing
  private setupHandler?: InstanceType<typeof SetupHandler>;
  private entityRegistrar: EntityRegistrar;
  private listeningModeHandler: SelectEntityHandler;
  private inputSelectorHandler: SelectEntityHandler;
  private tunerPresetsHandler: SelectEntityHandler;
  // Collects the AVR info (NRI) after a connect or setup save, and again while it is still settling.
  private readonly avrInfoRefresh = new AvrInfoRefresh(
    () => this.listPhysicalAvrs(),
    (physicalAvr) => this.queryAvrInfo(physicalAvr)
  );
  private diracHandler: SelectEntityHandler;
  private bluetoothTxHandler: SelectEntityHandler;
  private numberHandler: NumberEntityHandler;
  private readonly soundSwitchHandler: SoundSwitchHandler;
  private readonly soundSelectHandlers: ReadonlyMap<string, SelectEntityHandler>;
  private remoteEntityCommandHandler: remoteEntityCommandHandler;
  private subscriptionHandler: SubscriptionHandler;
  private connectCoordinator: ConnectCoordinator;
  private entityRegistrationCoordinator: EntityRegistrationCoordinator;
  private readonly entityPublisher: EntityPublisher;
  private readonly avrInfoApplier: AvrInfoApplier;
  private readonly setupInputSourceProbe = new SetupInputSourceProbe();

  // `integrationApi`: the Remote's Integration API, sending only changed entity attributes (tests pass a stand-in that
  // starts no server).
  constructor(integrationApi: uc.IntegrationAPI = new ChangedOnlyIntegrationAPI()) {
    this.driver = integrationApi;
    // Initialize driver first so we can determine the correct config directory
    this.driver.init("driver.json", this.handleDriverSetup.bind(this));

    // Read driver version early so it's available when creating command receivers
    const metadata = readDriverMetadata();
    this.driverVersion = metadata.driverVersion;
    if (metadata.error) {
      log.warn("%s Could not read driver version in constructor:", logSource, metadata.error);
    }

    // Use the Integration API config dir so the Integration Manager can back up and restore the same files
    let configDir: string | undefined;
    try {
      configDir = this.driver.getConfigDirPath();
      log.info("%s Using persistent config directory: %s", logSource, configDir ?? process.cwd());
    } catch (err) {
      log.warn("%s Could not determine driver config directory, falling back to environment or CWD", logSource, err);
    }
    this.configStore = new ConfigStore(configPathFor(configDir));

    // Now load config from the correct path and continue setup
    this.config = this.configStore.load();
    log.info("%s Active config file: %s", logSource, this.configStore.path);
    if (this.config.logLevel) setLogLevel(this.config.logLevel);
    logGeneratedCount();

    this.connectionManager = new ConnectionManager(this.reconnectionManager, this.queryAllZonesState.bind(this), this.avrContexts, this.configStore, {
      stateReader: this.avrStateApi,
      onAvailabilityChange: this.handleAvrAvailability.bind(this)
    });

    // Media browsing for all entities, on the driver's state manager and registry.
    this.mediaBrowser = new MediaBrowser(this.avrStateApi, new MediaBrowserServices(this.avrContexts, this.configStore));
    this.entityRegistrar = new EntityRegistrar(this.avrStateApi, this.avrContexts, this.mediaBrowser, this.configStore);

    // Command handlers of the select entities and the remote entity.
    this.listeningModeHandler = new SelectEntityHandler(this.driver, this.connectionManager, this.avrInstances, {
      entitySuffix: "_listening_mode",
      eiscpCommand: "listening-mode",
      logLabel: "Listening Mode",
      getOptions: (avrEntry) => {
        const audioFormat = this.avrStateApi.getAudioFormat(avrEntry);
        return this.entityRegistrar.getListeningModeOptions(audioFormat !== "unknown" ? audioFormat : undefined, avrEntry);
      },
      sendOptionToAvr: createListeningModeSend(this.avrContexts),
      showBeforeSending: true
    });
    this.inputSelectorHandler = new SelectEntityHandler(this.driver, this.connectionManager, this.avrInstances, {
      entitySuffix: "_input_selector",
      eiscpCommand: "input-selector",
      logLabel: "Input Selector",
      getOptions: (avrEntry) => this.entityRegistrar.getInputSelectorOptions(avrEntry)
    });
    this.tunerPresetsHandler = new SelectEntityHandler(this.driver, this.connectionManager, this.avrInstances, {
      entitySuffix: "_tuner_presets",
      eiscpCommand: "preset",
      logLabel: "Tuner Presets",
      getOptions: (avrEntry) => this.entityRegistrar.getTunerPresetOptions(avrEntry),
      sendOptionToAvr: createTunerPresetRecall(this.avrContexts, this.avrStateApi)
    });
    this.diracHandler = new SelectEntityHandler(this.driver, this.connectionManager, this.avrInstances, {
      entitySuffix: "_dirac",
      eiscpCommand: "dirac",
      logLabel: "Dirac",
      getOptions: () => [...DIRAC_OPTION_LABELS],
      optionToArg: diracOptionToServiceKey
    });
    this.bluetoothTxHandler = new SelectEntityHandler(this.driver, this.connectionManager, this.avrInstances, {
      entitySuffix: SELECT_SUFFIXES.bluetoothTx,
      eiscpCommand: BLUETOOTH_TX_COMMAND,
      logLabel: "Bluetooth transmitter",
      getOptions: () => Object.values(BLUETOOTH_TX_OPTIONS),
      sendOptionToAvr: createBluetoothTxSend(this.avrContexts),
      showOnlyAvrReports: true
    });
    this.numberHandler = new NumberEntityHandler(this.connectionManager, this.avrInstances);
    this.soundSwitchHandler = new SoundSwitchHandler(this.connectionManager, this.avrInstances);
    this.soundSelectHandlers = new Map(
      SOUND_SELECTS.map((setting) => [
        setting.suffix,
        new SelectEntityHandler(
          this.driver,
          this.connectionManager,
          this.avrInstances,
          soundSelectSpec(setting, (avrEntry) => (setting.command === LATE_NIGHT_COMMAND ? this.avrContexts.forEntity(avrEntry)?.lateNightOptions : undefined))
        )
      ])
    );
    this.remoteEntityCommandHandler = new remoteEntityCommandHandler(this.driver, this.connectionManager, this.avrInstances, this.avrStateApi, this.avrContexts);
    this.subscriptionHandler = new SubscriptionHandler(this.connectionManager, this.avrInstances, this.avrStateQuery);
    this.entityPublisher = new EntityPublisher({
      driver: this.driver,
      entityRegistrar: this.entityRegistrar,
      inputSelectorHandler: this.inputSelectorHandler,
      remoteEntityCommandHandler: this.remoteEntityCommandHandler,
      tunerPresetsHandler: this.tunerPresetsHandler,
      registrationCoordinator: () => this.entityRegistrationCoordinator,
      createRawSend: this.createRawSend.bind(this),
      avrInstances: this.avrInstances
    });
    this.avrInfoApplier = new AvrInfoApplier({
      configStore: this.configStore,
      avrContexts: this.avrContexts,
      publisher: this.entityPublisher,
      getConfig: () => this.config,
      setConfig: (config) => (this.config = config),
      refreshZoneRuntimeConfig: this.refreshZoneRuntimeConfig.bind(this),
      noteReply: (physicalAvr, changed) => this.avrInfoRefresh.noteReply(physicalAvr, changed)
    });
    this.entityRegistrationCoordinator = this.createEntityRegistrationCoordinator();

    // Create connect coordinator — orchestrates physical connections, zone instances, and initial queries
    this.connectCoordinator = new ConnectCoordinator(this.connectionManager, this.avrInstances, this.queryAvrState.bind(this), this.createAvrSpecificConfig.bind(this));
    this.setupDriverEvents();
    this.setupEventHandlers();
    log.info("%s Loaded config at startup: %o", logSource, this.config);

    // Register entities from config at startup (like Python integrations do) This ensures entities survive reboots - they're registered before Connect event
    if (this.config.avrs && this.config.avrs.length > 0) {
      this.registerAvailableEntities();
    }
  }

  private async handleDriverSetup(msg: uc.SetupDriver): Promise<uc.SetupAction> {
    // Delegate to the extracted SetupHandler to keep Driver focused on runtime behavior
    if (!this.setupHandler) {
      const host = {
        driver: this.driver,
        getConfigDirPath: () => this.driver.getConfigDirPath(),
        onConfigSaved: async () => {
          const nextConfig = this.configStore.load();
          this.reconcileConfiguration(nextConfig);
          this.config = nextConfig;
          if (this.config.logLevel) setLogLevel(this.config.logLevel);
          this.registerAvailableEntities();
          await this.handleConnect();
          for (const avrConfig of this.config.avrs ?? []) {
            this.entityPublisher.updateInputSourceOptions(avrConfig);
          }
        },
        onConfigCleared: async () => {
          this.avrInfoRefresh.cancel();
          this.reconcileConfiguration({ avrs: [] });
          this.configStore.clear();
          this.config = this.configStore.load();
          if (this.config.logLevel) setLogLevel(this.config.logLevel);
          this.avrInstances.clear();
          this.connectionManager.clearAllConnections();
          this.avrContexts.clear();
          this.avrStateApi.clearAllState();
          await this.driver.setDeviceState(uc.DeviceStates.Disconnected);
        },
        queryInputSources: ({ model, ip, port }: { model: string; ip: string; port: number }) =>
          this.connectionManager.whileReconnectHeld(buildPhysicalAvrId(model, ip), () => this.setupInputSourceProbe.query(model, ip, port)),
        log,
        configStore: this.configStore
      };
      this.setupHandler = new SetupHandler(host);
    }
    return this.setupHandler.handle(msg);
  }

  private registerAvailableEntities(): void {
    log.info("%s Registering available entities from config", logSource);
    const registered = new Set(this.entityRegistrationCoordinator.register(this.config.avrs ?? [], (config) => buildEntityId(config.model, config.ip, config.zone), this.createRawSend.bind(this)));
    // A reconfigure can switch an entity option off (sensors, number entities, ...): drop the entities of each zone
    // that this config no longer creates, so the Remote stops offering them. Zones and AVRs that are gone are
    // handled in reconcileConfiguration.
    for (const avr of this.config.avrs ?? []) {
      const zoneEntityId = buildEntityId(avr.model, avr.ip, avr.zone);
      for (const id of ALL_SUFFIXES.map((suffix) => `${zoneEntityId}${suffix}`)) {
        if (!registered.has(id) && this.dropEntity(id)) {
          log.info("%s [%s] Entity no longer created by the configuration, removed: %s", logSource, zoneEntityId, id);
        }
      }
    }
  }

  // Take an entity away from the Remote. Besides the available pool, an entity the Remote already uses (on a page or
  // in an activity) is in the configured pool, which answers the Remote's state requests and takes updates: there it
  // is shown as unavailable and dropped, as after a restart, instead of working on until then. Returns true when the
  // entity was available.
  private dropEntity(id: string): boolean {
    this.subscribedEntities.delete(id);
    const configuredPool = this.driver.getConfiguredEntities();
    if (configuredPool.contains(id)) {
      // Every entity type has the state UNAVAILABLE.
      this.driver.updateEntityAttributes(id, { state: uc.SensorStates.Unavailable });
      configuredPool.removeEntity(id);
    }
    const availablePool = this.driver.getAvailableEntities();
    return availablePool.contains(id) && availablePool.removeEntity(id);
  }

  // Forget everything of the zones and AVRs that `nextConfig` no longer has: connections, zone instances, available
  // entities, zone state and the AVR's runtime context (presets, inputs, menus). Without that, deleting an AVR and
  // adding it again brought back its old presets and browse state.
  private reconcileConfiguration(nextConfig: IntegrationConfig): void {
    const removedZones = this.connectCoordinator.reconcile(nextConfig);
    const keptPhysicalAvrs = new Set((nextConfig.avrs ?? []).map((avr) => buildPhysicalAvrId(avr.model, avr.ip)));
    for (const entityId of removedZones) {
      this.avrStateApi.clearState(entityId);
      const physicalAVR = physicalAvrIdFromEntityId(entityId);
      if (physicalAVR && !keptPhysicalAvrs.has(physicalAVR)) this.avrContexts.delete(physicalAVR);
    }

    for (const entityId of removedZones) {
      for (const id of [entityId, ...ALL_SUFFIXES.map((suffix) => `${entityId}${suffix}`)]) this.dropEntity(id);
    }
  }

  private createEntityRegistrationCoordinator(): EntityRegistrationCoordinator {
    return new EntityRegistrationCoordinator({
      entityRegistrar: this.entityRegistrar,
      listeningModeHandler: this.listeningModeHandler,
      inputSelectorHandler: this.inputSelectorHandler,
      tunerPresetsHandler: this.tunerPresetsHandler,
      diracHandler: this.diracHandler,
      bluetoothTxHandler: this.bluetoothTxHandler,
      numberHandler: this.numberHandler,
      soundSwitchHandler: this.soundSwitchHandler,
      soundSelectHandlers: this.soundSelectHandlers,
      remoteEntityCommandHandler: this.remoteEntityCommandHandler,
      sharedCommandHandler: this.sharedCmdHandler.bind(this),
      registerEntity: (entity, avrEntry) => this.entityPublisher.registerEntity(entity, avrEntry),
      logDisabled: (message) => log.info(message),
      updateEntityAttributes: (entityId, attributes) => this.driver.updateEntityAttributes(entityId, attributes)
    });
  }

  private createRawSend(avrConfig: AvrConfig): (cmd: string) => Promise<void> {
    const physicalAVR = buildPhysicalAvrId(avrConfig.model, avrConfig.ip);
    return async (cmd: string): Promise<void> => {
      const conn = this.connectionManager.getPhysicalConnection(physicalAVR);
      await conn?.eiscp?.raw(cmd);
    };
  }

  // The physical AVRs in the config, each once.
  private listPhysicalAvrs(): string[] {
    return [...new Set((this.config.avrs ?? []).map((avrConfig) => buildPhysicalAvrId(avrConfig.model, avrConfig.ip)))];
  }

  // Ask one AVR for its info document (NRI): the AVR info carries the presets, inputs, services and the maximum display
  // volume, all of which can be relevant to a config the user just changed. It deliberately bypasses the staleness
  // check of the regular state query. NRI is a device-wide document: one query per AVR, for its first configured zone.
  private async queryAvrInfo(physicalAVR: string): Promise<void> {
    const avrConfig = (this.config.avrs ?? []).find((avr) => buildPhysicalAvrId(avr.model, avr.ip) === physicalAVR);
    if (!avrConfig) return;
    const eiscp = this.connectionManager.getPhysicalConnection(physicalAVR)?.eiscp;
    if (!eiscp || !eiscp.connected) {
      log.debug("%s [%s] Not connected, cannot collect the AVR info", logSource, buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone));
      return;
    }

    log.info("%s [%s] Collecting the AVR info...", logSource, physicalAVR);
    try {
      await eiscp.command({ zone: avrConfig.zone, command: "avr-info", args: "query" });
    } catch (err) {
      log.warn("%s [%s] Failed to collect the AVR info:", logSource, physicalAVR, err);
    }
  }

  // An NRI reply arrived for the AVR of `entityId` (see AvrInfoApplier).
  private handleAvrInfo(entityId: string): void {
    this.avrInfoApplier.apply(entityId);
  }

  // All zones of an AVR share the learned listening modes, so each gets the simple command for a new one.
  private handleListeningModeLearned(entityId: string): void {
    const physicalAVR = physicalAvrIdFromEntityId(entityId);
    for (const avrConfig of this.config.avrs ?? []) {
      if (buildPhysicalAvrId(avrConfig.model, avrConfig.ip) === physicalAVR) this.entityPublisher.publishLearnedCommands(avrConfig);
    }
  }

  // A sound setting on "auto" that the AVR reported is stored as discovered: create its entity now. The config is
  // reloaded first, as a later registration of all entities (registerAvailableEntities) drops an entity its config no
  // longer creates.
  private handleSoundSettingDiscovered(entityId: string, command: string): void {
    this.config = this.configStore.load();
    const avrConfig = this.config.avrs?.find((avr) => buildEntityId(avr.model, avr.ip, avr.zone) === entityId);
    const setting = SOUND_SETTINGS.find((s) => s.command === command);
    if (avrConfig && setting) this.entityRegistrationCoordinator.registerSoundEntity(avrConfig, setting);
  }

  // Grey out (or restore) every entity of an AVR's configured zones when its TCP connection drops (or comes back).
  private handleAvrAvailability(physicalAVR: string, available: boolean): void {
    const zoneEntityIds = (this.config.avrs ?? [])
      .filter((avrConfig) => buildPhysicalAvrId(avrConfig.model, avrConfig.ip) === physicalAVR)
      .map((avrConfig) => buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone));
    // A query sent before the connection was lost says nothing about the state after it: without this, a connection that
    // is back within seconds was not queried, as if that query were still recent.
    if (!available) for (const zoneEntityId of zoneEntityIds) this.avrStateQuery.forgetQuery(zoneEntityId);
    setZoneEntitiesAvailability(this.driver, zoneEntityIds, available, this.avrStateApi);
  }

  // Push a refreshed per-zone runtime config into the live command handlers after a config change.
  private refreshZoneRuntimeConfig(avrConfig: AvrConfig): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    const avrSpecificConfig = this.createAvrSpecificConfig(avrConfig);

    const instance = this.avrInstances.get(avrEntry);
    if (instance) {
      instance.config = avrConfig;
      instance.commandSender.updateConfig(avrSpecificConfig);
    }
    const physicalConnection = this.connectionManager.getPhysicalConnection(buildPhysicalAvrId(avrConfig.model, avrConfig.ip));
    physicalConnection?.commandReceiver.updateConfig(avrSpecificConfig);
  }

  private setupDriverEvents() {
    this.driver.on(uc.Events.Connect, () => {
      return this.runEventHandler("Connect", async () => {
        log.info(`${logSource} ===== CONNECT EVENT RECEIVED =====`);
        log.info(`${logSource} Driver version: ${this.driverVersion}`);
        // Not awaited: connecting the AVRs does not depend on it.
        void this.offerPowerSwitch();
        await this.handleConnect();
      });
    });
    this.driver.on(uc.Events.EnterStandby, () => {
      return this.runEventHandler("EnterStandby", async () => {
        log.info(`${logSource} ===== ENTER STANDBY EVENT RECEIVED =====`);
        log.info(`${logSource} Remote entering standby, disconnecting AVR(s) to save battery...`);
        this.connectionManager.cancelAllScheduledReconnections();
        this.avrInfoRefresh.cancel();
        this.connectionManager.disconnectAll();
        await this.driver.setDeviceState(uc.DeviceStates.Disconnected);
      });
    });
    this.driver.on(uc.Events.ExitStandby, () => {
      return this.runEventHandler("ExitStandby", async () => {
        log.info(`${logSource} ===== EXIT STANDBY EVENT RECEIVED =====`);
        await this.handleConnect();
      });
    });
  }

  private async queryAvrState(avrEntry: string, eiscp: EiscpDriver, context: string): Promise<void> {
    if (!eiscp.connected) {
      log.warn(`${logSource} [${avrEntry}] Cannot query AVR state (${context}), not connected`);
      return;
    }

    const instance = this.avrInstances.get(avrEntry);
    const zone = instance?.config.zone || "main";
    const queueThreshold = instance?.config.queueThreshold ?? DEFAULT_QUEUE_THRESHOLD;

    // Delegate to query service (includes its own debounce guard)
    await this.avrStateQuery.queryAvrState(avrEntry, eiscp, zone, context, queueThreshold, instance ? soundSettingCommands(instance.config) : []);
  }

  // Query state for all zones of a physical AVR after it was (re)connected. Also zones last known as off, or not known
  // yet: they can have been switched on while there was no connection, and the AVR does not report that by itself.
  private async queryAllZonesState(physicalAVR: string, eiscp: EiscpDriver, context: string): Promise<void> {
    const queried: string[] = [];
    let firstZone = true;
    for (const [avrEntry, instance] of this.avrInstances) {
      const entryPhysicalAVR = buildPhysicalAvrId(instance.config.model, instance.config.ip);
      if (entryPhysicalAVR === physicalAVR) {
        const queueThreshold = instance.config.queueThreshold ?? DEFAULT_QUEUE_THRESHOLD;
        // Wait between zones (except first) to give AVR time to process
        if (!firstZone) {
          await delay(queueThreshold);
        }
        firstZone = false;

        // record before asking to avoid duplicates when subscription handler fires
        queried.push(avrEntry);
        await this.queryAvrState(avrEntry, eiscp, context);
      }
    }
    if (queried.length > 0) {
      this.avrStateQuery.recordQueries(queried);
    }
  }

  // Create IntegrationConfig for a specific AVR zone. OCP: field coercion lives in normalizeAvrConfig — this method never changes.
  private createAvrSpecificConfig(avrConfig: AvrConfig): IntegrationConfig {
    const n = normalizeAvrConfig(avrConfig);
    return {
      avrs: [{ ...n }],
      queueThreshold: n.queueThreshold,
      albumArtURL: n.albumArtURL,
      volumeScale: n.volumeScale,
      volumeDisplay: n.volumeDisplay,
      adjustVolumeDispl: n.adjustVolumeDispl,
      // Backward compatibility fields for existing code
      model: n.model,
      ip: n.ip,
      port: n.port
    };
  }

  // Give the page of the remote entities a power switch if the Remote's firmware knows that item.
  private async offerPowerSwitch(): Promise<void> {
    try {
      const { os } = await this.driver.getRemoteVersion();
      const supported = supportsToggleItem(os);
      log.info("%s Remote firmware %s, power switch on the remote entity page: %s", logSource, os ?? "unknown", supported ? "yes" : "no");
      if (supported === this.entityRegistrar.remoteSupportsToggleItem) return;
      this.entityRegistrar.remoteSupportsToggleItem = supported;
      for (const avrConfig of this.config.avrs ?? []) {
        if (avrConfig.createRemoteEntity === true) this.entityPublisher.updateRemoteEntity(avrConfig);
      }
    } catch (err) {
      log.warn("%s Could not ask the Remote's firmware version, the remote entity page keeps its current power control: %s", logSource, err);
    }
  }

  private async handleConnect() {
    // Reload config to get latest AVR list
    const nextConfig = this.configStore.load();
    this.reconcileConfiguration(nextConfig);
    this.config = nextConfig;
    if (this.config.logLevel) setLogLevel(this.config.logLevel);

    const hasInstances = await this.connectCoordinator.connect(
      this.config,
      (avrConfig) => (eiscpInstance) => {
        const avrSpecificConfig = this.createAvrSpecificConfig(avrConfig);
        return new CommandReceiver(
          this.driver,
          avrSpecificConfig,
          eiscpInstance,
          this.avrStateApi,
          this.avrContexts,
          this.mediaBrowser,
          this.configStore,
          this.driverVersion,
          this.handleAvrInfo.bind(this),
          this.handleListeningModeLearned.bind(this),
          this.handleSoundSettingDiscovered.bind(this)
        );
      },
      (avrSpecificConfig, eiscp, commandReceiver) =>
        new CommandSender(this.driver, avrSpecificConfig, eiscp, this.avrStateApi, commandReceiver, this.avrContexts, this.mediaBrowser, (entityId) =>
          this.connectionManager.ensureConnectedForCommand(buildPhysicalAvrId(avrSpecificConfig.model!, avrSpecificConfig.ip!), entityId)
        )
    );

    if (hasInstances) {
      await this.driver.setDeviceState(uc.DeviceStates.Connected);
    } else {
      await this.driver.setDeviceState(uc.DeviceStates.Disconnected);
    }

    // Query AVR info only after all configured entities have been registered.
    await this.avrInfoRefresh.start();
  }

  private runEventHandler(name: string, handler: () => Promise<void>): Promise<void> {
    return handler().catch((err) => {
      log.error("%s %s event handler failed:", logSource, name, err);
    });
  }

  private async setupEventHandlers() {
    this.driver.on(uc.Events.Disconnect, () => {
      return this.runEventHandler("Disconnect", async () => {
        this.reconnectionManager.cancelAllScheduledReconnections();
        await this.driver.setDeviceState(uc.DeviceStates.Disconnected);
      });
    });

    this.driver.on(uc.Events.SubscribeEntities, (entityIds: string[]) => {
      return this.runEventHandler("SubscribeEntities", async () => {
        log.info("%s Entities subscribed: %s", logSource, entityIds.join(", "));
        // The library drops updates of entities the Remote has not subscribed yet, so AVR answers that arrived before
        // (the query after connecting, or after a setup that switched an entity on) never reached them, and the
        // subscription's own query is skipped when one ran just before. A zone with an entity subscribed for the first
        // time is therefore queried once, whatever the last query; entities subscribed before do not count (the Remote
        // subscribes all of them again on every reconnect). Only entities the library took on count: the Remote also
        // subscribes the ones on its pages that this configuration does not create, and those are ignored.
        const configuredPool = this.driver.getConfiguredEntities();
        const firstTime = entityIds.filter((id) => !this.subscribedEntities.has(id) && configuredPool.contains(id));
        const firstTimeZones = new Set(firstTime.map(baseEntityIdOf));
        for (const id of firstTime) this.subscribedEntities.add(id);
        for (const zoneEntityId of firstTimeZones) this.avrStateQuery.forgetQuery(zoneEntityId);
        // The subscription handler acts per zone (query, reconnect), so once per zone and batch: a query takes seconds,
        // and the zone's next entity, handled after it, could otherwise find the debounce expired and query again.
        const handledZones = new Set<string>();
        for (const entityId of entityIds) {
          this.entityPublisher.pushOptionsOnSubscribe(entityId);
          const zoneEntityId = baseEntityIdOf(entityId);
          if (handledZones.has(zoneEntityId)) continue;
          handledZones.add(zoneEntityId);
          await this.subscriptionHandler.handle(entityId);
        }
      });
    });

    this.driver.on(uc.Events.UnsubscribeEntities, (entityIds: string[]) => {
      for (const entityId of entityIds) {
        log.info("%s [%s] Unsubscribed entity", logSource, entityId);
      }
    });
  }

  // Use the sender class for command handling
  private async sharedCmdHandler(entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }): Promise<uc.StatusCodes> {
    // Get the AVR instance for this entity
    const instance = this.avrInstances.get(entity.id);
    if (!instance) {
      log.error("%s [%s] No AVR instance found for entity", logSource, entity.id);
      return uc.StatusCodes.NotFound;
    }
    return instance.commandSender.sharedCmdHandler(entity, cmdId, params);
  }

  async init() {
    log.info("%s Initializing...", logSource);

    // The integration can be upgraded while the remote is already connected. In that case the
    // Integration API may not emit a new Connect event, leaving NRI-only data (reported input
    // names and tuner presets) uncollected until the user reboots the remote. Run the normal
    // idempotent connection flow during initialization as well; a later Connect event will only
    // refresh the existing connection.
    if (this.config.avrs && this.config.avrs.length > 0) {
      await this.handleConnect();
    }
  }
}

// Auto-instantiate when run directly (not when imported, e.g. in tests)
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  // Last resort: Node ends the process on an unhandled rejection, which takes every entity of every AVR offline
  // until the Remote restarts the integration. Handlers catch their own errors; anything that still slips through
  // is logged instead.
  process.on("unhandledRejection", (reason) => {
    log.error("%s Unhandled promise rejection:", logSource, reason);
  });
  const driver = new Driver();
  void driver.init();
}
