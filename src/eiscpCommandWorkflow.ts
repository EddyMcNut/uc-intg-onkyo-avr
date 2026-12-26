import { buildPhysicalAvrId } from "./configConstants.js";
import type { AvrContext, AvrContextRegistry } from "./avrContext.js";
import { delay, toHex, waitUntil } from "./utils.js";
import type { EiscpConfig } from "./eiscpTypes.js";
import type { NetMenuControl } from "./netMenuControl.js";
import { getZonePrefix } from "./zoneMappings.js";
import log from "./loggers.js";

// The TX-RZ50 sends a list of 156 rows in about a second.
const PRESET_LIST_TIMEOUT = 2000;

// How long the AVR may take to show a NET list. The TX-RZ50 shows TuneIn's top list about a second after NTCSELECT;
// right after power-on, or when TuneIn answers slowly, it takes longer. A wait ends as soon as the list is shown, so
// this only limits how long a step that fails takes. A configured NET menu delay above a third of it raises it.
const NET_LIST_TIMEOUT = 5000;

type NetList = { service: string; layer: number };
// Send a raw command; `onSent` is called right before it goes out, which can be a while after it was queued.
type Raw = (command: string, onSent?: () => void) => Promise<void>;
const NET_TOP_LIST: NetList = { service: "F3", layer: 0 };
const TUNEIN_TOP_LIST: NetList = { service: "0E", layer: 1 };
const TUNEIN_MY_PRESETS_LIST: NetList = { service: "0E", layer: 2 };

// A service selection (NSV) the AVR has not answered with the service's list: right after a start-up a TX-RZ30 showed
// no TuneIn list 5 s after NSV0E0, either because it dropped the selection or because TuneIn was still loading. The
// AVR is asked which list it shows (NLTQSTN, answered within 40 ms by a TX-RZ50); unless that is the service's list,
// the selection is sent once more and gets this long, as the service may still be loading.
const SERVICE_RETRY_TIMEOUT = 10_000;

// Playback keys of the NET input. During a start-up the AVR ignores them like the NET menu (a TX-RZ50 dropped the
// play of an activity sent 10 s before NET was ready), so they wait as well.
const PLAYBACK_KEY = /^NTC(PLAY|PAUSE|P\/P|STOP|TRUP|TRDN)$/;
// How long a held playback key waits for the user's NET action that runs (a service selection with its retry).
const PLAYBACK_AFTER_ACTION_TIMEOUT = 30_000;
const NET_LIST_QUERY_TIMEOUT = 1000;

export function netListTimeout(menuDelay: number): number {
  return Math.max(NET_LIST_TIMEOUT, menuDelay * 3);
}

const shows = (context: AvrContext, list: NetList): boolean => context.netList?.service === list.service && context.netList.layer === list.layer;

// Send a NET menu command and wait until the AVR shows the list it opens (its NLT header). False when it did not
// within `timeoutMs`. Only headers after the command went out count: one that comes while it waits in the send queue
// belongs to something before it.
async function openNetList(context: AvrContext, raw: Raw, command: string, list: NetList, timeoutMs: number): Promise<boolean> {
  return sendUntilShown(context, raw, command, () => shows(context, list), timeoutMs);
}

async function sendUntilShown(context: AvrContext, raw: Raw, command: string, isShown: () => boolean, timeoutMs: number): Promise<boolean> {
  let headersBefore = context.netHeaderCount;
  await raw(command, () => {
    headersBefore = context.netHeaderCount;
  });
  return waitUntil(() => context.netHeaderCount > headersBefore && isShown(), timeoutMs);
}

// Ask the AVR which NET list it shows; resolves as soon as it answers, to a description for the log.
async function askNetList(context: AvrContext, raw: Raw): Promise<string> {
  let headersBefore = context.netHeaderCount;
  await raw("NLTQSTN", () => {
    headersBefore = context.netHeaderCount;
  });
  if (!(await waitUntil(() => context.netHeaderCount > headersBefore, NET_LIST_QUERY_TIMEOUT))) return "no answer to NLTQSTN";
  if (context.netList) return `list ${context.netList.service} layer ${context.netList.layer}`;
  return context.netScreen === "playback" ? "a playback screen" : "an unknown screen";
}

