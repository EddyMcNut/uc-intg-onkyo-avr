import type { MediaBrowserServices } from "./mediaBrowserServices.js";
import * as uc from "@unfoldedcircle/integration-api";
import { EiscpDriver } from "./eiscp.js";
import { AvrStateApi } from "./types.js";
import log from "./loggers.js";
import { delay } from "./utils.js";
import {
  DEEZER_BACK_ID,
  DEEZER_ROOT_TYPE,
  isTidalMainMenuRequest,
  isDeezerMainMenuRequest,
  isMusicServerMainMenuRequest,
  isTuneInMenuRootRequest,
  resolveTuneInPreset,
  TIDAL_BACK_ID,
  TIDAL_ROOT_TYPE,
  MUSIC_SERVER_BACK_ID,
  MUSIC_SERVER_ROOT_TYPE,
  TUNEIN_MENU_BACK_ID,
  TUNEIN_MENU_ROOT_TYPE
} from "./mediaBrowser.js";
import { getMenuBrowseService, xmlBrowseSelectCommand } from "./menuBrowseServices.js";
import { findBySegment } from "./titlePathIds.js";
import { consumeTuneInListModeActive, getTuneInMenuBrowseState, resetTuneInMenuBrowseState, setTuneInMenuBrowseFrozen, setTuneInMenuNowPlayingStation } from "./tuneInMenuStore.js";
import type { TuneInPresetStore } from "./tuneInBrowserStore.js";
import type { AvrContextRegistry } from "./avrContext.js";
import { AVR_DEFAULTS, DEFAULT_QUEUE_THRESHOLD } from "./configConstants.js";
import {
  DEEZER_SERVICE_ID,
  getBrowseServiceSelectSourceCommand,
  isBrowseServiceActive,
  TIDAL_SERVICE_ID,
  MUSIC_SERVER_SERVICE_ID,
  TUNEIN_SERVICE_ID,
  type BrowseServiceId
} from "./browseServiceContract.js";
import type { NetworkNavigationMode } from "./configConstants.js";
import type { NetMenuControl } from "./netMenuControl.js";

const logSource = "playMediaCommandHandler:";
// Modern (XML/NSV) navigation: opens TuneIn directly. The menu-browse services have theirs in menuBrowseServices.ts.
const TUNEIN_MODERN_SELECT_SOURCE_COMMAND = "NSV0E0";

type ZonePrefixFn = (cmd: string) => string;

export type PlayMediaCommandContext = {
  entityId: string;
  mediaId?: string;
  mediaType?: string;
  netMenuDelay?: number;
  networkNavigationMode?: NetworkNavigationMode;
  tuneinPresetPosition?: number;
  // With a Back id: only return from the playback screen to the list played from (the browser reopened after
  // playback shows that list), not a Back from the list the browser shows.
  returnToList?: boolean;
  setZonePrefix: ZonePrefixFn;
};

// Predicate helpers for media request type detection
function isBackRequest(mediaId: string | undefined, mediaType: string | undefined, backId: string, rootType: string): boolean {
  return mediaId === backId && (mediaType === undefined || mediaType === rootType);
}

function isValidPlayMediaRequest(
  preset: unknown,
  tuneInRootRequest: boolean,
  tuneInMenuOption: unknown,
  tidalMainMenu: boolean,
  deezerMainMenu: boolean,
  musicServerMainMenu: boolean,
  tidalOption: unknown,
  deezerOption: unknown,
  musicServerOption: unknown,
  tuneInBackRequest: boolean,
  tidalBackRequest: boolean,
  deezerBackRequest: boolean,
  musicServerBackRequest: boolean
): boolean {
  return !!(
    preset ||
    tuneInRootRequest ||
    tuneInMenuOption ||
    tidalMainMenu ||
    deezerMainMenu ||
    musicServerMainMenu ||
    tidalOption ||
    deezerOption ||
    musicServerOption ||
    tuneInBackRequest ||
    tidalBackRequest ||
    deezerBackRequest ||
    musicServerBackRequest
  );
}

export class PlayMediaCommandHandler {
  constructor(
    private readonly eiscp: EiscpDriver,
    private readonly avrStateApi: AvrStateApi,
    private readonly avrContexts: AvrContextRegistry,
    private readonly mediaServices: MediaBrowserServices
  ) {}

