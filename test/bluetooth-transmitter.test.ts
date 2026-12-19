import { testAvrContexts } from "./helpers/contexts.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { AvrContextRegistry } from "../src/avrContext.js";
import { BLUETOOTH_TX_RETRY_DELAY, BLUETOOTH_TX_CHECKS, BluetoothTxControl, createBluetoothTxSend, parseBluetoothTxReport, sendBluetoothTxSimpleCommand } from "../src/bluetoothTransmitter.js";
import { resolveIscpCommand } from "../src/iscpCommandResolver.js";
import { SIMPLE_COMMANDS_MAP } from "../src/simpleCommands.js";
import { IscpCommandParser } from "../src/eiscp-command-parser.js";
import { createParserEffects } from "../src/parserEffects.js";
import { SELECT_OPTION_BUSY, SelectEntityHandler } from "../src/selectEntityHandler.js";

// The AVR's Bluetooth transmitter: setup command sBTC (found in the AVR's web setup page and confirmed over eISCP on
// a TX-RZ50). The AVR's answer as recorded: "sBTCBR001DC000AR000BT001UA000LL000OL001" (BT = transmitter).

const ZONE = "TX-RZ50 192.168.2.103 main";
const QUERY = { zone: "main", command: "bluetooth-transmitter", args: "query" };

afterEach(() => vi.useRealTimers());

describe("commands", () => {
  const context = {
    config: { model: "TX-RZ50", host: "192.168.2.103" },
    stateReader: { getSource: () => "dab", getSubSource: () => "unknown" },
    avrContexts: testAvrContexts,
    configSource: { get: () => ({}) }
  };

  it("are built as the web setup page sends them", () => {
    expect(resolveIscpCommand("bluetooth-transmitter", "off", "main", context as never)).toBe("sBTCBT000");
    expect(resolveIscpCommand("bluetooth-transmitter", "on-tx", "main", context as never)).toBe("sBTCBT001");
    expect(resolveIscpCommand("bluetooth-transmitter", "on-main-tx", "main", context as never)).toBe("sBTCBT002");
    expect(resolveIscpCommand("bluetooth-transmitter", "query", "main", context as never)).toBe("sBTCQSTN");
  });

  it("are available as simple commands (without the query)", () => {
    expect(SIMPLE_COMMANDS_MAP.BLUETOOTH_TX_OFF).toBe("bluetooth-transmitter off");
    expect(SIMPLE_COMMANDS_MAP.BLUETOOTH_TX_ON_TX).toBe("bluetooth-transmitter on-tx");
    expect(SIMPLE_COMMANDS_MAP.BLUETOOTH_TX_ON_MAIN_TX).toBe("bluetooth-transmitter on-main-tx");
    expect(SIMPLE_COMMANDS_MAP.BLUETOOTH_TX_QUERY).toBeUndefined();
  });
});

describe("the AVR's answer", () => {
  it("gives the transmitter setting from its BT field", () => {
    expect(parseBluetoothTxReport("CBR001DC000AR000BT000UA000LL000OL001")).toBe("off");
    expect(parseBluetoothTxReport("CBR001DC000AR000BT001UA000LL000OL001")).toBe("on-tx");
    expect(parseBluetoothTxReport("CBR001DC000AR000BT002UA000LL000OL001")).toBe("on-main-tx");
    expect(parseBluetoothTxReport("CBR001DC000AR000UA000")).toBeUndefined();
    expect(parseBluetoothTxReport("CBR001DC000AR000BT009")).toBeUndefined();
    expect(parseBluetoothTxReport("N/A")).toBeUndefined();
  });

  it("is parsed from the AVR's frame (split after three characters: sBT + CBR001…)", () => {
    const parser = new IscpCommandParser(
      () => ZONE,
      { getSource: () => "dab", getSubSource: () => "unknown" } as never,
      createParserEffects({ deezer: { getBrowseState: () => null }, tidal: { getBrowseState: () => null }, tuneInMenu: { getBrowseState: () => null } } as never, testAvrContexts),
      testAvrContexts
    );
    expect(parser.parse("sBT", "CBR001DC000AR000BT002UA000LL000OL001")).toMatchObject({ command: "bluetooth-transmitter", argument: "on-main-tx" });
  });
});

