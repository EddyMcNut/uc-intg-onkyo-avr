/*jslint node:true nomen:true*/
"use strict";
import type { MediaBrowser } from "./mediaBrowser.js";
import * as uc from "@unfoldedcircle/integration-api";
import { Select, SelectStates } from "@unfoldedcircle/integration-api";
import { eiscpMappings } from "./eiscp-mappings.js";
import { ALL_SIMPLE_COMMANDS } from "./simpleCommands.js";
import { learnedSimpleCommandsOf } from "./learnedSimpleCommands.js";
import { getCompatibleListeningModes } from "./listeningModeFilters.js";
import { findAvrConfig, type ConfigStore } from "./configManager.js";
import { AVR_DEFAULTS, buildPhysicalAvrId } from "./configConstants.js";
import { getAvrSourceCatalog } from "./avrSourceCatalog.js";
import { getEffectiveInputSourceOptions } from "./inputSourceResolver.js";
import type { AvrContextRegistry } from "./avrContext.js";
import { parseTunerPresetMode } from "./configConstants.js";
import { getLearnedListeningModes } from "./learnedListeningModeStore.js";
import { displayListeningModeName, resolveListeningModes } from "./listeningModePreferences.js";
import { getKnownListeningModes } from "./listeningModePreferences.js";
import {
  isTidalMainMenuRequest,
  isTidalBackRequest,
  TIDAL_BACK_ID,
  TIDAL_ROOT_ID,
  TIDAL_ROOT_TYPE,
  isDeezerMainMenuRequest,
  isDeezerBackRequest,
  DEEZER_BACK_ID,
  DEEZER_ROOT_ID,
  DEEZER_ROOT_TYPE,
  isMusicServerMainMenuRequest,
  isMusicServerBackRequest,
  MUSIC_SERVER_BACK_ID,
  MUSIC_SERVER_ROOT_ID,
  MUSIC_SERVER_ROOT_TYPE
} from "./mediaBrowser.js";
import { createMenuBrowseHandler } from "./menuBrowseHandler.js";
import { createNumberEntities } from "./numberEntities.js";
import { createSoundSelectEntity, createSoundSwitchEntity, type SoundSelect, type SoundSetting } from "./soundSettings.js";
import { createPathNavigationContext, navigateToPathParent, needsNavigation, pathTargetOf } from "./titlePathNavigator.js";
import { tidalStore } from "./tidalBrowserStore.js";
import { deezerStore } from "./deezerBrowserStore.js";
import { musicServerStore } from "./musicServerBrowserStore.js";
import { TuneInBrowseHandler } from "./tuneInBrowseHandler.js";
import { DEEZER_SERVICE_ID, MUSIC_SERVER_SERVICE_ID, TIDAL_SERVICE_ID } from "./browseServiceContract.js";
import { SELECT_SUFFIXES } from "./sensorSuffixes.js";
import { DIRAC_OPTION_LABELS } from "./diracSelect.js";
import { createRemoteEntity as buildRemoteEntity } from "./remoteEntity.js";
import type { AvrStateApi } from "./types.js";
import log from "./loggers.js";
import { NavigationStopped } from "./netMenuControl.js";
import { BLUETOOTH_TX_OPTIONS } from "./bluetoothTransmitter.js";

const logSource = "entityRegistrar:";

type CmdHandlerFn = (entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }) => Promise<uc.StatusCodes>;
type RawSendFn = (cmd: string) => Promise<void>;

type EntityBrowseHandler = {
  browse(
    entityId: string,
    options: uc.BrowseOptions,
    mediaPlayerEntity: uc.MediaPlayer,
    cmdHandler: CmdHandlerFn | undefined,
    rawSend: RawSendFn | undefined
  ): Promise<uc.StatusCodes | uc.BrowseResult | undefined>;
};

export default class EntityRegistrar {
  private readonly browseHandlers: EntityBrowseHandler[];
  // Whether the Remote knows the toggle item on a remote entity's page (see remoteFirmware.ts). Until it said so, the
  // page has the power icon that every firmware shows.
  remoteSupportsToggleItem = false;

