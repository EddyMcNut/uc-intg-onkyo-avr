import type { MenuBrowseOption, MenuBrowseState } from "../src/menuBrowseState.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { createParserEffects } from "../src/parserEffects.js";
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const here = dirname(fileURLToPath(import.meta.url));
const realResponseXml = readFileSync(resolve(here, "fixtures/nri-response.xml"), "utf-8");

function toHex(text: string): string {
  return Buffer.from(text, "ascii").toString("hex");
}

// A partial browse state with only the fields under test, typed as a full one. Returns the same object, so tests
// observe the parser effects' mutations on it.
function fakeMenuState(fields: object | null): MenuBrowseState<MenuBrowseOption> {
  return fields as MenuBrowseState<MenuBrowseOption>;
}

function makeParserHarness(options?: { source?: string; subSource?: string; deezerState?: any; tidalState?: any; tuneInMenuState?: any }) {
  const source = options?.source ?? "net";
  const subSource = options?.subSource ?? "tidal";
  const deezerState = options?.deezerState ?? null;
  const tidalState = options?.tidalState ?? null;
  const tuneInMenuState = options?.tuneInMenuState ?? null;

  const stateReader = {
    getSource: () => source,
    getSubSource: () => subSource
  };
  const deezerStoreApi = { getBrowseState: () => fakeMenuState(deezerState) };
  const tidalStoreApi = { getBrowseState: () => fakeMenuState(tidalState) };
  const tuneInStoreApi = { getBrowseState: () => fakeMenuState(tuneInMenuState) };
  const getEntityId = () => "entity1";

  return { stateReader, deezerStoreApi, tidalStoreApi, tuneInStoreApi, getEntityId };
}

it("IscpCommandParser handles truncated and valid NLA frames", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness();
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const result1 = parser.parse("NLA", "X");
  expect(result1).toBe(null);

  const result2 = parser.parse("NLA", "X123");
  expect(result2).toBe(null);

  const result3 = parser.parse("NLA", "XYZAB");
  expect(result3).toBe(null);

  const validNla = 'X0001S<?xml version="1.0"?><response status="ok"><items offset="0000"><item title="Test" url="0"/></items></response>';
  const result4 = parser.parse("NLA", validNla);
  expect(result4?.command).toBe("NLA");
  expect((result4?.argument as string)?.includes("<response")).toBe(true);
});

it("IscpCommandParser parses malformed and valid NTM payloads", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ subSource: "spotify" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const result1 = parser.parse("NTM", "abc:def:ghi/xyz:pqr:stu");
  expect(result1?.command).toBe("NTM");
  const parts = (result1?.argument as string)?.split("/");
  expect(parts?.[0]).toBe("0");
  expect(parts?.[1]).toBe("0");

  const result2 = parser.parse("NTM", "10:abc:30/01:02:03");
  expect(result2?.command).toBe("NTM");
  const parts2 = (result2?.argument as string)?.split("/");
  expect(parts2?.[0]).toBe("0");
  expect(parts2?.[1]).toBe("3723");

  const result3 = parser.parse("NTM", "01:23:45/02:34:56");
  expect(result3?.argument as string).toBe("5025/9296");
});

it("IscpCommandParser metadata flows keep raw values and support patch/get", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness();
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const result1 = parser.parse("NTI", "4F6E6B796F");
  expect(result1).toBeTruthy();
  expect(result1?.command).toBe("metadata");
  const metadata = result1?.argument as any;
  expect(metadata).toBeTruthy();
  expect(metadata?.artist).toBe("4F6E6B796F");

  const result2 = parser.parse("NAT", "Test Title");
  expect(result2?.command).toBe("metadata");
  expect((result2?.argument as any)?.title).toBe("Test Title");

  const result3 = parser.parse("NTI", "Test Artist");
  expect(result3?.command).toBe("metadata");
  expect((result3?.argument as any)?.artist).toBe("Test Artist");

  parser.patchMetadata({ album: "Test Album" });
  expect(parser.getMetadata().album).toBe("Test Album");
});

it("IscpCommandParser maps unknown commands to null and zone commands correctly", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ subSource: "spotify" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  expect(parser.parse("ZZZ", "1234")).toBe(null);

  const result = parser.parse("ZVL", "2A");
  expect(result).toBeTruthy();
  expect(result?.zone).toBe("zone2");
  expect(result?.command).toBe("volume");
  expect(result?.argument).toBe(42);
});

it("IscpCommandParser handles NLS validation and NLA extraction", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness();
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  expect(parser.parse("NLS", "U0-Menu Item")?.command).toBe("NLS");
  expect(parser.parse("NLS", "X0-Menu Item")).toBe(null);

  const badNla = parser.parse("NLA", "A0001S<xml></xml>");
  expect(badNla).toBe(null);
  const goodNla = parser.parse("NLA", "X0001S<xml></xml>");
  expect(goodNla?.command).toBe("NLA");
  expect(goodNla?.argument).toBe("<xml></xml>");
});

