// Title-path media ids, the path tracked from the AVR's NLT headers, and their use in browsing.
import { testAvrContexts } from "./helpers/contexts.js";
import { describe, expect, it } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { buildPathMediaId, findBySegment, formatSegment, parsePathMediaId, pathMediaIdsOf, resolvePathMediaId, type PathSegment } from "../src/titlePathIds.js";
import { NetPathTracker } from "../src/netPathTracker.js";
import { MUSIC_SERVER_SERVICE_ID, TUNEIN_SERVICE_ID, browseServiceOfNetCode } from "../src/browseServiceContract.js";

const seg = (title: string, occurrence = 1): PathSegment => ({ title, occurrence });

// An NLT list header as the TX-RZ50 sends it: service, UI type 0 (list), cursor, count, layer, title.
const nlt = (service: string, layer: number, count: number, title: string) =>
  `${service}020000${count.toString(16).toUpperCase().padStart(4, "0")}${layer.toString(16).toUpperCase().padStart(2, "0")}10040000${title}`;

describe("title-path media ids", () => {
  it("round-trips titles, escaping only %, / and #", () => {
    const path = [seg("Synology"), seg("Muziek"), seg("Op artiest")];
    const id = buildPathMediaId("music-server", path, seg("01 - Waterloo/ABBA - 100% #1"))!;
    expect(id).toBe("music-server:path:Synology/Muziek/Op artiest/01 - Waterloo%2FABBA - 100%25 %231");
    expect(parsePathMediaId("music-server", id)).toEqual([...path, seg("01 - Waterloo/ABBA - 100% #1")]);
  });

  it("marks the n-th item with the same title as #n (a music server can list identical entries)", () => {
    expect(formatSegment(seg("18 - Can't Help Myself", 2))).toBe("18 - Can't Help Myself#2");
    expect(parsePathMediaId("music-server", "music-server:path:2 Brothers/18 - Can't Help Myself#2")).toEqual([seg("2 Brothers"), seg("18 - Can't Help Myself", 2)]);
    const items = [{ title: "A" }, { title: "B" }, { title: "A" }];
    expect(findBySegment(items, seg("A", 2))).toBe(items[2]);
    expect(findBySegment(items, seg("A", 3))).toBeUndefined();
  });

  it("matches a title cut at 64 characters by the AVR's display rows (legacy) with the whole title (modern)", () => {
    const whole = "18 - Can't Help Myself/2 Brothers On the 4th Floor - Gabber Top 100";
    const legacyRows = [{ title: "18 - Can't Help Myself/2 Brothers On the 4th Floor - Gabber Top" }, { title: "18 - Can't Help Myself/2 Brothers On the 4th Floor - Gabber Top" }];
    expect(findBySegment(legacyRows, seg(whole, 2))).toBe(legacyRows[1]);
    expect(findBySegment([{ title: whole }], seg(legacyRows[0].title))?.title).toBe(whole);
  });

  it("is not built over UC's 255 characters, and other ids are not path ids", () => {
    expect(buildPathMediaId("tidal", [seg("x".repeat(200))], seg("y".repeat(60)))).toBeUndefined();
    expect(parsePathMediaId("tidal", "tidal:menu:3:Party")).toBeUndefined();
    expect(parsePathMediaId("tidal", "deezer:path:Flow")).toBeUndefined();
    expect(parsePathMediaId("tidal", "tidal:path:")).toBeUndefined();
    expect(parsePathMediaId("tidal", "tidal:path:%E0%80")).toBeUndefined();
  });

  it("resolves the list shown, an item of it, or, without navigation, an item under another path by title", () => {
    const path = [seg("Playlists"), seg("Party")];
    const list = [{ title: "Rock Party Hits" }, { title: "Country Party Classics" }];
    expect(resolvePathMediaId("tidal", "tidal:path:Playlists/Party", path, list)).toEqual({ kind: "current", segment: seg("Party") });
    expect(resolvePathMediaId("tidal", "tidal:path:Playlists/Party/Country Party Classics", path, list)).toEqual({
      kind: "item",
      option: list[1],
      segment: seg("Country Party Classics"),
      mismatch: false
    });
    expect(resolvePathMediaId("tidal", "tidal:path:Elsewhere/Country Party Classics", path, list)?.kind).toBe("item");
    expect((resolvePathMediaId("tidal", "tidal:path:Elsewhere/Country Party Classics", path, list) as { mismatch: boolean }).mismatch).toBe(true);
    expect(resolvePathMediaId("tidal", "tidal:path:Playlists/Party/Gone", path, list)).toBeUndefined();
    expect(pathMediaIdsOf("tidal", undefined, list).size).toBe(0); // path not known yet: positional ids stay
    expect([...pathMediaIdsOf("tidal", path, list).values()]).toEqual(["tidal:path:Playlists/Party/Rock Party Hits", "tidal:path:Playlists/Party/Country Party Classics"]);
  });
});