  constructor(
    private readonly avrStateApi: AvrStateApi,
    private readonly avrContexts: AvrContextRegistry,
    private readonly mediaBrowser: MediaBrowser,
    private readonly configStore: Pick<ConfigStore, "get" | "save">
  ) {
    this.browseHandlers = [
      new TuneInBrowseHandler(avrStateApi, avrContexts, this.mediaBrowser, this.configStore),
      createMenuBrowseHandler({
        providerLabel: "Tidal",
        logSource: "tidalBrowseHandler:",
        rootId: TIDAL_ROOT_ID,
        rootType: TIDAL_ROOT_TYPE,
        backId: TIDAL_BACK_ID,
        browseMedia: (entityId, options) => this.mediaBrowser.browseMedia(entityId, options),
        isMainMenuRequest: isTidalMainMenuRequest,
        isBackRequest: isTidalBackRequest,
        resolveMenuOption: (entityId, mediaId, mediaType) => this.mediaBrowser.services.tidal.resolveMenuOption(entityId, mediaId, mediaType),
        noteFolderOpened: (entityId, segment) => this.avrContexts.forEntity(entityId)?.netPaths.noteFolderOpened(TIDAL_SERVICE_ID, segment),
        resetState: (entityId) => tidalStore.resetState(entityId, this.avrContexts),
        getBrowseState: (entityId) => tidalStore.getBrowseState(entityId, this.avrContexts),
        listMenuItems: (entityId) => tidalStore.listOptions(entityId, this.avrContexts),
        getMenuDelay: (entityId) => this.getMenuDelay(entityId),
        waitForMenuStableBeforeHarvest: false,
        waitForXmlResponse: true,
        isServiceActive: (entityId) => !this.avrStateApi || this.avrStateApi.getSubSource(entityId) === "tidal"
      }),
      createMenuBrowseHandler({
        providerLabel: "Deezer",
        logSource: "deezerBrowseHandler:",
        rootId: DEEZER_ROOT_ID,
        rootType: DEEZER_ROOT_TYPE,
        backId: DEEZER_BACK_ID,
        browseMedia: (entityId, options) => this.mediaBrowser.browseMedia(entityId, options),
        isMainMenuRequest: isDeezerMainMenuRequest,
        isBackRequest: isDeezerBackRequest,
        resolveMenuOption: (entityId, mediaId, mediaType) => this.mediaBrowser.services.deezer.resolveMenuOption(entityId, mediaId, mediaType),
        noteFolderOpened: (entityId, segment) => this.avrContexts.forEntity(entityId)?.netPaths.noteFolderOpened(DEEZER_SERVICE_ID, segment),
        resetState: (entityId) => deezerStore.resetState(entityId, this.avrContexts),
        getBrowseState: (entityId) => deezerStore.getBrowseState(entityId, this.avrContexts),
        listMenuItems: (entityId) => deezerStore.listOptions(entityId, this.avrContexts),
        getMenuDelay: (entityId) => this.getMenuDelay(entityId),
        isServiceActive: (entityId) => !this.avrStateApi || this.avrStateApi.getSubSource(entityId) === "deezer",
        waitForXmlResponse: true,
        waitForMenuStableBeforeHarvest: false
      }),
      createMenuBrowseHandler({
        providerLabel: "Music Server",
        logSource: "musicServerBrowseHandler:",
        rootId: MUSIC_SERVER_ROOT_ID,
        rootType: MUSIC_SERVER_ROOT_TYPE,
        backId: MUSIC_SERVER_BACK_ID,
        browseMedia: (entityId, options) => this.mediaBrowser.browseMedia(entityId, options),
        isMainMenuRequest: isMusicServerMainMenuRequest,
        isBackRequest: isMusicServerBackRequest,
        resolveMenuOption: (entityId, mediaId, mediaType) => this.mediaBrowser.services.musicServer.resolveMenuOption(entityId, mediaId, mediaType),
        noteFolderOpened: (entityId, segment) => this.avrContexts.forEntity(entityId)?.netPaths.noteFolderOpened(MUSIC_SERVER_SERVICE_ID, segment),
        resetState: (entityId) => musicServerStore.resetState(entityId, this.avrContexts),
        getBrowseState: (entityId) => musicServerStore.getBrowseState(entityId, this.avrContexts),
        listMenuItems: (entityId) => musicServerStore.listOptions(entityId, this.avrContexts),
        getMenuDelay: (entityId) => this.getMenuDelay(entityId),
        waitForMenuStableBeforeHarvest: (entityId) => this.isLegacyNetworkNavigation(entityId),
        waitForXmlResponse: true,
        isServiceActive: (entityId) => !this.avrStateApi || this.avrStateApi.getSubSource(entityId) === "music-server"
      })
    ];
  }

