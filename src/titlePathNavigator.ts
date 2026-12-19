// Navigation by title for a title-path media id: a saved id (e.g. in an activity) used while the
// AVR shows another list, another service, or nothing of that service.
//
// It navigates through the integration's own browse entry (the media player entity's `browse`, the one the Remote
// calls), as a user would: open the service's Main Menu, then on each level page the list until the item with the
// next title is there and open it. Each open then names an item of the list shown, so it is resolved and selected by
// position by the code the Remote's own browsing uses (select, harvest, late-page and playback-screen handling,
// modern and legacy); this module sends no AVR commands of its own.
import * as uc from "@unfoldedcircle/integration-api";
import log from "./loggers.js";
import type { NetMenuControl } from "./netMenuControl.js";
import type { AvrContextRegistry } from "./avrContext.js";
import type { AvrStateApi } from "./types.js";
import { BROWSE_SERVICE_IDS, isBrowseServiceActive, MUSIC_SERVER_SERVICE_ID, TIDAL_SERVICE_ID, DEEZER_SERVICE_ID, TUNEIN_SERVICE_ID, type BrowseServiceId } from "./browseServiceContract.js";
import { TIDAL_BACK_ID, TIDAL_MENU_ROOT_ID, TIDAL_ROOT_TYPE } from "./tidalMediaBrowser.js";
import { DEEZER_BACK_ID, DEEZER_MENU_ROOT_ID, DEEZER_ROOT_TYPE } from "./deezerMediaBrowser.js";
import { MUSIC_SERVER_BACK_ID, MUSIC_SERVER_MENU_ROOT_ID, MUSIC_SERVER_ROOT_TYPE } from "./musicServerMediaBrowser.js";
import { TUNEIN_MENU_BACK_ID, TUNEIN_MENU_ROOT_ID, TUNEIN_MENU_ROOT_TYPE } from "./tuneInMediaBrowser.js";
import { buildPathMediaId, parsePathMediaId, samePath, segmentsOf, sameSegment, type PathSegment } from "./titlePathIds.js";

const logSource = "titlePathNavigator:";
// The largest page the Remote's paging allows (uc.Paging): fewer requests while looking for a title.
const PAGE_SIZE = 100;
// A short page while the count says there is more: the integration is still loading the list from the AVR.
const LOADING_RETRY_MS = 500;
const NAVIGATION_TIMEOUT_MS = 60000;
const PATH_SETTLE_MS = 3000;
// Switching input or service (TX-RZ50: the service's list within ~0.2–2 s; allow more).
const INPUT_SETTLE_MS = 8000;

type BrowseFn = (options: uc.BrowseOptions) => Promise<uc.StatusCodes | uc.BrowseResult>;

const SERVICE_IDS: Readonly<Record<BrowseServiceId, { mainMenuId: string; rootType: string; backId: string }>> = {
  [TIDAL_SERVICE_ID]: { mainMenuId: TIDAL_MENU_ROOT_ID, rootType: TIDAL_ROOT_TYPE, backId: TIDAL_BACK_ID },
  [DEEZER_SERVICE_ID]: { mainMenuId: DEEZER_MENU_ROOT_ID, rootType: DEEZER_ROOT_TYPE, backId: DEEZER_BACK_ID },
  [MUSIC_SERVER_SERVICE_ID]: { mainMenuId: MUSIC_SERVER_MENU_ROOT_ID, rootType: MUSIC_SERVER_ROOT_TYPE, backId: MUSIC_SERVER_BACK_ID },
  [TUNEIN_SERVICE_ID]: { mainMenuId: TUNEIN_MENU_ROOT_ID, rootType: TUNEIN_MENU_ROOT_TYPE, backId: TUNEIN_MENU_BACK_ID }
};

export type PathTarget = { service: BrowseServiceId; segments: PathSegment[] };

// The service and segments of a title-path media id, or undefined for any other id.
export function pathTargetOf(mediaId: string | undefined): PathTarget | undefined {
  for (const service of BROWSE_SERVICE_IDS) {
    const segments = parsePathMediaId(service, mediaId);
    if (segments) return { service, segments };
  }
  return undefined;
}

