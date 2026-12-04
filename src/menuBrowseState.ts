import type { PathSegment } from "./titlePathIds.js";

export type MenuBrowseOption = {
  menuIndex: number;
  title: string;
  mediaId: string;
  thumbnail?: string;
  isBrowsable: boolean;
  hidden?: boolean;
};

// A menu option a media id resolved to. `mediaId` is the positional id (what the browse handlers pass on to
// play_media, after they reset the list); `segment` is the option's title path segment; `isCurrentList` means the id
// names the list the AVR shows itself (the Remote paging it), so there is nothing to select (titlePathIds.ts).
export type ResolvedMenuOption<TOption extends MenuBrowseOption = MenuBrowseOption> = TOption & { segment?: PathSegment; isCurrentList?: boolean };

export type MenuBrowseState<TOption extends MenuBrowseOption> = {
  optionsByMenuIndex: Map<number, TOption>;
  thumbnailByTitle: Map<string, string>;
  backgroundSignature: string;
  showMainMenuShortcut: boolean;
  traceNextSelectionAfterMainMenu: boolean;
  listModeActive: boolean;
  // Generic now-playing label used across browse services.
  nowPlayingTitle: string;
  totalListItemCount: number;
  nlsCursorOffset: number;
  nlsLayerNumber: number;
  harvestMode: boolean;
  // Incremented whenever navigation starts a new AVR menu context. Background
  // NLAL harvests from the previous context must not continue updating it.
  harvestGeneration: number;
  xmlResponseSequence: number;
  browseListFrozen: boolean;
  legacyServiceMenuActive: boolean;
  contextTitle: string;
  // Indexes of AVR list items the browser does not show (excluded titles such as "Search", not selectable), so the
  // count the Remote gets can leave them out of the AVR's total.
  skippedMenuIndexes: Set<number>;
};

// The AVR shows a list ten rows at a time, and its NLS rows (U0…U9) are those ten. The NLT cursor is the row within
// them, not the position in the list (recordings: never above 9 in lists of hundreds of items). So where the rows
// belong is only known when the whole list fits, or when the cursor is on the first row (a list just opened: the
// top). After Back into a long list the AVR shows the rows around the item left (Op artiest, Back from item ~90:
// cursor 9, rows "Alice Deejay" … "Alphabeat"); placed at the top they replaced the list's first rows.
export const NLS_WINDOW_ROWS = 10;

export function canPlaceNlsWindow(state: Pick<MenuBrowseState<MenuBrowseOption>, "totalListItemCount" | "nlsCursorOffset"> | null | undefined): boolean {
  return !state || state.totalListItemCount <= NLS_WINDOW_ROWS || state.nlsCursorOffset === 0;
}

export function createMenuBrowseState<TOption extends MenuBrowseOption>(): MenuBrowseState<TOption> {
  return {
    optionsByMenuIndex: new Map<number, TOption>(),
    thumbnailByTitle: new Map<string, string>(),
    backgroundSignature: "",
    showMainMenuShortcut: false,
    traceNextSelectionAfterMainMenu: false,
    listModeActive: false,
    nowPlayingTitle: "",
    totalListItemCount: 0,
    nlsCursorOffset: 0,
    nlsLayerNumber: 0,
    harvestMode: false,
    harvestGeneration: 0,
    xmlResponseSequence: 0,
    browseListFrozen: false,
    legacyServiceMenuActive: false,
    contextTitle: "",
    skippedMenuIndexes: new Set<number>()
  };
}

export function upsertMenuOption<TOption extends MenuBrowseOption>(
  state: MenuBrowseState<TOption>,
  menuIndex: number,
  createOption: () => TOption,
  allowWhenFrozen = false,
  clearOnLowIndex = true
): void {
  if (state.browseListFrozen && !allowWhenFrozen) {
    return;
  }

  if (clearOnLowIndex && !state.harvestMode && menuIndex <= 1) {
    state.optionsByMenuIndex.clear();
    state.skippedMenuIndexes.clear();
  }

  state.optionsByMenuIndex.set(menuIndex, createOption());
}

export function listMenuOptions<TOption extends MenuBrowseOption>(state: MenuBrowseState<TOption>): TOption[] {
  return [...state.optionsByMenuIndex.values()].sort((a, b) => a.menuIndex - b.menuIndex);
}

export function getContiguousMenuItemCount<TOption extends MenuBrowseOption>(state: MenuBrowseState<TOption>): number {
  if (state.optionsByMenuIndex.size === 0) {
    return 0;
  }

  const keys = [...state.optionsByMenuIndex.keys()].sort((a, b) => a - b);
  let expected = 1;
  for (const key of keys) {
    if (key !== expected) {
      break;
    }
    expected += 1;
  }

  return expected - 1;
}

export function resetMenuBrowseState<TOption extends MenuBrowseOption>(state: MenuBrowseState<TOption>): void {
  state.optionsByMenuIndex.clear();
  state.skippedMenuIndexes.clear();
  state.thumbnailByTitle.clear();
  state.showMainMenuShortcut = false;
  state.traceNextSelectionAfterMainMenu = false;
  state.listModeActive = false;
  state.totalListItemCount = 0;
  state.nlsCursorOffset = 0;
  state.nlsLayerNumber = 0;
  state.harvestMode = false;
  state.harvestGeneration += 1;
  state.browseListFrozen = false;
  state.legacyServiceMenuActive = false;
  state.contextTitle = "";
}

export function consumeListModeActive<TOption extends MenuBrowseOption>(state: MenuBrowseState<TOption>): boolean {
  if (!state.listModeActive) {
    return false;
  }

  state.listModeActive = false;
  return true;
}

export function setBrowseListFrozen<TOption extends MenuBrowseOption>(state: MenuBrowseState<TOption>, frozen: boolean): void {
  state.browseListFrozen = frozen;
}

export function setBrowseNowPlayingTitle<TOption extends MenuBrowseOption>(state: MenuBrowseState<TOption>, title: string): void {
  state.nowPlayingTitle = title;
}
