import { describe, it, expect } from "vitest";
import { AvrContextRegistry } from "../src/avrContext.js";
import { canPlaceNlsWindow } from "../src/menuBrowseState.js";
import { MusicServerMediaBrowser } from "../src/musicServerMediaBrowser.js";
import { musicServerStore } from "../src/musicServerBrowserStore.js";
import { TuneInMediaBrowser } from "../src/tuneInMediaBrowser.js";
import { getTuneInMenuBrowseState, listTuneInMenuOptions } from "../src/tuneInMenuStore.js";

// The AVR shows a list ten rows at a time and sends those rows as NLS U0…U9; the NLT cursor is the row within them.
// Back into a long list (Music Server Op artiest, 1781 artists, from Alphabeat at about item 90) shows the rows
// around the item left: cursor 9, rows "Alice Deejay" … "Alphabeat". Placed at the top, they replaced the list's
// first ten artists, and the Remote got a page 1 of two halves.

const ENTITY = "TX-RZ50 10.0.0.36 main";
const TOP_ROWS = [
  "Onbekende artiest",
  "#1 Rihanna Tribute Band",
  "099 Mark'Oh",
  "2 Brothers On the 4th Floor",
  "2 Life Crew",
  "2 live crew",
  "2 Live Crew",
  "2 Men Will Move You",
  "2 Unlimited",
  "20 Fingers"
];
const BACK_ROWS = ["Alice Deejay", "Alicia Keys", "Alicia Keys & Lellow", "All saints", "All Saints", "Allen & Envy & UDM", "Allen Watts", "Allyn", "Alpha Team", "Alphabeat"];

describe("canPlaceNlsWindow", () => {
  it("knows the rows' place for a list that fits in one window, or on the first row of a long list", () => {
    expect(canPlaceNlsWindow({ totalListItemCount: 3, nlsCursorOffset: 2 })).toBe(true);
    expect(canPlaceNlsWindow({ totalListItemCount: 10, nlsCursorOffset: 9 })).toBe(true);
    expect(canPlaceNlsWindow({ totalListItemCount: 1781, nlsCursorOffset: 0 })).toBe(true);
    expect(canPlaceNlsWindow({ totalListItemCount: 1781, nlsCursorOffset: 9 })).toBe(false);
    expect(canPlaceNlsWindow({ totalListItemCount: 11, nlsCursorOffset: 1 })).toBe(false);
    expect(canPlaceNlsWindow(null)).toBe(true);
  });
});

describe("NLS rows of a long list after Back", () => {
  it("Music Server: the rows around the item left do not replace the list's first rows", () => {
    const contexts = new AvrContextRegistry();
    const browser = new MusicServerMediaBrowser(contexts);
    const state = musicServerStore.getBrowseState(ENTITY, contexts)!;

    // Opening the list: the top, cursor on the first row.
    state.totalListItemCount = 1781;
    state.nlsCursorOffset = 0;
    TOP_ROWS.forEach((title, row) => browser.ingestListEntry(ENTITY, `U${row}-${title}`));
    // Back from Alphabeat: the AVR shows the rows around it, cursor on the last row.
    state.nlsCursorOffset = 9;
    BACK_ROWS.forEach((title, row) => browser.ingestListEntry(ENTITY, `U${row}-${title}`));

    expect(musicServerStore.listOptions(ENTITY, contexts).map((o) => o.title)).toEqual(TOP_ROWS);
  });

  it("Music Server: a list that fits in the window is taken from its rows at any cursor", () => {
    const contexts = new AvrContextRegistry();
    const browser = new MusicServerMediaBrowser(contexts);
    const state = musicServerStore.getBrowseState(ENTITY, contexts)!;
    state.totalListItemCount = 3;
    state.nlsCursorOffset = 2;
    ["Op map", "Alle muziek", "Afspeellijst"].forEach((title, row) => browser.ingestListEntry(ENTITY, `U${row}-${title}`));

    expect(musicServerStore.listOptions(ENTITY, contexts).map((o) => o.title)).toEqual(["Op map", "Alle muziek", "Afspeellijst"]);
  });

  it("TuneIn: the same for a long station list", () => {
    const contexts = new AvrContextRegistry();
    const browser = new TuneInMediaBrowser(contexts, { get: () => ({}) } as any);
    browser.setBrowseContext(ENTITY, "Dublin");
    const state = getTuneInMenuBrowseState(ENTITY, contexts)!;
    state.totalListItemCount = 156;
    state.nlsCursorOffset = 0;
    ["Spin 1038 (Top 40)", "RTÉ Radio 1 (News)", "98FM (Hits)"].forEach((title, row) => browser.ingestMenuListEntry(ENTITY, `U${row}-${title}`));
    state.nlsCursorOffset = 9;
    ["Q102 (Oldies)", "FM104 (Hits)"].forEach((title, row) => browser.ingestMenuListEntry(ENTITY, `U${row}-${title}`));

    expect(listTuneInMenuOptions(ENTITY, contexts).map((o) => o.title)).toEqual(["Spin 1038 (Top 40)", "RTÉ Radio 1 (News)", "98FM (Hits)"]);
  });
});

// Back after playing a track of 2 Brothers (legacy): the AVR leaves the playback screen to 2 Brothers' list, then
// goes up to Op artiest with the cursor on 2 Brothers. The 2 Brothers rows stayed in the list, and as Op artiest's
// own rows could not be placed (cursor 4 of 1783), the Remote got 2 Brothers' tracks as Op artiest's first page.
describe("a list header at another layer", () => {
  it("drops the rows of the list shown before, except for a frozen list or the playback screen", async () => {
    const { createParserEffects } = await import("../src/parserEffects.js");
    const contexts = new AvrContextRegistry();
    const effects = createParserEffects({ musicServer: { getBrowseState: (id: string) => musicServerStore.getBrowseState(id, contexts) } }, contexts);
    const browser = new MusicServerMediaBrowser(contexts);
    const state = musicServerStore.getBrowseState(ENTITY, contexts)!;
    const titles = () => musicServerStore.listOptions(ENTITY, contexts).map((o) => o.title);

    effects.applyListHeader(ENTITY, "music-server", { cursorOffset: 2, totalCount: 3, layerNumber: 5 });
    ["Fairytales", "Can't Help Myself", "Dreamer"].forEach((title, row) => browser.ingestListEntry(ENTITY, `U${row}-${title}`));
    effects.applyListHeader(ENTITY, "music-server", { cursorOffset: 2, totalCount: 3, layerNumber: 5 }); // the same list again
    expect(titles()).toHaveLength(3);
    effects.applyListHeader(ENTITY, "music-server", { cursorOffset: 0, totalCount: 0, layerNumber: 0 }); // playback screen
    expect(titles()).toHaveLength(3);
    state.browseListFrozen = true;
    effects.applyListHeader(ENTITY, "music-server", { cursorOffset: 4, totalCount: 1783, layerNumber: 4 });
    expect(titles()).toHaveLength(3);
    state.browseListFrozen = false;
    state.nlsLayerNumber = 5;
    effects.applyListHeader(ENTITY, "music-server", { cursorOffset: 4, totalCount: 1783, layerNumber: 4 }); // up to Op artiest
    expect(titles()).toEqual([]);
  });
});
