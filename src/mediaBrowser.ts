import * as uc from "@unfoldedcircle/integration-api";
import { MEDIA_BROWSING } from "./constants.js";
import type { AvrStateView } from "./types.js";
import log from "./loggers.js";
import { TUNEIN_SERVICE_ID } from "./browseServiceContract.js";
import { waitUntil } from "./utils.js";
import {
  DEEZER_BACK_ID,
  DEEZER_MENU_ROOT_ID,
  DEEZER_ROOT_ID,
  DEEZER_ROOT_TYPE,
  MUSIC_SERVER_BACK_ID,
  MUSIC_SERVER_MENU_ROOT_ID,
  MUSIC_SERVER_ROOT_ID,
  MUSIC_SERVER_ROOT_TYPE,
  TIDAL_BACK_ID,
  TIDAL_MENU_ROOT_ID,
  TIDAL_ROOT_ID,
  TIDAL_ROOT_TYPE,
  TUNEIN_MENU_BACK_ID,
  TUNEIN_MENU_ROOT_ID,
  TUNEIN_MENU_ROOT_TYPE,
  TUNEIN_ROOT_ID,
  TUNEIN_ROOT_TYPE,
  isDeezerBackRequest,
  isDeezerMainMenuRequest,
  isMusicServerBackRequest,
  isMusicServerMainMenuRequest,
  isTidalBackRequest,
  isTidalMainMenuRequest,
  isTuneInBackRequest,
  isTuneInMenuRootRequest,
  resolveTuneInPreset,
  type MediaBrowserServices
} from "./mediaBrowserServices.js";

const logSource = "mediaBrowser:";
const DEFAULT_BROWSE_PAGE_SIZE = 25;
// Longest a browse waits for the TuneIn presets; after that it is answered with what is there.
const TUNEIN_PRESETS_TIMEOUT = 10000;

export {
  DEEZER_BACK_ID,
  DEEZER_MENU_ROOT_ID,
  DEEZER_ROOT_ID,
  DEEZER_ROOT_TYPE,
  isDeezerBackRequest,
  isDeezerMainMenuRequest,
  isMusicServerBackRequest,
  isMusicServerMainMenuRequest,
  isTidalBackRequest,
  isTidalMainMenuRequest,
  isTuneInBackRequest,
  isTuneInMenuRootRequest,
  resolveTuneInPreset,
  MUSIC_SERVER_BACK_ID,
  MUSIC_SERVER_MENU_ROOT_ID,
  MUSIC_SERVER_ROOT_ID,
  MUSIC_SERVER_ROOT_TYPE,
  TIDAL_BACK_ID,
  TIDAL_MENU_ROOT_ID,
  TIDAL_ROOT_ID,
  TIDAL_ROOT_TYPE,
  TUNEIN_MENU_BACK_ID,
  TUNEIN_MENU_ROOT_ID,
  TUNEIN_MENU_ROOT_TYPE,
  TUNEIN_ROOT_ID,
  TUNEIN_ROOT_TYPE
};

function withPaging(options: uc.BrowseOptions): uc.BrowseOptions {
  if (options.paging) return options;
  return { ...options, paging: new uc.Paging(1, DEFAULT_BROWSE_PAGE_SIZE) };
}

// Routes a browse request to the service browser of the zone's current sub-source. One instance is created by the
// driver and passed to the components that browse; `services` gives them the per-service browsers.
export class MediaBrowser {
  constructor(
    // Only source, sub-source and a pending service entry are read.
    private readonly avrStateApi: Pick<AvrStateView, "getSource" | "getSubSource" | "isServiceEntryPending">,
    readonly services: MediaBrowserServices
  ) {}

  isMediaBrowsingAvailable(entityId: string, subSource?: string): boolean {
    const source = this.avrStateApi.getSource(entityId);
    const effectiveSubSource = subSource ?? this.avrStateApi.getSubSource(entityId);
    return source === "net" && MEDIA_BROWSING.includes(effectiveSubSource);
  }

  async browseMedia(entityId: string, options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult> {
    const subSource = this.avrStateApi.getSubSource(entityId);
    if (!this.isMediaBrowsingAvailable(entityId, subSource)) {
      log.debug("%s [%s] ignoring browse request outside browsable context", logSource, entityId);
      return uc.StatusCodes.NotFound;
    }

    switch (subSource) {
      case "tunein":
        if (options.media_type === TUNEIN_MENU_ROOT_TYPE) {
          return this.services.browseTuneInMenuMedia(entityId, withPaging(options));
        }
        await this.waitForTuneInPresets(entityId, options);
        return this.services.browseTuneInMedia(entityId, withPaging(options));
      case "tidal":
        return this.services.browseTidalMedia(entityId, withPaging(options));
      case "deezer":
        return this.services.browseDeezerMedia(entityId, withPaging(options));
      case "music-server":
        return this.services.browseMusicServerMedia(entityId, withPaging(options));
      default:
        log.debug("%s [%s] unsupported media browsing for subSource [%s]", logSource, entityId, subSource);
        return uc.StatusCodes.NotFound;
    }
  }

  // The Remote does not ask again by itself, so a list that is still being loaded is waited for instead of answered
  // with the rows that happen to be there: from selecting TuneIn until the preload, or the preset playing, is done.
  private async waitForTuneInPresets(entityId: string, options: uc.BrowseOptions): Promise<void> {
    if ((options.paging?.offset ?? 0) > 0) return;
    const { tuneIn } = this.services;
    const isLoading = () => !tuneIn.hasAllPresets(entityId) && (tuneIn.isCollectingPresets(entityId) || this.avrStateApi.isServiceEntryPending(entityId, TUNEIN_SERVICE_ID));
    await waitUntil(() => !isLoading(), TUNEIN_PRESETS_TIMEOUT);
  }
}