  private isLegacyNetworkNavigation(entityId: string): boolean {
    return findAvrConfig(this.configStore, entityId)?.networkNavigationMode === "legacy";
  }

  private getMenuDelay(entityId: string): number {
    return findAvrConfig(this.configStore, entityId)?.netMenuDelay ?? AVR_DEFAULTS.netMenuDelay;
  }

  // Build a user-facing base name from an AVR entry id. Input format is typically: "MODEL HOST ZONE". Long style keeps the full entry, short style omits HOST (IP/hostname).
  private getDisplayBaseName(avrEntry: string): string {
    const match = findAvrConfig(this.configStore, avrEntry);
    const entityNameStyle = match?.entityNameStyle ?? "long";
    if (entityNameStyle !== "short") {
      return avrEntry;
    }

    const parts = avrEntry.trim().split(/\s+/);
    if (parts.length < 3) {
      return avrEntry;
    }

    const zoneToken = parts[parts.length - 1]?.toLowerCase();
    const zoneLabel = zoneToken === "main" ? "Main" : zoneToken === "zone2" ? "Zone 2" : zoneToken === "zone3" ? "Zone 3" : undefined;
    if (!zoneLabel) {
      return avrEntry;
    }

    const model = parts.slice(0, -2).join(" ").trim();
    if (!model) {
      return avrEntry;
    }

    return `${model} ${zoneLabel}`;
  }

  // Return listening mode options from per-code preferences, learned AVR values, or static mappings.
  getListeningModeOptions(audioFormat?: string, avrEntry?: string): string[] {
    // If avrEntry provided and config contains user-specified options, return them
    if (avrEntry) {
      try {
        const cfg = this.configStore.get();
        if (cfg && Array.isArray(cfg.avrs)) {
          const match = findAvrConfig(this.configStore, avrEntry);
          if (match?.listeningModes) {
            const learned = getLearnedListeningModes(this.configStore, avrEntry, this.avrStateApi.getSource(avrEntry), audioFormat ?? "");
            return resolveListeningModes(match.listeningModes, learned);
          }
        }
      } catch {
        // ignore and fall back to defaults
      }
    }

    if (avrEntry && audioFormat) {
      const learned = getLearnedListeningModes(this.configStore, avrEntry, this.avrStateApi.getSource(avrEntry), audioFormat);
      if (learned.length > 0) {
        return learned.map((mode) => mode.name).sort((a, b) => a.localeCompare(b));
      }
    }

    const lmdMappings = getKnownListeningModes();
    const excludeKeys = ["up", "down", "movie", "music", "game", "query"];
    const allModes = lmdMappings.map((mode) => displayListeningModeName(mode.aliases[0])).filter((key) => !excludeKeys.includes(key));
    const compatibleModes = getCompatibleListeningModes(audioFormat);
    if (compatibleModes) {
      return allModes.filter((mode) => compatibleModes.includes(mode)).sort();
    }
    return allModes.sort();
  }