// Select a NET service (NSV) and wait until the AVR shows it (`isShown`); when it does not, ask what it shows and send
// the selection once more (see SERVICE_RETRY_TIMEOUT). Each wait ends as soon as the AVR shows it. Resolves to
// undefined when shown, otherwise to what the AVR did not show.
async function selectNetService(context: AvrContext, raw: Raw, command: string, isShown: () => boolean, name: string, timeoutMs: number): Promise<string | undefined> {
  if (await sendUntilShown(context, raw, command, isShown, timeoutMs)) return undefined;
  const shown = await askNetList(context, raw);
  if (isShown()) return undefined;
  log.info("eiscpCommandWorkflow: the AVR did not show %s within %d ms after %s (it shows %s), sending %s again", name, timeoutMs, command, shown, command);
  const retryMs = Math.max(SERVICE_RETRY_TIMEOUT, timeoutMs);
  if (await sendUntilShown(context, raw, command, isShown, retryMs)) return undefined;
  return `${name} after ${command}, also not within ${retryMs} ms after sending it again (before that it showed ${shown})`;
}

// Open TuneIn's My Presets (modern navigation): TuneIn, then My Presets at `menuPosition` ("00001"). Each step selects
// a line in the list the previous one opened, so it is sent only once the AVR shows that list. TuneIn is selected as
// the service `tuneInServiceId` (NSV), otherwise by the NET top list (NTCTOP) and its selected line (NTCSELECT), which is
// TuneIn only while TuneIn is in use. Resolves to undefined when My Presets is shown, otherwise to what the AVR did not
// show and after which command.
export async function openTuneInMyPresets(context: AvrContext, raw: Raw, menuPosition: string, timeoutMs: number, tuneInServiceId?: string): Promise<string | undefined> {
  const steps = [{ command: `NLSI${menuPosition}`, list: TUNEIN_MY_PRESETS_LIST, name: "My Presets" }];
  if (tuneInServiceId) {
    const notShown = await selectNetService(context, raw, `NSV${tuneInServiceId.toUpperCase()}0`, () => shows(context, TUNEIN_TOP_LIST), "TuneIn", timeoutMs);
    if (notShown) return notShown;
  } else {
    steps.unshift({ command: "NTCTOP", list: NET_TOP_LIST, name: "the NET top list" }, { command: "NTCSELECT", list: TUNEIN_TOP_LIST, name: "TuneIn" });
  }
  for (const step of steps) {
    if (!(await openNetList(context, raw, step.command, step.list, timeoutMs))) return `${step.name} within ${timeoutMs} ms after ${step.command}`;
  }
  return undefined;
}

export const NSS_SERVICE_NAMES: Readonly<Record<string, string[]>> = {
  NSS01: ["tuneinradio", "tunein"],
  NSS02: ["spotify"],
  NSS03: ["deezer"],
  NSS04: ["tidal"],
  NSS05: ["amazonmusic"],
  NSS06: ["chromecastbuiltin", "chromecast"],
  NSS07: ["dtsplayfi", "playfi"],
  NSS08: ["airplay", "airplay2"],
  NSS09: ["alexa"],
  NSS10: ["musicserver"]
};

export interface WorkflowMetadata {
  artist: string;
  album: string;
}

export interface EiscpCommandWorkflowDependencies {
  getConfig: () => Readonly<EiscpConfig>;
  raw: Raw;
  netMenu: () => NetMenuControl;
  // Patch the stored metadata (an undefined field clears it) and publish it.
  publishMetadata: (metadata: Partial<WorkflowMetadata>, command: string) => void;
  getMetadata: () => Partial<WorkflowMetadata>;
  avrContexts: AvrContextRegistry;
  // Whether the media browser shows My Presets (for at least one zone) instead of TuneIn's full menu.
  showsTuneInPresets: () => boolean;
}

export function isTuneInPresetCommand(command: string): boolean {
  return command.startsWith("TIP") && command.length > 3 && /^[0-9A-Fa-f]+$/.test(command.slice(3));
}

