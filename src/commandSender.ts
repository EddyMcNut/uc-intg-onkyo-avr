import * as uc from "@unfoldedcircle/integration-api";
import { EiscpDriver } from "./eiscp.js";
import { buildEntityId, DEFAULT_QUEUE_THRESHOLD, IntegrationConfig, physicalAvrIdFromEntityId } from "./configConstants.js";
import { absoluteVolumeCommand, isRelativeVolumeDisplay } from "./volumeConversion.js";
import { MAX_LENGTHS, PATTERNS } from "./configConstants.js";
import { ICommandReceiver, AvrStateApi } from "./types.js";
import { ZONE_VOLUME_UP_DOWN } from "./zoneMappings.js";
import { SIMPLE_COMMANDS_MAP, ALL_INPUT_SELECTOR_NAMES } from "./simpleCommands.js";
const INPUT_NAMES_SET = new Set(ALL_INPUT_SELECTOR_NAMES);
import log from "./loggers.js";
import { NavigationStopped } from "./netMenuControl.js";
import type { MediaBrowser } from "./mediaBrowser.js";
import { PlayMediaCommandHandler } from "./playMediaCommandHandler.js";
import { createPathNavigationContext, navigateToPathParent, needsNavigation, pathTargetOf } from "./titlePathNavigator.js";
import { findAvrSourceId, getAvrSourcesByPhysicalId } from "./avrSourceCatalog.js";
import { stripInputSourceMarker } from "./inputSourcePresentation.js";
import { isNetworkInputSource } from "./inputSourcePreferences.js";
import { resetTuneInMenuBrowseState } from "./tuneInMenuStore.js";
import { toServiceId } from "./networkServices.js";
import type { AvrContextRegistry } from "./avrContext.js";
import { getMenuBrowseService } from "./menuBrowseServices.js";
import { DEEZER_SERVICE_ID, MUSIC_SERVER_SERVICE_ID, TIDAL_SERVICE_ID, TUNEIN_SERVICE_ID } from "./browseServiceContract.js";
import { sendBluetoothTxSimpleCommand } from "./bluetoothTransmitter.js";

const logSource = "commandSender:";
// Services that are marked active as soon as they are selected, before the AVR confirms the switch.
const OPTIMISTIC_SUB_SOURCES = new Set([TUNEIN_SERVICE_ID, TIDAL_SERVICE_ID, DEEZER_SERVICE_ID, MUSIC_SERVER_SERVICE_ID, "spotify"]);

export class CommandSender {
  private driver: uc.IntegrationAPI;
  private config: IntegrationConfig;
  private eiscp: EiscpDriver;
  private avrStateApi: AvrStateApi;
  private commandReceiver: ICommandReceiver | undefined;
  private playMediaCommandHandler: PlayMediaCommandHandler;

  constructor(
    driver: uc.IntegrationAPI,
    config: IntegrationConfig,
    eiscp: EiscpDriver,
    avrStateApi: AvrStateApi,
    commandReceiver: ICommandReceiver | undefined,
    private readonly avrContexts: AvrContextRegistry,
    private readonly mediaBrowser: MediaBrowser,
    // Brings the connection of this AVR back when it is down (ConnectionManager.ensureConnectedForCommand).
    private readonly ensureConnected: (entityId: string) => Promise<boolean>
  ) {
    this.driver = driver;
    this.config = config;
    this.eiscp = eiscp;
    this.avrStateApi = avrStateApi;
    this.commandReceiver = commandReceiver;
    this.playMediaCommandHandler = new PlayMediaCommandHandler(this.eiscp, this.avrStateApi, this.avrContexts, this.mediaBrowser.services);
  }

  public updateConfig(config: IntegrationConfig): void {
    this.config = config;
  }

