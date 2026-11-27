import { testAvrContexts } from "./helpers/contexts.js";
import { describe, expect, it } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { TuneInMediaBrowser } from "../src/tuneInMediaBrowser.js";

const ENTITY = "Tune 10.0.0.1 main";

describe("TuneInMediaBrowser branch coverage", () => {
  it("ingests presets only in the My Presets context", () => {
    const browser = new TuneInMediaBrowser(testAvrContexts, { get: () => ({}) });
    expect(() => browser.ingestListEntry("bad", "U0-Station")).not.toThrow();
    browser.ingestListEntry(ENTITY, "bad");
    browser.ingestListEntry(ENTITY, "U0-Station | FM");
    expect(browser.getPresetCount(ENTITY)).toBe(0);
    browser.setBrowseContext(ENTITY, "My Presets");
    browser.ingestListEntry(ENTITY, "U0-Station | FM");
    browser.ingestListEntry(ENTITY, "U1-Directory");
    expect(browser.getPresetCount(ENTITY)).toBe(2);
    expect(browser.hasPresets(ENTITY)).toBe(true);
  });

  it("stops taking in presets when the AVR leaves My Presets (review item 28)", () => {
    const browser = new TuneInMediaBrowser(testAvrContexts, { get: () => ({}) });
    const entity = "Tune28 10.0.0.28 main";
    browser.setBrowseContext(entity, "My Presets");
    browser.ingestXmlEntries(
      entity,
      '<items offset="0"><item title="828 | 4EVER49 Radio (Adult Hits)" iconid="2d" selectable="1" /><item title="538 Dance Department (Dance &amp; Electronic)" iconid="2d" selectable="1" /></items>'
    );
    expect(browser.getPresetCount(entity)).toBe(2);

    // Session 3, 19:23: the full menu's location lists.
    for (const title of ["TuneIn Radio", "By Location", "Europe"]) browser.setBrowseContext(entity, title);
    browser.ingestListEntry(entity, "U0-Africa");
    browser.ingestListEntry(entity, "U1-Austria");
    browser.ingestXmlEntries(entity, '<items offset="0"><item title="Beat 102-103 102.0 (Top 40 &amp; Pop Music)" iconid="2d" selectable="1" /></items>');
    expect(browser.getPresetCount(entity)).toBe(2);
  });

  // Session-3 replay of B2 (legacy): Back after Today FM returns to Most Popular, then to Ireland, whose first row
  // ("All Stations") is not shown; it must still start a fresh list, or Most Popular's rows stay under Ireland's.
  it("an excluded first NLS row still starts a fresh list (legacy)", async () => {
    const { listTuneInMenuOptions } = await import("../src/tuneInMenuStore.js");
    const browser = new TuneInMediaBrowser(testAvrContexts, { get: () => ({}) });
    const entity = "TuneB2 10.0.0.52 main";
    const mostPopular = [
      "RTÉ Radio 1 87.8 (US News)",
      "Today FM 101 (Entertainment)",
      "Newstalk 106 (News)",
      "RTÉ 2FM 90.4 (Top 40 & Pop Music)",
      "Ireland's Classic Hits 94.9 (80's)",
      "Midwest Radio 96.1 (Irish Music)"
    ];
    mostPopular.forEach((title, i) => browser.ingestMenuListEntry(entity, `U${i}-${title}`));
    ["All Stations", "Most Popular", "By Genre", "Find by Name", "Dublin"].forEach((title, i) => browser.ingestMenuListEntry(entity, `U${i}-${title}`));

    expect(listTuneInMenuOptions(entity, testAvrContexts).map((o) => `${o.menuIndex}:${o.title}`)).toEqual(["2:Most Popular", "3:By Genre", "4:Find by Name", "5:Dublin"]);
  });

  it("handles menu entries, exclusions and XML items", async () => {
    const browser = new TuneInMediaBrowser(testAvrContexts, { get: () => ({}) });
    browser.ingestMenuListEntry(ENTITY, "bad");
    browser.ingestMenuListEntry(ENTITY, "U0-Search");
    browser.ingestMenuListEntry(ENTITY, "U1-Station | FM");
    browser.ingestMenuListEntry(ENTITY, "U2-Genres");
    browser.ingestMenuXmlEntries(ENTITY, "");
    browser.ingestMenuXmlEntries(ENTITY, '<items offset="0001"><item title="Login"/><item title="Station | FM"/><item title="Directory" iconid="folder"/></items>');
    browser.ingestXmlEntries(ENTITY, "");
    browser.ingestXmlEntries(ENTITY, '<items><item title="Station | FM"/><item title="Directory" iconid="folder"/></items>');

    expect(browser.resolvePreset()).toBeUndefined();
    expect(browser.resolvePreset("wrong")).toBeUndefined();
    expect(browser.resolvePreset("tunein:preset:0")).toBeUndefined();
    expect(browser.resolvePreset("tunein:preset:1", "wrong" as any)).toBeUndefined();
    expect(browser.resolvePreset("tunein:preset:1", uc.KnownMediaContentType.Radio)).toBeDefined();
    expect(browser.resolveMenuOption(ENTITY)).toBeUndefined();
    expect(browser.resolveMenuOption(ENTITY, "tunein:menu:1:Station", "wrong")).toBeUndefined();
    expect(browser.resolveMenuOption(ENTITY, "tunein:menu:0:Station", "tunein://menu")).toBeUndefined();
    expect(browser.resolveMenuOption(ENTITY, "tunein:menu:1:Station", "tunein://menu")).toBeDefined();
    await browser.browse(ENTITY, { media_id: "tunein:root", paging: new uc.Paging(1, 25) });
    await browser.browse(ENTITY, { media_id: "tunein:preset:1", media_type: uc.KnownMediaContentType.Radio, paging: new uc.Paging(1, 25) });
    expect(await browser.browse(ENTITY, { media_id: "unknown", paging: new uc.Paging(1, 25) })).toBe(uc.StatusCodes.NotFound);
    await browser.browseMenu(ENTITY, { paging: new uc.Paging(1, 25) });
    expect(browser.isMenuRootRequest("tunein:menu-root", "tunein://menu")).toBe(true);
    expect(browser.isBackRequest("tunein:menu-back", "tunein://menu")).toBe(true);
    expect(browser.isBackRequest("wrong")).toBe(false);
  });
});