describe("NetPathTracker", () => {
  it("takes the path from the NLT layers (Music Server, root = layer 01)", () => {
    const t = new NetPathTracker();
    expect(t.path(MUSIC_SERVER_SERVICE_ID)).toBeUndefined();
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 1, "Music Server");
    expect(t.path(MUSIC_SERVER_SERVICE_ID)).toEqual([]);
    for (const [layer, title] of [
      [2, "Synology"],
      [3, "Muziek"],
      [4, "Op artiest"],
      [5, "ABBA"]
    ] as const)
      t.onListHeader(MUSIC_SERVER_SERVICE_ID, layer, title);
    expect(t.path(MUSIC_SERVER_SERVICE_ID)).toEqual([seg("Synology"), seg("Muziek"), seg("Op artiest"), seg("ABBA")]);
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 4, "Op artiest"); // Back
    expect(t.path(MUSIC_SERVER_SERVICE_ID)).toEqual([seg("Synology"), seg("Muziek"), seg("Op artiest")]);
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 1, "Music Server"); // Main Menu
    expect(t.path(MUSIC_SERVER_SERVICE_ID)).toEqual([]);
    expect(t.path(TUNEIN_SERVICE_ID)).toBeUndefined();
  });

  it("uses the opened folder's segment (its #n), also after a return from the playback screen, and keeps it on Back", () => {
    const t = new NetPathTracker();
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 1, "Music Server");
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 2, "Synology");
    t.noteFolderOpened(MUSIC_SERVER_SERVICE_ID, seg("Album", 2));
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 2, "Synology"); // NTCRETURN from the playback screen first
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 3, "Album");
    expect(t.path(MUSIC_SERVER_SERVICE_ID)).toEqual([seg("Synology"), seg("Album", 2)]);
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 4, "Disc 1");
    t.onListHeader(MUSIC_SERVER_SERVICE_ID, 3, "Album"); // Back keeps #2
    expect(t.path(MUSIC_SERVER_SERVICE_ID)).toEqual([seg("Synology"), seg("Album", 2)]);
  });

  it("does not use a folder segment the AVR did not open (another title at that layer)", () => {
    const t = new NetPathTracker();
    t.onListHeader(TUNEIN_SERVICE_ID, 1, "TuneIn Radio");
    t.noteFolderOpened(TUNEIN_SERVICE_ID, seg("Music", 2));
    t.onListHeader(TUNEIN_SERVICE_ID, 2, "By Location");
    expect(t.path(TUNEIN_SERVICE_ID)).toEqual([seg("By Location")]);
  });

  // After a (re)connect the AVR may be deep in a menu: its NLT gives that list's title only, not its parents.
  // Taken as the whole path, TuneIn Dublin (layer 05) became the path "Dublin" instead of By Location/Europe/
  // Ireland/Dublin, and the ids built from it named a list that is not there.
  it("leaves the path unknown for a list whose parents it has not seen, until the AVR shows them", () => {
    const t = new NetPathTracker();
    t.onListHeader(TUNEIN_SERVICE_ID, 5, "Dublin");
    expect(t.path(TUNEIN_SERVICE_ID)).toBeUndefined();
    t.onListHeader(TUNEIN_SERVICE_ID, 6, "Spin 1038");
    expect(t.path(TUNEIN_SERVICE_ID)).toBeUndefined();
    // A first-level list names its own path; from there on the path is known again.
    t.onListHeader(TUNEIN_SERVICE_ID, 2, "By Location");
    t.onListHeader(TUNEIN_SERVICE_ID, 3, "Europe");
    expect(t.path(TUNEIN_SERVICE_ID)).toEqual([seg("By Location"), seg("Europe")]);
  });

  it("knows the services by their NET code", () => {
    expect(["00", "0E", "12", "1B", "F3"].map(browseServiceOfNetCode)).toEqual(["music-server", "tunein", "deezer", "tidal", undefined]);
  });
});

