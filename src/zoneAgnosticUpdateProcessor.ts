import { PRESET_BAND_DAB } from "./avrInfoStore.js";
import type { MediaBrowserServices } from "./mediaBrowserServices.js";
import * as uc from "@unfoldedcircle/integration-api";
import { findAvrConfig, type ConfigSource } from "./configManager.js";
import { IntegrationConfig } from "./configConstants.js";
import { EiscpDriver } from "./eiscp.js";
import log from "./loggers.js";
import { SONG_INFO } from "./constants.js";
import { getCanonicalServiceName } from "./serviceDetector.js";
import { toServiceId } from "./networkServices.js";
import { TuneInPreloader } from "./tuneInPreloader.js";
import { ZoneAgnosticMediaStateStore } from "./zoneAgnosticMediaState.js";
import { ZoneMediaRenderer } from "./zoneMediaRenderer.js";
import { DeezerZoneAgnosticAdapter, MusicServerZoneAgnosticAdapter, TidalZoneAgnosticAdapter, TuneInZoneAgnosticAdapter, type ZoneAgnosticServiceAdapter } from "./zoneAgnosticServiceAdapters.js";
import { ZoneAgnosticServiceCommandRouter } from "./zoneAgnosticServiceCommandRouter.js";
import { ZoneAgnosticFrontPanelRouter } from "./zoneAgnosticFrontPanelRouter.js";
import { TUNEIN_SERVICE_ID } from "./browseServiceContract.js";
import type { AvrStateApi } from "./types.js";
import type { AvrContextRegistry } from "./avrContext.js";
import type { NetworkNavigationMode } from "./configConstants.js";

const logSource = "zoneAgnosticUpdateProcessor:";

export class ZoneAgnosticUpdateProcessor {
  public static readonly ZONE_AGNOSTIC_COMMANDS = new Set<string>(["IFA", "DSN", "NST", "NLT", "NLT_CONTEXT", "NLS", "NLA", "FLD", "NTM", "metadata", "avr-info"]);

  private readonly mediaStateStore = new ZoneAgnosticMediaStateStore();
  // Per physical AVR: the DAB station name the preset slot was last asked for (see handleDsn).
  private readonly slotAskedForStation = new Map<string, string>();
  private readonly tuneInPreloader: TuneInPreloader;
  private readonly mediaRenderer: ZoneMediaRenderer;
  private readonly serviceAdapters: ZoneAgnosticServiceAdapter[];
  private readonly serviceCommandRouter: ZoneAgnosticServiceCommandRouter;
  private readonly frontPanelRouter: ZoneAgnosticFrontPanelRouter;
  private config: IntegrationConfig;

  constructor(
    private readonly driver: uc.IntegrationAPI,
    config: IntegrationConfig,
    private readonly eiscpInstance: EiscpDriver,
    private readonly state: AvrStateApi,
    private readonly avrContexts: AvrContextRegistry,
    private readonly mediaServices: MediaBrowserServices,
    private readonly configSource: ConfigSource
  ) {
    this.config = config;
    this.tuneInPreloader = new TuneInPreloader(eiscpInstance, (entityId) => this.mediaStateStore.getPhysicalAvrId(entityId), this.avrContexts, this.mediaServices);
    this.mediaRenderer = new ZoneMediaRenderer(driver, config, this.mediaStateStore, this.state);
    this.serviceAdapters = [
      new TuneInZoneAgnosticAdapter({
        avrContexts: this.avrContexts,
        state: this.state,
        mediaBrowserServices: this.mediaServices,
        getPhysicalAvrId: (entityId) => this.getPhysicalAvrId(entityId),
        getNetworkNavigationMode: (entityId) => this.getNetworkNavigationMode(entityId),
        isTuneInFullMenu: (zoneEntityId) => this.isTuneInFullMenu(zoneEntityId),
        preloadTuneInPresets: (sourceEntityId) => this.preloadTuneInPresets(sourceEntityId)
      }),
      new TidalZoneAgnosticAdapter({
        avrContexts: this.avrContexts,
        state: this.state,
        mediaBrowserServices: this.mediaServices,
        getPhysicalAvrId: (entityId) => this.getPhysicalAvrId(entityId),
        getNetworkNavigationMode: (entityId) => this.getNetworkNavigationMode(entityId)
      }),
      new DeezerZoneAgnosticAdapter({
        avrContexts: this.avrContexts,
        state: this.state,
        mediaBrowserServices: this.mediaServices,
        getPhysicalAvrId: (entityId) => this.getPhysicalAvrId(entityId),
        getNetworkNavigationMode: (entityId) => this.getNetworkNavigationMode(entityId)
      }),
      new MusicServerZoneAgnosticAdapter({
        avrContexts: this.avrContexts,
        state: this.state,
        mediaBrowserServices: this.mediaServices,
        getPhysicalAvrId: (entityId) => this.getPhysicalAvrId(entityId),
        getNetworkNavigationMode: (entityId) => this.getNetworkNavigationMode(entityId)
      })
    ];
    this.serviceCommandRouter = new ZoneAgnosticServiceCommandRouter(this.serviceAdapters);
    this.frontPanelRouter = new ZoneAgnosticFrontPanelRouter({
      avrContexts: this.avrContexts,
      driver,
      eiscpInstance,
      state: this.state,
      mediaStateStore: this.mediaStateStore,
      getPhysicalAvrId: (entityId) => this.getPhysicalAvrId(entityId),
      getNetZones: (sourceEntityId) => this.getNetZones(sourceEntityId),
      getServiceAdapter: (service) => this.getServiceAdapter(service),
      renderZoneMedia: (entityId, forceUpdate) => this.renderZoneMedia(entityId, forceUpdate),
      updateFrontPanelDisplay: (zoneEntityIds, text) => this.updateFrontPanelDisplay(zoneEntityIds, text),
      isNowPlayingDisplay: (displayText, serviceName) => this.isNowPlayingDisplay(displayText, serviceName),
      maybeRequestSongInfo: (serviceName, zoneCount) => this.maybeRequestSongInfo(serviceName, zoneCount)
    });
  }