export function extractNetworkServiceCode(command: string): string | undefined {
  const index = command.indexOf("NSS");
  if (index < 0 || index + 5 > command.length) return undefined;
  const code = command.slice(index, index + 5);
  return /^NSS\d{2}$/.test(code) ? code : undefined;
}

/** Handles AVR-specific multi-command navigation while EiscpDriver owns transport concerns. */
export class EiscpCommandWorkflow {
  private listSequence = 0;
  // The TuneIn preset metadata placeholder: the last one shown, what it replaced, and the run that showed it.
  private placeholder: WorkflowMetadata | undefined;
  private metadataBeforePreset: Partial<WorkflowMetadata> = {};
  private presetRun = 0;

  constructor(private readonly dependencies: EiscpCommandWorkflowDependencies) {}

  // Whether the caller may answer the Remote before `send` is done: in modern navigation always; in legacy navigation
  // only while the AVR starts up, so legacy answers as before otherwise.
  answersAtOnce(): boolean {
    return this.dependencies.getConfig().networkNavigationMode !== "legacy" || (this.avrContext()?.netStartup.isStarting() ?? false);
  }

  async send(command: string, zone: string): Promise<void> {
    if (isTuneInPresetCommand(command)) {
      const play = () => this.sendTuneInPreset(command, zone);
      const presets = this.avrContext()?.tuneInPresets;
      await this.dependencies.netMenu().navigate("TuneIn preset", () => (presets ? presets.whileCollecting(play) : play()));
      return;
    }

    const nssCode = extractNetworkServiceCode(command);
    if (nssCode) {
      return this.selectService(zone, () => this.sendNetworkService(nssCode, zone));
    }

    const nsvMatch = command.match(/^NSV([0-9A-Fa-f]{2})0$/);
    if (nsvMatch) {
      return this.selectService(zone, () => this.sendNetworkServiceById(nsvMatch[1], zone));
    }

    return;
  }

  // Select a network service, then ask for the input. The menu is free again before that question: the AVR reports the
  // service meanwhile, which is when the TuneIn presets are loaded.
  private async selectService(zone: string, select: () => Promise<void>): Promise<void> {
    const netMenu = this.dependencies.netMenu();
    const selected = await netMenu.navigate("service selection", async () => {
      await this.waitForStartup("service selection");
      await select();
      return true;
    });
    if (!selected) return;
    await delay(this.dependencies.getConfig().netMenuDelay ?? 2500);
    await this.dependencies.raw(`${getZonePrefix("SLI", zone)}QSTN`);
  }

  // Whether `command` is a playback key that has to wait for the AVR's start-up (see sendPlaybackAfterStartup).
  holdsPlayback(command: string): boolean {
    return PLAYBACK_KEY.test(command) && this.avrContext()?.netStartup.isStarting() === true;
  }

  // A playback key during a start-up: sent once the AVR has started up and the user's NET action that runs (the
  // service selection of the same activity) is done, so it reaches the service it was meant for. It does not stop that
  // action, as a NET menu action would.
  async sendPlaybackAfterStartup(command: string): Promise<void> {
    await this.waitForStartup(command);
    if (!(await this.dependencies.netMenu().userActionDone(PLAYBACK_AFTER_ACTION_TIMEOUT))) {
      log.warn("eiscpCommandWorkflow: %s sent while a NET action still runs, %d ms after the start-up", command, PLAYBACK_AFTER_ACTION_TIMEOUT);
    }
    await this.dependencies.raw(command);
  }

  // While the AVR starts up after power-on it drops NET commands (see netStartup.ts). Waiting within the sequence keeps
  // the order of the user's actions: a later one stops this one, also while it waits.
  private async waitForStartup(label: string): Promise<void> {
    const startup = this.avrContext()?.netStartup;
    if (!startup?.isStarting()) return;
    log.info("eiscpCommandWorkflow: %s waits until the AVR has started up", label);
    const waitStart = Date.now();
    await startup.ready();
    this.dependencies.netMenu().assertCurrent();
    log.info("eiscpCommandWorkflow: %s continues, %d ms later", label, Date.now() - waitStart);
  }

