// Focused responsibility: Handle auto-discovery and configuration persistence
import { validateAvrPayload } from "./configValidation.js";
import { AvrContextRegistry } from "./avrContext.js";
import EiscpDriver from "./eiscp.js";
import { EMPTY_CONFIG_SOURCE, type ConfigStore } from "./configManager.js";
import { type AvrConfig, type AvrZone, AVR_DEFAULTS, type IntegrationConfig } from "./configConstants.js";
import { DISCOVER_LISTENING_MODE, INTEGRATION_PREFERRED_LISTENING_MODE, getKnownListeningModes } from "./listeningModePreferences.js";
import log, { setLogLevel } from "./loggers.js";
import { type ParsedManualConfig } from "./manualConfigParser.js";
import { getInputSourceAliases, DONT_INCLUDE_INPUT_SOURCE, DISCOVERED_INPUT_SOURCE, getKnownInputSources } from "./inputSourcePreferences.js";
import type { InputSourceSettings } from "./configConstants.js";

const logSource = "configPersistenceManager:";

export interface OnConfigSavedCallback {
  (): Promise<void>;
}

export class ConfigPersistenceManager {
  constructor(
    private onConfigSaved: OnConfigSavedCallback,
    private readonly configStore: Pick<ConfigStore, "get" | "save" | "addAvr">
  ) {}

  async performAutoDiscovery(): Promise<{ success: boolean; model?: string; host?: string; port?: number }> {
    try {
      // Discovery only: its own registry, so nothing it parses reaches the running driver's state.
      const e = new EiscpDriver(undefined, new AvrContextRegistry(), EMPTY_CONFIG_SOURCE);
      const hosts = await e.discover({ address: "255.255.255.255", timeout: 3, devices: 1 });
      if (!hosts || hosts.length === 0) {
        return { success: false };
      }
      const found = hosts[0];
      return {
        success: true,
        model: found.model,
        host: found.host,
        port: Number(found.port) || AVR_DEFAULTS.port
      };
    } catch (err) {
      log.debug("%s Auto-discovery failed, setup will continue without discovered AVR details: %s", logSource, err);
      return { success: false };
    }
  }

  async saveDiscoveredAvr(discovered: { model: string; host: string; port: number }, parsedConfig: ParsedManualConfig): Promise<void> {
    const listeningModePreferences = parsedConfig.listeningModePreferences ?? {};
    const discoveredAvr: Partial<AvrConfig> = {
      model: discovered.model,
      ip: discovered.host,
      port: discovered.port,
      zone: "main",
      volumeDisplay: parsedConfig.volumeDisplayValue,
      entityNameStyle: parsedConfig.entityNameStyleValue,
      createRemoteEntity: parsedConfig.createRemoteEntityValue,
      createTunerPresets: parsedConfig.createTunerPresetsValue,
      createDiracSelectEntity: parsedConfig.createDiracSelectEntityValue,
      createNumberEntities: parsedConfig.createNumberEntitiesValue,
      tuneinMenuStyle: parsedConfig.tuneinMenuStyleValue,
      networkNavigationMode: parsedConfig.networkNavigationModeValue,
      useAvrReportedInputs: parsedConfig.useAvrReportedInputsValue,
      inputSourceLayout: parsedConfig.inputSourceLayoutValue,
      networkInputMarker: parsedConfig.networkInputMarkerValue,
      idInputSources: this.buildInputSources(parsedConfig, undefined, discovered.host)
    };

    // Use parseSelectOptions which handles the 'none' sentinel (-> null = don't create entity) and 'all'/empty (-> "all" = show all)
    discoveredAvr.listeningModes = this.buildListeningModes(listeningModePreferences, parsedConfig.listeningModeNames);

    this.configStore.addAvr(discoveredAvr);
    this.configStore.save({ logLevel: parsedConfig.logLevelValue });
    setLogLevel(parsedConfig.logLevelValue);
    await this.onConfigSaved();
  }