  public updateConfig(config: IntegrationConfig): void {
    this.config = config;
    this.mediaRenderer.updateConfig(config);
  }

  public static isZoneAgnosticCommand(command: string): boolean {
    return ZoneAgnosticUpdateProcessor.ZONE_AGNOSTIC_COMMANDS.has(command);
  }

  private getPhysicalAvrId(entityId: string): string {
    return this.mediaStateStore.getPhysicalAvrId(entityId);
  }

  private getNetZones(sourceEntityId: string): string[] {
    return this.state.getEntitiesByPhysicalAvrAndSource(this.getPhysicalAvrId(sourceEntityId), "net");
  }

  private getServiceAdapter(service: string): ZoneAgnosticServiceAdapter | undefined {
    return this.serviceAdapters.find((adapter) => adapter.service === service);
  }

  // Fallback helper: return given zones if non-empty, otherwise return single-element array with fallback zone
  private ensureNonEmpty(zones: string[], fallbackZone: string): string[] {
    return zones.length > 0 ? zones : [fallbackZone];
  }

  private updateFrontPanelDisplay(zoneEntityIds: string[], text: string): void {
    for (const zoneEntityId of zoneEntityIds) {
      const frontPanelDisplaySensorId = `${zoneEntityId}_front_panel_display_sensor`;
      this.driver.updateEntityAttributes(frontPanelDisplaySensorId, {
        [uc.SensorAttributes.State]: uc.SensorStates.On,
        [uc.SensorAttributes.Value]: text
      });
    }
  }

  // Detect if FLD display text shows now-playing (e.g., "Spotify / Track Title") vs service name alone
  private isNowPlayingDisplay(displayText: string, serviceId: string): boolean {
    const displayName = getCanonicalServiceName(serviceId) ?? serviceId;
    return displayText.toLowerCase().includes(displayName.toLowerCase() + " / ");
  }

  private async maybeRequestSongInfo(serviceName: string, zoneCount: number): Promise<void> {
    if (zoneCount === 0) {
      return;
    }

    const hasSongInfo = SONG_INFO.some((name) => serviceName.includes(name));
    if (!hasSongInfo) {
      return;
    }

    await this.eiscpInstance.raw("NATQSTN");
    await this.eiscpInstance.raw("NTIQSTN");
    await this.eiscpInstance.raw("NALQSTN");
  }

  resetZone(entityId: string): void {
    this.mediaStateStore.resetZone(entityId);
  }

  async maybeUpdateImage(entityId: string, _force: boolean = false): Promise<void> {
    await this.mediaRenderer.maybeUpdateImage(entityId);
  }