  createMediaPlayerEntity(avrEntry: string, volumeScale: number, cmdHandler?: CmdHandlerFn, rawSend?: RawSendFn): uc.MediaPlayer {
    const displayBaseName = this.getDisplayBaseName(avrEntry);
    const mediaPlayerEntity = new uc.MediaPlayer(
      avrEntry,
      { en: displayBaseName },
      {
        features: [
          uc.MediaPlayerFeatures.OnOff,
          uc.MediaPlayerFeatures.Toggle,
          uc.MediaPlayerFeatures.PlayPause,
          uc.MediaPlayerFeatures.PlayMedia,
          uc.MediaPlayerFeatures.MuteToggle,
          uc.MediaPlayerFeatures.Volume,
          uc.MediaPlayerFeatures.VolumeUpDown,
          uc.MediaPlayerFeatures.ChannelSwitcher,
          uc.MediaPlayerFeatures.SelectSource,
          uc.MediaPlayerFeatures.BrowseMedia,
          uc.MediaPlayerFeatures.MediaTitle,
          uc.MediaPlayerFeatures.MediaArtist,
          uc.MediaPlayerFeatures.MediaAlbum,
          uc.MediaPlayerFeatures.MediaPosition,
          uc.MediaPlayerFeatures.MediaDuration,
          uc.MediaPlayerFeatures.MediaImageUrl,
          uc.MediaPlayerFeatures.Dpad,
          uc.MediaPlayerFeatures.Settings,
          uc.MediaPlayerFeatures.Home,
          uc.MediaPlayerFeatures.Next,
          uc.MediaPlayerFeatures.Previous,
          uc.MediaPlayerFeatures.Info
        ],
        attributes: {
          [uc.MediaPlayerAttributes.State]: uc.MediaPlayerStates.Unknown,
          [uc.MediaPlayerAttributes.Muted]: uc.MediaPlayerStates.Unknown,
          [uc.MediaPlayerAttributes.Volume]: 0,
          [uc.MediaPlayerAttributes.Source]: uc.MediaPlayerStates.Unknown,
          [uc.MediaPlayerAttributes.SourceList]: this.getInputSelectorOptions(avrEntry),
          [uc.MediaPlayerAttributes.MediaType]: uc.MediaPlayerStates.Unknown
        },
        deviceClass: uc.MediaPlayerDeviceClasses.Receiver,
        options: {
          volume_steps: volumeScale,
          simple_commands: [...ALL_SIMPLE_COMMANDS, ...this.getLearnedSimpleCommands(avrEntry)],
          // Browse always returns title-path ids (bit 0; see titlePathIds.ts). Not declaring it means UC's default 5
          // (bit 0 + bit 2); there is no search, so bit 2 is left out.
          [uc.MediaPlayerOptions.StableIdSupport]: uc.StableIdSupport.BrowseAlwaysStableIds
        }
      }
    );
    if (cmdHandler) mediaPlayerEntity.setCmdHandler(cmdHandler);
    // Never rejects, for the same reason as the command handler: the Integration API awaits browse without a catch.
    const browse = async (options: uc.BrowseOptions) => {
      try {
        return await browseUnguarded(options);
      } catch (err) {
        // Part of a NET menu sequence that was stopped: for navigate() to handle.
        if (err instanceof NavigationStopped) throw err;
        log.error("%s [%s] browse failed: %s", logSource, avrEntry, err);
        return uc.StatusCodes.ServerError;
      }
    };
    const browseUnguarded = async (options: uc.BrowseOptions) => {
      // A title-path id the list the AVR shows cannot serve (a saved id, used while the AVR shows another list or
      // service): navigate there first.
      const target = pathTargetOf(options.media_id);
      const netMenu = this.avrContexts.forEntity(avrEntry)?.netMenu;
      if (target && netMenu && (options.paging?.offset ?? 0) === 0 && !netMenu.isNavigating()) {
        const navigation = createPathNavigationContext(avrEntry, mediaPlayerEntity.browse!, this.avrStateApi, netMenu, this.avrContexts);
        if (needsNavigation(navigation, target) && !(await navigateToPathParent(navigation, target))) return uc.StatusCodes.NotFound;
      }
      for (const handler of this.browseHandlers) {
        const result = await handler.browse(avrEntry, options, mediaPlayerEntity, cmdHandler, rawSend);
        if (result !== undefined) {
          return result;
        }
      }

      return this.mediaBrowser.browseMedia(avrEntry, options);
    };
    mediaPlayerEntity.browse = browse;
    return mediaPlayerEntity;
  }

  createSensorEntities(avrEntry: string): uc.Sensor[] {
    const sensors: uc.Sensor[] = [];
    const displayBaseName = this.getDisplayBaseName(avrEntry);

    const SENSOR_DEFS = [
      { suffix: "_volume_sensor", label: "Volume", initialValue: 0, options: { [uc.SensorOptions.Decimals]: 1, [uc.SensorOptions.MinValue]: 0, [uc.SensorOptions.MaxValue]: 200 } },
      { suffix: "_audio_input_sensor", label: "Audio Input", initialValue: "", options: {} },
      { suffix: "_audio_output_sensor", label: "Audio Output", initialValue: "", options: {} },
      { suffix: "_source_sensor", label: "Source", initialValue: "", options: {} },
      { suffix: "_video_input_sensor", label: "Video Input", initialValue: "", options: {} },
      { suffix: "_video_output_sensor", label: "Video Output", initialValue: "", options: {} },
      { suffix: "_output_display_sensor", label: "Output Display", initialValue: "", options: {} },
      { suffix: "_front_panel_display_sensor", label: "Front Panel Display", initialValue: "", options: {} },
      { suffix: "_mute_sensor", label: "Mute", initialValue: "", options: {} },
      { suffix: "_treble_sensor", label: "Treble", initialValue: "", options: {} },
      { suffix: "_bass_sensor", label: "Bass", initialValue: "", options: {} },
      { suffix: "_vocal_sensor", label: "Vocal", initialValue: "", options: {} },
      { suffix: "_temp_center_sensor", label: "Center", initialValue: "", options: {} },
      { suffix: "_temp_subwoofer_sensor", label: "Subwoofer", initialValue: "", options: {} }
    ];

    for (const def of SENSOR_DEFS) {
      sensors.push(
        new uc.Sensor(
          `${avrEntry}${def.suffix}`,
          { en: `${displayBaseName} ${def.label}` },
          {
            attributes: {
              [uc.SensorAttributes.State]: uc.SensorStates.Unknown,
              [uc.SensorAttributes.Value]: def.initialValue
            },
            deviceClass: uc.SensorDeviceClasses.Custom,
            options: def.options
          }
        )
      );
    }

    return sensors;
  }

