import type { AvrContextRegistry } from "./avrContext.js";
import * as uc from "@unfoldedcircle/integration-api";
import log from "./loggers.js";
import { createServiceThumbnails } from "./serviceThumbnails.js";
import { parseIndexedMenuEntry, getXmlOffset, parseXmlItems } from "./menuEntryParser.js";
import { canPlaceNlsWindow, type MenuBrowseOption, type ResolvedMenuOption } from "./menuBrowseState.js";
import { isBrowseServiceId } from "./browseServiceContract.js";
import { pathMediaIdsOf, resolvePathMediaId, segmentsOf, type PathSegment } from "./titlePathIds.js";
import { type MenuBrowseStore } from "./menuBrowseStore.js";

const NOW_PLAYING_LABEL = "▶ Now Playing";

export type MediaBrowserConfig = {
  providerLabel: string;
  mediaIdPrefix: string;
  mediaIdPrefixRegex: string;
  rootId: string;
  rootType: string;
  menuRootId: string;
  backId: string;
  mainMenuLabel: string;
  rootLabel: string;
  excludedPrefixes: string[];
  isTrackTitle: (title: string) => boolean;
  titlesMatch: (titleA: string, titleB: string) => boolean;
  thumbnails: {
    service: {
      svgFileName: string;
      logoTransform: string;
      logoPathAttrs: string;
      backgroundColor: string;
      fallbackLabel: string;
      fallbackLabelColor: string;
      fallbackBgOpacity: string;
      textColor: string;
      fallbackIcon: string;
      logName: string;
    };
    menu: {
      svgFileName: string;
      logoTransform: string;
      logoPathAttrs: string;
      backgroundColor: string;
      fallbackLabel: string;
      fallbackLabelColor: string;
      fallbackBgOpacity: string;
      textColor: string;
      fallbackIcon: string;
      logName: string;
    };
    back: {
      svgFileName: string;
      logoTransform: string;
      logoPathAttrs: string;
      backgroundColor: string;
      fallbackLabel: string;
      fallbackLabelColor: string;
      fallbackBgOpacity: string;
      textColor: string;
      fallbackIcon: string;
      logName: string;
    };
  };
};

