export type TuneInPreset = {
  presetIndex: number;
  title: string;
  // Part of the NLS label before the "|", matching the station name returned by NTI. Equals title when there is no pipe.
  stationKey: string;
  // Full raw NLS label before any normalization, used to match NTI values that themselves contain "|".
  rawLabel: string;
  mediaId: string;
  thumbnail?: string;
};

export type TuneInBrowseState = {
  contextTitle: string;
  captureMyPresets: boolean;
  presetsByMenuIndex: Map<number, TuneInPreset>;
  presetIndexByTitle: Map<string, number>;
  thumbnailByTitle: Map<string, string>;
  backgroundSignature: string;
  // True after selecting a station. Legacy receivers send a spontaneous NLS
  // update for the ten visible rows after playback starts; it must not replace
  // the complete harvested My Presets list.
  browseListFrozen: boolean;
  // Station name currently playing (from NTI), used to highlight it in the preset list.
  nowPlayingStation: string;
};

function createTuneInBrowseState(): TuneInBrowseState {
  return {
    contextTitle: "",
    captureMyPresets: false,
    presetsByMenuIndex: new Map<number, TuneInPreset>(),
    presetIndexByTitle: new Map<string, number>(),
    thumbnailByTitle: new Map<string, string>(),
    backgroundSignature: "",
    browseListFrozen: false,
    nowPlayingStation: ""
  };
}

// TuneIn "My Presets" of one physical AVR. One instance lives in that AVR's AvrContext (see avrContext.ts).
export class TuneInPresetStore {
  private readonly browseState: TuneInBrowseState = createTuneInBrowseState();
  // Rows of My Presets received as list pages, counted from the top, and the number of rows the AVR reports for it.
  private loadedRows = 0;
  private totalRows: number | undefined;
  private collectors = 0;

  state(): TuneInBrowseState {
    return this.browseState;
  }

  // The list the AVR shows (its NLT title); presets are taken in only while it is My Presets. Entering My Presets
  // again keeps them: a preset play goes TuneIn Radio → My Presets each time, and the AVR then shows only ten NLS rows,
  // so clearing here left 10 of 16 presets. They are refreshed on a fresh TuneIn entry (`clearPresets`).
  setContext(title: string): void {
    const state = this.browseState;
    const normalized = title.trim().toLowerCase();
    state.contextTitle = normalized;
    state.captureMyPresets = normalized === "my presets";
  }

  add(title: string, stationKey: string, rawLabel: string, thumbnailResolver: (state: TuneInBrowseState, title: string) => string, reportedIndex?: number): void {
    const state = this.browseState;
    // The freeze keeps the AVR's own ten-row updates out. A requested page (the only source of a reported index) still
    // completes the list: a preset played before the list was loaded left it empty.
    if (state.browseListFrozen && (reportedIndex === undefined || this.isComplete())) return;

    const existingPresetIndex =
      state.presetIndexByTitle.get(title) ??
      [...state.presetsByMenuIndex.values()].find((preset) => preset.stationKey.toLowerCase() === stationKey.toLowerCase() || preset.rawLabel.toLowerCase() === rawLabel.toLowerCase())?.presetIndex;
    const presetIndex = existingPresetIndex ?? reportedIndex ?? state.presetIndexByTitle.size + 1;

    if (existingPresetIndex === undefined) {
      state.presetIndexByTitle.set(title, presetIndex);
    }

    state.presetsByMenuIndex.set(presetIndex, {
      presetIndex,
      title,
      stationKey,
      rawLabel,
      mediaId: `tunein:preset:${presetIndex}`,
      thumbnail: thumbnailResolver(state, title)
    });
  }

  // Note a received page of My Presets. Without a reported total the page is taken as the end of the list.
  notePage(offset: number, rows: number, total = offset + rows): void {
    if (offset > Math.max(this.loadedRows, this.browseState.presetsByMenuIndex.size)) return; // rows before it are missing
    this.loadedRows = Math.max(this.loadedRows, offset + rows);
    this.totalRows = total;
  }

  // Whether the whole list was received; the ten rows the AVR shows by itself do not count as such.
  isComplete(): boolean {
    return this.totalRows !== undefined && this.loadedRows >= this.totalRows;
  }

  // The row to ask for next when the AVR reported more rows than received so far.
  nextMissingRow(): number | undefined {
    return this.totalRows !== undefined && this.loadedRows < this.totalRows ? this.loadedRows : undefined;
  }

  // Run `work`, which loads the list (the preload, or playing a preset), so that a browse can wait for it.
  async whileCollecting<T>(work: () => Promise<T>): Promise<T> {
    this.collectors++;
    try {
      return await work();
    } finally {
      this.collectors--;
    }
  }

  isCollecting(): boolean {
    return this.collectors > 0;
  }

  // Update the nowPlayingStation only when the candidate matches a known preset.
  // This prevents track/show titles (which NTI also sends) from overwriting the station name.
  updateNowPlayingStation(candidate: string): boolean {
    const lower = candidate.toLowerCase();
    for (const preset of this.browseState.presetsByMenuIndex.values()) {
      if (preset.rawLabel.toLowerCase() === lower || preset.stationKey.toLowerCase() === lower || preset.title.toLowerCase() === lower) {
        this.browseState.nowPlayingStation = candidate;
        return true;
      }
    }
    return false;
  }

  get(presetIndex: number): TuneInPreset | undefined {
    return this.browseState.presetsByMenuIndex.get(presetIndex);
  }

  // Clear the now-playing station marker on a fresh service entry so the browser starts clean.
  // Presets are intentionally kept: they are the cached "My Presets" list and are only re-harvested lazily.
  resetNowPlaying(): void {
    this.browseState.nowPlayingStation = "";
  }

  // Clear the cached preset list before a fresh TuneIn service entry. The cache is intentionally retained during
  // normal updates, but a new entry must re-harvest the AVR's current My Presets list so newly added or removed
  // stations appear.
  clearPresets(): void {
    this.browseState.presetsByMenuIndex.clear();
    this.browseState.presetIndexByTitle.clear();
    this.loadedRows = 0;
    this.totalRows = undefined;
    this.browseState.browseListFrozen = false;
  }

  setFrozen(frozen: boolean): void {
    this.browseState.browseListFrozen = frozen;
  }

  list(sort: "alphabetical" | "preset-order" = "alphabetical"): TuneInPreset[] {
    const presets = [...this.browseState.presetsByMenuIndex.values()];
    return sort === "preset-order" ? presets.sort((a, b) => a.presetIndex - b.presetIndex) : presets.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  }
}
