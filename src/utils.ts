import EiscpDriver from "./eiscp.js";
import log from "./loggers.js";
import { CONNECTION_TIMEOUT, COMMAND_CONNECT_DEADLINE, COMMAND_CONNECT_RETRY_PAUSE } from "./constants.js";

// Helper to create a delay promise
export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Format a non-negative integer as uppercase hexadecimal with a fixed character width.
export function toHex(n: number, width: number): string {
  return n.toString(16).toUpperCase().padStart(width, "0");
}

// Make sure the connection is up before a command is sent. When it is not, keep trying to connect until
// COMMAND_CONNECT_DEADLINE: long enough for the Remote's Wi-Fi to come back right after it woke up, short enough that a
// button press on an AVR that is off does not hang. Returns false when the deadline passed (caller should return
// StatusCodes.Timeout).
export async function ensureEiscpConnected(eiscp: EiscpDriver, connectOptions: { model?: string; host?: string; port?: number }, entityId: string, logSource: string): Promise<boolean> {
  if (eiscp.connected) return true;
  log.info("%s [%s] Command received while disconnected, connecting...", logSource, entityId);
  const deadline = Date.now() + COMMAND_CONNECT_DEADLINE;
  let lastError: unknown;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      await eiscp.connect(connectOptions);
      await eiscp.waitForConnect(Math.min(CONNECTION_TIMEOUT, remaining));
      log.info("%s [%s] Connected on command", logSource, entityId);
      return true;
    } catch (err) {
      lastError = err;
    }
    if (eiscp.connected) return true;
    await delay(Math.min(COMMAND_CONNECT_RETRY_PAUSE, Math.max(0, deadline - Date.now())));
  }
  log.warn("%s [%s] Could not send command, AVR not reachable within %dms: %s", logSource, entityId, COMMAND_CONNECT_DEADLINE, lastError);
  return false;
}