  private async sendTuneInPreset(command: string, zone: string): Promise<void> {
    const config = this.dependencies.getConfig();
    const preset = parseInt(command.slice(3), 16);
    const presetIndex = String(preset).padStart(5, "0");
    const menuDelay = config.netMenuDelay ?? 2500;
    const menuPosition = String(config.tuneinPresetPosition ?? 1).padStart(5, "0");

    log.debug("eiscpCommandWorkflow: TuneIn preset command=%s mode=%s My Presets=NLSI%s preset=NLSI%s", command, config.networkNavigationMode ?? "modern", menuPosition, presetIndex);
    // A preset that stops another one finds that one's placeholder: what was there before it is still to be restored.
    const run = ++this.presetRun;
    const current = this.dependencies.getMetadata();
    if (!this.showsPlaceholder(current)) this.metadataBeforePreset = { artist: current.artist, album: current.album };
    this.placeholder = { artist: `Selecting preset ${preset}...`, album: "please wait" };
    this.dependencies.publishMetadata(this.placeholder, command);
    let selected = false;
    try {
      await this.waitForStartup(command);
      const context = this.avrContext();
      if (config.networkNavigationMode === "legacy" || !context) selected = await this.sendTuneInPresetTimed(menuPosition, presetIndex, menuDelay);
      else selected = await this.sendTuneInPresetModern(context, preset, menuPosition, presetIndex, menuDelay, zone);
    } finally {
      // Not selected (a list did not come, another action stopped it, a send failed): nothing would replace the
      // placeholder, which stays stored, also through standby. Show what was there before, unless the AVR sent
      // metadata of its own meanwhile.
      if (!selected && run === this.presetRun && this.showsPlaceholder(this.dependencies.getMetadata())) this.dependencies.publishMetadata(this.metadataBeforePreset, command);
    }
  }

  private showsPlaceholder(metadata: Partial<WorkflowMetadata>): boolean {
    return this.placeholder !== undefined && metadata.artist === this.placeholder.artist && metadata.album === this.placeholder.album;
  }

  // TuneIn is selected as a service, after the NET input, as the input selection does: whatever the AVR showed or
  // played before, it then shows TuneIn's top list.
  private async sendTuneInPresetModern(context: AvrContext, preset: number, menuPosition: string, presetIndex: string, menuDelay: number, zone: string): Promise<boolean> {
    const tuneIn = context.avrInfo.findNetServiceByName(NSS_SERVICE_NAMES.NSS01);
    if (tuneIn) {
      await this.dependencies.raw(`${getZonePrefix("SLI", zone)}2B`);
      await delay(menuDelay);
    }
    const notShown = await openTuneInMyPresets(context, this.dependencies.raw, menuPosition, netListTimeout(menuDelay), tuneIn?.id);
    if (notShown) {
      this.dependencies.netMenu().assertCurrent();
      log.warn("eiscpCommandWorkflow: TuneIn preset %d not selected: the AVR did not show %s", preset, notShown);
      return false;
    }
    await this.loadTuneInPresets(context);
    await this.dependencies.raw(`NLSI${presetIndex}`);
    return true;
  }

  // Legacy receivers: fixed waits between the steps, as their replies to each step are not known.
  private async sendTuneInPresetTimed(menuPosition: string, presetIndex: string, menuDelay: number): Promise<boolean> {
    await this.dependencies.raw("NTCTOP");
    await delay(menuDelay);
    await this.dependencies.raw("NTCSELECT");
    await delay(menuDelay * 3);
    const openedAt = Date.now();
    const context = this.avrContext();
    const headersBefore = context?.netHeaderCount ?? 0;
    await this.dependencies.raw(`NLSI${menuPosition}`);
    if (context) {
      const isOpen = () => context.netHeaderCount > headersBefore && context.tuneInPresets.state().contextTitle === "my presets";
      if (await waitUntil(isOpen, menuDelay * 2)) await this.loadTuneInPresets(context);
    }
    await delay(Math.max(0, menuDelay * 2 - (Date.now() - openedAt)));
    await this.dependencies.raw(`NLSI${presetIndex}`);
    return true;
  }