export type MediaBrowserApi = {
  ingestXmlEntries(entityId: string, xmlPayload: string): void;
  ingestListEntry(entityId: string, entry: string): void;
  browse(entityId: string, options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult>;
  resolveMenuOption(entityId: string, mediaId?: string, mediaType?: string): ResolvedMenuOption | undefined;
  isMainMenuRequest(mediaId?: string, mediaType?: string): boolean;
  isBackRequest(mediaId?: string, mediaType?: string): boolean;
};

function createExcludedTitleChecker(excludedPrefixes: string[]): (title: string) => boolean {
  return (title: string): boolean => {
    const lower = title.toLowerCase();
    return excludedPrefixes.some((prefix) => {
      if (lower === prefix) return true;
      if (!lower.startsWith(prefix)) return false;
      const next = lower[prefix.length];
      return next === undefined || next === " " || next === "(";
    });
  };
}

export function createMediaBrowser(cfg: MediaBrowserConfig, store: MenuBrowseStore, contexts: AvrContextRegistry): MediaBrowserApi {
  const logSource = `${cfg.providerLabel.toLowerCase().replace(/\s+/g, "")}MediaBrowser:`;
  const isExcludedTitle = createExcludedTitleChecker(cfg.excludedPrefixes);

  const { createBackdrop, getOrCreateThumbnail } = createServiceThumbnails(cfg.thumbnails.service);
  const { createBackdrop: createMainMenuBackdrop } = createServiceThumbnails(cfg.thumbnails.menu);
  const { createBackdrop: createBackBackdrop } = createServiceThumbnails(cfg.thumbnails.back);

  function ingestXmlEntries(entityId: string, xmlPayload: string): void {
    if (!xmlPayload) return;
    const browseState = store.getBrowseState(entityId, contexts);
    if (browseState) browseState.xmlResponseSequence += 1;
    const xmlOffset = getXmlOffset(xmlPayload);
    const xmlItems = parseXmlItems(xmlPayload);
    for (let i = 0; i < xmlItems.length; i++) {
      const item = xmlItems[i];
      const menuIndex = xmlOffset + i + 1;
      if (!item.title || !item.selectable || isExcludedTitle(item.title)) {
        browseState?.skippedMenuIndexes.add(menuIndex);
        continue;
      }
      // XML responses are explicit browse results. They must still populate
      // later pages after playback has frozen the now-playing decoration.
      store.addMenuOption(entityId, menuIndex, item.title, contexts, {
        thumbnailResolver: getOrCreateThumbnail,
        isBrowsable: item.iconType === "M" ? false : undefined,
        allowWhenFrozen: true
      });
    }
  }

  function ingestListEntry(entityId: string, entry: string): void {
    const parsed = parseIndexedMenuEntry(entry);
    if (!parsed) {
      return;
    }

    const title = parsed.rawTitle.trim();
    if (!title) {
      return;
    }

    const browseState = store.getBrowseState(entityId, contexts);
    // Rows of a window whose place in the list is unknown are left to the NLAL pages, which carry their offset.
    if (!canPlaceNlsWindow(browseState)) return;
    const absoluteMenuIndex = parsed.menuIndex + 1;
    if (isExcludedTitle(title)) {
      browseState?.skippedMenuIndexes.add(absoluteMenuIndex);
      return;
    }
    // Legacy NLS can arrive as several ten-line windows, each restarting at
    // U0. Do not clear the accumulated list when a later window starts.
    store.addMenuOption(entityId, absoluteMenuIndex, title, contexts, { thumbnailResolver: getOrCreateThumbnail, clearOnLowIndex: false });
  }

  // Where the AVR is in this service's menu (for title-path ids); undefined until it has shown a list of it.
  function trackedPath(entityId: string): readonly PathSegment[] | undefined {
    return isBrowseServiceId(cfg.mediaIdPrefix) ? contexts.forEntity(entityId)?.netPaths.path(cfg.mediaIdPrefix) : undefined;
  }

  function resolveMenuOption(entityId: string, mediaId?: string, mediaType?: string): ResolvedMenuOption | undefined {
    if (!mediaId) {
      return undefined;
    }

    if (mediaType !== undefined && mediaType !== cfg.rootType) {
      return undefined;
    }

    const options = store.listOptions(entityId, contexts);
    const path = trackedPath(entityId);
    const target = resolvePathMediaId(cfg.mediaIdPrefix, mediaId, path, options);
    if (target?.kind === "current") {
      return { menuIndex: 0, title: target.segment.title, mediaId, isBrowsable: true, segment: target.segment, isCurrentList: true };
    }
    if (target) {
      if (target.mismatch) {
        log.info(
          "%s [%s] path id '%s' is not under the tracked path '%s': taking '%s' from the list shown",
          logSource,
          entityId,
          mediaId,
          (path ?? []).map((p) => p.title).join("/"),
          target.option.title
        );
      }
      return { ...target.option, segment: target.segment };
    }

    const match = mediaId.match(new RegExp(`^${cfg.mediaIdPrefixRegex}:menu:(\\d+)(?::(.+))?$`));
    if (!match) {
      return undefined;
    }

    const menuIndex = parseInt(match[1], 10);
    if (isNaN(menuIndex) || menuIndex < 1) {
      return undefined;
    }

    let decodedTitle: string | undefined;
    if (match[2]) {
      try {
        decodedTitle = decodeURIComponent(match[2]);
      } catch {
        decodedTitle = undefined;
      }
    }

    const title = decodedTitle || `Menu ${menuIndex}`;
    const listed = options.find((item) => item.menuIndex === menuIndex);
    return {
      menuIndex,
      title,
      mediaId,
      isBrowsable: !cfg.isTrackTitle(title),
      segment: listed ? segmentsOf(options).get(listed) : undefined
    };
  }

  function isMainMenuRequest(mediaId?: string, mediaType?: string): boolean {
    return isMediaRequest(mediaId, mediaType, cfg.menuRootId, cfg.rootType);
  }

  function isBackRequest(mediaId?: string, mediaType?: string): boolean {
    return isMediaRequest(mediaId, mediaType, cfg.backId, cfg.rootType);
  }

  async function browse(entityId: string, options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult> {
    const menuOptions = store.listOptions(entityId, contexts);
    const browseState = store.getBrowseState(entityId, contexts);
    // NLT reports the complete AVR list size before NLAL pages arrive. Expose
    // that total to the remote so it requests subsequent pages instead of
    // treating the currently-ingested first page as the end of the list.
    // Items the browser leaves out (e.g. "Search") are not in the count (otherwise a server list of 5 shown items
    // reported a count of 6).
    const listedTotal = Math.max(menuOptions.length, (browseState?.totalListItemCount ?? 0) - (browseState?.skippedMenuIndexes.size ?? 0));
    const showNavigationShortcuts = (browseState?.showMainMenuShortcut ?? false) || (browseState?.nowPlayingTitle ?? "").length > 0 || (browseState?.browseListFrozen ?? false);
    const totalCount = listedTotal + (showNavigationShortcuts ? 2 : 0);
    log.info("%s [%s] browse page=%d offset=%d limit=%d loaded=%d total=%d", logSource, entityId, options.paging.page, options.paging.offset, options.paging.limit, menuOptions.length, totalCount);
    if (!options.media_id || options.media_id === cfg.rootId || isMainMenuRequest(options.media_id, options.media_type) || isBackRequest(options.media_id, options.media_type)) {
      log.info("%s [%s] browsable %s menu options: %d", logSource, entityId, cfg.providerLabel, menuOptions.length);
      return uc.BrowseResult.fromPaging(createRootItem(entityId, options.paging), options.paging, totalCount);
    }

    const option = resolveMenuOption(entityId, options.media_id, options.media_type);
    if (!option) {
      return uc.StatusCodes.NotFound;
    }

    return uc.BrowseResult.fromPaging(createRootItem(entityId, options.paging), options.paging, totalCount);
  }

  function createMenuItem(option: MenuBrowseOption, nowPlayingTitle: string, mediaId: string): uc.BrowseMediaItem {
    const isNowPlaying = !option.isBrowsable && nowPlayingTitle.length > 0 && cfg.titlesMatch(option.title, nowPlayingTitle);

    return new uc.BrowseMediaItem(mediaId, option.title, {
      can_browse: option.isBrowsable,
      can_play: !option.isBrowsable,
      media_class: option.isBrowsable ? uc.KnownMediaClass.Directory : uc.KnownMediaClass.Track,
      media_type: cfg.rootType,
      thumbnail: option.thumbnail || "icon://uc:music",
      subtitle: isNowPlaying ? NOW_PLAYING_LABEL : undefined
    });
  }

  function createMainMenuItem(_entityId: string): uc.BrowseMediaItem {
    return new uc.BrowseMediaItem(cfg.menuRootId, cfg.mainMenuLabel, {
      can_browse: true,
      media_class: uc.KnownMediaClass.Directory,
      media_type: cfg.rootType,
      thumbnail: createMainMenuBackdrop()
    });
  }

  function createBackItem(): uc.BrowseMediaItem {
    return new uc.BrowseMediaItem(cfg.backId, "Back", {
      can_browse: true,
      media_class: uc.KnownMediaClass.Directory,
      media_type: cfg.rootType,
      thumbnail: createBackBackdrop()
    });
  }

  function createRootItem(entityId: string, paging: uc.Paging): uc.BrowseMediaItem {
    const options = store.listOptions(entityId, contexts);
    const browseState = store.getBrowseState(entityId, contexts);
    const nowPlayingTitle = browseState?.nowPlayingTitle ?? "";
    // Returning to the browser after playback may recreate the browse context
    // and clear the transient shortcut flag. An active now-playing title is
    // enough evidence that this is a post-playback root, so restore the same
    // Main Menu/Back navigation the user had before selecting the track.
    const showNavigationShortcuts = (browseState?.showMainMenuShortcut ?? false) || nowPlayingTitle.length > 0 || (browseState?.browseListFrozen ?? false);
    const pathIds = pathMediaIdsOf(cfg.mediaIdPrefix, trackedPath(entityId), options);
    const menuItems = options.map((option) => createMenuItem(option, nowPlayingTitle, pathIds.get(option) ?? option.mediaId));
    const rootItems = showNavigationShortcuts ? [createMainMenuItem(entityId), createBackItem(), ...menuItems] : menuItems;
    const items = slicePagedItems(rootItems, paging);

    return new uc.BrowseMediaItem(cfg.rootId, cfg.rootLabel, {
      can_browse: true,
      media_class: uc.KnownMediaClass.Directory,
      media_type: cfg.rootType,
      thumbnail: createBackdrop(),
      items
    });
  }

  return {
    ingestXmlEntries,
    ingestListEntry,
    browse,
    resolveMenuOption,
    isMainMenuRequest,
    isBackRequest
  };
}

function slicePagedItems<T>(items: T[], paging: uc.Paging): T[] {
  return items.slice(paging.offset, paging.offset + paging.limit);
}

function isMediaRequest(mediaId: string | undefined, mediaType: string | undefined, expectedId: string, expectedType: string): boolean {
  if (!mediaId) {
    return false;
  }

  if (mediaType !== undefined && mediaType !== expectedType) {
    return false;
  }

  return mediaId === expectedId;
}