  async saveManualConfiguration(parsedConfig: ParsedManualConfig): Promise<{ errors: string[]; success: boolean }> {
    const listeningModePreferences = parsedConfig.listeningModePreferences ?? {};
    const basePayload = {
      model: parsedConfig.modelName,
      ip: parsedConfig.ipVal,
      port: parsedConfig.portNum,
      queueThreshold: parsedConfig.queueThresholdValue,
      albumArtURL: parsedConfig.albumArtURLValue,
      listeningModes: this.buildListeningModes(listeningModePreferences, parsedConfig.listeningModeNames, parsedConfig.modelName, parsedConfig.ipVal),
      volumeScale: parsedConfig.volumeScaleValue,
      volumeScaleDiscovered: parsedConfig.volumeScaleDiscoveredValue,
      useAvrReportedInputs: parsedConfig.useAvrReportedInputsValue,
      inputSourceLayout: parsedConfig.inputSourceLayoutValue,
      networkInputMarker: parsedConfig.networkInputMarkerValue,
      idInputSources: this.buildInputSources(parsedConfig, parsedConfig.modelName, parsedConfig.ipVal),
      volumeDisplay: parsedConfig.volumeDisplayValue,
      adjustVolumeDispl: parsedConfig.adjustVolumeDisplValue,
      entityNameStyle: parsedConfig.entityNameStyleValue,
      createSensors: parsedConfig.createSensorsValue,
      createTunerPresets: parsedConfig.createTunerPresetsValue,
      createRemoteEntity: parsedConfig.createRemoteEntityValue,
      createDiracSelectEntity: parsedConfig.createDiracSelectEntityValue,
      createNumberEntities: parsedConfig.createNumberEntitiesValue,
      netMenuDelay: parsedConfig.netMenuDelayValue,
      networkNavigationMode: parsedConfig.networkNavigationModeValue,
      tuneinPresetPosition: parsedConfig.tuneinPresetPositionValue,
      tuneinMenuStyle: parsedConfig.tuneinMenuStyleValue
    };

    const zones: AvrZone[] = ["main"];
    if (parsedConfig.zoneCountValue >= 2) zones.push("zone2");
    if (parsedConfig.zoneCountValue >= 3) zones.push("zone3");
    if (parsedConfig.zoneCountValue >= 4) zones.push("zone4");

    const errors: string[] = [];
    const normalizedAvrs: AvrConfig[] = [];

    for (const zone of zones) {
      const res = validateAvrPayload({ ...basePayload, zone });
      if (res.errors.length > 0) {
        errors.push(`zone ${zone}: ${res.errors.join("; ")}`);
      } else {
        normalizedAvrs.push(res.normalized!);
      }
    }

    if (errors.length > 0) {
      return { errors, success: false };
    }

    for (const avrCfg of normalizedAvrs) {
      this.configStore.addAvr(avrCfg);
    }

    this.configStore.save({ logLevel: parsedConfig.logLevelValue });
    setLogLevel(parsedConfig.logLevelValue);
    await this.onConfigSaved();
    return { errors: [], success: true };
  }

  private buildListeningModes(
    preferences: Record<string, string>,
    names: Record<string, string>,
    model?: string,
    ip?: string
  ): Record<string, { name: string; setting: string; contexts?: import("./configConstants.js").ListeningModeContext[] }> {
    const existing = this.configStore.get().avrs?.find((avr) => avr.model === model && avr.ip === ip)?.listeningModes ?? {};
    const rebuilt = Object.fromEntries(
      getKnownListeningModes().map((mode) => {
        const existingMode = existing[mode.code];
        return [
          mode.code,
          {
            // Keep the AVR-discovered name when the user selects "discover" again. The
            // setting controls whether the learned value is used; replacing its
            // name here would erase the learned mode during setup reconfiguration.
            // Setup labels may summarize multiple detected context names. Never persist that
            // summary as the primary AVR name; keep the real learned name instead.
            name: existingMode?.contexts?.length ? existingMode.contexts[existingMode.contexts.length - 1].name : (names[mode.code] ?? existingMode?.name ?? mode.aliases[0]),
            setting: preferences[mode.code] ?? existingMode?.setting ?? (mode.aliases[0] === "straight-decode" ? INTEGRATION_PREFERRED_LISTENING_MODE : DISCOVER_LISTENING_MODE),
            ...(existingMode?.contexts ? { contexts: existingMode.contexts } : {})
          }
        ];
      })
    );
    for (const [code, entry] of Object.entries(existing)) {
      if (!rebuilt[code]) rebuilt[code] = entry;
    }
    return rebuilt;
  }

  private buildInputSources(parsed: ParsedManualConfig, model?: string, ip?: string): InputSourceSettings {
    const existing = this.configStore.get().avrs?.find((avr) => avr.model === model && avr.ip === ip)?.idInputSources ?? {};
    const reported = new Map((parsed.inputSources ?? []).map((input) => [input.id.toUpperCase(), input.name]));
    const ids = new Set([...getKnownInputSources().map((source) => source.id), ...Object.keys(parsed.idInputSources ?? {}), ...reported.keys()]);
    const result: InputSourceSettings = {};
    for (const id of ids) {
      const aliases = getInputSourceAliases(id);
      const name = reported.get(id) ?? existing[id]?.name ?? aliases[0];
      if (!name) continue;
      const selected =
        parsed.idInputSources?.[id]?.setting ??
        existing[id]?.setting ??
        // A discovered AVR name is the default choice for sources the AVR actually
        // reported. Sources known to the integration but absent from that report
        // must remain excluded; otherwise saving setup adds legacy names back into
        // the selector alongside the learned AVR names.
        (parsed.inputSourceDiscoveryAvailable && (parsed.inputSources?.length ?? 0) > 0
          ? reported.has(id)
            ? DISCOVERED_INPUT_SOURCE
            : DONT_INCLUDE_INPUT_SOURCE
          : (aliases[0] ?? DONT_INCLUDE_INPUT_SOURCE));
      result[id] = { name, setting: selected || DISCOVERED_INPUT_SOURCE };
    }
    return result;
  }

  async restoreConfiguration(normalizedConfig: Partial<IntegrationConfig>): Promise<void> {
    this.configStore.save(normalizedConfig);
    await this.onConfigSaved();
  }

  async deleteConfiguration(): Promise<void> {
    // Trigger the callback which is expected to clear config
    await this.onConfigSaved();
  }
}
