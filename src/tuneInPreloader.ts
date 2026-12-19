import type { MediaBrowserServices } from "./mediaBrowserServices.js";
import type { AvrContextRegistry } from "./avrContext.js";
import { EiscpDriver } from "./eiscp.js";
import log from "./loggers.js";
import { delay, toHex } from "./utils.js";
import { getTuneInMenuBrowseState } from "./tuneInMenuStore.js";

const logSource = "tuneInPreloader:";

type PhysicalAvrIdResolver = (entityId: string) => string;

interface PreloadRun {
  stopped: boolean;
}

export class TuneInPreloader {
  // The preload running per AVR; `stopped` ends it at its next command.
  private readonly tuneInPreloadInFlight = new Map<string, PreloadRun>();
  // How many callers keep the preload of an AVR stopped right now (see whileStopped).
  private readonly holds = new Map<string, number>();
  private tuneInListSequence = 0;

  constructor(
    private readonly eiscpInstance: EiscpDriver,
    private readonly resolvePhysicalAvrId: PhysicalAvrIdResolver,
    private readonly avrContexts: AvrContextRegistry,
    private readonly mediaServices: MediaBrowserServices
  ) {}

  private nextTuneInListSequence(): string {
    const sequence = this.tuneInListSequence & 0xffff;
    this.tuneInListSequence = (this.tuneInListSequence + 1) & 0xffff;
    return toHex(sequence, 4);
  }

  // Send one command of a preload and wait for the AVR; does nothing once the preload is stopped.
  private async send(run: PreloadRun, command: string, waitMs: number): Promise<void> {
    if (run.stopped) return;
    await this.eiscpInstance.raw(command);
    await delay(waitMs);
  }

  private async requestTuneInPresetXml(run: PreloadRun): Promise<void> {
    for (const layer of ["02", "01", "03"]) {
      await this.send(run, `NLAL${this.nextTuneInListSequence()}${layer}00000040`, 150);
    }
  }

  // Presets beyond the pages above (more than 64): ask on from the first missing row.
  private async requestMissingPresets(run: PreloadRun, entityId: string, scanDelay: number): Promise<void> {
    const context = this.avrContexts.forEntity(entityId);
    if (!context) return;
    const layer = toHex(context.tuneInMenu.nlsLayerNumber || 2, 2);
    for (let previous = -1; !run.stopped;) {
      const row = context.tuneInPresets.nextMissingRow();
      if (row === undefined || row === previous) return;
      previous = row;
      await this.send(run, `NLAL${this.nextTuneInListSequence()}${layer}${toHex(row, 4)}03E7`, scanDelay);
    }
  }

  private async requestLegacyTuneInPresetXml(run: PreloadRun, entityId: string, scanDelay: number): Promise<void> {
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
        await this.send(run, `NLAL${this.nextTuneInListSequence()}${layer}${toHex(count, 4)}03E7`, scanDelay);
        const updatedCount = this.mediaServices.getTuneInPresetCount(entityId);
        if (updatedCount > count) break;
      }
    }
  }

  async preloadTuneInPresets(entityId: string): Promise<void> {
    const presets = this.avrContexts.forEntity(entityId)?.tuneInPresets;
    const work = () => this.preload(entityId);
    await (presets ? presets.whileCollecting(work) : work());
  }

  private async preload(entityId: string): Promise<void> {
    const physicalAvrId = this.resolvePhysicalAvrId(entityId);
    if (this.tuneInPreloadInFlight.has(physicalAvrId) || this.holds.has(physicalAvrId) || this.mediaServices.hasTuneInPresets(entityId)) {
      return;
    }

    const run: PreloadRun = { stopped: false };
    this.tuneInPreloadInFlight.set(physicalAvrId, run);
    const menuDelay = this.eiscpInstance.eiscpConfig?.netMenuDelay ?? 2500;
    const myPresetsPosition = String(this.eiscpInstance.eiscpConfig?.tuneinPresetPosition ?? 1).padStart(5, "0");
    const scanDelay = Math.max(200, Math.min(menuDelay || 0, 1000));

    try {
      const navigationMode = this.eiscpInstance.eiscpConfig?.networkNavigationMode ?? "modern";
      log.info("%s [%s] preloading TuneIn My Presets (mode=%s, position %s)", logSource, entityId, navigationMode, myPresetsPosition);
      this.mediaServices.setTuneInBrowseContext(entityId, "My Presets");
      const legacy = this.eiscpInstance.eiscpConfig?.networkNavigationMode === "legacy";
      if (!legacy) {
        await this.send(run, "NTCTOP", menuDelay);
        await this.send(run, "NTCSELECT", menuDelay * 3);
      } else {
        // Legacy receivers need time to finish entering the NET/TuneIn menu
        // after source selection. The modern TOP/SELECT sequence used to
        // provide this delay implicitly.
        await delay(Math.max(scanDelay, menuDelay * 3));
      }
      await this.send(run, `NLSI${myPresetsPosition}`, legacy ? Math.max(scanDelay, menuDelay * 3) : scanDelay);
      if (legacy) await this.requestLegacyTuneInPresetXml(run, entityId, scanDelay);
      else await this.requestTuneInPresetXml(run);
      await this.requestMissingPresets(run, entityId, scanDelay);
      if (run.stopped) {
        log.info("%s [%s] preload stopped, a preset is being played", logSource, entityId);
        return;
      }
      await delay(scanDelay);

      const lastCount = this.mediaServices.getTuneInPresetCount(entityId);
      if (lastCount > 0) {
        log.info("%s [%s] harvested %d TuneIn preset(s) from NLAL", logSource, entityId, lastCount);
      }
    } catch (err) {
      log.warn("%s [%s] failed to preload TuneIn My Presets: %s", logSource, entityId, err);
    } finally {
      this.tuneInPreloadInFlight.delete(physicalAvrId);
    }
  }

  // Run `play` while no preload sends commands to this AVR: both walk the same menu, so a preload in between makes a
  // preset's line numbers apply to another list. Stops a running preload (`play` is told whether there was one) and
  // keeps a new one from starting meanwhile, as the AVR reports TuneIn again while the preset is being selected.
  async whileStopped<T>(entityId: string, play: (wasPreloading: boolean) => Promise<T>): Promise<T> {
    const physicalAvrId = this.resolvePhysicalAvrId(entityId);
    const run = this.tuneInPreloadInFlight.get(physicalAvrId);
    if (run) run.stopped = true;
    this.holds.set(physicalAvrId, (this.holds.get(physicalAvrId) ?? 0) + 1);
    try {
      const presets = this.avrContexts.forEntity(entityId)?.tuneInPresets;
      const work = () => play(run !== undefined);
      return await (presets ? presets.whileCollecting(work) : work());
    } finally {
      const remaining = this.holds.get(physicalAvrId)! - 1;
      if (remaining > 0) this.holds.set(physicalAvrId, remaining);
      else this.holds.delete(physicalAvrId);
    }
  }
}