  private tuneInPresetsOf(entityId: string): TuneInPresetStore | undefined {
    return this.avrContexts.forEntity(entityId)?.tuneInPresets;
  }

  // On the playback screen a select does nothing and the AVR's Back only returns to the list played from (TX-RZ50:
  // every time observed; the list shows ~145 ms later). So first go back to that list, which is the one the browser
  // still shows; otherwise the user's first Back seemed lost. NTCLIST is not used: on a list it switches to the
  // playback screen, so a select sent after it selected nothing and the browser showed an empty list.
  // Returns true when it sent NTCRETURN.
  private async leavePlaybackScreen(entityId: string, timeoutMs: number): Promise<boolean> {
    const context = this.avrContexts.forEntity(entityId);
    if (context?.netScreen !== "playback") return false;
    log.info("%s [%s] AVR shows the playback screen: NTCRETURN to the list first", logSource, entityId);
    await this.eiscp.raw("NTCRETURN");
    const deadline = Date.now() + Math.max(500, timeoutMs);
    while (context.netScreen === "playback" && Date.now() < deadline) await delay(20);
    return true;
  }

  // Back from the list played from. The browse state was reset before the Back, so the list in between (the one the
  // first NTCRETURN returned to) filled it; wait for the next list's NLT, or the harvest asks the AVR for the list in
  // between (NLAL for layer 05 while the AVR is already on layer 04: an error reply, and the browser shows an empty
  // list).
  private async backFromListPlayedFrom(entityId: string, timeoutMs: number): Promise<void> {
    const context = this.avrContexts.forEntity(entityId);
    const headersBefore = context?.netHeaderCount ?? 0;
    await this.eiscp.raw("NTCRETURN");
    if (!context) return;
    const deadline = Date.now() + Math.max(500, timeoutMs);
    while (context.netHeaderCount === headersBefore && Date.now() < deadline) await delay(20);
  }

  private async selectBrowseService(
    entityId: string,
    serviceId: BrowseServiceId,
    setZonePrefix: ZonePrefixFn,
    netMenuDelay: number,
    options?: { force?: boolean; delayAfterSelect?: boolean }
  ): Promise<void> {
    const currentSource = this.avrStateApi.getSource(entityId);
    const currentSubSource = this.avrStateApi.getSubSource(entityId);
    const mustSelect = options?.force ?? !isBrowseServiceActive(currentSource, currentSubSource, serviceId);
    if (!mustSelect) {
      return;
    }

    // Do not wait for the AVR's asynchronous NLT notification before routing
    // browse requests. A remote may ask for the root immediately after NSV;
    // keep that request from being handled by the previous service.
    // The browse service ids are also the sub-source ids.
    this.avrStateApi.setSubSource(entityId, serviceId);

    const modern = (this.eiscp.eiscpConfig?.networkNavigationMode ?? "modern") !== "legacy";
    const menuService = getMenuBrowseService(serviceId);
    if (modern && serviceId === TUNEIN_SERVICE_ID) {
      await this.eiscp.raw(TUNEIN_MODERN_SELECT_SOURCE_COMMAND);
    } else if (modern && menuService) {
      await this.eiscp.raw(menuService.modernSelectSourceCommand);
    } else {
      await this.eiscp.command(setZonePrefix(getBrowseServiceSelectSourceCommand(serviceId)));
    }
    if (options?.delayAfterSelect) {
      await this.avrContexts.forEntity(entityId)?.netMenu.wait(netMenuDelay);
    }
  }

  // Stopped by a later choice of the user: nothing went wrong, so that is Ok.
  async handle(context: PlayMediaCommandContext): Promise<uc.StatusCodes> {
    const netMenu = this.avrContexts.forEntity(context.entityId)?.netMenu;
    if (!netMenu) return uc.StatusCodes.NotFound;
    return (await netMenu.navigate("media selection", (interrupted) => this.perform(context, netMenu, interrupted))) ?? uc.StatusCodes.Ok;
  }

