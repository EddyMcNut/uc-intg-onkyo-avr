// The AVR refuses a listening mode that does not fit the current signal: it answers with the mode that stays active, or
// with "N/A". The answer arrives before the send is done, since sending includes the pause between two commands.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { CommandReceiver } from "../src/commandReceiver.js";
import { createListeningModeSend } from "../src/listeningModeSelection.js";
import { SelectEntityHandler } from "../src/selectEntityHandler.js";
import { avrStateManager } from "./helpers/avrState.js";
import { testConfigStore } from "./helpers/configStore.js";
import { testAvrContexts } from "./helpers/contexts.js";
import { testMediaBrowser } from "./helpers/mediaBrowserServices.js";

const ZONE = "M 1.2.3.4 main";
const SELECT = `${ZONE}_listening_mode`;
const ATMOS = { argument: ["dolby-atmos"], iscpCommand: "LMD80" };
const STEREO = { argument: ["stereo"], iscpCommand: "LMD00" };
const NOT_AVAILABLE = { argument: "undefined", iscpCommand: "LMDN/A" };
type Answer = { argument: string | string[]; iscpCommand: string };

function setup(answers: { select?: Answer; query?: Answer; sendFails?: boolean }) {
  const shown: string[] = [];
  const driver = {
    updateEntityAttributes: (id: string, attributes: Record<string, string>) => {
      if (id === SELECT && attributes[uc.SelectAttributes.CurrentOption] !== undefined) shown.push(attributes[uc.SelectAttributes.CurrentOption]);
      return true;
    }
  };
  let report: (update: unknown) => Promise<void> = async () => {};
  const command = vi.fn(async (sent: { command: string; args: string }) => {
    if (sent.command !== "listening-mode") return;
    const isQuery = sent.args === "query";
    if (!isQuery && answers.sendFails) throw new Error("offline");
    const answer = isQuery ? answers.query : answers.select;
    if (answer) await report({ ...answer, command: "listening-mode", zone: "main", host: "1.2.3.4", port: 60128, model: "M" });
  });
  const eiscp = { on: (event: string, listener: typeof report) => void (event === "data" && (report = listener)), command, raw: vi.fn(), connected: true };
  const config = { avrs: [{ model: "M", ip: "1.2.3.4", port: 60128, zone: "main" }] };
  const receiver = new CommandReceiver(driver as any, config as any, eiscp as any, avrStateManager, testAvrContexts, testMediaBrowser(avrStateManager), testConfigStore, "test");
  receiver.setupEiscpListener();
  const handler = new SelectEntityHandler(
    driver as any,
    { ensureConnectedForCommand: async () => true, getPhysicalConnection: () => ({ eiscp }) } as any,
    { get: () => ({ config: config.avrs[0] }) } as any,
    {
      entitySuffix: "_listening_mode",
      eiscpCommand: "listening-mode",
      logLabel: "Listening Mode",
      getOptions: () => ["dolby-atmos", "stereo"],
      sendOptionToAvr: createListeningModeSend(testAvrContexts),
      showBeforeSending: true
    }
  );
  const entity = { id: SELECT, attributes: { [uc.SelectAttributes.CurrentOption]: "dolby-atmos" } };
  const queries = () => command.mock.calls.filter(([sent]) => sent.command === "listening-mode" && sent.args === "query").length;
  return {
    shown,
    queries,
    select: () => handler.handle(entity as any, uc.SelectCommands.SelectOption, { option: "stereo" }),
    report: (answer: Answer) => report({ ...answer, command: "listening-mode", zone: "main", host: "1.2.3.4", port: 60128, model: "M" })
  };
}

describe("selecting a listening mode", () => {
  beforeEach(() => testAvrContexts.clear());

  it("shows the mode that stays active when the AVR refuses the selected one", async () => {
    const { select, shown, queries } = setup({ select: ATMOS });
    expect(await select()).toBe(uc.StatusCodes.Ok);
    expect(shown).toEqual(["stereo", "dolby-atmos"]);
    expect(queries()).toBe(0);
  });

  it("keeps the selected mode when the AVR accepts it", async () => {
    const { select, shown, queries } = setup({ select: STEREO });
    await select();
    expect(shown.at(-1)).toBe("stereo");
    expect(queries()).toBe(0);
  });

  it("asks the active mode once when the AVR answers 'N/A'", async () => {
    const { select, shown, queries } = setup({ select: NOT_AVAILABLE, query: ATMOS });
    await select();
    expect(shown).toEqual(["stereo", "dolby-atmos"]);
    expect(queries()).toBe(1);
  });

  it("does not ask again when the answer to that query is 'N/A' too", async () => {
    const { select, queries } = setup({ select: NOT_AVAILABLE, query: NOT_AVAILABLE });
    await select();
    expect(queries()).toBe(1);
  });

  it("asks nothing after an 'N/A' that does not answer a selection", async () => {
    const { select, report, queries } = setup({ select: STEREO });
    await report(NOT_AVAILABLE);
    await select();
    await report(NOT_AVAILABLE);
    expect(queries()).toBe(0);
  });

  it("shows the previous mode again when sending fails", async () => {
    const { select, report, shown, queries } = setup({ sendFails: true });
    expect(await select()).toBe(uc.StatusCodes.ServerError);
    expect(shown).toEqual(["stereo", "dolby-atmos"]);
    await report(NOT_AVAILABLE);
    expect(queries()).toBe(0);
  });
});
