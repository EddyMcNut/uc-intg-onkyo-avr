// Focused responsibility: TuneIn service browsing and ingestion
import { isNetworkServiceDisplayName } from "./networkServices.js";
import * as uc from "@unfoldedcircle/integration-api";
import log from "./loggers.js";
import { looksLikeTuneInDirectory, normalizeTuneInLabel, extractTuneInStationKey, parseTuneInXmlItems } from "./tuneInFilters.js";
import type { TuneInPreset } from "./tuneInBrowserStore.js";
import type { AvrContextRegistry } from "./avrContext.js";

import { addTuneInMenuOption, listTuneInMenuOptions, getTuneInMenuBrowseState, setTuneInMenuBrowseContextState, type TuneInMenuOption } from "./tuneInMenuStore.js";
import { createServiceThumbnails } from "./serviceThumbnails.js";
import { parseIndexedMenuEntry, getXmlOffset } from "./menuEntryParser.js";
import { findAvrConfig, type ConfigSource } from "./configManager.js";
import { canPlaceNlsWindow, type ResolvedMenuOption } from "./menuBrowseState.js";
import { TUNEIN_SERVICE_ID } from "./browseServiceContract.js";
import { pathMediaIdsOf, resolvePathMediaId, segmentsOf, type PathSegment } from "./titlePathIds.js";

const logSource = "tuneInMediaBrowser:";
const NOW_PLAYING_LABEL = "▶ Now Playing";

const { createBackdrop: createTuneInBackdrop, getOrCreateThumbnail: getOrCreateTuneInThumbnail } = createServiceThumbnails({
  svgFileName: "tunein.svg",
  logoTransform: "translate(202 228) scale(.38)",
  logoPathAttrs: 'fill="#17245f" fill-rule="evenodd" clip-rule="evenodd"',
  backgroundColor: "rgb(20,216,204)",
  fallbackLabel: "tunein",
  fallbackLabelColor: "#17245f",
  fallbackBgOpacity: ".22",
  textColor: "#17245f",
  fallbackIcon: "icon://uc:radio",
  logName: "TuneIn"
});

const { createBackdrop: createTuneInMainMenuBackdrop } = createServiceThumbnails({
  svgFileName: "menu.svg",
  logoTransform: "translate(180 40) scale(5)",
  logoPathAttrs: 'fill="#17245f"',
  backgroundColor: "rgb(20,216,204)",
  fallbackLabel: "menu",
  fallbackLabelColor: "#17245f",
  fallbackBgOpacity: ".22",
  textColor: "#17245f",
  fallbackIcon: "icon://uc:radio",
  logName: "TuneInMainMenu"
});

const { createBackdrop: createTuneInBackBackdrop } = createServiceThumbnails({
  svgFileName: "back.svg",
  logoTransform: "translate(140 1) scale(0.7)",
  logoPathAttrs: 'fill="#17245f"',
  backgroundColor: "rgb(20,216,204)",
  fallbackLabel: "back",
  fallbackLabelColor: "#17245f",
  fallbackBgOpacity: ".22",
  textColor: "#17245f",
  fallbackIcon: "icon://uc:radio",
  logName: "TuneInMenuBack"
});

export const TUNEIN_ROOT_ID = "tunein:root";
export const TUNEIN_ROOT_TYPE = "tunein://presets";
export const TUNEIN_MENU_ROOT_ID = "tunein:menu-root";
export const TUNEIN_MENU_ROOT_TYPE = "tunein://menu";
export const TUNEIN_MENU_BACK_ID = "tunein:menu-back";

const TUNEIN_EXCLUDED_MENU_TITLES = new Set(["search", "login", "logout", "log out", "all stations"]);

export class TuneInMediaBrowser {
  constructor(
    private readonly avrContexts: AvrContextRegistry,
    private readonly configSource: ConfigSource
  ) {}

  private tuneInPresetsOf(entityId: string) {
    return this.avrContexts.forEntity(entityId)?.tuneInPresets;
  }

  private getPresetSortOrder(entityId: string): "alphabetical" | "preset-order" {
    const avr = findAvrConfig(this.configSource, entityId);
    const style = String(avr?.tuneinMenuStyle ?? "mypresets-alphabetical").toLowerCase();
    return style === "full" || style === "mypresets-preset-order" || style === "preset-order" ? "preset-order" : "alphabetical";
  }

  setBrowseContext(entityId: string, title: string): void {
    this.tuneInPresetsOf(entityId)?.setContext(title);
    setTuneInMenuBrowseContextState(entityId, title, this.avrContexts);
  }