  private async perform(context: PlayMediaCommandContext, netMenu: NetMenuControl, interrupted: boolean): Promise<uc.StatusCodes> {
    const { entityId, mediaId, mediaType, setZonePrefix } = context;
    const netMenuDelay = context.netMenuDelay ?? DEFAULT_QUEUE_THRESHOLD;
    const modern = context.networkNavigationMode !== "legacy";

    const preset = resolveTuneInPreset(mediaId, mediaType);
    const tuneInMenuOption = this.mediaServices.resolveTuneInMenuOption(entityId, mediaId, mediaType);
    const tuneInRootRequest = isTuneInMenuRootRequest(mediaId, mediaType);
    const tidalMainMenu = isTidalMainMenuRequest(mediaId, mediaType);
    const deezerMainMenu = isDeezerMainMenuRequest(mediaId, mediaType);
    const musicServerMainMenu = isMusicServerMainMenuRequest(mediaId, mediaType);
    const tidalOption = this.mediaServices.resolveTidalMenuOption(entityId, mediaId, mediaType);
    const deezerOption = this.mediaServices.resolveDeezerMenuOption(entityId, mediaId, mediaType);
    const musicServerOption = this.mediaServices.resolveMusicServerMenuOption(entityId, mediaId, mediaType);
    const tuneInBackRequest = isBackRequest(mediaId, mediaType, TUNEIN_MENU_BACK_ID, TUNEIN_MENU_ROOT_TYPE);
    const tidalBackRequest = isBackRequest(mediaId, mediaType, TIDAL_BACK_ID, TIDAL_ROOT_TYPE);
    const deezerBackRequest = isBackRequest(mediaId, mediaType, DEEZER_BACK_ID, DEEZER_ROOT_TYPE);
    const musicServerBackRequest = isBackRequest(mediaId, mediaType, MUSIC_SERVER_BACK_ID, MUSIC_SERVER_ROOT_TYPE);

    if (
      !isValidPlayMediaRequest(
        preset,
        tuneInRootRequest,
        tuneInMenuOption,
        tidalMainMenu,
        deezerMainMenu,
        musicServerMainMenu,
        tidalOption,
        deezerOption,
        musicServerOption,
        tuneInBackRequest,
        tidalBackRequest,
        deezerBackRequest,
        musicServerBackRequest
      )
    ) {
      return uc.StatusCodes.NotFound;
    }

    if (tuneInBackRequest || tidalBackRequest || deezerBackRequest || musicServerBackRequest) {
      if (context.returnToList) {
        // One NTCRETURN: the browser reopened after playback shows the list played from, so a second one (as for the
        // user's Back) would go one level too far, and the user's next Back one more.
        await this.eiscp.raw("NTCRETURN");
        return uc.StatusCodes.Ok;
      }
      // The browser shows the list played from; on the playback screen the first Back would only return to it.
      if (await this.leavePlaybackScreen(entityId, netMenuDelay * 4)) await this.backFromListPlayedFrom(entityId, netMenuDelay * 4);
      else await this.eiscp.raw("NTCRETURN");
      return uc.StatusCodes.Ok;
    }

    if (preset) {
      const configuredMode = this.eiscp.eiscpConfig?.networkNavigationMode ?? "modern";
      const cachedPreset = this.tuneInPresetsOf(entityId)?.get(preset.presetIndex);
      const presetMap = (this.tuneInPresetsOf(entityId)?.list("preset-order") ?? []).map((item) => `${item.presetIndex}='${item.title}'`).join(", ");
      log.debug(
        "%s [%s] TuneIn preset selection: mode=%s requested=%s index=%d station='%s' rawLabel='%s' presetMap=[%s]",
        logSource,
        entityId,
        configuredMode,
        mediaId ?? "",
        preset.presetIndex,
        cachedPreset?.title ?? "unknown",
        cachedPreset?.rawLabel ?? "unknown",
        presetMap
      );
      if (!modern) this.tuneInPresetsOf(entityId)?.setFrozen(true);
      const play = async () => {
        // After stopping another sequence the menu can be anywhere, also in another service: select TuneIn again.
        // Otherwise (undefined) only when it is not active.
        await this.selectBrowseService(entityId, TUNEIN_SERVICE_ID, setZonePrefix, netMenuDelay, { force: interrupted || undefined });
        await this.eiscp.command(setZonePrefix(`tunein-preset ${preset.presetIndex}`));
      };
      const presets = this.tuneInPresetsOf(entityId);
      await (presets ? presets.whileCollecting(play) : play());
      return uc.StatusCodes.Ok;
    }

    if (tuneInRootRequest) {
      await this.selectBrowseService(entityId, TUNEIN_SERVICE_ID, setZonePrefix, netMenuDelay, { force: true, delayAfterSelect: true });
      // The legacy NSS workflow already enters TuneIn's root (v0.8.10).
      // Only the modern direct-service path needs these additional steps.
      if (modern) {
        await this.eiscp.raw("NTCTOP");
        await netMenu.wait(netMenuDelay);
        // NTCTOP reports the NET list. Wait for fresh TuneIn metadata after
        // SELECT instead of harvesting with that intermediate count/layer.
        resetTuneInMenuBrowseState(entityId, this.avrContexts);
        await this.eiscp.raw("NTCSELECT");
      }
      return uc.StatusCodes.Ok;
    }

    if (tuneInMenuOption) {
      await this.selectBrowseService(entityId, TUNEIN_SERVICE_ID, setZonePrefix, netMenuDelay, { delayAfterSelect: true });

      if (!tuneInMenuOption.isBrowsable) {
        if (!modern) this.tuneInPresetsOf(entityId)?.setFrozen(true);
        setTuneInMenuBrowseFrozen(entityId, true, this.avrContexts);
        setTuneInMenuNowPlayingStation(entityId, tuneInMenuOption.title, this.avrContexts);
        consumeTuneInListModeActive(entityId, this.avrContexts);
      } else {
        if (!modern) this.tuneInPresetsOf(entityId)?.setFrozen(false);
        if (!modern) {
          // Resolve the selected row before clearing the old list: arbitrary
          // folders such as country names cannot be classified by name alone.
          resetTuneInMenuBrowseState(entityId, this.avrContexts);
          const state = getTuneInMenuBrowseState(entityId, this.avrContexts);
          if (state) state.showMainMenuShortcut = true;
        }
        setTuneInMenuBrowseFrozen(entityId, false, this.avrContexts);
      }

      await this.leavePlaybackScreen(entityId, netMenuDelay * 4);
      if (!modern) {
        log.info("%s [%s] legacy TuneIn selection '%s': NLSI%s", logSource, entityId, tuneInMenuOption.title, String(tuneInMenuOption.menuIndex).padStart(5, "0"));
        await this.eiscp.raw(`NLSI${String(tuneInMenuOption.menuIndex).padStart(5, "0")}`);
      } else if (tuneInMenuOption.title.trim().toLowerCase() === "my presets") {
        await this.eiscp.raw(`NLSI${String(context.tuneinPresetPosition ?? AVR_DEFAULTS.tuneinPresetPosition).padStart(5, "0")}`);
      } else if (this.tuneInPresetsOf(entityId)?.state().contextTitle === "my presets") {
        // TuneIn's My Presets NLSI positions are one-based, even though the
        // XML browser's NLAI item indexes are zero-based.
        await this.eiscp.raw(`NLSI${String(Math.max(1, tuneInMenuOption.menuIndex)).padStart(5, "0")}`);
      } else {
        const tuneInState = getTuneInMenuBrowseState(entityId, this.avrContexts);
        await this.eiscp.raw(xmlBrowseSelectCommand(tuneInMenuOption.menuIndex, tuneInState?.nlsLayerNumber));
      }
      return uc.StatusCodes.Ok;
    }

    if (tidalMainMenu) {
      await this.selectBrowseService(entityId, TIDAL_SERVICE_ID, setZonePrefix, netMenuDelay, { force: true });
      return uc.StatusCodes.Ok;
    }

    if (deezerMainMenu) {
      await this.selectBrowseService(entityId, DEEZER_SERVICE_ID, setZonePrefix, netMenuDelay, { force: true });
      return uc.StatusCodes.Ok;
    }

    if (musicServerMainMenu) {
      await this.selectBrowseService(entityId, MUSIC_SERVER_SERVICE_ID, setZonePrefix, netMenuDelay, { force: true });
      return uc.StatusCodes.Ok;
    }

    const activeServiceId = tidalOption ? TIDAL_SERVICE_ID : deezerOption ? DEEZER_SERVICE_ID : musicServerOption ? MUSIC_SERVER_SERVICE_ID : undefined;
    const activeOption = tidalOption ?? deezerOption ?? musicServerOption;
    const activeService = activeServiceId ? getMenuBrowseService(activeServiceId) : undefined;

    if (!activeOption || !activeServiceId || !activeService) {
      return uc.StatusCodes.NotFound;
    }
    // A title-path id of the list the AVR shows itself: nothing to select.
    if (activeOption.isCurrentList) return uc.StatusCodes.Ok;
    const activeLabel = activeService.label;
    const activeStore = activeService.store;

    const shouldTraceSelection = activeStore.consumeTraceNextSelectionAfterMainMenu(entityId, this.avrContexts);
    const activeOptions = activeStore.listOptions(entityId, this.avrContexts);

    const requestedTitle = /^Menu \d+$/.test(activeOption.title) ? activeOptions.find((item) => item.menuIndex === activeOption.menuIndex)?.title : activeOption.title;
    if (shouldTraceSelection) {
      const cached = activeOptions
        .slice(0, 12)
        .map((item) => `${item.menuIndex}:${item.title}`)
        .join(", ");
      log.info("%s [%s] TRACE cached %s menu before command: [%s] requestedTitle='%s'", logSource, entityId, activeLabel, cached, requestedTitle ?? "");
    }

    const cachedOption = activeOptions.find((item) => item.menuIndex === activeOption.menuIndex) ?? (requestedTitle ? activeOptions.find((item) => item.title === requestedTitle) : undefined);
    const selectedIsBrowsable = cachedOption?.isBrowsable ?? activeOption.isBrowsable;
    const selectedTitle = cachedOption?.title ?? requestedTitle ?? activeOption.title;

    const currentSource = this.avrStateApi.getSource(entityId);
    const currentSubSource = this.avrStateApi.getSubSource(entityId);
    if (!isBrowseServiceActive(currentSource, currentSubSource, activeServiceId)) {
      await this.selectBrowseService(entityId, activeServiceId, setZonePrefix, netMenuDelay, { delayAfterSelect: true });
    } else {
      if (!modern && !selectedIsBrowsable) activeStore.consumeListModeActive(entityId, this.avrContexts);
      await this.leavePlaybackScreen(entityId, netMenuDelay * 4);
    }

    let menuIndexToSelect = activeOption.menuIndex;
    if (requestedTitle) {
      // By segment when known: a title can occur more than once in a list (`Title#2` in a title-path id); the first
      // item with the title would be the wrong one.
      const remapped = activeOption.segment ? findBySegment(activeOptions, activeOption.segment) : activeOptions.find((item) => item.title === requestedTitle);
      if (remapped && remapped.menuIndex !== activeOption.menuIndex) {
        log.debug("%s [%s] remapped %s selection '%s' from index %d to %d", logSource, entityId, activeLabel, requestedTitle, activeOption.menuIndex, remapped.menuIndex);
        menuIndexToSelect = remapped.menuIndex;
      }
    }

    if (shouldTraceSelection) {
      log.info("%s [%s] TRACE final %s selection index=%d source=%s subsource=%s", logSource, entityId, activeLabel, menuIndexToSelect, currentSource, currentSubSource);
    }

    const activeState = activeStore.getBrowseState(entityId, this.avrContexts);
    if (activeState) {
      activeState.browseListFrozen = !selectedIsBrowsable;
      if (!selectedIsBrowsable) {
        activeState.nowPlayingTitle = selectedTitle;
      }
    }
    if (modern) {
      log.info("%s [%s] selecting %s menu index=%d layer=%s title='%s'", logSource, entityId, activeLabel, menuIndexToSelect, activeState?.nlsLayerNumber ?? 0, selectedTitle);
      await this.eiscp.raw(xmlBrowseSelectCommand(menuIndexToSelect, activeState?.nlsLayerNumber));
    } else {
      await this.eiscp.raw(`NLSI${String(menuIndexToSelect).padStart(5, "0")}`);
    }
    return uc.StatusCodes.Ok;
  }
}