export type PathNavigationContext = {
  entityId: string;
  browse: BrowseFn;
  netMenu: NetMenuControl;
  // Where the AVR is in the service's menu (undefined = not known).
  trackedPath: (service: BrowseServiceId) => readonly PathSegment[] | undefined;
  isServiceActive: (service: BrowseServiceId) => boolean;
  // Let the service's browse handler take the request (sets the sub-source, as selecting the service does first).
  prepareService: (service: BrowseServiceId) => void;
  isNetInput: () => boolean;
  // Select the NET input, when the AVR is on another one (play_media only). A service is only known to be selected
  // (NSV) while the AVR is on NET; from another input the Remote's own sequence is NET first (SLI2B), then the
  // service (NSV) ~0.6 s later, so navigation does the same. Without it, navigation needs the NET input.
  selectNetInput?: () => Promise<void>;
};

export function createPathNavigationContext(
  entityId: string,
  browse: BrowseFn,
  avrStateApi: AvrStateApi,
  netMenu: NetMenuControl,
  avrContexts: AvrContextRegistry,
  selectNetInput?: () => Promise<void>
): PathNavigationContext {
  return {
    entityId,
    browse,
    netMenu,
    trackedPath: (service) => avrContexts.forEntity(entityId)?.netPaths.path(service),
    isServiceActive: (service) => isBrowseServiceActive(avrStateApi.getSource(entityId), avrStateApi.getSubSource(entityId), service),
    prepareService: (service) => avrStateApi.setSubSource(entityId, service),
    isNetInput: () => avrStateApi.getSource(entityId) === "net",
    selectNetInput
  };
}

// True when the id cannot be served from the list the AVR shows: the service is not active, the path is not known,
// or the id is neither that list nor an item of it.
export function needsNavigation(ctx: PathNavigationContext, target: PathTarget): boolean {
  const tracked = ctx.trackedPath(target.service);
  if (!ctx.isServiceActive(target.service) || !tracked) return true;
  return !samePath(target.segments, tracked) && !samePath(target.segments.slice(0, -1), tracked);
}

// Navigate so that the AVR shows the list the id's item is in, with that item loaded. True when it does; false also when
// another action stopped it.
export async function navigateToPathParent(ctx: PathNavigationContext, target: PathTarget): Promise<boolean> {
  return (await ctx.netMenu.navigate("saved media item", () => openPathParent(ctx, target))) ?? false;
}

async function openPathParent(ctx: PathNavigationContext, target: PathTarget): Promise<boolean> {
  const started = Date.now();
  const deadline = started + NAVIGATION_TIMEOUT_MS;
  const parent = target.segments.slice(0, -1);
  const leaf = target.segments[target.segments.length - 1];
  const label = target.segments.map((s) => s.title).join("/");
  log.info("%s [%s] navigating to '%s' (%s) by title", logSource, ctx.entityId, label, target.service);
  if (!(await openList(ctx, target.service, parent, deadline))) return false;
  const item = await findInList(ctx, target.service, listIdOf(ctx, target.service, parent), parent, leaf, deadline);
  if (!item) {
    log.warn("%s [%s] '%s' not found in '%s'", logSource, ctx.entityId, leaf.title, parent.map((s) => s.title).join("/") || "(root)");
    return false;
  }
  log.info("%s [%s] at '%s' after %d ms", logSource, ctx.entityId, label, Date.now() - started);
  return true;
}

// The id to page the list at `path` with: its own path id; none for the root (the Main Menu id would select the
// service again), as the Remote pages the root.
function listIdOf(ctx: PathNavigationContext, service: BrowseServiceId, path: readonly PathSegment[]): string | undefined {
  if (path.length === 0) return undefined;
  return buildPathMediaId(service, path.slice(0, -1), path[path.length - 1]);
}