  createListeningModeSelectEntity(avrEntry: string, cmdHandler?: (entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }) => Promise<uc.StatusCodes>): Select {
    const options = this.getListeningModeOptions(undefined, avrEntry);
    const displayBaseName = this.getDisplayBaseName(avrEntry);
    const selectEntity = new Select(
      `${avrEntry}${SELECT_SUFFIXES.listeningMode}`,
      { en: `${displayBaseName} Listening Mode` },
      {
        attributes: {
          state: SelectStates.On,
          current_option: "",
          options: options
        }
      }
    );
    if (cmdHandler) selectEntity.setCmdHandler(cmdHandler);
    return selectEntity;
  }

  // Return input selector options for the given AVR entry.
  //
  // In "auto" mode the inputs the AVR reported are authoritative, in the AVR's own spelling. Until
  // they are collected (or when they never are, because the setting was stored as "manual") the
  // hardcoded SLI keys are used when the AVR has not reported its input list,
  // `null` (disabled) returns empty.
  getInputSelectorOptions(avrEntry?: string): string[] {
    if (avrEntry) {
      try {
        const cfg = this.configStore.get();
        if (cfg && Array.isArray(cfg.avrs)) {
          const match = findAvrConfig(this.configStore, avrEntry);
          if (match) {
            const sliMappings = eiscpMappings.value_mappings.SLI;
            const builtInOptions = Object.keys(sliMappings)
              .filter((key) => !["up", "down", "query"].includes(key))
              .sort();
            return getEffectiveInputSourceOptions(match, buildPhysicalAvrId(match.model, match.ip), builtInOptions, this.avrContexts);
          }
        }
      } catch {
        // ignore and fall back to defaults
      }
    }
    const sliMappings = eiscpMappings.value_mappings.SLI;
    const excludeKeys = ["up", "down", "query"];
    return Object.keys(sliMappings)
      .filter((key) => !excludeKeys.includes(key))
      .sort();
  }

  createInputSelectorSelectEntity(avrEntry: string, cmdHandler?: (entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }) => Promise<uc.StatusCodes>): Select {
    const options = this.getInputSelectorOptions(avrEntry);
    const displayBaseName = this.getDisplayBaseName(avrEntry);
    const selectEntity = new Select(
      `${avrEntry}${SELECT_SUFFIXES.inputSelector}`,
      { en: `${displayBaseName} Input Selector` },
      {
        attributes: {
          state: SelectStates.On,
          current_option: "",
          options: options
        }
      }
    );
    if (cmdHandler) selectEntity.setCmdHandler(cmdHandler);
    return selectEntity;
  }

  // Station names of the tuner presets the AVR reported, alphabetically sorted for the select entity.
  //
  // Empty until the first NRI reply arrives, which is also what an AVR without a tuner preset list
  // leaves the select with: an empty option list rather than a made-up set of stations.
  getTunerPresetOptions(avrEntry: string): string[] {
    try {
      const match = findAvrConfig(this.configStore, avrEntry);
      if (match) {
        const mode = parseTunerPresetMode(match.createTunerPresets) === "preset-order" ? "preset-order" : "alphabetical";
        return this.avrContexts.get(buildPhysicalAvrId(match.model, match.ip)).tunerPresets.names(mode);
      }
    } catch {
      // ignore and show no options
    }
    return [];
  }

  // Tuner presets select entity — optional (createTunerPresets config). Lists the station names the
  // AVR reported; selecting one recalls that preset slot on the AVR.
  createTunerPresetsSelectEntity(avrEntry: string, cmdHandler?: CmdHandlerFn): Select {
    const displayBaseName = this.getDisplayBaseName(avrEntry);
    const selectEntity = new Select(
      `${avrEntry}${SELECT_SUFFIXES.tunerPresets}`,
      { en: `${displayBaseName} Tuner Presets` },
      {
        attributes: {
          state: SelectStates.On,
          current_option: "",
          options: this.getTunerPresetOptions(avrEntry)
        }
      }
    );
    if (cmdHandler) selectEntity.setCmdHandler(cmdHandler);
    return selectEntity;
  }

  // Remote entity — optional (createRemoteEntity config)
  createRemoteEntity(avrEntry: string, cmdHandler?: CmdHandlerFn): uc.Remote {
    return buildRemoteEntity(
      avrEntry,
      this.getDisplayBaseName(avrEntry),
      cmdHandler,
      this.getReportedRemoteInputNames(avrEntry),
      this.getLearnedSimpleCommands(avrEntry),
      this.remoteSupportsToggleItem
    );
  }

  // Simple commands for the names learned from the AVR, offered by the media player and the remote entity.
  getLearnedSimpleCommands(avrEntry: string): string[] {
    return learnedSimpleCommandsOf(this.configStore, avrEntry);
  }

  private getReportedRemoteInputNames(avrEntry: string): string[] | undefined {
    try {
      const cfg = findAvrConfig(this.configStore, avrEntry);
      if (!cfg?.useAvrReportedInputs) return undefined;
      const catalog = getAvrSourceCatalog(avrEntry, this.avrContexts);
      if (!catalog.complete) return undefined;
      const names = catalog.sources.map((input) => input.name);
      return names.length > 0 ? names : undefined;
    } catch {
      return undefined;
    }
  }

  // Number entities for tone and levels — optional (createNumberEntities config), see numberEntities.ts.
  createNumberEntities(avrEntry: string, cmdHandler: (entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }) => Promise<uc.StatusCodes>): uc.Entity[] {
    return createNumberEntities(avrEntry, this.getDisplayBaseName(avrEntry), cmdHandler);
  }

  // Sound setting switches and selects — optional (a config option for each), see soundSettings.ts.
  createSoundSwitchEntity(setting: SoundSetting, avrEntry: string, cmdHandler: uc.CommandHandler): uc.Switch {
    return createSoundSwitchEntity(setting, avrEntry, this.getDisplayBaseName(avrEntry), cmdHandler);
  }

  createSoundSelectEntity(setting: SoundSelect, avrEntry: string, cmdHandler: uc.CommandHandler): Select {
    return createSoundSelectEntity(setting, avrEntry, this.getDisplayBaseName(avrEntry), cmdHandler);
  }

  // Bluetooth transmitter select entity — optional (createBluetoothTxSelectEntity config), see bluetoothTransmitter.ts.
  // The current option stays empty until the AVR reports the setting.
  createBluetoothTxSelectEntity(avrEntry: string, cmdHandler?: (entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }) => Promise<uc.StatusCodes>): Select {
    const selectEntity = new Select(
      `${avrEntry}${SELECT_SUFFIXES.bluetoothTx}`,
      { en: `${this.getDisplayBaseName(avrEntry)} Bluetooth transmitter` },
      { attributes: { state: SelectStates.On, current_option: "", options: Object.values(BLUETOOTH_TX_OPTIONS) } }
    );
    if (cmdHandler) selectEntity.setCmdHandler(cmdHandler);
    return selectEntity;
  }

  // Dirac select entity — optional (createDiracSelectEntity config). Options are fixed, see diracSelect.ts.
  createDiracSelectEntity(avrEntry: string, cmdHandler?: (entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }) => Promise<uc.StatusCodes>): Select {
    const displayBaseName = this.getDisplayBaseName(avrEntry);
    const selectEntity = new Select(
      `${avrEntry}${SELECT_SUFFIXES.dirac}`,
      { en: `${displayBaseName} Dirac` },
      {
        attributes: {
          state: SelectStates.On,
          current_option: "",
          options: [...DIRAC_OPTION_LABELS]
        }
      }
    );
    if (cmdHandler) selectEntity.setCmdHandler(cmdHandler);
    return selectEntity;
  }
}