  // Never rejects: the Integration API awaits this inside its WebSocket message listener without a catch, so a
  // rejection there (e.g. "Send command while not connected" when the AVR drops the connection while a command waits
  // in the send queue) would end the whole integration process.
  async sharedCmdHandler(entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }): Promise<uc.StatusCodes> {
    try {
      return await this.dispatchCommand(entity, cmdId, params);
    } catch (err) {
      // Part of a NET menu sequence that was stopped: for navigate() to handle.
      if (err instanceof NavigationStopped) throw err;
      log.error("%s [%s] media-player command '%s' failed: %s", logSource, entity.id, cmdId, err);
      return uc.StatusCodes.ServerError;
    }
  }

  private async dispatchCommand(entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }): Promise<uc.StatusCodes> {
    const entityParts = entity.id.split(" ");
    if (entityParts.length < 3) {
      log.error("%s [%s] Cannot route command: entity id does not contain model, host, and zone", logSource, entity.id);
      return uc.StatusCodes.BadRequest;
    }

    const zone = entityParts[entityParts.length - 1];
    const host = entityParts[entityParts.length - 2];
    const model = entityParts.slice(0, -2).join(" ");
    const targetAvr = this.config.avrs?.find((avr) => buildEntityId(avr.model, avr.ip, avr.zone) === entity.id) ?? this.config.avrs?.find((avr) => avr.model === model && avr.ip === host) ?? null;

    if (!targetAvr) {
      log.error("%s [%s] Cannot route command: no configured AVR matches model='%s' host='%s' zone='%s'", logSource, entity.id, model, host, zone);
      return uc.StatusCodes.BadRequest;
    }

    if (!(await this.ensureConnected(entity.id))) {
      return uc.StatusCodes.Timeout;
    }

    log.info("%s [%s] media-player command request: %s", logSource, entity.id, cmdId, params || "");

    const setZonePrefix = (cmd: string): string => (zone === "main" ? cmd : `${zone}.${cmd}`);

    const queueThreshold = this.config.queueThreshold ?? (typeof this.eiscp.eiscpConfig?.sendDelay === "number" ? this.eiscp.eiscpConfig.sendDelay : DEFAULT_QUEUE_THRESHOLD);

    const handler = this.handlers.get(cmdId);
    if (!handler) {
      if (cmdId === uc.MediaPlayerCommands.Shuffle || cmdId === uc.MediaPlayerCommands.Repeat) {
        log.debug("%s [%s] ignoring unsupported media-player command '%s'", logSource, entity.id, cmdId);
        return uc.StatusCodes.Ok;
      }
      return this.handleSimpleCommand(entity.id, cmdId, zone);
    }

    return handler(entity, zone, setZonePrefix, params, targetAvr, queueThreshold);
  }

  private readonly handlers = new Map<
    string,
    (
      entity: uc.Entity,
      zone: string,
      setZonePrefix: (cmd: string) => string,
      params: { [key: string]: string | number | boolean } | undefined,
      targetAvr: import("./configConstants.js").AvrConfig,
      queueThreshold: number
    ) => Promise<uc.StatusCodes>
  >([
    [
      uc.MediaPlayerCommands.On,
      async (_e, _zone, sz) => {
        await this.eiscp.command(sz("system-power on"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.Off,
      async (_e, _zone, sz) => {
        await this.eiscp.command(sz("system-power standby"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.Toggle,
      async (entity, _zone, sz) => {
        // The power state, not the entity's state: that is PLAYING or PAUSED on a network service while the AVR is on.
        await this.eiscp.command(sz(this.avrStateApi.isEntityOn(entity.id) ? "system-power standby" : "system-power on"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.MuteToggle,
      async (_e, _zone, sz) => {
        await this.eiscp.command(sz("audio-muting toggle"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.VolumeUp,
      async (_e, zone) => {
        await this.eiscp.rawIfAvailable(ZONE_VOLUME_UP_DOWN[zone].up);
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.VolumeDown,
      async (_e, zone) => {
        await this.eiscp.rawIfAvailable(ZONE_VOLUME_UP_DOWN[zone].down);
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.Volume,
      async (_e, zone, _sz, params) => {
        if (params?.volume === undefined) return uc.StatusCodes.Ok;
        if (isRelativeVolumeDisplay(this.config)) {
          log.debug("%s volume set to relative so slider is ignored.", logSource);
          return uc.StatusCodes.Ok;
        }
        await this.eiscp.rawLatest(absoluteVolumeCommand(zone, Number(params.volume), this.config));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.ChannelUp,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("preset up"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.ChannelDown,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("preset down"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.SelectSource,
      async (_e, zone, sz, params) => {
        if (!params?.source || typeof params.source !== "string") return uc.StatusCodes.Ok;
        // Network-source markers are display decoration. The Web Configurator
        // can send the displayed label back verbatim, so remove the marker
        // before validating or resolving the command.
        const request = stripInputSourceMarker(params.source).toLowerCase();
        const physicalAvrId = physicalAvrIdFromEntityId(_e.id);
        const reportedSourceId = physicalAvrId ? findAvrSourceId(physicalAvrId, request, this.avrContexts) : undefined;
        const isNetworkService = isNetworkInputSource(reportedSourceId ?? request, request);
        const discoveredSourceName =
          physicalAvrId && reportedSourceId ? getAvrSourcesByPhysicalId(physicalAvrId, this.avrContexts).find((input) => input.id.toLowerCase() === reportedSourceId.toLowerCase())?.name : undefined;
        if (request.startsWith("raw ")) {
          const rawCmd = request.substring(3).trim().toUpperCase();
          if (rawCmd.length > MAX_LENGTHS.RAW_COMMAND) {
            log.error("%s Raw command too long (%d chars), rejecting", logSource, rawCmd.length);
            return uc.StatusCodes.BadRequest;
          }
          if (!PATTERNS.RAW_COMMAND.test(rawCmd)) {
            log.error("%s Raw command contains invalid characters, rejecting", logSource);
            return uc.StatusCodes.BadRequest;
          }
          await this.eiscp.raw(rawCmd);
          return uc.StatusCodes.Ok;
        }

        if (request.length > MAX_LENGTHS.USER_COMMAND) {
          log.error("%s Command too long (%d chars), rejecting", logSource, request.length);
          return uc.StatusCodes.BadRequest;
        }
        if (!PATTERNS.USER_COMMAND.test(request)) {
          log.error("%s Command contains invalid characters, rejecting", logSource);
          return uc.StatusCodes.BadRequest;
        }

        if (request.startsWith("multi-zone")) {
          await this.eiscp.command(request);
        } else if (INPUT_NAMES_SET.has(request)) {
          this.resetBrowseStateBeforeSourceSelection(_e.id, request);
          await this.eiscp.command(sz(`input-selector ${request}`));
        } else if (physicalAvrIdFromEntityId(_e.id) && findAvrSourceId(physicalAvrIdFromEntityId(_e.id)!, request, this.avrContexts)) {
          this.resetBrowseStateBeforeSourceSelection(_e.id, request);
          await this.eiscp.command({ zone, command: "input-selector", args: request });
        } else {
          // AVR-reported service names can contain spaces (e.g. "TuneIn Radio"); use the
          // structured form so the complete name remains the input-selector argument.
          const inputPrefix = "input-selector ";
          if (request.startsWith(inputPrefix)) {
            this.resetBrowseStateBeforeSourceSelection(_e.id, request.substring(inputPrefix.length));
            await this.eiscp.command({ zone, command: "input-selector", args: request.substring(inputPrefix.length) });
          } else {
            await this.eiscp.command(sz(request));
          }
        }

        // FLD/NLT service notifications are not guaranteed after a source
        // selection. In particular, once the sub-source is set optimistically,
        // the parser may suppress the matching FLD event as redundant. Update
        // the sensor from the selected source immediately instead of leaving
        // the previous DAB/TuneIn display in place.
        if (isNetworkService) {
          this.driver.updateEntityAttributes(`${_e.id}_front_panel_display_sensor`, {
            [uc.SensorAttributes.State]: uc.SensorStates.On,
            [uc.SensorAttributes.Value]: discoveredSourceName ?? stripInputSourceMarker(params.source)
          });
        }
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.PlayPause,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("network-usb play"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      "browse",
      async (entity) => {
        const subSource = this.avrStateApi.getSubSource(entity.id);
        if (this.mediaBrowser.isMediaBrowsingAvailable(entity.id, subSource)) {
          await this.mediaBrowser.browseMedia(entity.id, { paging: new uc.Paging(1, 50) } as uc.BrowseOptions);
        }
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.PlayMedia,
      async (entity, _zone, sz, params, targetAvr) => {
        // A title-path id the list the AVR shows cannot serve (a saved id, e.g. in an activity, used while the AVR
        // shows another list, service or input): navigate there by title through the entity's own browse first.
        const target = pathTargetOf(typeof params?.media_id === "string" ? params.media_id : undefined);
        const browse = (entity as uc.MediaPlayer).browse;
        const play = () =>
          this.playMediaCommandHandler.handle({
            entityId: entity.id,
            mediaId: typeof params?.media_id === "string" ? params.media_id : undefined,
            mediaType: typeof params?.media_type === "string" ? params.media_type : undefined,
            netMenuDelay: targetAvr.netMenuDelay,
            networkNavigationMode: targetAvr.networkNavigationMode,
            tuneinPresetPosition: targetAvr.tuneinPresetPosition,
            returnToList: params?.return_to_list === true,
            setZonePrefix: sz
          });
        const netMenu = this.avrContexts.forEntity(entity.id)?.netMenu;
        if (!target || !netMenu || typeof browse !== "function" || netMenu.isNavigating()) return play();
        const navigation = createPathNavigationContext(entity.id, browse, this.avrStateApi, netMenu, this.avrContexts, () => this.eiscp.command(sz("input-selector net")));
        if (!needsNavigation(navigation, target)) return play();
        // Opening the folder and playing the item are one sequence. Stopped: the user chose something else meanwhile.
        const status = await netMenu.navigate("saved media item", async () => ((await navigateToPathParent(navigation, target)) ? play() : uc.StatusCodes.NotFound));
        return status ?? uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.Next,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("network-usb trup"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.Previous,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("network-usb trdn"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.Settings,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("setup menu"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.Home,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("setup exit"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.CursorEnter,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("setup enter"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.CursorUp,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("setup up"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.CursorDown,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("setup down"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.CursorLeft,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("setup left"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.CursorRight,
      async (_e, zone, sz) => {
        await this.eiscp.command(sz("setup right"));
        return uc.StatusCodes.Ok;
      }
    ],
    [
      uc.MediaPlayerCommands.Info,
      async (entity, zone, _sz, _p, _t, queueThreshold) => {
        await this.avrStateApi.refreshAvrState(entity.id, this.eiscp, zone, this.driver, queueThreshold, this.commandReceiver);
        return uc.StatusCodes.Ok;
      }
    ]
  ]);

  private async handleSimpleCommand(entityId: string, cmdId: string, zone: string): Promise<uc.StatusCodes> {
    const commandStr = SIMPLE_COMMANDS_MAP[cmdId];
    if (!commandStr) {
      return (await this.eiscp.learnedSimpleCommand(cmdId, zone)) ? uc.StatusCodes.Ok : uc.StatusCodes.NotImplemented;
    }
    const bluetoothTx = await sendBluetoothTxSimpleCommand(commandStr, entityId, this.eiscp, this.avrContexts);
    if (bluetoothTx !== undefined) return bluetoothTx;

    const zonePrefixed = zone === "main" ? commandStr : `${zone}.${commandStr}`;
    log.info("%s executing simple command '%s' → %s", logSource, cmdId, zonePrefixed);
    await this.eiscp.command(zonePrefixed);
    return uc.StatusCodes.Ok;
  }

  private resetBrowseStateBeforeSourceSelection(entityId: string, source: string): void {
    // Service id from any spelling: "TuneIn Radio" -> tunein, "musicserver" / "Music Server" -> music-server.
    const serviceId = toServiceId(stripInputSourceMarker(source));
    const avr = this.config.avrs?.find((candidate) => buildEntityId(candidate.model, candidate.ip, candidate.zone) === entityId);
    if (serviceId === TUNEIN_SERVICE_ID && avr?.tuneinMenuStyle === "full") {
      // Full Menu can be opened before the AVR sends its service notification.
      // Keep the learned display name out of routing and discard stale menus.
      // My Presets retains its service-entry notification/preload lifecycle.
      resetTuneInMenuBrowseState(entityId, this.avrContexts);
      this.avrStateApi.setSubSource(entityId, TUNEIN_SERVICE_ID);
      return;
    }
    getMenuBrowseService(serviceId)?.store.resetState(entityId, this.avrContexts);

    // The AVR reports the new NLT service entry shortly after accepting the
    // source command. Mark the requested service active immediately so a
    // browse request arriving in that gap cannot be handled by the previous
    // service's handler or return its cached menu.
    if (OPTIMISTIC_SUB_SOURCES.has(serviceId)) {
      this.avrStateApi.setSubSource(entityId, serviceId);
      // TuneIn My Presets (modern and legacy) preloads the presets on the service entry that the AVR's "TuneIn Radio"
      // header triggers. With the sub-source already set that header no longer counts as a change, so mark the
      // entry as pending. (Matching "TuneIn Radio" by its spelling once skipped the optimistic set, which hid this.)
      if (serviceId === TUNEIN_SERVICE_ID) this.avrStateApi.markServiceEntryPending(entityId, serviceId);
    }
  }
}
