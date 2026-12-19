// Acts on what an AVR reported about itself in its info document (NRI); avrInfoResolver.ts decides what that means.
// A resolved volume scale replaces "auto" in the config and is saved, so it behaves exactly like a value the user
// entered: it is never determined again. An input source list that the AVR cannot provide is saved as "manual" for the
// same reason. The entities carrying these settings are re-registered, since they are part of their entity options,
// and the runtime configs are refreshed so they take effect from the next update on.
import type { AvrContextRegistry } from "./avrContext.js";
import { configPatchFor, resolveAvrInfo, type AvrInfoZoneResolution } from "./avrInfoResolver.js";
import { physicalAvrIdFromEntityId, type AvrConfig, type IntegrationConfig } from "./configConstants.js";
import type { ConfigStore } from "./configManager.js";
import type { EntityPublisher } from "./entityPublisher.js";
import { rememberInputCommands } from "./learnedSimpleCommands.js";
import log from "./loggers.js";

const logSource = "avrInfoApplier:";

export interface AvrInfoApplierDeps {
  configStore: Pick<ConfigStore, "load" | "patchAvr" | "get" | "save">;
  avrContexts: AvrContextRegistry;
  publisher: EntityPublisher;
  // The integration config the driver runs with, and how to replace it after values were stored.
  getConfig: () => IntegrationConfig;
  setConfig: (config: IntegrationConfig) => void;
  refreshZoneRuntimeConfig: (avrConfig: AvrConfig) => void;
  // Whether this reply changed anything (see AvrInfoRefresh).
  noteReply: (physicalAvr: string, changed: boolean) => void;
}

export class AvrInfoApplier {
  constructor(private readonly d: AvrInfoApplierDeps) {}

  apply(entityId: string): void {
    const physicalAVR = physicalAvrIdFromEntityId(entityId);
    const resolution = resolveAvrInfo(this.d.getConfig().avrs ?? [], entityId, this.d.avrContexts);
    if (!resolution) {
      if (physicalAVR) this.d.noteReply(physicalAVR, false);
      return;
    }

    if (resolution.inputsUpdate) {
      log.debug("%s [%s] Input source list 'auto' resolved: %s", logSource, resolution.inputsUpdate.zoneEntry, resolution.inputsUpdate.reason);
    }
    if (resolution.presetsUpdate) {
      const { zoneEntry, names } = resolution.presetsUpdate;
      log.debug("%s [%s] Tuner presets collected from the AVR: %d station(s): %s", logSource, zoneEntry, names.length, names.join(", "));
    }

    // Before the entities below are registered again, so those include the new commands as well.
    if (physicalAVR && rememberInputCommands(this.d.configStore, physicalAVR, this.d.avrContexts.get(physicalAVR).inputs.list())) {
      this.d.setConfig(this.d.configStore.load());
      for (const zone of resolution.zones) this.d.publisher.publishLearnedCommands(zone.avrConfig);
    }

    const changedZones: AvrConfig[] = [];
    let configChanged = false;
    for (const zone of resolution.zones) {
      const stored = this.storeResolvedZoneConfig(zone);
      configChanged ||= stored;

      if (zone.inputsResolved) {
        // Push the AVR spelling directly to already-instantiated entities. Re-registering the available definitions
        // is needed for entities not instantiated yet, but an existing remote entity may otherwise keep the old
        // built-in alias list.
        this.d.publisher.updateInputSourceOptions(zone.avrConfig);
      }
      if (zone.tunerPresets) {
        this.d.publisher.registerTunerPresetsEntity(zone.avrConfig);
        this.d.publisher.updateTunerPresetsOptions(zone.avrConfig, resolution.presetsChanged);
        // A slot the AVR reported before this list arrived can be named now; nothing else selects it again (the AVR
        // reports its slot only on a change or when asked).
        const label = physicalAVR ? this.d.avrContexts.get(physicalAVR).tunerPresets.takeUnresolvedSlotLabel(zone.zoneEntry) : undefined;
        if (label) this.d.publisher.updateTunerPresetsCurrentOption(zone.avrConfig, label);
      }
      if (stored || zone.avrDataChanged) {
        changedZones.push(zone.avrConfig);
      }
    }

    if (physicalAVR) this.d.noteReply(physicalAVR, changedZones.length > 0);
    if (changedZones.length === 0) {
      return;
    }

    if (configChanged) this.d.setConfig(this.d.configStore.load());
    const config = this.d.getConfig();
    for (const changedZone of changedZones) {
      // Register and refresh with the value from the saved config, since that is what is persisted now.
      const updatedConfig = config.avrs?.find((a) => a.ip === changedZone.ip && a.zone === changedZone.zone) ?? changedZone;
      this.d.publisher.registerMediaPlayer(updatedConfig);
      this.d.publisher.registerInputSelector(updatedConfig);
      if (updatedConfig.createRemoteEntity === true) {
        this.d.publisher.registerRemoteEntity(updatedConfig);
      }
      this.d.refreshZoneRuntimeConfig(updatedConfig);
    }
  }

  // Save the config values resolved for one zone, in a single write. Returns true when something was stored.
  private storeResolvedZoneConfig(zone: AvrInfoZoneResolution): boolean {
    const patch = configPatchFor(zone);
    if (!patch) {
      return false;
    }

    const { avrConfig, zoneEntry, volumeScale, disableReportedInputs } = zone;
    const stored = this.d.configStore.patchAvr(avrConfig.ip, avrConfig.zone, patch);
    if (volumeScale) {
      if (stored) {
        log.debug("%s [%s] Volume scale 'auto' resolved to 0-%d: %s", logSource, zoneEntry, volumeScale.scale, volumeScale.reason);
      } else {
        log.warn("%s [%s] Could not store the resolved volume scale 0-%d in the config", logSource, zoneEntry, volumeScale.scale);
      }
    }
    if (disableReportedInputs !== undefined) {
      if (stored) {
        log.debug("%s [%s] AVR-reported input names disabled: %s", logSource, zoneEntry, disableReportedInputs);
      } else {
        log.error("%s [%s] Could not disable AVR-reported input names in the config", logSource, zoneEntry);
      }
    }
    return stored;
  }
}