  private async isTuneInFullMenu(zoneEntityId: string): Promise<boolean> {
    return String(findAvrConfig(this.configSource, zoneEntityId)?.tuneinMenuStyle ?? "").toLowerCase() === "full";
  }

  private getNetworkNavigationMode(zoneEntityId: string): NetworkNavigationMode {
    return findAvrConfig(this.configSource, zoneEntityId)?.networkNavigationMode ?? "modern";
  }

  private async preloadTuneInPresets(entityId: string): Promise<void> {
    await this.tuneInPreloader.preloadTuneInPresets(entityId);
  }

  // See TuneInPreloader.whileStopped.
  whileTuneInPreloadStopped<T>(entityId: string, play: (wasPreloading: boolean) => Promise<T>): Promise<T> {
    return this.tuneInPreloader.whileStopped(entityId, play);
  }

  // Drop stale TuneIn "now playing" marks for the entity's AVR (e.g. when it goes to standby), so a later
  // re-entry into TuneIn starts with a clean media browser instead of a stale previous station.
  clearTuneInBrowseMarkers(entityId: string): void {
    const netZones = this.getNetZones(entityId);
    this.getServiceAdapter(TUNEIN_SERVICE_ID)?.clearNowPlayingForZones?.(netZones);
  }

  async handleIfa(
    sourceEntityId: string,
    _eventZone: string,
    argument: Record<string, string> | undefined,
    onAudioFormatChanged: (zoneEntityId: string, audioInputValue: string) => Promise<void>
  ): Promise<void> {
    const audioInputValue = argument?.audioInputValue ?? "";
    const audioOutputValue = argument?.audioOutputValue ?? "";
    const listeningMode = argument?.listeningMode ?? "";
    const source = this.state.getSource(sourceEntityId);
    const affectedZones = this.state.getEntitiesByPhysicalAvrAndSource(this.getPhysicalAvrId(sourceEntityId), source);
    const targetZones = affectedZones.length > 0 ? affectedZones : [sourceEntityId];

    for (const zoneEntityId of targetZones) {
      const audioInputSensorId = `${zoneEntityId}_audio_input_sensor`;
      const audioOutputSensorId = `${zoneEntityId}_audio_output_sensor`;

      if (audioInputValue) {
        this.driver.updateEntityAttributes(audioInputSensorId, {
          [uc.SensorAttributes.State]: uc.SensorStates.On,
          [uc.SensorAttributes.Value]: audioInputValue
        });
        await onAudioFormatChanged(zoneEntityId, audioInputValue);
      }

      if (audioOutputValue) {
        this.driver.updateEntityAttributes(audioOutputSensorId, {
          [uc.SensorAttributes.State]: uc.SensorStates.On,
          [uc.SensorAttributes.Value]: audioOutputValue
        });
      }

      if (listeningMode) {
        this.driver.updateEntityAttributes(`${zoneEntityId}_listening_mode`, {
          [uc.SelectAttributes.CurrentOption]: listeningMode
        });
      }

      log.debug("%s IFA sync for [%s] (event zone %s)", logSource, zoneEntityId, _eventZone);
    }
  }

  async handleDsn(sourceEntityId: string, stationName: string, eventZone: string): Promise<void> {
    this.state.setSource(sourceEntityId, "dab", this.eiscpInstance, eventZone, this.driver);
    const physicalAvrId = this.getPhysicalAvrId(sourceEntityId);
    // While tuning to a preset the AVR first sends an empty DSN, then the name: an empty DSN leaves the selection.
    // A name that is no DAB preset does not tell whether the AVR left the preset: stations change their name (the
    // preset "SkyRadio" broadcasting "Sky Xmas"). The slot does tell, so the AVR is asked for it and its PRS answer
    // sets or clears the selection.
    const name = stationName.trim();
    const label = name ? this.avrContexts.get(physicalAvrId).tunerPresets.labelForName(name, PRESET_BAND_DAB) : undefined;

    const affectedZones = this.state.getEntitiesByPhysicalAvrAndSource(physicalAvrId, "dab");
    for (const zoneEntityId of affectedZones) {
      this.mediaStateStore.updateNowPlaying(zoneEntityId, "dab", {
        station: stationName,
        artist: "DAB Radio"
      });
      if (label) {
        this.driver.updateEntityAttributes(`${zoneEntityId}_tuner_presets`, {
          [uc.SelectAttributes.CurrentOption]: label
        });
      }
      await this.renderZoneMedia(zoneEntityId, true);
    }
    // On DAB the AVR's display shows the station name, but a preset recall brings no front panel text (FLD) by
    // itself: without this the sensor keeps the previous station. The empty DSN while tuning leaves it.
    if (name) this.updateFrontPanelDisplay(affectedZones, name);

    // Asked once per name: the AVR repeats the same DSN (in bursts, and on every state query).
    if (label) {
      this.slotAskedForStation.delete(physicalAvrId);
    } else if (name && affectedZones.length > 0 && this.slotAskedForStation.get(physicalAvrId) !== name) {
      this.slotAskedForStation.set(physicalAvrId, name);
      await this.eiscpInstance.raw("PRSQSTN");
    }

    log.info("%s DAB station set to %s (updated %d zone(s))", logSource, stationName, affectedZones.length);
  }

