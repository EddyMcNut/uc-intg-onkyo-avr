import { buildPhysicalAvrId } from "./configConstants.js";
import type { AvrContext, AvrContextRegistry } from "./avrContext.js";
import { delay, toHex, waitUntil } from "./utils.js";
import type { EiscpConfig } from "./eiscpTypes.js";
import type { NetMenuControl } from "./netMenuControl.js";
import { getZonePrefix } from "./zoneMappings.js";
import log from "./loggers.js";

// The TX-RZ50 sends a list of 156 rows in about a second.
const PRESET_LIST_TIMEOUT = 2000;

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
  raw: (command: string) => Promise<void>;
  netMenu: () => NetMenuControl;
  publishMetadata: (metadata: WorkflowMetadata, command: string) => void;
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

  constructor(private readonly dependencies: EiscpCommandWorkflowDependencies) {}

  async send(command: string, zone: string): Promise<void> {
    if (isTuneInPresetCommand(command)) {
      const play = () => this.sendTuneInPreset(command);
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
      await select();
      return true;
    });
    if (!selected) return;
    await delay(this.dependencies.getConfig().netMenuDelay ?? 2500);
    await this.dependencies.raw(`${getZonePrefix("SLI", zone)}QSTN`);
  }

  private async sendTuneInPreset(command: string): Promise<void> {
    const config = this.dependencies.getConfig();
    const preset = parseInt(command.slice(3), 16);
    const presetIndex = String(preset).padStart(5, "0");
    const menuDelay = config.netMenuDelay ?? 2500;
    const menuPosition = String(config.tuneinPresetPosition ?? 1).padStart(5, "0");

    log.debug("eiscpCommandWorkflow: TuneIn preset command=%s mode=%s sequence=NTCTOP -> NTCSELECT -> NLSI%s -> NLSI%s", command, config.networkNavigationMode ?? "modern", menuPosition, presetIndex);
    this.dependencies.publishMetadata({ artist: `Selecting preset ${preset}...`, album: "please wait" }, command);
    await this.dependencies.raw("NTCTOP");
    await delay(menuDelay);
    await this.dependencies.raw("NTCSELECT");
    await delay(menuDelay * 3);
    const openedAt = Date.now();
    const headersBefore = this.avrContext()?.netHeaderCount ?? 0;
    await this.dependencies.raw(`NLSI${menuPosition}`);
    await this.loadTuneInPresets(headersBefore, menuDelay * 2);
    await delay(Math.max(0, menuDelay * 2 - (Date.now() - openedAt)));
    await this.dependencies.raw(`NLSI${presetIndex}`);
  }

  private avrContext(): AvrContext | undefined {
    const { model, host } = this.dependencies.getConfig();
    return model && host ? this.dependencies.avrContexts.get(buildPhysicalAvrId(model, host)) : undefined;
  }

  // My Presets is open now, until the preset is selected. The AVR itself only shows its first ten rows, so when the
  // whole list is not known yet (the preset was played before or during the preload) ask for it here: a later request
  // would have to open My Presets again while the station plays.
  private async loadTuneInPresets(headersBefore: number, openTimeoutMs: number): Promise<void> {
    const context = this.avrContext();
    if (!context || context.tuneInPresets.isComplete() || !this.dependencies.showsTuneInPresets()) return;
    const presets = context.tuneInPresets;

    const isOpen = () => context.netHeaderCount > headersBefore && presets.state().contextTitle === "my presets";
    if (!(await waitUntil(isOpen, openTimeoutMs))) return;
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
      await this.dependencies.raw(`NSV${directService.id.toUpperCase()}0`);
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
    await this.dependencies.raw(`NSV${serviceId.toUpperCase()}0`);
  }
}
