// The AVR's Bluetooth transmitter (TX-RZ50 web setup: Hardware → Bluetooth → Transmitter). Not in the eISCP
// documentation: the AVR's web setup page sends it as the setup command "sBTC" (ISCP over HTTP), and the AVR accepts
// the same command over eISCP: "sBTCBT000" off, "sBTCBT001" on (Tx), "sBTCBT002" on (Main + Tx); "sBTCQSTN" asks the
// setting. The answer carries the transmitter in its BT field: "sBTCBR001DC000AR000BT001UA000LL000OL001".
// The parser splits frames after three characters, so the command is "sBT" and the values start with "C".
//
// The AVR does not report a change by itself, not even to the client that made it. So after a change the setting is
// asked again (BluetoothTxControl), and until the AVR confirmed it (or the checks ran out) no further change is sent.
import * as uc from "@unfoldedcircle/integration-api";
import type { AvrContextRegistry } from "./avrContext.js";
import type { EiscpInstance } from "./types.js";
import { SELECT_OPTION_BUSY } from "./selectEntityHandler.js";
import { DEFAULT_QUEUE_THRESHOLD } from "./configConstants.js";
import log from "./loggers.js";

const logSource = "bluetoothTransmitter:";

export const BLUETOOTH_TX_COMMAND = "bluetooth-transmitter";

export type BluetoothTxSetting = "off" | "on-tx" | "on-main-tx";

// The select entity's options, in display order.
export const BLUETOOTH_TX_OPTIONS: Readonly<Record<BluetoothTxSetting, string>> = {
  off: "Off",
  "on-tx": "On (Tx)",
  "on-main-tx": "On (Main + Tx)"
};

const SETTING_OF_CODE: Readonly<Record<string, BluetoothTxSetting>> = { "000": "off", "001": "on-tx", "002": "on-main-tx" };

// The first check follows the change after the queue threshold (the pause between two commands; the TX-RZ50 applied
// every change observed within it), each further one BLUETOOTH_TX_RETRY_DELAY later; after BLUETOOTH_TX_CHECKS checks
// without the requested setting, and one more delay, the change is given up.
export const BLUETOOTH_TX_RETRY_DELAY = 1000;
export const BLUETOOTH_TX_CHECKS = 4;

// The transmitter setting in the value of an "sBT" frame ("CBR001DC000AR000BT001…"); undefined if it has none.
export function parseBluetoothTxReport(value: string): BluetoothTxSetting | undefined {
  if (!value.startsWith("C")) return undefined;
  const field = (value.slice(1).match(/[A-Z]{2}[0-9A-Z]{3}/g) ?? []).find((f) => f.startsWith("BT"));
  return field ? SETTING_OF_CODE[field.slice(2)] : undefined;
}

export function bluetoothTxSettingOfOption(option: string): BluetoothTxSetting | undefined {
  return (Object.keys(BLUETOOTH_TX_OPTIONS) as BluetoothTxSetting[]).find((setting) => BLUETOOTH_TX_OPTIONS[setting] === option);
}

// One change at a time per AVR: a change is sent, the setting is asked right after it (queue threshold), and again (at
// most BLUETOOTH_TX_CHECKS times in all) until the AVR reports the requested setting.
export class BluetoothTxControl {
  private pending: { target: BluetoothTxSetting; checks: number; timer: ReturnType<typeof setTimeout> } | undefined;

  get busy(): boolean {
    return this.pending !== undefined;
  }

  async set(eiscp: EiscpInstance, target: BluetoothTxSetting): Promise<"sent" | "busy"> {
    if (this.pending) {
      log.info("%s change to '%s' not sent: the change to '%s' is not confirmed yet", logSource, target, this.pending.target);
      return "busy";
    }
    log.info("%s setting the Bluetooth transmitter to '%s'", logSource, target);
    this.pending = { target, checks: 0, timer: this.scheduleCheck(eiscp, eiscp.eiscpConfig?.sendDelay ?? DEFAULT_QUEUE_THRESHOLD) };
    try {
      await eiscp.command({ zone: "main", command: BLUETOOTH_TX_COMMAND, args: target });
    } catch (err) {
      this.clear();
      throw err;
    }
    return "sent";
  }

  // A setting the AVR reported (its answer to a query).
  reported(setting: BluetoothTxSetting): void {
    if (this.pending?.target === setting) {
      log.info("%s the AVR confirmed '%s'", logSource, setting);
      this.clear();
    }
  }

  private scheduleCheck(eiscp: EiscpInstance, delayMs: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => void this.check(eiscp), delayMs);
    timer.unref?.();
    return timer;
  }

  private async check(eiscp: EiscpInstance): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    if (pending.checks >= BLUETOOTH_TX_CHECKS) {
      log.warn("%s the AVR did not confirm '%s' after %d checks; a new change can be sent", logSource, pending.target, pending.checks);
      this.clear();
      return;
    }
    pending.checks++;
    pending.timer = this.scheduleCheck(eiscp, BLUETOOTH_TX_RETRY_DELAY);
    try {
      await eiscp.command({ zone: "main", command: BLUETOOTH_TX_COMMAND, args: "query" });
    } catch (err) {
      log.warn("%s could not ask the Bluetooth transmitter setting: %s", logSource, err);
    }
  }

  private clear(): void {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = undefined;
  }
}

// What the select entity sends: the change goes through the AVR's BluetoothTxControl.
export function createBluetoothTxSend(avrContexts: AvrContextRegistry) {
  return async (eiscp: EiscpInstance, avrEntry: string, _zone: string, option: string): Promise<typeof SELECT_OPTION_BUSY | void> => {
    const setting = bluetoothTxSettingOfOption(option);
    const context = avrContexts.forEntity(avrEntry);
    if (!setting || !context) return;
    if ((await context.bluetoothTx.set(eiscp, setting)) === "busy") return SELECT_OPTION_BUSY;
  };
}

// A simple command that changes the transmitter ("bluetooth-transmitter on-tx") goes through the AVR's
// BluetoothTxControl as well. Undefined for every other command (and for the query, which needs no control).
export async function sendBluetoothTxSimpleCommand(commandStr: string, entityId: string, eiscp: EiscpInstance, avrContexts: AvrContextRegistry): Promise<uc.StatusCodes | undefined> {
  const [command, value] = commandStr.split(" ");
  if (command !== BLUETOOTH_TX_COMMAND || !value || !(value in BLUETOOTH_TX_OPTIONS)) return undefined;
  const context = avrContexts.forEntity(entityId);
  if (!context) return uc.StatusCodes.NotFound;
  return (await context.bluetoothTx.set(eiscp, value as BluetoothTxSetting)) === "busy" ? uc.StatusCodes.Conflict : uc.StatusCodes.Ok;
}