describe("title-path ids in browsing", () => {
  it("the parser feeds the path from list NLTs, not from the playback screen", async () => {
    const { IscpCommandParser } = (await import("../src/eiscp-command-parser.js")) as { IscpCommandParser: new (...deps: any) => any };
    const { createParserEffects } = await import("../src/parserEffects.js");
    const entityId = "TX-RZ50 10.0.0.71 main";
    const parser = new IscpCommandParser(() => entityId, { getSource: () => "net", getSubSource: () => "tunein" }, createParserEffects({}, testAvrContexts), testAvrContexts);
    for (const [layer, title] of [
      [1, "TuneIn Radio"],
      [2, "By Location"],
      [3, "Europe"],
      [4, "Ireland"]
    ] as const)
      parser.parse("NLT", nlt("0E", layer, 5, title));
    parser.parse("NLT", "0E22000000000001000E00"); // playback screen
    expect(testAvrContexts.forEntity(entityId)!.netPaths.path(TUNEIN_SERVICE_ID)).toEqual([seg("By Location"), seg("Europe"), seg("Ireland")]);
  });

  it("Music Server lists get path ids; a path id selects by title, the list's own id only renders", async () => {
    const { MusicServerMediaBrowser } = await import("../src/musicServerMediaBrowser.js");
    const entityId = "TX-RZ50 10.0.0.72 main";
    const browser = new MusicServerMediaBrowser(testAvrContexts);
    const paths = testAvrContexts.forEntity(entityId)!.netPaths;
    for (const [layer, title] of [
      [1, "Music Server"],
      [2, "Synology"],
      [3, "Muziek"],
      [4, "Op artiest"],
      [5, "2 Brothers On the 4th Floor"]
    ] as const)
      paths.onListHeader(MUSIC_SERVER_SERVICE_ID, layer, title);
    browser.ingestXmlEntries(
      entityId,
      '<items offset="0"><item title="18 - Can\'t Help Myself" iconid="M" selectable="1"/><item title="15 - Fairytales" iconid="M" selectable="1"/><item title="18 - Can\'t Help Myself" iconid="M" selectable="1"/></items>'
    );

    const result = (await browser.browse(entityId, { paging: new uc.Paging(1, 25) })) as uc.BrowseResult;
    const ids = (result.media?.items ?? []).map((item) => item.media_id);
    const base = "music-server:path:Synology/Muziek/Op artiest/2 Brothers On the 4th Floor";
    expect(ids).toEqual([`${base}/18 - Can't Help Myself`, `${base}/15 - Fairytales`, `${base}/18 - Can't Help Myself#2`]);

    // The duplicate resolves to its own position; the positional id stays the hand-over id.
    expect(browser.resolveMenuOption(entityId, `${base}/18 - Can't Help Myself#2`, "music-server://menu")).toMatchObject({
      menuIndex: 3,
      mediaId: "music-server:menu:3:18%20-%20Can't%20Help%20Myself"
    });
    expect(browser.resolveMenuOption(entityId, base, "music-server://menu")).toMatchObject({ isCurrentList: true });
    // Old positional ids keep working.
    expect(browser.resolveMenuOption(entityId, "music-server:menu:2:15%20-%20Fairytales", "music-server://menu")).toMatchObject({ menuIndex: 2, segment: seg("15 - Fairytales") });
  });
});
