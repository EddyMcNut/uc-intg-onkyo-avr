// Navigation by title for a title-path id the list shown cannot serve.
import { describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";

vi.mock("../src/loggers.js", () => ({ default: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }));
vi.mock("../src/utils.js", async (importOriginal) => ({ ...(await importOriginal<object>()), delay: () => Promise.resolve() }));

const { NetMenuControl } = await import("../src/netMenuControl.js");
const { navigateToPathParent, needsNavigation, pathTargetOf } = await import("../src/titlePathNavigator.js");
const { buildPathMediaId } = await import("../src/titlePathIds.js");

type Seg = { title: string; occurrence: number };
const seg = (title: string, occurrence = 1): Seg => ({ title, occurrence });

// A fake AVR + integration browse for Tidal (Playlists > Party lists, as the TX-RZ50 shows them): opening a folder or the Main Menu
// moves the tracked path; the first page of a list comes back short once, as while the integration still loads it.
function fakeTidal(active = true) {
  const tree: Record<string, string[]> = {
    "": ["New", "TIDAL Rising", "Playlists"],
    Playlists: ["Moods", "Party"],
    "Playlists/Party": Array.from({ length: 150 }, (_, i) => (i === 120 ? "Rock Party Hits" : i === 130 ? "Rock Party Hits" : `Mix ${i}`))
  };
  const state = { path: undefined as Seg[] | undefined, active, net: active, opened: [] as string[], loading: true };
  const key = (path: Seg[]) => path.map((s) => s.title).join("/");
  const render = (paging: uc.Paging) => {
    const titles = tree[key(state.path!)] ?? [];
    const seen = new Map<string, number>();
    const items = titles.map((title) => {
      const n = (seen.get(title) ?? 0) + 1;
      seen.set(title, n);
      return new uc.BrowseMediaItem(buildPathMediaId("tidal", state.path!, seg(title, n))!, title, { can_browse: !title.startsWith("Rock"), media_type: "tidal://menu" });
    });
    const all = [new uc.BrowseMediaItem("tidal:main-menu", "Main Menu"), new uc.BrowseMediaItem("tidal:menu-back", "Back"), ...items];
    const shown = state.loading ? all.slice(0, 22) : all;
    state.loading = false;
    return uc.BrowseResult.fromPaging(new uc.BrowseMediaItem("tidal:root", "TIDAL", { items: shown.slice(paging.offset, paging.offset + paging.limit) }), paging, all.length);
  };
  const browse = vi.fn(async (options: uc.BrowseOptions) => {
    const offset = options.paging.offset;
    if (options.media_id === "tidal:main-menu" && offset === 0) {
      state.path = [];
      state.active = true;
      state.loading = true;
      state.opened.push("(Main Menu)");
    } else if (offset === 0 && options.media_id?.startsWith("tidal:path:")) {
      const segments = pathTargetOf(options.media_id)!.segments;
      if (key(segments) === key(state.path!)) return render(options.paging); // the list shown itself: render only
      if (key(segments.slice(0, -1)) !== key(state.path!)) return uc.StatusCodes.NotFound;
      state.path = segments;
      state.loading = true;
      state.opened.push(segments[segments.length - 1].title);
    }
    return render(options.paging);
  });
  const ctx = {
    entityId: "TX-RZ50 10.0.0.81 main",
    browse,
    netMenu: new NetMenuControl(),
    trackedPath: () => state.path,
    isServiceActive: () => state.active,
    prepareService: vi.fn(),
    isNetInput: () => state.net,
    selectNetInput: vi.fn(async () => {
      state.net = true;
      state.opened.push("(NET input)");
    })
  };
  return { ctx, state, browse };
}

describe("titlePathNavigator", () => {
  it("recognises title-path ids of every browse service", () => {
    expect(pathTargetOf("tunein:path:By Location/Europe")?.service).toBe("tunein");
    expect(pathTargetOf("music-server:path:Synology")?.segments).toEqual([seg("Synology")]);
    expect(pathTargetOf("tidal:menu:3:Party")).toBeUndefined();
  });

  it("needs no navigation for the list shown or an item of it; does for another path, another service or no path", () => {
    const { ctx, state } = fakeTidal();
    state.path = [seg("Playlists")];
    expect(needsNavigation(ctx, pathTargetOf("tidal:path:Playlists")!)).toBe(false);
    expect(needsNavigation(ctx, pathTargetOf("tidal:path:Playlists/Party")!)).toBe(false);
    expect(needsNavigation(ctx, pathTargetOf("tidal:path:New/Something")!)).toBe(true);
    state.active = false;
    expect(needsNavigation(ctx, pathTargetOf("tidal:path:Playlists/Party")!)).toBe(true);
    state.active = true;
    state.path = undefined;
    expect(needsNavigation(ctx, pathTargetOf("tidal:path:Playlists/Party")!)).toBe(true);
  });

  it("selects NET, opens Main Menu, then each folder by title, and waits for a long list to load the item (the 2nd of two)", async () => {
    const { ctx, state } = fakeTidal(false);
    state.path = [seg("New")];
    expect(await navigateToPathParent(ctx, pathTargetOf("tidal:path:Playlists/Party/Rock Party Hits#2")!)).toBe(true);
    expect(ctx.prepareService).toHaveBeenCalledWith("tidal");
    expect(state.opened).toEqual(["(NET input)", "(Main Menu)", "Playlists", "Party"]);
    expect(state.path).toEqual([seg("Playlists"), seg("Party")]);
  });

  it("fails when a folder or the item is not there", async () => {
    const { ctx, state } = fakeTidal();
    expect(await navigateToPathParent(ctx, pathTargetOf("tidal:path:Playlists/Gone/Rock Party Hits")!)).toBe(false);
    expect(state.opened).toEqual(["(Main Menu)", "Playlists"]);
    expect(await navigateToPathParent(ctx, pathTargetOf("tidal:path:Playlists/Party/Gone")!)).toBe(false);
  });

  it("stops when the user chooses something else meanwhile", async () => {
    const { ctx, state } = fakeTidal();
    const opening = navigateToPathParent(ctx, pathTargetOf("tidal:path:Playlists/Party/Rock Party Hits")!);
    await ctx.netMenu.navigate("preset", async () => {});
    expect(await opening).toBe(false);
    expect(state.opened).not.toContain("Party");
  });
});