it("IscpCommandParser emits NLT_CONTEXT for My Presets on NET source", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ source: "net", subSource: "tunein" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const result = parser.parse("NLT", "01010000000101my presets");
  expect(result?.command).toBe("NLT_CONTEXT");
  expect(result?.argument).toBe("My Presets");
});

// TuneIn list titles as the TX-RZ50 sends them (service 0E).
it("IscpCommandParser emits NLT_CONTEXT for every TuneIn list title, not for the playback screen or other services", async () => {
  const { IscpCommandParser } = (await import("../src/eiscp-command-parser.js")) as { IscpCommandParser: new (...deps: any) => any };
  const h = makeParserHarness({ source: "net", subSource: "tunein" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  for (const [nlt, title] of [
    ["0E02000000100210FF0E00My Presets", "My Presets"],
    ["0E02000000070210FF0E00By Location", "By Location"],
    ["0E02000000310310FF0E00Europe", "Europe"],
    ["0E020001009C0510FF0E00Dublin", "Dublin"],
    ["0E04000000060410FF0E00Ireland", "Ireland"]
  ]) {
    const result = parser.parse("NLT", nlt);
    expect(result?.command, nlt).toBe("NLT_CONTEXT");
    expect(result?.argument, nlt).toBe(title);
  }
  expect(parser.parse("NLT", "0E22000000000001000E00")?.command).not.toBe("NLT_CONTEXT"); // playback screen, no title
  expect(parser.parse("NLT", "0002000000040110040000Muziek")?.command).not.toBe("NLT_CONTEXT"); // Music Server
});

// Main Menu on Music Server: NSV000, the AVR shows the NET top list (12 services) for a moment, then Music Server's
// own list (1 item). The NET list's count was taken as Music Server's: the Remote got a count of 14 for 3 items.
it("IscpCommandParser does not take the NET top list's header as the current service's list", async () => {
  const { IscpCommandParser } = (await import("../src/eiscp-command-parser.js")) as { IscpCommandParser: new (...deps: any) => any };
  const h = makeParserHarness({ source: "net", subSource: "music-server" });
  const musicServerState = { harvestMode: false, browseListFrozen: false, totalListItemCount: 0, nlsCursorOffset: 0, nlsLayerNumber: 0 };
  const parser = new IscpCommandParser(h.getEntityId, h.stateReader, createParserEffects({ musicServer: { getBrowseState: () => fakeMenuState(musicServerState) } }, testAvrContexts), testAvrContexts);

  parser.parse("NLT", "F3000003000C0000FFFF00NET");
  expect(musicServerState).toMatchObject({ totalListItemCount: 0, nlsCursorOffset: 0, nlsLayerNumber: 0 });
  parser.parse("NLT", "0001000000010100040000Music Server");
  expect(musicServerState).toMatchObject({ totalListItemCount: 1, nlsLayerNumber: 1 });
});

// The UI type in the NLT header (char 3) tells the playback screen (2) from a list (0), as the TX-RZ50 sends it.
it("IscpCommandParser records whether the AVR shows the playback screen or a list", async () => {
  const { IscpCommandParser } = (await import("../src/eiscp-command-parser.js")) as { IscpCommandParser: new (...deps: any) => any };
  const h = makeParserHarness({ source: "net", subSource: "tunein" });
  const entityId = () => "TX-RZ50 192.168.2.103 main";
  const parser = new IscpCommandParser(
    entityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  const context = testAvrContexts.forEntity(entityId())!;

  parser.parse("NLT", "0E22000000000001000E00");
  expect(context.netScreen).toBe("playback");
  parser.parse("NLT", "0E020000001A0500FF0E00Most Popular");
  expect(context.netScreen).toBe("list");
  parser.parse("NLT", "F3000003000C0000FFFF00NET");
  expect(context.netScreen).toBe("list");
});

// NTCTOP, NTCSELECT and NLSI on a TX-RZ50: the NET top list, TuneIn's top list, My Presets.
it("IscpCommandParser records the service and layer of the list each NLT header opens", async () => {
  const { IscpCommandParser } = (await import("../src/eiscp-command-parser.js")) as { IscpCommandParser: new (...deps: any) => any };
  const h = makeParserHarness({ source: "net", subSource: "tunein" });
  const entityId = () => "TX-RZ50 192.168.2.103 main";
  const parser = new IscpCommandParser(
    entityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  const context = testAvrContexts.forEntity(entityId())!;

  parser.parse("NLT", "F3000003000C0000FFFF00NET");
  expect(context.netList).toEqual({ service: "F3", layer: 0 });
  parser.parse("NLT", "0E01000000090100FF0E00TuneIn Radio");
  expect(context.netList).toEqual({ service: "0E", layer: 1 });
  parser.parse("NLT", "0E02000000100210FF0E00My Presets");
  expect(context.netList).toEqual({ service: "0E", layer: 2 });
  parser.parse("NLT", "0E22000000000001000E00");
  expect(context.netList).toBeUndefined();
  expect(context.netService).toBe("0E");
  // Spotify after NSV0A0: its playback screen, no list, but its service.
  parser.parse("NLT", "0a22000000000001000A00");
  expect(context.netList).toBeUndefined();
  expect(context.netService).toBe("0A");
});

it("IscpCommandParser updates browse state from NLT headers per active subsource", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const deezerState = { harvestMode: false, nlsCursorOffset: 0, totalListItemCount: 0, nlsLayerNumber: 0 };
  const h1 = makeParserHarness({ subSource: "deezer", deezerState });
  const parser1 = new IscpCommandParser(
    h1.getEntityId,
    h1.stateReader,
    createParserEffects({ deezer: h1.deezerStoreApi, tidal: h1.tidalStoreApi, tuneInMenu: h1.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  parser1.parse("NLT", "0101000A001402browse");
  expect(deezerState.nlsCursorOffset).toBe(10);
  expect(deezerState.totalListItemCount).toBe(20);
  expect(deezerState.nlsLayerNumber).toBe(2);

  const tidalState = { harvestMode: true, nlsCursorOffset: 9, totalListItemCount: 0, nlsLayerNumber: 0 };
  const h2 = makeParserHarness({ subSource: "tidal", tidalState });
  const parser2 = new IscpCommandParser(
    h2.getEntityId,
    h2.stateReader,
    createParserEffects({ deezer: h2.deezerStoreApi, tidal: h2.tidalStoreApi, tuneInMenu: h2.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  parser2.parse("NLT", "0101000A001403browse");
  expect(tidalState.nlsCursorOffset).toBe(9);
  expect(tidalState.totalListItemCount).toBe(20);
  expect(tidalState.nlsLayerNumber).toBe(3);

  const tuneInMenuState = { harvestMode: false, nlsCursorOffset: 0, totalListItemCount: 0, nlsLayerNumber: 0 };
  const h3 = makeParserHarness({ subSource: "tunein", tuneInMenuState });
  const parser3 = new IscpCommandParser(
    h3.getEntityId,
    h3.stateReader,
    createParserEffects({ deezer: h3.deezerStoreApi, tidal: h3.tidalStoreApi, tuneInMenu: h3.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  parser3.parse("NLT", "0101000A001404browse");
  expect(tuneInMenuState.nlsCursorOffset).toBe(10);
  expect(tuneInMenuState.totalListItemCount).toBe(20);
  expect(tuneInMenuState.nlsLayerNumber).toBe(4);
});

it("IscpCommandParser FLD routing suppresses NET scrolling and handles FM/default", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const netDifferent = makeParserHarness({ source: "net", subSource: "tidal" });
  const parserNetDifferent = new IscpCommandParser(
    netDifferent.getEntityId,
    netDifferent.stateReader,
    createParserEffects({ deezer: netDifferent.deezerStoreApi, tidal: netDifferent.tidalStoreApi, tuneInMenu: netDifferent.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  const detected = parserNetDifferent.parse("FLD", toHex("Spotify / Track"));
  expect(detected?.command).toBe("FLD");
  expect(detected?.argument).toBe("Spotify");

  const netSame = makeParserHarness({ source: "net", subSource: "spotify" });
  const parserNetSame = new IscpCommandParser(
    netSame.getEntityId,
    netSame.stateReader,
    createParserEffects({ deezer: netSame.deezerStoreApi, tidal: netSame.tidalStoreApi, tuneInMenu: netSame.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  expect(parserNetSame.parse("FLD", toHex("Spotify / Track"))).toBe(null);
  expect(parserNetSame.parse("FLD", toHex("Random Scrolling Text"))).toBe(null);

  const fm = makeParserHarness({ source: "fm", subSource: "fm" });
  const parserFm = new IscpCommandParser(
    fm.getEntityId,
    fm.stateReader,
    createParserEffects({ deezer: fm.deezerStoreApi, tidal: fm.tidalStoreApi, tuneInMenu: fm.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  const fmResult = parserFm.parse("FLD", toHex("StationAB"));
  expect(fmResult?.command).toBe("FLD");
  expect(fmResult?.argument).toBe("Station");

  const other = makeParserHarness({ source: "cd", subSource: "cd" });
  const parserOther = new IscpCommandParser(
    other.getEntityId,
    other.stateReader,
    createParserEffects({ deezer: other.deezerStoreApi, tidal: other.tidalStoreApi, tuneInMenu: other.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  const otherResult = parserOther.parse("FLD", toHex("Display1234"));
  expect(otherResult?.command).toBe("FLD");
  expect(otherResult?.argument).toBe("Display");
});

it("IscpCommandParser maps TuneIn NAT title to canonical service name", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ subSource: "tunein" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const result = parser.parse("NAT", "ignored-title");
  expect(result?.command).toBe("metadata");
  expect((result?.argument as any)?.title).toBe("TuneIn");
});

it("IscpCommandParser parses IFA payload into normalized audio fields", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ source: "net", subSource: "spotify" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const result = parser.parse("IFA", " HDMI1 ,PCM,48kHz,2ch,AllCh Stereo,5.1.4ch");
  expect(result?.command).toBe("IFA");
  const audio = result?.argument as Record<string, string>;
  expect(audio.inputSource).toBe("HDMI1");
  expect(audio.inputFormat).toBe("PCM");
  expect(audio.listeningMode).toBe("AllCh Stereo");
  expect(audio.audioInputValue).toBe("PCM | 48kHz 2ch");
  expect(audio.audioOutputValue).toBe("AllCh Stereo | 5.1.4ch");

  const noFormat = parser.parse("IFA", "NET,,, ,AllCh Stereo,2ch");
  const noFormatAudio = noFormat?.argument as Record<string, string>;
  expect(noFormatAudio.audioInputValue).toBe("NET");
});

it("IscpCommandParser parses IFV payload and handles unknown resolution display", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ source: "net", subSource: "spotify" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const unknownRes = parser.parse("IFV", "IN,Unknown,YCbCr,10bit,TV,Unknown,RGB,8bit,,HDR10");
  expect(unknownRes?.command).toBe("IFV");
  const unknownVideo = unknownRes?.argument as Record<string, string>;
  expect(unknownVideo.videoInputValue).toBe("---");
  expect(unknownVideo.videoOutputValue).toBe("---");

  const knownRes = parser.parse("IFV", "IN,1080p,YCbCr,10bit,TV,2160p,RGB,8bit,,HDR10");
  const knownVideo = knownRes?.argument as Record<string, string>;
  expect(knownVideo.videoInputValue).toBe("1080p | YCbCr 10bit | HDR10");
  expect(knownVideo.videoOutputValue).toBe("2160p | RGB 8bit | HDR10");
});

it("IscpCommandParser merges multi-frame metadata payloads", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ source: "net", subSource: "spotify" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const value = "Track TitleISCP!1NTIArtist NameISCP!1NALAlbum Name";
  const result = parser.parse("NAT", value);
  expect(result?.command).toBe("metadata");
  const md = result?.argument as Record<string, string>;
  expect(md.title).toBe("Track Title");
  expect(md.artist).toBe("Artist Name");
  expect(md.album).toBe("Album Name");
});

it("IscpCommandParser emits NLT when service text indicates subsource switch", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ source: "net", subSource: "tidal" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const result = parser.parse("NLT", "01010000000101Spotify / Track");
  expect(result?.command).toBe("NLT");
  expect(result?.argument).toBe("Spotify");
});

it("IscpCommandParser decodes generic hex payloads for mapped commands without int range", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness({ source: "net", subSource: "spotify" });
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const single = parser.parse("SLI", "414243");
  expect(single?.command).toBe("input-selector");
  expect(single?.argument).toBe("ABC");

  const multi = parser.parse("SLI", "4142,4344");
  expect(multi?.command).toBe("input-selector");
  expect(multi?.argument).toEqual(["AB", "CD"]);
});

it("IscpCommandParser FLD sanitizes characters and skips service text outside NET", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const fm = makeParserHarness({ source: "fm", subSource: "fm" });
  const parserFm = new IscpCommandParser(
    fm.getEntityId,
    fm.stateReader,
    createParserEffects({ deezer: fm.deezerStoreApi, tidal: fm.tidalStoreApi, tuneInMenu: fm.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  const fmResult = parserFm.parse("FLD", toHex("Sta*tion[]AB"));
  expect(fmResult?.command).toBe("FLD");
  expect(fmResult?.argument).toBe("Station");

  const other = makeParserHarness({ source: "cd", subSource: "cd" });
  const parserOther = new IscpCommandParser(
    other.getEntityId,
    other.stateReader,
    createParserEffects({ deezer: other.deezerStoreApi, tidal: other.tidalStoreApi, tuneInMenu: other.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );
  expect(parserOther.parse("FLD", toHex("Spotify"))).toBe(null);
});

it("IscpCommandParser decodes VOC responses as numeric vocal levels", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness();
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const level2 = parser.parse("VOC", "02");
  expect(level2?.command).toBe("vocal");
  expect(level2?.argument).toBe(2);

  const level0 = parser.parse("VOC", "00");
  expect(level0?.command).toBe("vocal");
  expect(level0?.argument).toBe(0);
});

it("IscpCommandParser maps DSS query responses (100/200/300/400) to dirac slot keys", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness();
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const off = parser.parse("DSS", "100");
  expect(off?.command).toBe("dirac");
  expect(off?.argument).toBe("off");

  const slot1 = parser.parse("DSS", "200");
  expect(slot1?.argument).toBe("slot1");

  const slot2 = parser.parse("DSS", "300");
  expect(slot2?.argument).toBe("slot2");

  const slot3 = parser.parse("DSS", "400");
  expect(slot3?.argument).toBe("slot3");

  const query = parser.parse("DSS", "QSTN");
  expect(query?.argument).toBe("query");
});

it("IscpCommandParser decodes TFR tone-front responses into bass and treble", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness();
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const flat = parser.parse("TFR", "B00T00");
  expect(flat?.command).toBe("tone-front");
  expect(flat?.argument).toEqual({ bass: "0", treble: "0" });

  const bassUp = parser.parse("TFR", "B+AT-4");
  expect(bassUp?.argument).toEqual({ bass: "10", treble: "-4" });

  const bassDown = parser.parse("TFR", "B-6T+2");
  expect(bassDown?.argument).toEqual({ bass: "-6", treble: "2" });

  const malformed = parser.parse("TFR", "BUP");
  expect(malformed).toBe(null);
});

it("IscpCommandParser decodes CTL center-temporary-level responses in 0.5 dB steps", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness();
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const plus14 = parser.parse("CTL", "+0E");
  expect(plus14?.command).toBe("center-temporary-level");
  expect(plus14?.argument).toBe(7);

  const minus = parser.parse("CTL", "-0C");
  expect(minus?.command).toBe("center-temporary-level");
  expect(minus?.argument).toBe(-6);

  const half = parser.parse("CTL", "-01");
  expect(half?.command).toBe("center-temporary-level");
  expect(half?.argument).toBe(-0.5);

  const zero = parser.parse("CTL", "00");
  expect(zero?.command).toBe("center-temporary-level");
  expect(zero?.argument).toBe(0);
});

it("IscpCommandParser decodes SWL subwoofer-temporary-level responses in 0.5 dB steps", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  const h = makeParserHarness();
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
    testAvrContexts
  );

  const minusHalf = parser.parse("SWL", "-01");
  expect(minusHalf?.command).toBe("subwoofer-temporary-level");
  expect(minusHalf?.argument).toBe(-0.5);

  const plus = parser.parse("SWL", "+0C");
  expect(plus?.command).toBe("subwoofer-temporary-level");
  expect(plus?.argument).toBe(6);

  const minusF = parser.parse("SWL", "-0F");
  expect(minusF?.argument).toBe(-7.5);

  const zero = parser.parse("SWL", "00");
  expect(zero?.argument).toBe(0);
});

describe("IscpCommandParser NJA handling", () => {
  async function makeParser() {
    const parserModule = await import("../src/eiscp-command-parser.js");
    const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };
    const h = makeParserHarness();
    return new IscpCommandParser(
      h.getEntityId,
      h.stateReader,
      createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
      testAvrContexts
    );
  }

  it("drops jacket art pushes in both documented forms instead of reporting them as unknown", async () => {
    const parser = await makeParser();

    // The URL form, as pushed by a TX-RZ50 while playing.
    expect(parser.parse("NJA", "2-http://fe80::209:b0ff:fe60:5e06/album_art.cgi")).toBe(null);
    // The inline forms: image type 0 = BMP, 1 = JPEG, followed by a packet flag.
    expect(parser.parse("NJA", "00ffd8ffe000104a464946")).toBe(null);
    expect(parser.parse("NJA", "11ffd8ffe000104a464946")).toBe(null);
    // "No Image" form.
    expect(parser.parse("NJA", "n-")).toBe(null);
  });

  it("logs the pushed jacket art URL at debug level only", async () => {
    const loggers = await import("../src/loggers.js");
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const parser = await makeParser();
      for (const level of ["warn", "info", "error"] as const) {
        loggers.setLogLevel(level);
        spy.mockClear();
        parser.parse("NJA", "2-http://192.168.2.103/album_art.cgi");
        expect(
          spy.mock.calls.some((call) => String(call[1]).includes("jacket art")),
          `no jacket art log expected at ${level}`
        ).toBe(false);
      }

      loggers.setLogLevel("debug");
      spy.mockClear();
      parser.parse("NJA", "2-http://192.168.2.103/album_art.cgi");
      const logged = spy.mock.calls.find((call) => String(call[1]).includes("jacket art by URL"));
      expect(String(logged?.[1])).toContain("http://192.168.2.103/album_art.cgi");
    } finally {
      loggers.setLogLevel("warn");
      spy.mockRestore();
    }
  });
});

describe("IscpCommandParser NRI handling", () => {
  const entityId = "TX-RZ50 1.2.3.4 main";

  async function makeNriParser() {
    const parserModule = await import("../src/eiscp-command-parser.js");
    const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };
    const store = { ...(await import("../src/avrInfoStore.js")), ...(await import("./helpers/avrInfo.js")) };
    const h = makeParserHarness();
    h.getEntityId = () => entityId;
    const parser = new IscpCommandParser(
      h.getEntityId,
      h.stateReader,
      createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi }, testAvrContexts),
      testAvrContexts
    );
    return { parser, store };
  }

  it("stores the preset list from an NRI reply and reports it as handled", async () => {
    const { parser, store } = await makeNriParser();
    store.resetAvrInfo(entityId);

    const result = parser.parse("NRI", realResponseXml);

    // The command name must be used, not the raw NRI opcode: the command receiver dispatches on
    // the name, and logging the opcode made every reply show up as an unknown command type.
    expect(result?.command).toBe("avr-info");
    expect(result?.argument).toBe("40");

    const dabPresets = store.listDabPresets(entityId);
    expect(dabPresets).toHaveLength(25);
    expect(dabPresets[0]).toMatchObject({ slot: 1, name: "R10 80s" });

    store.resetAvrInfo(entityId);
  });

  it("dumps the full NRI payload only at debug log level", async () => {
    const loggers = await import("../src/loggers.js");
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const level of ["warn", "info", "error"] as const) {
        loggers.setLogLevel(level);
        spy.mockClear();
        const { parser, store } = await makeNriParser();
        store.resetAvrInfo(entityId);
        parser.parse("NRI", realResponseXml);
        const dumped = spy.mock.calls.some((call) => String(call[1]).includes("Complete NRI payload"));
        expect(dumped, `payload should not be dumped at log level ${level}`).toBe(false);
      }

      loggers.setLogLevel("debug");
      spy.mockClear();
      const { parser, store } = await makeNriParser();
      store.resetAvrInfo(entityId);
      parser.parse("NRI", realResponseXml);
      const dumped = spy.mock.calls.some((call) => String(call[1]).includes("Complete NRI payload"));
      expect(dumped, "payload should be dumped at log level debug").toBe(true);

      // The dump must be the whole document, formatted but otherwise lossless. util.format has
      // already collapsed the arguments into a single string by the time console.log is called.
      const dumpedLine = String(spy.mock.calls.find((call) => String(call[1]).includes("Complete NRI payload"))?.[1]);
      const dumpedXml = dumpedLine.split("chars):\n")[1];
      expect(dumpedXml.replace(/\n/g, "")).toBe(realResponseXml.replace(/\x1a+$/, ""));

      store.resetAvrInfo(entityId);
    } finally {
      loggers.setLogLevel("warn");
      spy.mockRestore();
    }
  });

  it("dumps a repeated NRI payload only once, and again when it changes", async () => {
    const loggers = await import("../src/loggers.js");
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const dumps = () => spy.mock.calls.filter((call) => String(call[1]).includes("Complete NRI payload")).length;
    try {
      loggers.setLogLevel("debug");
      const { parser, store } = await makeNriParser();
      store.resetAvrInfo(entityId);

      parser.parse("NRI", realResponseXml);
      parser.parse("NRI", realResponseXml);
      parser.parse("NRI", realResponseXml);
      expect(dumps()).toBe(1);
      expect(spy.mock.calls.filter((call) => String(call[1]).includes("NRI payload unchanged"))).toHaveLength(2);

      parser.parse("NRI", realResponseXml.replace(/name="R10 80s\s*"/, 'name="Other   "'));
      expect(dumps()).toBe(2);

      store.resetAvrInfo(entityId);
    } finally {
      loggers.setLogLevel("warn");
      spy.mockRestore();
    }
  });

  it("ignores NRI replies that carry no XML", async () => {
    const { parser, store } = await makeNriParser();
    store.resetAvrInfo(entityId);

    expect(parser.parse("NRI", "")).toBe(null);
    expect(parser.parse("NRI", "X----")).toBe(null);
    expect(store.getAvrInfo(entityId)).toBeNull();
  });

  it("does not overwrite a good snapshot with an unparsable payload", async () => {
    const { parser, store } = await makeNriParser();
    store.resetAvrInfo(entityId);

    parser.parse("NRI", realResponseXml);
    const before = store.getAvrInfo(entityId);

    expect(parser.parse("NRI", '<?xml version="1.0"?><response status="ok"><popup/></response>')).toBe(null);
    expect(store.getAvrInfo(entityId)).toBe(before);

    store.resetAvrInfo(entityId);
  });
});

it("IscpCommandParser reports the input name the AVR gave for an input it collected", async () => {
  const parserModule = await import("../src/eiscp-command-parser.js");
  const { IscpCommandParser } = parserModule as { IscpCommandParser: new (...deps: any) => any };

  // The store is keyed by physical AVR id, so it is looked up via the zone entity id.
  testAvrContexts.get("TX-RZ50 1.2.3.4").inputs.set([
    { id: "33", name: "DAB" },
    { id: "10", name: "BD/DVD" }
  ]);

  const parser = new IscpCommandParser(
    () => "TX-RZ50 1.2.3.4 main",
    makeParserHarness().stateReader,
    createParserEffects({ deezer: null, tidal: null, tuneInMenu: null }, testAvrContexts),
    testAvrContexts
  );

  // SLI33 is "dab" in the hardcoded table, but the AVR calls it "DAB".
  expect(parser.parse("SLI", "33").argument).toBe("DAB");
  // An input that is not in the collected list falls back to the command table.
  expect(parser.parse("SLI", "12").argument).toBe("tv");
  expect(parser.parse("SLI", "01").argument).toEqual(["video2", "cbl", "sat"]);

  testAvrContexts.clear();
});

it("IscpCommandParser covers status, level, navigation and source fallbacks", async () => {
  const { IscpCommandParser } = (await import("../src/eiscp-command-parser.js")) as { IscpCommandParser: new (...deps: any) => any };
  const musicState = { harvestMode: false, nlsCursorOffset: 0, totalListItemCount: 0, nlsLayerNumber: 0 };
  const h = makeParserHarness({ source: "net", subSource: "spotify" });
  const musicServerStore = { getBrowseState: () => fakeMenuState(musicState) };
  const parser = new IscpCommandParser(
    h.getEntityId,
    h.stateReader,
    createParserEffects({ deezer: h.deezerStoreApi, tidal: h.tidalStoreApi, tuneInMenu: h.tuneInStoreApi, musicServer: musicServerStore }, testAvrContexts),
    testAvrContexts
  );

  expect(parser.parse("DSN", "source")?.argument).toBe("source");
  expect(parser.parse("ABZ", "x")).toBeNull();
  expect(parser.parse("AB3", "x")).toBeNull();
  expect(parser.parse("AB4", "x")).toBeNull();
  expect(parser.parse("ZXX", "x")).toBeNull();
  for (const [value, expected] of [
    ["P", "playing"],
    ["p", "paused"],
    ["S", "stopped"],
    ["F", "ff"],
    ["R", "fr"]
  ]) {
    expect(parser.parse("NST", value)?.argument).toBe(expected);
  }
  expect(parser.parse("NST", "?")).toBeNull();
  expect(parser.parse("NTM", "").argument).toBe("0/0");
  expect(parser.parse("NTM", "1").argument).toBe("1/0");
  expect(parser.parse("NTM", "1:02").argument).toBe("62/0");
  expect(parser.parse("NTM", "1:2:3:4").argument).toBe("0/0");
  expect(parser.parse("NLS", "bad")).toBeNull();
  expect(parser.parse("NLS", "U1-Menu")?.argument).toBe("U1-Menu");
  expect(parser.parse("SLI", "ZZ")).toBeTruthy();

  expect(parser.parse("NLA", "short")).toBeNull();
  expect(parser.parse("NLA", "A0001S<xml/>")).toBeNull();
  expect(parser.parse("NLA", "X0001S<xml/>")?.argument).toBe("<xml/>");
  expect(parser.parse("VOC", "bad")?.argument).toBe(0xbad);
  expect(parser.parse("VOC", "ZZZZ")?.argument).toBe("ZZZZ");
  expect(parser.parse("TFR", "B?0T00")).toBeNull();
  expect(parser.parse("CTL", "bad")).toBeNull();
  expect(parser.parse("SWL", "bad")).toBeNull();
  expect(parser.parse("CTL", "")).toBeNull();
  expect(parser.parse("CTL", "?0")).toBeNull();

  expect(parser.parse("NLT", "short")).toBeNull();
  expect(parser.parse("NLT", "0101ZZZZ000100")).toBeNull();
  expect(parser.parse("NLT", "0101000A0014Title")).toBeNull();
  expect(parser.parse("NLT", "0101000A0014     ")).toBeNull();
  expect(parser.parse("NLT", "0101000A0014")).toBeNull();
  const musicHarness = makeParserHarness({ source: "net", subSource: "music-server" });
  const musicParser = new IscpCommandParser(
    musicHarness.getEntityId,
    musicHarness.stateReader,
    createParserEffects({ deezer: musicHarness.deezerStoreApi, tidal: musicHarness.tidalStoreApi, tuneInMenu: musicHarness.tuneInStoreApi, musicServer: musicServerStore }, testAvrContexts),
    testAvrContexts
  );
  const musicResult = musicParser.parse("NLT", "0101000A001404Music Server");
  // Already on Music Server: list metadata is stored, but no service-change event is emitted.
  expect(musicResult?.argument).toBeUndefined();
  expect(musicState.totalListItemCount).toBe(20);
  expect(musicState.nlsLayerNumber).toBe(4);

  const noStateHarness = makeParserHarness({ source: "net", subSource: "deezer" });
  const noStateParser = new IscpCommandParser(
    noStateHarness.getEntityId,
    noStateHarness.stateReader,
    createParserEffects(
      { deezer: { getBrowseState: () => fakeMenuState(null) }, tidal: noStateHarness.tidalStoreApi, tuneInMenu: noStateHarness.tuneInStoreApi, musicServer: musicServerStore },
      testAvrContexts
    ),
    testAvrContexts
  );
  expect(noStateParser.parse("NLT", "0101000A001400Title")).toBeNull();
  const deezerHarvest = { harvestMode: true, nlsCursorOffset: 7, totalListItemCount: 0, nlsLayerNumber: 0 };
  const deezerHarness = makeParserHarness({ source: "net", subSource: "deezer", deezerState: deezerHarvest });
  const deezerParser = new IscpCommandParser(
    deezerHarness.getEntityId,
    deezerHarness.stateReader,
    createParserEffects({ deezer: deezerHarness.deezerStoreApi, tidal: deezerHarness.tidalStoreApi, tuneInMenu: deezerHarness.tuneInStoreApi, musicServer: musicServerStore }, testAvrContexts),
    testAvrContexts
  );
  expect(deezerParser.parse("NLT", "0101000A0014Title")).toBeNull();
  const noLayer = { harvestMode: true, nlsCursorOffset: 0, totalListItemCount: 0, nlsLayerNumber: 0 };
  const harvestHarness = makeParserHarness({ source: "net", subSource: "tidal", tidalState: noLayer });
  const harvestParser = new IscpCommandParser(
    harvestHarness.getEntityId,
    harvestHarness.stateReader,
    createParserEffects({ deezer: harvestHarness.deezerStoreApi, tidal: harvestHarness.tidalStoreApi, tuneInMenu: harvestHarness.tuneInStoreApi, musicServer: musicServerStore }, testAvrContexts),
    testAvrContexts
  );
  expect(harvestParser.parse("NLT", "0101000A001400Title")).toBeNull();
  const tidalLive = { harvestMode: false, nlsCursorOffset: 0, totalListItemCount: 0, nlsLayerNumber: 0 };
  const tidalLiveHarness = makeParserHarness({ source: "net", subSource: "tidal", tidalState: tidalLive });
  const tidalLiveParser = new IscpCommandParser(
    tidalLiveHarness.getEntityId,
    tidalLiveHarness.stateReader,
    createParserEffects(
      { deezer: tidalLiveHarness.deezerStoreApi, tidal: tidalLiveHarness.tidalStoreApi, tuneInMenu: tidalLiveHarness.tuneInStoreApi, musicServer: musicServerStore },
      testAvrContexts
    ),
    testAvrContexts
  );
  expect(tidalLiveParser.parse("NLT", "0101000A0014Title")).toBeNull();
  const tuneState = { harvestMode: true, nlsCursorOffset: 0, totalListItemCount: 0, nlsLayerNumber: 0 };
  const tuneHarness = makeParserHarness({ source: "net", subSource: "tunein", tuneInMenuState: tuneState });
  const tuneParser = new IscpCommandParser(
    tuneHarness.getEntityId,
    tuneHarness.stateReader,
    createParserEffects({ deezer: tuneHarness.deezerStoreApi, tidal: tuneHarness.tidalStoreApi, tuneInMenu: tuneHarness.tuneInStoreApi, musicServer: musicServerStore }, testAvrContexts),
    testAvrContexts
  );
  expect(tuneParser.parse("NLT", "0101000A001400Title")).toBeNull();
  const musicHarvest = { harvestMode: true, nlsCursorOffset: 0, totalListItemCount: 0, nlsLayerNumber: 0 };
  const musicHarvestHarness = makeParserHarness({ source: "net", subSource: "music-server", tuneInMenuState: null });
  const musicHarvestParser = new IscpCommandParser(
    musicHarvestHarness.getEntityId,
    musicHarvestHarness.stateReader,
    createParserEffects(
      {
        deezer: musicHarvestHarness.deezerStoreApi,
        tidal: musicHarvestHarness.tidalStoreApi,
        tuneInMenu: musicHarvestHarness.tuneInStoreApi,
        musicServer: { getBrowseState: () => fakeMenuState(musicHarvest) }
      },
      testAvrContexts
    ),
    testAvrContexts
  );
  expect(musicHarvestParser.parse("NLT", "0101000A0014Title")).toBeNull();

  expect(parser.parse("PWR", "N/A")?.argument).toBe("undefined");
  expect(parser.parse("SLI", "4142")?.argument).toBe("AB");
  expect(parser.parse("nat", "fallback")?.argument).toEqual({});
  expect(parser.parse("NJA", "")).toBeNull();

  expect(parser.parse("FLD", Buffer.from("Spotify / song", "utf8").toString("hex"))).toBeNull();
  expect(parser.parse("FLD", Buffer.from("Random text", "utf8").toString("hex"))).toBeNull();
  const fm = makeParserHarness({ source: "fm", subSource: "fm" });
  const fmParser = new IscpCommandParser(
    fm.getEntityId,
    fm.stateReader,
    createParserEffects({ deezer: fm.deezerStoreApi, tidal: fm.tidalStoreApi, tuneInMenu: fm.tuneInStoreApi, musicServer: musicServerStore }, testAvrContexts),
    testAvrContexts
  );
  expect(fmParser.parse("FLD", Buffer.from("StationAB", "utf8").toString("hex"))?.argument).toBe("Station");
  expect(fmParser.parse("FLD", Buffer.from("Spotify", "utf8").toString("hex"))).toBeNull();
  const cd = makeParserHarness({ source: "cd", subSource: "cd" });
  const cdParser = new IscpCommandParser(
    cd.getEntityId,
    cd.stateReader,
    createParserEffects({ deezer: cd.deezerStoreApi, tidal: cd.tidalStoreApi, tuneInMenu: cd.tuneInStoreApi, musicServer: musicServerStore }, testAvrContexts),
    testAvrContexts
  );
  expect(cdParser.parse("FLD", Buffer.from("Display1234", "utf8").toString("hex"))?.argument).toBe("Display");
});