  ingestListEntry(entityId: string, entry: string): void {
    const state = this.tuneInPresetsOf(entityId)?.state() ?? null;
    if (!state) {
      return;
    }

    const parsed = parseIndexedMenuEntry(entry);
    if (!parsed) {
      return;
    }

    const rawTitle = parsed.rawTitle;
    const title = normalizeTuneInLabel(rawTitle);
    if (!title || looksLikeTuneInDirectory(title)) {
      return;
    }

    if (!state.captureMyPresets && state.contextTitle !== "my presets") {
      return;
    }

    // NLS indices are relative to the current window; use the XML list index when it arrives.
    this.tuneInPresetsOf(entityId)?.add(title, extractTuneInStationKey(rawTitle), rawTitle, getOrCreateTuneInThumbnail);
  }

  ingestMenuListEntry(entityId: string, entry: string): void {
    const parsed = parseIndexedMenuEntry(entry);
    if (!parsed) {
      return;
    }

    const rawTitle = parsed.rawTitle;
    const title = normalizeTuneInLabel(rawTitle);
    if (!title) {
      return;
    }

    // Selecting TuneIn through the legacy NET menu can emit the intermediate
    // NET service list before the actual TuneIn menu. Do not let those rows
    // replace the TuneIn full-menu entries.
    if (isNetworkServiceDisplayName(title)) return;

    // Rows of a window whose place in the list is unknown are left to the NLAL pages, which carry their offset.
    if (!canPlaceNlsWindow(getTuneInMenuBrowseState(entityId, this.avrContexts))) return;
    const absoluteMenuIndex = parsed.menuIndex + 1;

    const isStationLike = title.includes("|") || /\(.+\)/.test(title);
    const isBrowsable = looksLikeTuneInDirectory(title) || !isStationLike;
    // An excluded row ("All Stations", "Search", …) is kept hidden, as from the XML list, not dropped: the first row
    // (index 1) starts a fresh list, so dropping it kept the previous list's rows (a country list showed under its
    // first rows the stations of the list before it, a station at index 1 where "All Stations" is).
    const hidden = TUNEIN_EXCLUDED_MENU_TITLES.has(title.toLowerCase());
    addTuneInMenuOption(entityId, absoluteMenuIndex, title, isBrowsable, this.avrContexts, { thumbnailResolver: getOrCreateTuneInThumbnail, hidden });
  }

  ingestMenuXmlEntries(entityId: string, xmlPayload: string): void {
    if (!xmlPayload) {
      return;
    }

    const state = getTuneInMenuBrowseState(entityId, this.avrContexts);
    if (state) state.xmlResponseSequence += 1;
    const xmlOffset = getXmlOffset(xmlPayload);
    const xmlItems = parseTuneInXmlItems(xmlPayload);
    for (let i = 0; i < xmlItems.length; i++) {
      const item = xmlItems[i];
      if (!item.title) continue;

      const menuIndex = xmlOffset + i + 1;
      const isStationLike = item.title.includes("|") || /\(.+\)/.test(item.title);
      const isBrowsable = looksLikeTuneInDirectory(item.title, item.iconId) || !isStationLike;
      const hidden = !item.selectable || TUNEIN_EXCLUDED_MENU_TITLES.has(item.title.toLowerCase());
      addTuneInMenuOption(entityId, menuIndex, item.title, isBrowsable, this.avrContexts, { thumbnailResolver: getOrCreateTuneInThumbnail, hidden, allowWhenFrozen: true });
    }
  }

  ingestXmlEntries(entityId: string, xmlPayload: string): void {
    const state = this.tuneInPresetsOf(entityId)?.state() ?? null;
    if (!state || !xmlPayload) {
      return;
    }

    if (!state.captureMyPresets && state.contextTitle !== "my presets") {
      return;
    }

    const xmlOffset = getXmlOffset(xmlPayload);
    const xmlItems = parseTuneInXmlItems(xmlPayload);
    for (const [i, item] of xmlItems.entries()) {
      if (!item.title || !item.selectable || looksLikeTuneInDirectory(item.title, item.iconId)) {
        continue;
      }

      this.tuneInPresetsOf(entityId)?.add(item.title, item.stationKey, item.rawLabel, getOrCreateTuneInThumbnail, xmlOffset + i + 1);
    }
    const total = xmlPayload.match(/<items\b[^>]*\btotalitems="(\d+)"/i)?.[1];
    if (xmlItems.length > 0) this.tuneInPresetsOf(entityId)?.notePage(xmlOffset, xmlItems.length, total === undefined ? undefined : parseInt(total, 10));
  }

  getPresetCount(entityId: string): number {
    return (this.tuneInPresetsOf(entityId)?.list() ?? []).length;
  }