  private avrContext(): AvrContext | undefined {
    const { model, host } = this.dependencies.getConfig();
    return model && host ? this.dependencies.avrContexts.get(buildPhysicalAvrId(model, host)) : undefined;
  }

  // My Presets is open now, until the preset is selected. The AVR itself only shows its first ten rows, so when the
  // whole list is not known yet (the preset was played before or during the preload) ask for it here: a later request
  // would have to open My Presets again while the station plays.
  private async loadTuneInPresets(context: AvrContext): Promise<void> {
    const presets = context.tuneInPresets;
    if (presets.isComplete() || !this.dependencies.showsTuneInPresets() || presets.state().contextTitle !== "my presets") return;
    const layer = toHex(context.tuneInMenu.nlsLayerNumber || 2, 2);
    const sequence = toHex(this.listSequence++ & 0xffff, 4);
    await this.dependencies.raw(`NLAL${sequence}${layer}000003E7`);
    // Selecting the preset makes a page that is still on its way belong to a previous list, so wait for it.
    if (!(await waitUntil(() => presets.isComplete(), PRESET_LIST_TIMEOUT))) log.warn("eiscpCommandWorkflow: the AVR did not send the whole TuneIn presets list");
  }

  private async sendNetworkService(code: string, zone: string): Promise<void> {
    const config = this.dependencies.getConfig();
    const menuDelay = config.netMenuDelay ?? 2500;
    const zonePrefix = getZonePrefix("SLI", zone);
    const directService =
      config.model && config.host ? this.dependencies.avrContexts.get(buildPhysicalAvrId(config.model, config.host)).avrInfo.findNetServiceByName(NSS_SERVICE_NAMES[code] ?? []) : undefined;

    await this.dependencies.raw(`${zonePrefix}2B`);
    await delay(menuDelay);
    // A learned TuneIn name still resolves to NSS01, but must not bypass
    // the configured legacy NET-menu navigation with direct NSV selection.
    const legacyTuneIn = code === "NSS01" && config.networkNavigationMode === "legacy";
    if (directService && !legacyTuneIn) {
      await this.sendServiceSelection(directService.id, directService.name);
      return;
    }

    if (legacyTuneIn) log.info("eiscpCommandWorkflow: legacy TuneIn selection: %s2B -> NTCTOP -> NLSI00001", zonePrefix);
    await this.dependencies.raw("NTCTOP");
    await delay(menuDelay);
    await this.dependencies.raw(`NLSI${String(code.slice(-2)).padStart(5, "0")}`);
  }

  private async sendNetworkServiceById(serviceId: string, zone: string): Promise<void> {
    const config = this.dependencies.getConfig();
    const menuDelay = config.netMenuDelay ?? 2500;
    const zonePrefix = getZonePrefix("SLI", zone);
    await this.dependencies.raw(`${zonePrefix}2B`);
    await delay(menuDelay);
    await this.sendServiceSelection(serviceId, `service ${serviceId.toUpperCase()}`);
  }

  // NSV for service `serviceId`. In modern navigation it is checked: right after a start-up a TX-RZ30 carried a
  // selection out only halfway (the NET top list with the cursor on the service), so it waits for a header of the
  // service itself (a list, or Spotify's playback screen) and sends the selection once more if needed. Legacy
  // navigation sends it as it always did.
  private async sendServiceSelection(serviceId: string, name: string): Promise<void> {
    const id = serviceId.toUpperCase();
    const command = `NSV${id}0`;
    const config = this.dependencies.getConfig();
    const context = this.avrContext();
    if (config.networkNavigationMode === "legacy" || !context) {
      await this.dependencies.raw(command);
      return;
    }
    const notShown = await selectNetService(context, this.dependencies.raw, command, () => context.netService === id, name, netListTimeout(config.netMenuDelay ?? 2500));
    if (notShown) {
      this.dependencies.netMenu().assertCurrent();
      log.warn("eiscpCommandWorkflow: %s not selected: the AVR did not show %s", name, notShown);
    }
  }
}