describe("BluetoothTxControl: one change at a time, confirmed by asking the AVR", () => {
  // The pause between two commands (the configured queue threshold), after which the first check follows the change.
  const THRESHOLD = 100;
  function setup() {
    vi.useFakeTimers();
    const eiscp = { command: vi.fn().mockResolvedValue(undefined), eiscpConfig: { sendDelay: THRESHOLD } };
    return { eiscp, control: new BluetoothTxControl() };
  }

  it("sends the change, asks right after it (queue threshold), and is done when the AVR reports it", async () => {
    const { eiscp, control } = setup();
    await expect(control.set(eiscp as never, "on-tx")).resolves.toBe("sent");
    expect(eiscp.command).toHaveBeenCalledWith({ zone: "main", command: "bluetooth-transmitter", args: "on-tx" });
    expect(control.busy).toBe(true);

    await vi.advanceTimersByTimeAsync(THRESHOLD - 1);
    expect(eiscp.command).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(eiscp.command).toHaveBeenLastCalledWith(QUERY);
    control.reported("on-tx");
    expect(control.busy).toBe(false);

    await vi.advanceTimersByTimeAsync(10 * BLUETOOTH_TX_RETRY_DELAY);
    expect(eiscp.command).toHaveBeenCalledTimes(2);
  });

  it("sends no new change while one is not confirmed", async () => {
    const { eiscp, control } = setup();
    await control.set(eiscp as never, "on-tx");
    await expect(control.set(eiscp as never, "off")).resolves.toBe("busy");
    control.reported("off"); // another setting than the one asked for: still waiting
    expect(control.busy).toBe(true);
    expect(eiscp.command).toHaveBeenCalledTimes(1);
  });

  it("asks a limited number of times, then gives up so a new change can be sent", async () => {
    const { eiscp, control } = setup();
    await control.set(eiscp as never, "on-main-tx");
    const queries = () => eiscp.command.mock.calls.filter(([c]) => c.args === "query");
    await vi.advanceTimersByTimeAsync(THRESHOLD + (BLUETOOTH_TX_CHECKS - 1) * BLUETOOTH_TX_RETRY_DELAY);
    expect(queries()).toHaveLength(BLUETOOTH_TX_CHECKS);
    expect(control.busy).toBe(true);
    await vi.advanceTimersByTimeAsync(BLUETOOTH_TX_RETRY_DELAY);
    expect(control.busy).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * BLUETOOTH_TX_RETRY_DELAY);
    expect(eiscp.command.mock.calls.filter(([c]) => c.args === "query")).toHaveLength(BLUETOOTH_TX_CHECKS);
    await expect(control.set(eiscp as never, "off")).resolves.toBe("sent");
  });

  it("a change that could not be sent does not block the next", async () => {
    const { eiscp, control } = setup();
    eiscp.command.mockRejectedValueOnce(new Error("Send command while not connected"));
    await expect(control.set(eiscp as never, "on-tx")).rejects.toThrow("not connected");
    expect(control.busy).toBe(false);
  });
});

