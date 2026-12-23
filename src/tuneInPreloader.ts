import type { MediaBrowserServices } from "./mediaBrowserServices.js";
import type { AvrContextRegistry } from "./avrContext.js";
import { EiscpDriver } from "./eiscp.js";
import log from "./loggers.js";
import { NavigationStopped } from "./netMenuControl.js";
import { netListTimeout, openTuneInMyPresets } from "./eiscpCommandWorkflow.js";
import { delay, toHex } from "./utils.js";
import { getTuneInMenuBrowseState } from "./tuneInMenuStore.js";

const logSource = "tuneInPreloader:";

export class TuneInPreloader {
  private tuneInListSequence = 0;

  constructor(
    private readonly eiscpInstance: EiscpDriver,
    private readonly avrContexts: AvrContextRegistry,
    private readonly mediaServices: MediaBrowserServices
  ) {}

  private nextTuneInListSequence(): string {
    const sequence = this.tuneInListSequence & 0xffff;
    this.tuneInListSequence = (this.tuneInListSequence + 1) & 0xffff;
    return toHex(sequence, 4);
  }

  // Send one command and wait for the AVR.
  private async send(command: string, waitMs: number): Promise<void> {
    await this.eiscpInstance.raw(command);
    await delay(waitMs);
  }

  private async requestTuneInPresetXml(): Promise<void> {
    for (const layer of ["02", "01", "03"]) {
      await this.send(`NLAL${this.nextTuneInListSequence()}${layer}00000040`, 150);
    }
  }

  // Presets beyond the pages above (more than 64): ask on from the first missing row.
  private async requestMissingPresets(entityId: string, scanDelay: number): Promise<void> {
    const context = this.avrContexts.forEntity(entityId);
    if (!context) return;
    const layer = toHex(context.tuneInMenu.nlsLayerNumber || 2, 2);
    for (let previous = -1; ;) {
      const row = context.tuneInPresets.nextMissingRow();
      if (row === undefined || row === previous) return;
      previous = row;
      await this.send(`NLAL${this.nextTuneInListSequence()}${layer}${toHex(row, 4)}03E7`, scanDelay);
    }
  }

  private async requestLegacyTuneInPresetXml(entityId: string, scanDelay: number): Promise<void> {
    const state = getTuneInMenuBrowseState(entityId, this.avrContexts);
    if (!state) return;

    const knownLayer = state.nlsLayerNumber;
    const layers = knownLayer > 0 ? [knownLayer, knownLayer - 1, knownLayer + 1].filter((layer) => layer > 0).map((layer) => toHex(layer, 2)) : ["02", "01", "03"];
    let previousCount = -1;

    // Legacy NLS only contains the ten visible rows. Continue with NLAL from
    // the number already collected, just like the legacy full-menu browser.
    for (let attempt = 0; attempt < 10; attempt++) {
      const count = this.mediaServices.getTuneInPresetCount(entityId);
      if (count === previousCount) break;
      previousCount = count;

      for (const layer of layers) {
        await this.send(`NLAL${this.nextTuneInListSequence()}${layer}${toHex(count, 4)}03E7`, scanDelay);
        const updatedCount = this.mediaServices.getTuneInPresetCount(entityId);
        if (updatedCount > count) break;
      }
    }
  }

  // Through the NET top list, not by selecting TuneIn as a service: the preload starts once the AVR reports TuneIn in
  // use, and leaves it as it is.
  private async openMyPresets(entityId: string, myPresetsPosition: string, menuDelay: number): Promise<boolean> {
    const context = this.avrContexts.forEntity(entityId);
    if (!context) return false;
    const notShown = await openTuneInMyPresets(context, (command, onSent) => this.eiscpInstance.raw(command, onSent), myPresetsPosition, netListTimeout(menuDelay));
    if (!notShown) return true;
    context.netMenu.assertCurrent();
    log.warn("%s [%s] TuneIn presets not preloaded: the AVR did not show %s", logSource, entityId, notShown);
    return false;
  }

  // Only while nothing else uses the AVR's NET menu; any action of the user stops it (see netMenuControl.ts).
  async preloadTuneInPresets(entityId: string): Promise<void> {
    const context = this.avrContexts.forEntity(entityId);
    if (!context || this.mediaServices.hasTuneInPresets(entityId)) return;
    await context.netMenu.runInBackground("TuneIn preset preload", () => context.tuneInPresets.whileCollecting(() => this.preload(entityId)));
  }

  private async preload(entityId: string): Promise<void> {
    const menuDelay = this.eiscpInstance.eiscpConfig?.netMenuDelay ?? 2500;
    const myPresetsPosition = String(this.eiscpInstance.eiscpConfig?.tuneinPresetPosition ?? 1).padStart(5, "0");
    const scanDelay = Math.max(200, Math.min(menuDelay || 0, 1000));

    try {
      const navigationMode = this.eiscpInstance.eiscpConfig?.networkNavigationMode ?? "modern";
      log.info("%s [%s] preloading TuneIn My Presets (mode=%s, position %s)", logSource, entityId, navigationMode, myPresetsPosition);
      this.mediaServices.setTuneInBrowseContext(entityId, "My Presets");
      const legacy = this.eiscpInstance.eiscpConfig?.networkNavigationMode === "legacy";
      if (!legacy) {
        if (!(await this.openMyPresets(entityId, myPresetsPosition, menuDelay))) return;
        await this.requestTuneInPresetXml();
      } else {
        // Legacy receivers need time to finish entering the NET/TuneIn menu
        // after source selection. The modern TOP/SELECT sequence used to
        // provide this delay implicitly.
        await delay(Math.max(scanDelay, menuDelay * 3));
        await this.send(`NLSI${myPresetsPosition}`, Math.max(scanDelay, menuDelay * 3));
        await this.requestLegacyTuneInPresetXml(entityId, scanDelay);
      }
      await this.requestMissingPresets(entityId, scanDelay);
      await delay(scanDelay);

      const lastCount = this.mediaServices.getTuneInPresetCount(entityId);
      if (lastCount > 0) {
        log.info("%s [%s] harvested %d TuneIn preset(s) from NLAL", logSource, entityId, lastCount);
      }
    } catch (err) {
      if (err instanceof NavigationStopped) throw err;
      log.warn("%s [%s] failed to preload TuneIn My Presets: %s", logSource, entityId, err);
    }
  }
}