  async handleNlt(sourceEntityId: string, serviceName: string, eventZone: string): Promise<void> {
    const netZones = this.getNetZones(sourceEntityId);
    const affectedZones = this.ensureNonEmpty(netZones, sourceEntityId);
    const normalizedService = toServiceId(serviceName);
    const enteringZones: string[] = [];

    for (const zoneEntityId of affectedZones) {
      const previousSubSource = this.state.getSubSource(zoneEntityId);
      this.state.clearServiceEntryPending(zoneEntityId); // the AVR confirmed the service: entry runs once
      this.state.setSubSource(zoneEntityId, serviceName, this.eiscpInstance, eventZone, this.driver);
      // Track zones entering this service for adapter initialization
      if (previousSubSource !== normalizedService) {
        enteringZones.push(zoneEntityId);
      }
    }
    this.updateFrontPanelDisplay(affectedZones, serviceName);

    const serviceAdapter = this.getServiceAdapter(normalizedService);
    if (serviceAdapter?.onServiceEntered) {
      await serviceAdapter.onServiceEntered(sourceEntityId, affectedZones, enteringZones);
    }

    await this.maybeRequestSongInfo(normalizedService, affectedZones.length);
  }

  async handleNst(sourceEntityId: string, playbackStatus: string): Promise<void> {
    for (const zoneEntityId of this.getNetZones(sourceEntityId)) {
      this.state.setPlaybackStatus(zoneEntityId, playbackStatus, this.driver);
    }
  }

  async handleNltContext(sourceEntityId: string, title: string): Promise<void> {
    this.serviceCommandRouter.dispatchNltContext(sourceEntityId, title);
  }

  async handleNls(sourceEntityId: string, entry: string): Promise<void> {
    this.serviceCommandRouter.dispatchNls(sourceEntityId, entry);
  }

  async handleNla(sourceEntityId: string, xmlPayload: string): Promise<void> {
    this.serviceCommandRouter.dispatchNla(sourceEntityId, xmlPayload);
  }

  async handleFld(sourceEntityId: string, frontPanelText: string, eventZone: string): Promise<void> {
    await this.frontPanelRouter.handleFld(sourceEntityId, frontPanelText, eventZone);
  }

  async handleNtm(sourceEntityId: string, argument: string): Promise<void> {
    const [position, duration] = argument.split("/");
    const affectedZones = this.getNetZones(sourceEntityId);

    for (const zoneEntityId of affectedZones) {
      this.driver.updateEntityAttributes(zoneEntityId, {
        [uc.MediaPlayerAttributes.MediaPosition]: position || 0,
        [uc.MediaPlayerAttributes.MediaDuration]: duration || 0
      });
    }
  }

  async handleMetadata(sourceEntityId: string, argument: Record<string, string> | null): Promise<void> {
    await this.frontPanelRouter.handleMetadata(sourceEntityId, argument);

    const title = argument?.title || "unknown";
    const artist = argument?.artist || "unknown";
    const affectedZones = argument ? this.getNetZones(sourceEntityId) : [];
    if (affectedZones.length > 0) {
      log.info("%s metadata updated: %s - %s (updated %d zone(s))", logSource, artist, title, affectedZones.length);
    }
  }

  async renderEntity(entityId: string, forceUpdate: boolean = false): Promise<void> {
    await this.renderZoneMedia(entityId, forceUpdate);
  }

  private async renderZoneMedia(entityId: string, forceUpdate: boolean): Promise<void> {
    await this.mediaRenderer.renderZoneMedia(entityId, forceUpdate);
  }
}
