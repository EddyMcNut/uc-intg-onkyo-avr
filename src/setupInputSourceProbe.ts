import EiscpDriver from "./eiscp.js";
import { EMPTY_CONFIG_SOURCE } from "./configManager.js";
import { buildEntityId } from "./configConstants.js";
import { collectAvrInputSources } from "./inputSourceResolver.js";
import type { AvrInput } from "./inputSourceStore.js";
import { AvrContextRegistry } from "./avrContext.js";
import { SOUND_SETTINGS } from "./soundSettings.js";
import log from "./loggers.js";

// `avrContexts` is the probe's own registry: what the probe learns must not end up in the running driver's state.
export type SetupEiscpDriverFactory = (config: { host?: string; port?: number; model?: string }, avrContexts: AvrContextRegistry) => EiscpDriver;

// How long an answer to a query may take. Answers usually come within ~0.1 s, but while the AVR was busy, right after
// connecting, the TX-RZ50 took up to ~4 s. For a command it does not have, an AVR sends no answer at all.
const ANSWER_TIMEOUT_MS = 5000;

type ProbeDriver = Pick<EiscpDriver, "command" | "on" | "off">;

export interface InputSourceProbeResult {
  inputs: AvrInput[];
  available: boolean;
  // Per sound setting command: whether the AVR has that setting. Only the settings the probe could tell.
  soundSettings?: Record<string, boolean>;
  model?: string;
  ip?: string;
  port?: number;
}

/** Performs setup-only NRI probing without coupling setup flow to the main driver. */
export class SetupInputSourceProbe {
  constructor(private readonly createDriver: SetupEiscpDriverFactory = (config, avrContexts) => new EiscpDriver(config, avrContexts, EMPTY_CONFIG_SOURCE)) {}

  async query(model: string, ip: string, port: number): Promise<InputSourceProbeResult> {
    let resolvedModel = model;
    let resolvedIp = ip;
    let resolvedPort = port;
    // A fresh registry per query, so no AVR info from an earlier probe is kept.
    const avrContexts = new AvrContextRegistry();
    const probe = this.createDriver({ host: resolvedIp, port: resolvedPort, model: resolvedModel }, avrContexts);
    try {
      if (!resolvedModel && !resolvedIp) {
        const found = await probe.discover({ address: "255.255.255.255", timeout: 3, devices: 1 });
        if (!found?.length) return { inputs: [], available: false };
        resolvedModel = found[0].model;
        resolvedIp = found[0].host;
        resolvedPort = Number(found[0].port) || 60128;
      }
      if (!resolvedIp) return { inputs: [], available: false };
      const connected = await probe.connect({ model: resolvedModel, host: resolvedIp, port: resolvedPort });
      if (!connected) return { inputs: [], available: false, model: resolvedModel, ip: resolvedIp, port: resolvedPort };
      await probe.waitForConnect(5000);
      const entityId = buildEntityId(resolvedModel, resolvedIp, "main");
      const response = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5000);
        probe.on("data", (data: { command?: string }) => {
          if (data.command === "avr-info") {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      await probe.command({ zone: "main", command: "avr-info", args: "query" });
      await response;
      const info = avrContexts.forEntity(entityId)?.avrInfo.get();
      const inputs = collectAvrInputSources(
        info?.selectors ?? [],
        (info?.netServices ?? []).filter((service) => service.enabled).map((service) => ({ id: service.id, name: service.name }))
      );
      const soundSettings = await detectSoundSettings(probe).catch((err: unknown) => {
        log.debug("setupInputSourceProbe: sound setting detection failed: %o", err);
        return undefined;
      });
      return { inputs, available: inputs.length > 0, ...(soundSettings ? { soundSettings } : {}), model: resolvedModel, ip: resolvedIp, port: resolvedPort };
    } catch (err) {
      log.debug("setupInputSourceProbe: AVR input discovery failed: %o", err);
      return { inputs: [], available: false, model: resolvedModel, ip: resolvedIp, port: resolvedPort };
    } finally {
      probe.disconnect();
    }
  }
}

// Which sound settings (switches and selects) the AVR has: an answer means it has the setting, no answer means it does not. "N/A"
// tells nothing: the AVR also answers that for a setting it has but cannot use now (Pure Direct, a multichannel
// signal, ...). Only asked while the AVR is on: in standby an unanswered query would not mean anything.
async function detectSoundSettings(probe: ProbeDriver): Promise<Record<string, boolean> | undefined> {
  const power = await ask(probe, ["system-power"]);
  if (power.get("system-power") !== "on") return undefined;
  const commands = SOUND_SETTINGS.map((setting) => setting.command);
  const answers = await ask(probe, commands);
  const found: Record<string, boolean> = {};
  for (const command of commands) {
    if (!answers.has(command)) found[command] = false;
    // The parser passes on the AVR's "N/A" as undefined.
    else if (answers.get(command) !== undefined) found[command] = true;
  }
  return found;
}

// Queries each command once and returns the first answer to each, once all are answered or the time is up.
async function ask(probe: ProbeDriver, commands: string[]): Promise<Map<string, unknown>> {
  const answers = new Map<string, unknown>();
  let listener: (data: { command?: string; argument?: unknown }) => void = () => {};
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ANSWER_TIMEOUT_MS);
    listener = (data) => {
      if (!data.command || !commands.includes(data.command) || answers.has(data.command)) return;
      answers.set(data.command, data.argument);
      if (answers.size === commands.length) {
        clearTimeout(timer);
        resolve();
      }
    };
  });
  probe.on("data", listener);
  try {
    for (const command of commands) await probe.command({ zone: "main", command, args: "query" });
    await done;
  } finally {
    probe.off("data", listener);
  }
  return answers;
}
