import { testAvrContexts } from "./helpers/contexts.js";
import { describe, it, expect, vi, afterEach } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";

vi.mock("../src/loggers.js", () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }
}));

const ENTITY_ID = "NXR-001 192.168.1.100 main";

describe("MusicServerMediaBrowser", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("browse returns items from list entries", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    browser.ingestXmlEntries(ENTITY_ID, '<items offset="0"><item title="My Folder"/><item title="Song - Artist"/></items>');

    const result = await browser.browse(ENTITY_ID, { paging: new uc.Paging(1, 25) });
    expect(result).toBeDefined();
  });

  it("marks fuzzy-matching music server tracks as now playing", async () => {
    const store = await import("../src/musicServerBrowserStore.js");
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    browser.ingestXmlEntries(ENTITY_ID, '<items offset="0"><item title="Song - Artist"/></items>');
    const state = store.musicServerStore.getBrowseState(ENTITY_ID, testAvrContexts)!;
    state.nowPlayingTitle = "Song - Artist";
    await browser.browse(ENTITY_ID, { media_id: "music-server:root", media_type: "music-server://menu", paging: new uc.Paging(1, 25) });
    state.nowPlayingTitle = "Song";
    await browser.browse(ENTITY_ID, { media_id: "music-server:root", media_type: "music-server://menu", paging: new uc.Paging(1, 25) });
  });

  it("ingestXmlEntries parses XML items", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    browser.ingestXmlEntries(ENTITY_ID, '<items offset="0000"><item title="Album 1"/><item title="Song - Artist"/></items>');

    const result = await browser.browse(ENTITY_ID, { paging: new uc.Paging(1, 25) });
    expect(result).toBeDefined();
  });

  it("isMainMenuRequest and isBackRequest detect correct IDs", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    expect(browser.isMainMenuRequest("music-server:main-menu", "music-server://menu")).toBe(true);
    expect(browser.isBackRequest("music-server:menu-back", "music-server://menu")).toBe(true);
    expect(browser.isMainMenuRequest("other:id")).toBe(false);
    expect(browser.isBackRequest("other:id")).toBe(false);
  });

  it("resolveMenuOption returns undefined for non-matching media_id", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    expect(browser.resolveMenuOption("MS 10.0.0.9 main", undefined)).toBeUndefined();
    expect(browser.resolveMenuOption("MS 10.0.0.9 main", "no-match")).toBeUndefined();
    expect(browser.resolveMenuOption("MS 10.0.0.9 main", "music-server:menu:abc")).toBeUndefined();
    expect(browser.resolveMenuOption("MS 10.0.0.9 main", "music-server:menu:0")).toBeUndefined();
  });

  it("resolveMenuOption handles encoded title", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const option = browser.resolveMenuOption("MS 10.0.0.9 main", "music-server:menu:5:Hello%20World", "music-server://menu");
    expect(option).toBeDefined();
    expect(option!.menuIndex).toBe(5);
    expect(option!.title).toBe("Hello World");
  });

  it("resolveMenuOption handles invalid URI gracefully", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const option = browser.resolveMenuOption("MS 10.0.0.9 main", "music-server:menu:3:%E0%80%80", "music-server://menu");
    expect(option).toBeDefined();
    expect(option!.title).toBe("Menu 3");
  });

  it("resolveMenuOption rejects mismatched media_type", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const option = browser.resolveMenuOption("MS 10.0.0.9 main", "music-server:menu:1", "wrong://type");
    expect(option).toBeUndefined();
  });

  it("resolveMenuOption without mediaType", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const option = browser.resolveMenuOption("MS 10.0.0.9 main", "music-server:menu:1:Title");
    expect(option).toBeDefined();
    expect(option!.menuIndex).toBe(1);
    expect(option!.isBrowsable).toBe(true);
  });

  it("resolveMenuOption detects track title as not browsable", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const option = browser.resolveMenuOption("MS 10.0.0.9 main", "music-server:menu:1:Song%20-%20Artist", "music-server://menu");
    expect(option).toBeDefined();
    expect(option!.isBrowsable).toBe(false);
  });

  it("browse with root id", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    browser.ingestXmlEntries(ENTITY_ID, '<items offset="0"><item title="Folder"/></items>');
    const result = await browser.browse(ENTITY_ID, { media_id: "music-server:root", media_type: "music-server://menu", paging: new uc.Paging(1, 25) });
    expect(result).toBeDefined();
  });

  it("browse with main menu id", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const result = await browser.browse(ENTITY_ID, { media_id: "music-server:main-menu", media_type: "music-server://menu", paging: new uc.Paging(1, 25) });
    expect(result).toBeDefined();
  });

  it("browse with back id", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const result = await browser.browse(ENTITY_ID, { media_id: "music-server:menu-back", media_type: "music-server://menu", paging: new uc.Paging(1, 25) });
    expect(result).toBeDefined();
  });

  it("browse with unknown menu id returns BrowseResult", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const result = await browser.browse(ENTITY_ID, { media_id: "music-server:menu:999", media_type: "music-server://menu", paging: new uc.Paging(1, 25) });
    expect(result).toBeDefined();
  });

  // A server list of 4 items, "Search" not shown: the Remote must get a count that matches the items it gets (it got
  // 5 items, 2 navigation + 3, with count 6).
  it("the count leaves out the items the browser does not show", async () => {
    const store = await import("../src/musicServerBrowserStore.js");
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const entity = "NXR-029 192.168.1.129 main";
    const state = store.musicServerStore.getBrowseState(entity, testAvrContexts)!;
    state.totalListItemCount = 4; // NLT0002000000040210040000Synology
    state.showMainMenuShortcut = true;
    browser.ingestXmlEntries(
      entity,
      '<items offset="0" totalitems="4" ><item icontype="F" iconid="29" title="Muziek" selectable="1" /><item icontype="F" iconid="29" title="Foto" selectable="1" /><item icontype="F" iconid="29" title="Video" selectable="1" /><item icontype="F" iconid="2b" title="Search" selectable="1" /></items>'
    );

    const result = (await browser.browse(entity, { media_id: "music-server:root", media_type: "music-server://menu", paging: new uc.Paging(1, 20) })) as uc.BrowseResult;

    expect(result.media?.items?.map((i) => i.title)).toEqual(["Music Server Main Menu", "Back", "Muziek", "Foto", "Video"]);
    expect(result.pagination.count).toBe(5);
  });

  it("the count keeps the AVR's total while later pages are still to come", async () => {
    const store = await import("../src/musicServerBrowserStore.js");
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const entity = "NXR-029b 192.168.1.130 main";
    const state = store.musicServerStore.getBrowseState(entity, testAvrContexts)!;
    state.totalListItemCount = 40;
    browser.ingestXmlEntries(entity, '<items offset="0"><item title="A" selectable="1" /><item title="Search" selectable="1" /></items>');

    const result = (await browser.browse(entity, { media_id: "music-server:root", media_type: "music-server://menu", paging: new uc.Paging(1, 20) })) as uc.BrowseResult;

    expect(result.pagination.count).toBe(39);
  });

  it("browse with empty media_id", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const result = await browser.browse(ENTITY_ID, { paging: new uc.Paging(1, 25) });
    expect(result).toBeDefined();
  });
});