  hasPresets(entityId: string): boolean {
    return (this.tuneInPresetsOf(entityId)?.list() ?? []).length > 0;
  }

  hasAllPresets(entityId: string): boolean {
    return this.tuneInPresetsOf(entityId)?.isComplete() ?? false;
  }

  isCollectingPresets(entityId: string): boolean {
    return this.tuneInPresetsOf(entityId)?.isCollecting() ?? false;
  }

  resolvePreset(mediaId?: string, mediaType?: string): TuneInPreset | undefined {
    if (!mediaId) {
      return undefined;
    }

    if (mediaType !== undefined && mediaType !== uc.KnownMediaContentType.Radio) {
      return undefined;
    }

    const match = mediaId.match(/^tunein:preset:(\d+)$/);
    if (!match) {
      return undefined;
    }

    const presetIndex = parseInt(match[1], 10);
    if (isNaN(presetIndex) || presetIndex < 1) {
      return undefined;
    }

    return {
      presetIndex,
      title: `Preset ${presetIndex}`,
      stationKey: `Preset ${presetIndex}`,
      rawLabel: `Preset ${presetIndex}`,
      mediaId,
      thumbnail: createTuneInBackdrop()
    };
  }

  async browse(entityId: string, options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult> {
    const tuneInPresets = this.tuneInPresetsOf(entityId)?.list(this.getPresetSortOrder(entityId)) ?? [];
    if (!options.media_id || options.media_id === TUNEIN_ROOT_ID) {
      log.info("%s [%s] browsable TuneIn presets: %d", logSource, entityId, tuneInPresets.length);
      return uc.BrowseResult.fromPaging(this.createRootItem(entityId, options.paging), options.paging, tuneInPresets.length);
    }

    const preset = this.resolvePreset(options.media_id, options.media_type);
    if (!preset) {
      return uc.StatusCodes.NotFound;
    }

    return new uc.BrowseResult(this.createPresetItem(preset, ""), uc.Pagination.fromPaging(options.paging));
  }

  async browseMenu(entityId: string, options: uc.BrowseOptions): Promise<uc.StatusCodes | uc.BrowseResult> {
    const menuOptions = listTuneInMenuOptions(entityId, this.avrContexts);
    const showMainMenuShortcut = getTuneInMenuBrowseState(entityId, this.avrContexts)?.showMainMenuShortcut ?? false;
    const totalCount = menuOptions.length + (showMainMenuShortcut ? 2 : 0);
    log.info("%s [%s] browsable TuneIn full menu options: %d", logSource, entityId, menuOptions.length);
    return uc.BrowseResult.fromPaging(this.createMenuRootItem(entityId, options.paging), options.paging, totalCount);
  }

  isMenuRootRequest(mediaId?: string, mediaType?: string): boolean {
    return this.isMediaRequest(mediaId, mediaType, TUNEIN_MENU_ROOT_ID, TUNEIN_MENU_ROOT_TYPE);
  }

  isBackRequest(mediaId?: string, mediaType?: string): boolean {
    return this.isMediaRequest(mediaId, mediaType, TUNEIN_MENU_BACK_ID, TUNEIN_MENU_ROOT_TYPE);
  }

  // Where the AVR is in TuneIn's full menu (for title-path ids); undefined until it has shown a TuneIn list.
  private trackedPath(entityId: string): readonly PathSegment[] | undefined {
    return this.avrContexts.forEntity(entityId)?.netPaths.path(TUNEIN_SERVICE_ID);
  }

  resolveMenuOption(entityId: string, mediaId?: string, mediaType?: string): ResolvedMenuOption<TuneInMenuOption> | undefined {
    if (!mediaId) return undefined;
    if (mediaType !== TUNEIN_MENU_ROOT_TYPE) return undefined;

    const options = listTuneInMenuOptions(entityId, this.avrContexts);
    const path = this.trackedPath(entityId);
    const target = resolvePathMediaId(TUNEIN_SERVICE_ID, mediaId, path, options);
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

    const match = mediaId.match(/^tunein:menu:(\d+):(.+)$/);
    if (!match) return undefined;

    const menuIndex = parseInt(match[1], 10);
    if (isNaN(menuIndex) || menuIndex < 1) return undefined;

    let title: string;
    try {
      title = decodeURIComponent(match[2]);
    } catch {
      return undefined;
    }
    const option = options.find((item) => item.menuIndex === menuIndex);
    return {
      menuIndex,
      title,
      mediaId,
      isBrowsable: option?.isBrowsable ?? looksLikeTuneInDirectory(title),
      segment: option ? segmentsOf(options).get(option) : undefined
    };
  }

  private createPresetItem(preset: TuneInPreset, nowPlayingStation: string): uc.BrowseMediaItem {
    const lower = nowPlayingStation.toLowerCase();
    const isNowPlaying = lower.length > 0 && (preset.rawLabel.toLowerCase() === lower || preset.stationKey.toLowerCase() === lower || preset.title.toLowerCase() === lower);

    return new uc.BrowseMediaItem(preset.mediaId, preset.title, {
      can_play: true,
      media_class: uc.KnownMediaClass.Radio,
      media_type: uc.KnownMediaContentType.Radio,
      thumbnail: preset.thumbnail || "icon://uc:radio",
      subtitle: isNowPlaying ? NOW_PLAYING_LABEL : undefined
    });
  }

  private createMenuItem(option: TuneInMenuOption, nowPlayingStation: string, mediaId: string): uc.BrowseMediaItem {
    const lower = nowPlayingStation.toLowerCase();
    const isNowPlaying = lower.length > 0 && option.title.toLowerCase() === lower;

    return new uc.BrowseMediaItem(mediaId, option.title, {
      can_browse: option.isBrowsable,
      can_play: !option.isBrowsable,
      media_class: option.isBrowsable ? uc.KnownMediaClass.Directory : uc.KnownMediaClass.Radio,
      media_type: TUNEIN_MENU_ROOT_TYPE,
      thumbnail: option.thumbnail || createTuneInBackdrop(),
      subtitle: isNowPlaying ? NOW_PLAYING_LABEL : undefined
    });
  }

  private createRootItem(entityId: string, paging: uc.Paging): uc.BrowseMediaItem {
    const presets = this.tuneInPresetsOf(entityId)?.list(this.getPresetSortOrder(entityId)) ?? [];
    const nowPlayingStation = (this.tuneInPresetsOf(entityId)?.state() ?? null)?.nowPlayingStation ?? "";
    const items = this.slicePagedItems(
      presets.map((preset) => this.createPresetItem(preset, nowPlayingStation)),
      paging
    );

    return new uc.BrowseMediaItem(TUNEIN_ROOT_ID, "TuneIn", {
      can_browse: true,
      media_class: uc.KnownMediaClass.Directory,
      media_type: TUNEIN_ROOT_TYPE,
      thumbnail: createTuneInBackdrop(),
      items
    });
  }

  private createMenuRootItem(entityId: string, paging: uc.Paging): uc.BrowseMediaItem {
    const options = listTuneInMenuOptions(entityId, this.avrContexts);
    const nowPlayingTitle = getTuneInMenuBrowseState(entityId, this.avrContexts)?.nowPlayingTitle ?? "";
    const showMainMenuShortcut = getTuneInMenuBrowseState(entityId, this.avrContexts)?.showMainMenuShortcut ?? false;
    const pathIds = pathMediaIdsOf(TUNEIN_SERVICE_ID, this.trackedPath(entityId), options);
    const menuItem = (option: TuneInMenuOption) => this.createMenuItem(option, nowPlayingTitle, pathIds.get(option) ?? option.mediaId);
    const rootItems = showMainMenuShortcut
      ? [
          new uc.BrowseMediaItem(TUNEIN_MENU_ROOT_ID, "TuneIn Main Menu", {
            can_browse: true,
            media_class: uc.KnownMediaClass.Directory,
            media_type: TUNEIN_MENU_ROOT_TYPE,
            thumbnail: createTuneInMainMenuBackdrop()
          }),
          new uc.BrowseMediaItem(TUNEIN_MENU_BACK_ID, "Back", {
            can_browse: true,
            media_class: uc.KnownMediaClass.Directory,
            media_type: TUNEIN_MENU_ROOT_TYPE,
            thumbnail: createTuneInBackBackdrop()
          }),
          ...options.map(menuItem)
        ]
      : options.map(menuItem);

    const items = this.slicePagedItems(rootItems, paging);

    return new uc.BrowseMediaItem(TUNEIN_MENU_ROOT_ID, "TuneIn", {
      can_browse: true,
      media_class: uc.KnownMediaClass.Directory,
      media_type: TUNEIN_MENU_ROOT_TYPE,
      thumbnail: createTuneInBackdrop(),
      items
    });
  }

  private slicePagedItems<T>(items: T[], paging: uc.Paging): T[] {
    return items.slice(paging.offset, paging.offset + paging.limit);
  }

  private isMediaRequest(mediaId: string | undefined, mediaType: string | undefined, expectedId: string, expectedType: string): boolean {
    if (!mediaId) {
      return false;
    }

    if (mediaType !== undefined && mediaType !== expectedType) {
      return false;
    }

    return mediaId === expectedId;
  }
}