describe("simple commands and the select go through the same control", () => {
  it("a simple command is refused (Conflict) while the select's change is not confirmed", async () => {
    vi.useFakeTimers();
    const contexts = new AvrContextRegistry();
    const eiscp = { command: vi.fn().mockResolvedValue(undefined) };
    expect(await createBluetoothTxSend(contexts)(eiscp as never, ZONE, "main", "On (Tx)")).toBeUndefined();
    await expect(sendBluetoothTxSimpleCommand("bluetooth-transmitter off", ZONE, eiscp as never, contexts)).resolves.toBe(uc.StatusCodes.Conflict);
    expect(await createBluetoothTxSend(contexts)(eiscp as never, ZONE, "main", "Off")).toBe(SELECT_OPTION_BUSY);
    expect(eiscp.command).toHaveBeenCalledTimes(1);

    contexts.forEntity(ZONE)!.bluetoothTx.reported("on-tx");
    await expect(sendBluetoothTxSimpleCommand("bluetooth-transmitter off", ZONE, eiscp as never, contexts)).resolves.toBe(uc.StatusCodes.Ok);
  });

  it("other simple commands are left alone", async () => {
    const eiscp = { command: vi.fn() };
    await expect(sendBluetoothTxSimpleCommand("dirac off", ZONE, eiscp as never, new AvrContextRegistry())).resolves.toBeUndefined();
    await expect(sendBluetoothTxSimpleCommand("bluetooth-transmitter query", ZONE, eiscp as never, new AvrContextRegistry())).resolves.toBeUndefined();
    expect(eiscp.command).not.toHaveBeenCalled();
  });

  it("the select answers Conflict while busy and shows a new option only when the AVR reports it", async () => {
    const driver = { updateEntityAttributes: vi.fn() };
    const connection = { getPhysicalConnection: () => ({ eiscp: { connected: true } }), ensureConnectedForCommand: async () => true };
    const instances = new Map([[ZONE, { config: { model: "TX-RZ50", ip: "192.168.2.103", port: 60128, zone: "main" } }]]);
    const send = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(SELECT_OPTION_BUSY);
    const handler = new SelectEntityHandler(driver as never, connection as never, instances as never, {
      entitySuffix: "_bluetooth_tx",
      eiscpCommand: "bluetooth-transmitter",
      logLabel: "Bluetooth transmitter",
      getOptions: () => ["Off", "On (Tx)", "On (Main + Tx)"],
      sendOptionToAvr: send,
      showOnlyAvrReports: true
    });
    const entity = { id: `${ZONE}_bluetooth_tx`, attributes: { current_option: "Off" } } as never;

    await expect(handler.handle(entity, uc.SelectCommands.SelectOption, { option: "On (Tx)" })).resolves.toBe(uc.StatusCodes.Ok);
    await expect(handler.handle(entity, uc.SelectCommands.SelectOption, { option: "Off" })).resolves.toBe(uc.StatusCodes.Conflict);
    expect(driver.updateEntityAttributes).not.toHaveBeenCalled();
  });
});

describe("the AVR's report reaches the select and the control", () => {
  it("updates the select's current option and confirms a pending change", async () => {
    vi.useFakeTimers();
    const { CommandReceiver } = (await import("../src/commandReceiver.js")) as any;
    const { testMediaBrowser } = await import("./helpers/mediaBrowserServices.js");
    const { testConfigStore } = await import("./helpers/configStore.js");
    const contexts = new AvrContextRegistry();
    const driver = { updateEntityAttributes: vi.fn(), getConfigDirPath: vi.fn() };
    const state = { isEntityOn: () => true, getSource: () => "dab", getAudioFormat: () => "unknown" };
    const config = { avrs: [{ model: "TX-RZ50", ip: "192.168.2.103", zone: "main" }], model: "TX-RZ50", ip: "192.168.2.103" };
    const receiver = new CommandReceiver(driver, config, { on: vi.fn(), command: vi.fn(), raw: vi.fn() }, state, contexts, testMediaBrowser(state as never), testConfigStore);
    await contexts.forEntity(ZONE)!.bluetoothTx.set({ command: vi.fn().mockResolvedValue(undefined) } as never, "on-main-tx");

    await (receiver as any).eventHandlers["bluetooth-transmitter"]({ command: "bluetooth-transmitter", argument: "on-main-tx", zone: "main" }, ZONE, "main");

    expect(driver.updateEntityAttributes).toHaveBeenCalledWith(`${ZONE}_bluetooth_tx`, { current_option: "On (Main + Tx)" });
    expect(contexts.forEntity(ZONE)!.bluetoothTx.busy).toBe(false);
  });
});