async function openList(ctx: PathNavigationContext, service: BrowseServiceId, target: readonly PathSegment[], deadline: number): Promise<boolean> {
  const ids = SERVICE_IDS[service];
  if (!ctx.isNetInput()) {
    if (!ctx.selectNetInput) {
      log.warn("%s [%s] the AVR is not on the NET input", logSource, ctx.entityId);
      return false;
    }
    await ctx.selectNetInput();
    if (!(await waitFor(ctx, ctx.isNetInput, Math.min(deadline, Date.now() + INPUT_SETTLE_MS)))) {
      log.warn("%s [%s] the AVR did not switch to the NET input", logSource, ctx.entityId);
      return false;
    }
  }
  if (!ctx.isServiceActive(service)) ctx.prepareService(service);
  // Selects the service (also when active: its root list). The AVR shows the NET list first, then the service's root.
  await ctx.browse({ media_id: ids.mainMenuId, media_type: ids.rootType, paging: new uc.Paging(1, PAGE_SIZE) });
  if (!(await settle(ctx, service, [], deadline, INPUT_SETTLE_MS))) {
    log.warn("%s [%s] %s Main Menu did not open", logSource, ctx.entityId, service);
    return false;
  }
  let first: uc.BrowseResult | undefined;
  for (let depth = 0; depth < target.length; depth++) {
    const path = target.slice(0, depth);
    const item = await findInList(ctx, service, listIdOf(ctx, service, path), path, target[depth], deadline, first);
    if (!item || item.can_browse === false) {
      log.warn("%s [%s] folder '%s' not found in '%s'", logSource, ctx.entityId, target[depth].title, path.map((s) => s.title).join("/") || "(root)");
      return false;
    }
    // Before the browse: opening a folder resets the list shown, which can be the one of the later action by now.
    ctx.netMenu.assertCurrent();
    const opened = await ctx.browse({ media_id: item.media_id, media_type: ids.rootType, paging: new uc.Paging(1, PAGE_SIZE) });
    if (!(opened instanceof uc.BrowseResult) || !(await settle(ctx, service, target.slice(0, depth + 1), deadline))) {
      log.warn("%s [%s] '%s' did not open (tracked path '%s')", logSource, ctx.entityId, target[depth].title, (ctx.trackedPath(service) ?? []).map((s) => s.title).join("/"));
      return false;
    }
    first = opened;
  }
  return true;
}

// Wait until the AVR shows the list at `path` and the service counts as active (its input reply is in).
async function settle(ctx: PathNavigationContext, service: BrowseServiceId, path: readonly PathSegment[], deadline: number, settleMs = PATH_SETTLE_MS): Promise<boolean> {
  return waitFor(
    ctx,
    () => {
      const tracked = ctx.trackedPath(service);
      return !!tracked && samePath(tracked, path) && ctx.isServiceActive(service);
    },
    Math.min(deadline, Date.now() + settleMs)
  );
}

async function waitFor(ctx: PathNavigationContext, condition: () => boolean, until: number): Promise<boolean> {
  for (;;) {
    if (condition()) return true;
    if (Date.now() >= until) return false;
    await ctx.netMenu.wait(50);
  }
}

// Page the list at `path` (paged with `listId`) until the item with this segment is there.
async function findInList(
  ctx: PathNavigationContext,
  service: BrowseServiceId,
  listId: string | undefined,
  path: readonly PathSegment[],
  segment: PathSegment,
  deadline: number,
  first?: uc.BrowseResult
): Promise<uc.BrowseMediaItem | undefined> {
  const ids = SERVICE_IDS[service];
  if (path.length > 0 && !listId) return undefined; // the list's own id would be too long to page it with
  const expectedId = buildPathMediaId(service, path, segment);
  const seen: uc.BrowseMediaItem[] = [];
  for (let page = 1; Date.now() < deadline;) {
    const paging = new uc.Paging(page, PAGE_SIZE);
    const result = page === 1 && first ? first : await ctx.browse(listId ? { media_id: listId, media_type: ids.rootType, paging } : { paging });
    first = undefined;
    if (!(result instanceof uc.BrowseResult)) return undefined;
    const items = result.media?.items ?? [];
    const content = items.filter((item) => item.media_id !== ids.mainMenuId && item.media_id !== ids.backId);
    const hit =
      content.find((item) => expectedId !== undefined && item.media_id === expectedId) ??
      [...segmentsOf([...seen, ...content].map((item) => ({ title: item.title, item })))].find(([, s]) => sameSegment(s, segment))?.[0].item;
    if (hit) return hit;
    const count = result.pagination.count;
    if (count !== undefined && page * PAGE_SIZE >= count) return undefined;
    if (items.length < PAGE_SIZE) {
      if (count === undefined) return undefined;
      await ctx.netMenu.wait(LOADING_RETRY_MS); // still loading: the same page again
      continue;
    }
    seen.push(...content);
    page++;
  }
  return undefined;
}
