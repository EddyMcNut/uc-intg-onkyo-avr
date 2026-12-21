import type { ConfigStore } from "./configManager.js";
import type { MediaBrowser } from "./mediaBrowser.js";
import * as uc from "@unfoldedcircle/integration-api";
import { SelectAttributes } from "@unfoldedcircle/integration-api";
import { IntegrationConfig, buildEntityId, buildPhysicalAvrId, physicalAvrIdFromEntityId } from "./configConstants.js";
import { volumeReport } from "./volumeConversion.js";
import { resolveCanonicalInputSource, resolveInputSourceId } from "./inputSourceResolver.js";
import type { AvrContextRegistry } from "./avrContext.js";
import { EiscpDriver } from "./eiscp.js";
import { getCompatibleListeningModes } from "./listeningModeFilters.js";
import { classifyAudioFormat, formatAudioTypeName } from "./audioFormatClassifier.js";
import log, { getLogLevel } from "./loggers.js";
import { ZoneAgnosticUpdateProcessor } from "./zoneAgnosticUpdateProcessor.js";
import { NUMBER_SUFFIX, SELECT_SUFFIXES, SENSOR_SUFFIXES } from "./sensorSuffixes.js";
import { diracServiceKeyToOption } from "./diracSelect.js";
import { AV_INFO_REQUERY_DELAY, AV_INFO_REQUERY_MAX, AV_INFO_REQUERY_PLAYBACK_DELAY } from "./constants.js";
import type { AvrStateApi } from "./types.js";
import { findLearnedListeningModeName, getLearnedListeningModes, learnListeningMode } from "./learnedListeningModeStore.js";
import {
  DISCOVERED_LISTENING_MODE,
  DISCOVER_LISTENING_MODE,
  DONT_INCLUDE_LISTENING_MODE,
  INTEGRATION_PREFERRED_LISTENING_MODE,
  displayListeningModeName,
  getKnownListeningModes,
  resolveListeningModes
} from "./listeningModePreferences.js";
import { displayInputSourceOption } from "./inputSourcePresentation.js";
import { LATE_NIGHT_COMMAND, SOUND_SELECTS, SOUND_SWITCHES, lateNightOptionsFor, optionLabels, soundSettingUpdate, soundSettingDiscoveryPatch } from "./soundSettings.js";
import { BLUETOOTH_TX_COMMAND, BLUETOOTH_TX_OPTIONS, type BluetoothTxSetting } from "./bluetoothTransmitter.js";

const logSource = "commandReceiver:";

type AvrUpdateEvent = {
  command: string;
  argument: string | number | Record<string, string>;
  zone: string;
  iscpCommand: string;
  host: string;
  port: number;
  model: string;
};

type ZoneAgnosticHandler = (avrUpdates: AvrUpdateEvent, entityId: string, eventZone: string) => Promise<void>;

// Extract metadata from union argument type for clarity; returns null if not an object
function extractMetadataArgument(arg: string | number | Record<string, string>): Record<string, string> | null {
  return typeof arg === "object" && arg !== null ? (arg as Record<string, string>) : null;
}

export class CommandReceiver {
  private driver: uc.IntegrationAPI;
  private config: IntegrationConfig;
  private eiscpInstance: EiscpDriver;
  private avrPreset: string = "unknown";
  private driverVersion: string;
  private avrStateApi: AvrStateApi;
  private zoneAgnosticProcessor: ZoneAgnosticUpdateProcessor;
  private zoneAgnosticHandlers: Record<string, ZoneAgnosticHandler>;
  private avInfoRequeryTimer: ReturnType<typeof setTimeout> | null = null;
  // The last IFA (audio) and IFV (video) report, and the re-queries each one caused in a row (see noteAvInfoReport).
  private lastAvInfoReport: Partial<Record<AvInfoKind, string>> = {};
  private avInfoRequeryCount: Record<AvInfoKind, number> = { audio: 0, video: 0 };
  // The last audio input format and NET playback status the AVR reported (see the NST handler).
  private lastAudioInputValue = "";
  private lastPlayback = "";
  private onAvrInfo?: (entityId: string) => void;
  private readonly pendingListeningModeCodes = new Map<string, string>();

  constructor(
    driver: uc.IntegrationAPI,
    config: IntegrationConfig,
    eiscpInstance: EiscpDriver,
    avrStateApi: AvrStateApi,
    private readonly avrContexts: AvrContextRegistry,
    mediaBrowser: MediaBrowser,
    private readonly configStore: Pick<ConfigStore, "get" | "save" | "patchAvr">,
    driverVersion: string = "unknown",
    onAvrInfo?: (entityId: string) => void,
    // The AVR reported a listening mode name that was not known yet.
    private readonly onListeningModeLearned?: (entityId: string) => void,
    // A sound setting on "auto" was found on the AVR and stored as discovered: its entity is to be created.
    private readonly onSoundSettingDiscovered?: (entityId: string, command: string) => void
  ) {
    this.driver = driver;
    this.config = config;
    this.eiscpInstance = eiscpInstance;
    this.avrStateApi = avrStateApi;
    this.driverVersion = driverVersion;
    this.onAvrInfo = onAvrInfo;
    this.zoneAgnosticProcessor = new ZoneAgnosticUpdateProcessor(driver, config, eiscpInstance, avrStateApi, avrContexts, mediaBrowser.services, configStore);
    this.zoneAgnosticHandlers = {
      IFA: async (avrUpdates, entityId, eventZone) => {
        const argument = avrUpdates.argument as Record<string, string> | undefined;
        this.learnListeningModeFromIfa(entityId, argument);
        // IFA handler invokes audio format callback for listening mode updates when format changes
        await this.zoneAgnosticProcessor.handleIfa(entityId, eventZone, argument, async (zoneEntityId, audioInputValue) => {
          await this.updateListeningModeOptionsForAudioFormat(zoneEntityId, audioInputValue, argument?.inputChannels);
          await this.updateLateNightOptions(zoneEntityId, audioInputValue);
        });
        this.updateListeningModeCurrentOptionFromIfa(entityId, argument);
        const audioInputValue = argument?.audioInputValue ?? "";
        this.lastAudioInputValue = audioInputValue;
        this.noteAvInfoReport("audio", avrUpdates.iscpCommand, isTransientAudioFormat(audioInputValue), eventZone);
      },
      DSN: async (avrUpdates, entityId, eventZone) => {
        await this.zoneAgnosticProcessor.handleDsn(entityId, avrUpdates.argument.toString(), eventZone);
      },
      NLT: async (avrUpdates, entityId, eventZone) => {
        await this.zoneAgnosticProcessor.handleNlt(entityId, avrUpdates.argument.toString(), eventZone);
      },
      NST: async (avrUpdates, entityId, eventZone) => {
        const playback = avrUpdates.argument.toString();
        await this.zoneAgnosticProcessor.handleNst(entityId, playback);
        // A network service reports the audio input as 'N/A' until its stream plays, and sends no IFA by itself when
        // it starts (TuneIn: 'N/A' at the input switch, 'NETWORK' ~0.4 s after NST turned to playing). The re-queries
        // after the switch may be used up by then (a station chosen later), so the start of playback allows new ones.
        if (playback === "playing" && this.lastPlayback !== "playing" && isTransientAudioFormat(this.lastAudioInputValue)) {
          this.resetAvInfoRequery();
          this.scheduleAvInfoRequery("audio", eventZone, AV_INFO_REQUERY_PLAYBACK_DELAY);
        }
        this.lastPlayback = playback;
      },
      NLT_CONTEXT: async (avrUpdates, entityId) => {
        await this.zoneAgnosticProcessor.handleNltContext(entityId, avrUpdates.argument.toString());
      },
      NLS: async (avrUpdates, entityId) => {
        await this.zoneAgnosticProcessor.handleNls(entityId, avrUpdates.argument.toString());
      },
      NLA: async (avrUpdates, entityId) => {
        await this.zoneAgnosticProcessor.handleNla(entityId, avrUpdates.argument.toString());
      },
      FLD: async (avrUpdates, entityId, eventZone) => {
        await this.zoneAgnosticProcessor.handleFld(entityId, avrUpdates.argument.toString(), eventZone);
      },
      NTM: async (avrUpdates, entityId) => {
        await this.zoneAgnosticProcessor.handleNtm(entityId, avrUpdates.argument.toString());
      },
      metadata: async (avrUpdates, entityId) => {
        const metadata = extractMetadataArgument(avrUpdates.argument);
        await this.zoneAgnosticProcessor.handleMetadata(entityId, metadata);
      },
      // The NRI payload is already parsed and stored by the command parser. All that is left is to
      // let the driver act on what the AVR reported (e.g. the maximum display volume) and to
      // re-render, so the entity picks up presets, zones and services without another AVR query.
      "avr-info": async (_avrUpdates, entityId) => {
        this.onAvrInfo?.(entityId);
      }
    };
  }

  public updateConfig(config: IntegrationConfig): void {
    this.config = config;
    this.zoneAgnosticProcessor.updateConfig(config);
  }

  private learnListeningModeFromIfa(entityId: string, argument: Record<string, string> | undefined): void {
    if (!argument?.listeningMode || !argument.inputSource || !argument.audioInputValue) return;
    const rawAudio = argument.audioInputValue.trim().toLowerCase();
    if (["n/a", "unknown", "---"].includes(rawAudio)) return;
    const code =
      this.pendingListeningModeCodes.get(entityId) ?? getKnownListeningModes().find((mode) => mode.aliases.some((alias) => alias.toLowerCase() === argument.listeningMode.toLowerCase()))?.code;
    if (!code) return;

    const audioFormat = formatAudioTypeName(classifyAudioFormat(argument.audioInputValue));
    const source = this.avrStateApi.getSource(entityId) || argument.inputSource;
    const changed = learnListeningMode(this.configStore, entityId, { code, name: argument.listeningMode, source, audioFormat, inputChannels: argument.inputChannels });
    if (changed) {
      log.info("%s [%s] learned listening mode %s = %s for source %s / format %s", logSource, entityId, code, argument.listeningMode, source, audioFormat);
      this.onListeningModeLearned?.(entityId);
    }
  }

  private async updateListeningModeOptionsForAudioFormat(zoneEntityId: string, audioInputValue: string, inputChannels?: string): Promise<void> {
    const audioFormatType = formatAudioTypeName(classifyAudioFormat(audioInputValue));
    const formatChanged = this.avrStateApi.setAudioFormat(zoneEntityId, audioFormatType);

    const selectEntityId = `${zoneEntityId}_listening_mode`;
    const compatibleModes = getCompatibleListeningModes(audioFormatType);
    const source = this.avrStateApi.getSource(zoneEntityId);
    const learned = getLearnedListeningModes(this.configStore, zoneEntityId, source, audioFormatType, inputChannels);
    if (!formatChanged && learned.length === 0) {
      return;
    }

    const cfgAvr = this.config.avrs ? this.config.avrs.find((a) => buildEntityId(a.model, a.ip, a.zone) === zoneEntityId) : undefined;
    if (cfgAvr?.listeningModes) {
      const options = resolveListeningModes(cfgAvr.listeningModes, learned);
      log.info("%s [%s] using listeningModes (%d entries)", logSource, zoneEntityId, options.length);
      this.driver.updateEntityAttributes(selectEntityId, { [SelectAttributes.Options]: options });
      return;
    }

    if (learned.length > 0) {
      log.info("%s [%s] using %d learned listening mode(s) for source %s / format %s%s", logSource, zoneEntityId, learned.length, source, audioFormatType, inputChannels ? ` / ${inputChannels}` : "");
      this.driver.updateEntityAttributes(selectEntityId, {
        [SelectAttributes.Options]: learned.map((mode) => mode.name).sort((a, b) => a.localeCompare(b))
      });
      return;
    }

    if (!formatChanged || !compatibleModes) return;

    const allModes = getKnownListeningModes().map((mode) => displayListeningModeName(mode.aliases[0]));
    const filteredOptions = allModes.filter((mode) => compatibleModes.includes(mode)).sort();

    log.info("%s [%s] updating listening mode options for format: %s (%d modes)", logSource, zoneEntityId, audioFormatType, filteredOptions.length);
    this.driver.updateEntityAttributes(selectEntityId, {
      [SelectAttributes.Options]: filteredOptions
    });
  }

  private updateListeningModeCurrentOptionFromIfa(entityId: string, argument: Record<string, string> | undefined): void {
    if (!argument?.listeningMode || ["n/a", "unknown", "---"].includes(argument.listeningMode.trim().toLowerCase())) return;
    const code = this.pendingListeningModeCodes.get(entityId);
    const physicalAvr = physicalAvrIdFromEntityId(entityId);
    const cfgAvr = this.config.avrs?.find((avr) => buildPhysicalAvrId(avr.model, avr.ip) === physicalAvr);
    const configured = code ? cfgAvr?.listeningModes?.[code]?.setting : undefined;
    const current =
      configured === INTEGRATION_PREFERRED_LISTENING_MODE
        ? displayListeningModeName(getKnownListeningModes().find((mode) => mode.code === code)?.aliases[0] ?? argument.listeningMode)
        : configured && ![DISCOVER_LISTENING_MODE, DISCOVERED_LISTENING_MODE, DONT_INCLUDE_LISTENING_MODE, "disable"].includes(configured)
          ? configured
          : argument.listeningMode;
    this.driver.updateEntityAttributes(`${entityId}_listening_mode`, { [SelectAttributes.CurrentOption]: current });
  }

  // Ask for audio and video info once more, a few seconds after either of them changed or while the audio format is
  // transient. While the signal switches, the AVR reports values that are not final ('N/A', a resolution of
  // "4K(0x0)"), audio and video settle at different moments, and it does not report the final values by itself.
  // A report that changes nothing ends it. At most AV_INFO_REQUERY_MAX in a row for audio and for video: a format that
  // stays transient (a NET source that is not playing) is the final value. An input change, a listening-mode change or
  // the start of playback allows new re-queries.
  // Only events schedule it (a report, the start of playback): no timer repeats by itself.
  private noteAvInfoReport(kind: AvInfoKind, report: string, transient: boolean, zone: string): void {
    const changed = this.lastAvInfoReport[kind] !== report;
    this.lastAvInfoReport[kind] = report;
    if (changed || transient) this.scheduleAvInfoRequery(kind, zone);
    else if (!this.avInfoRequeryTimer) this.avInfoRequeryCount[kind] = 0;
  }

  private scheduleAvInfoRequery(kind: AvInfoKind, zone: string, delayMs = AV_INFO_REQUERY_DELAY): void {
    if (this.avInfoRequeryTimer) {
      clearTimeout(this.avInfoRequeryTimer);
    } else if (this.avInfoRequeryCount[kind] >= AV_INFO_REQUERY_MAX) {
      log.debug("%s [%s] %s info not settled after %d re-queries, not re-querying again", logSource, zone, kind, AV_INFO_REQUERY_MAX);
      return;
    } else {
      this.avInfoRequeryCount[kind]++;
    }

    this.avInfoRequeryTimer = setTimeout(async () => {
      this.avInfoRequeryTimer = null;
      try {
        log.info("%s [%s] re-querying AV info (%s changed or not final)", logSource, zone, kind);
        await this.eiscpInstance.command({ zone, command: "audio-information", args: "query" });
        await this.eiscpInstance.command({ zone, command: "video-information", args: "query" });
      } catch (err) {
        log.warn("%s Failed to re-query AV info: %s", logSource, err);
      }
    }, delayMs);
  }

  // Also forgets the last reports, so the first ones after an input or listening-mode change count as changed and are
  // checked once more: the AVR can still answer with the old format right after such a change.
  private resetAvInfoRequery(): void {
    if (this.avInfoRequeryTimer) {
      clearTimeout(this.avInfoRequeryTimer);
      this.avInfoRequeryTimer = null;
    }
    this.avInfoRequeryCount = { audio: 0, video: 0 };
    this.lastAvInfoReport = {};
  }

  private async dispatchZoneAgnosticCommand(avrUpdates: AvrUpdateEvent, entityId: string, eventZone: string): Promise<boolean> {
    const handler = this.zoneAgnosticHandlers[avrUpdates.command];
    if (handler) {
      await handler(avrUpdates, entityId, eventZone);
      return true;
    }

    if (ZoneAgnosticUpdateProcessor.isZoneAgnosticCommand(avrUpdates.command)) {
      log.warn("%s [%s] command '%s' is declared zone-agnostic but has no dispatch handler", logSource, entityId, avrUpdates.command);
      return true;
    }

    return false;
  }

  async maybeUpdateImage(entityId: string, force: boolean = false) {
    await this.zoneAgnosticProcessor.maybeUpdateImage(entityId, force);
  }

  private async handleSystemPower(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const powerState = avrUpdates.argument === "on" ? uc.MediaPlayerStates.On : uc.MediaPlayerStates.Standby;
    log.info("%s ** Onkyo/Pioneer/Integra AVR custom integration version %s **", logSource, this.driverVersion);
    log.info("%s [%s] power set to: %s (log level: %s)", logSource, entityId, powerState, getLogLevel());
    this.avrStateApi.setPowerState(entityId, avrUpdates.argument as string, this.driver);
    if (avrUpdates.argument !== "on") {
      for (const suffix of SENSOR_SUFFIXES) {
        this.driver.updateEntityAttributes(`${entityId}${suffix}`, {
          [uc.SensorAttributes.Value]: "no data"
        });
      }
      // AVR is no longer playing anything; drop stale TuneIn "now playing" marks so re-entering
      // TuneIn later starts with a clean media browser.
      this.zoneAgnosticProcessor.clearTuneInBrowseMarkers(entityId);
    }
  }

  private async handleAudioMuting(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    this.driver.updateEntityAttributes(entityId, {
      [uc.MediaPlayerAttributes.Muted]: avrUpdates.argument === "on"
    });
    const muteState = avrUpdates.argument === "on" ? "ON" : "OFF";
    this.driver.updateEntityAttributes(`${entityId}_mute_sensor`, {
      [uc.SensorAttributes.State]: uc.SensorStates.On,
      [uc.SensorAttributes.Value]: muteState
    });
    log.info("%s [%s] audio-muting set to: %s", logSource, entityId, muteState);
  }

  private async handleVolume(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const eiscpValue = Number(avrUpdates.argument);
    const { slider, sensor } = volumeReport(eiscpValue, this.config);

    // The media player's volume is always the 0..100 slider position (entity spec: 0..100); "relative" only changes
    // how the volume sensor shows it.
    this.driver.updateEntityAttributes(entityId, {
      [uc.MediaPlayerAttributes.Volume]: slider
    });
    this.avrStateApi.setVolume(entityId, eiscpValue);
    this.driver.updateEntityAttributes(`${entityId}_volume_sensor`, {
      [uc.SensorAttributes.State]: uc.SensorStates.On,
      [uc.SensorAttributes.Value]: sensor
    });
  }

  private async handlePreset(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    this.avrPreset = avrUpdates.argument.toString();
    log.info("%s [%s] preset set to: %s", logSource, entityId, this.avrPreset);

    // A numeric argument is a preset slot ("PRS0C" -> 12), which is what the tuner presets select
    // entity lists stations for. "up"/"down" and the wrapped TuneIn/streaming presets are not.
    if (typeof avrUpdates.argument !== "number") {
      return;
    }
    const physicalAVR = physicalAvrIdFromEntityId(entityId);
    const store = physicalAVR ? this.avrContexts.get(physicalAVR).tunerPresets : undefined;
    store?.noteReportedSlot(entityId, avrUpdates.argument);
    const label = store?.labelBySlot(avrUpdates.argument);
    if (label) log.debug("%s [%s] Tuner preset slot %d is '%s'", logSource, entityId, avrUpdates.argument, label);
    this.driver.updateEntityAttributes(`${entityId}_tuner_presets`, {
      [SelectAttributes.CurrentOption]: label ?? ""
    });
  }

  private async handleInputSelector(avrUpdates: AvrUpdateEvent, entityId: string, eventZone: string): Promise<void> {
    const aliases = Array.isArray(avrUpdates.argument) ? (avrUpdates.argument as string[]) : [avrUpdates.argument.toString()];
    const displaySource = aliases[0];
    const physicalAvr = physicalAvrIdFromEntityId(entityId);
    const source = physicalAvr ? resolveCanonicalInputSource(physicalAvr, displaySource, this.avrContexts) : displaySource;
    const previousSource = this.avrStateApi.getSource(entityId);
    this.avrStateApi.setSource(entityId, source, this.eiscpInstance, eventZone, this.driver);
    this.driver.updateEntityAttributes(entityId, {
      [uc.MediaPlayerAttributes.Source]: displaySource
    });
    log.info("%s [%s] input-selector (source) set to: %s (canonical: %s)", logSource, entityId, displaySource, source);
    // Only a real input change: the AVR answers its own SLIQSTN with the same input right after an 'N/A', and
    // resetting then cancelled the re-query just scheduled for it.
    if (previousSource !== source) this.resetAvInfoRequery();
    const avrConfig = this.config.avrs?.find((avr) => buildPhysicalAvrId(avr.model, avr.ip) === physicalAvr);
    this.driver.updateEntityAttributes(`${entityId}_input_selector`, {
      [SelectAttributes.CurrentOption]: avrConfig && physicalAvr ? displayInputSourceOption(avrConfig, physicalAvr, displaySource, this.avrContexts) : displaySource
    });
    this.zoneAgnosticProcessor.resetZone(entityId);
    await this.zoneAgnosticProcessor.renderEntity(entityId);
    // The tuner presets are only queried for the tuner inputs, identified by their input id: the
    // AVR-reported name ("DAB") is not the internal alias ("dab") the command table uses.
    const physicalAVR = physicalAvrIdFromEntityId(entityId);
    const sourceInputId = physicalAVR ? (resolveInputSourceId(physicalAVR, source, this.avrContexts) ?? aliases[0]) : aliases[0];
    if (sourceInputId === "dab" || sourceInputId === "33") {
      await this.eiscpInstance.raw("DSNQSTN");
    } else if (sourceInputId === "fm" || sourceInputId === "24") {
      await this.eiscpInstance.raw("FLDQSTN");
    }
    this.driver.updateEntityAttributes(`${entityId}_source_sensor`, {
      [uc.SensorAttributes.State]: uc.SensorStates.On,
      [uc.SensorAttributes.Value]: source.toUpperCase()
    });
  }

  private async handleListeningMode(avrUpdates: AvrUpdateEvent, entityId: string, eventZone: string): Promise<void> {
    const modeCode = avrUpdates.iscpCommand.match(/LMD([0-9A-F]{2})(?:[^0-9A-F]|$)/i)?.[1]?.toUpperCase();
    if (modeCode) this.pendingListeningModeCodes.set(entityId, modeCode);
    const aliases = Array.isArray(avrUpdates.argument) ? avrUpdates.argument : [avrUpdates.argument as string];
    const answersSelection = this.avrContexts.forEntity(entityId)?.unansweredListeningModeSelections.delete(entityId) ?? false;
    if (aliases[0] === "undefined" || aliases[0] === "unknown") {
      // Once only: the selection is no longer unanswered, so another "N/A" as the answer asks nothing.
      if (answersSelection) {
        log.info("%s [%s] the AVR did not accept the selected listening mode, asking which one is active", logSource, entityId);
        await this.eiscpInstance.command({ zone: eventZone, command: "listening-mode", args: "query" });
        return;
      }
      log.info("%s [%s] listening-mode '%s', keeping current value (no re-query)", logSource, entityId, aliases[0]);
      return;
    }
    let listeningMode = aliases[0];
    const cfgAvr = this.config.avrs ? this.config.avrs.find((a) => a.model === avrUpdates.model && a.ip === avrUpdates.host) : undefined;
    const configuredCode = this.pendingListeningModeCodes.get(entityId);
    if (configuredCode) {
      listeningMode =
        findLearnedListeningModeName(
          this.configStore,
          buildPhysicalAvrId(avrUpdates.model, avrUpdates.host),
          configuredCode,
          this.avrStateApi.getSource(entityId),
          this.avrStateApi.getAudioFormat(entityId)
        ) ?? listeningMode;
    }
    if (cfgAvr?.listeningModes && configuredCode) {
      const configured = cfgAvr.listeningModes[configuredCode]?.setting;
      if (configured === INTEGRATION_PREFERRED_LISTENING_MODE) {
        listeningMode = displayListeningModeName(getKnownListeningModes().find((mode) => mode.code === configuredCode)?.aliases[0] ?? listeningMode);
      } else if (configured && configured !== DISCOVER_LISTENING_MODE && configured !== DISCOVERED_LISTENING_MODE && configured !== DONT_INCLUDE_LISTENING_MODE && configured !== "disable") {
        listeningMode = configured;
      }
    }
    log.info("%s [%s] listening-mode set to: %s", logSource, entityId, listeningMode);
    this.driver.updateEntityAttributes(`${entityId}_listening_mode`, {
      [SelectAttributes.CurrentOption]: listeningMode
    });
    this.resetAvInfoRequery();
    log.info("%s [%s] querying AV info after listening-mode update", logSource, entityId);
    this.eiscpInstance.command({ zone: eventZone, command: "audio-information", args: "query" }).catch((err) => {
      log.debug("%s [%s] audio-information query failed: %s", logSource, entityId, err instanceof Error ? err.message : String(err));
    });
    this.eiscpInstance.command({ zone: eventZone, command: "video-information", args: "query" }).catch((err) => {
      log.debug("%s [%s] video-information query failed: %s", logSource, entityId, err instanceof Error ? err.message : String(err));
    });
  }

  private async handleDirac(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const diracSlot = diracServiceKeyToOption(avrUpdates.argument.toString());
    if (diracSlot === "undefined" || diracSlot === "unknown" || diracSlot === "query") {
      log.info("%s [%s] dirac '%s', keeping current value (no update)", logSource, entityId, diracSlot);
      return;
    }
    log.info("%s [%s] dirac set to: %s", logSource, entityId, diracSlot);
    this.driver.updateEntityAttributes(`${entityId}_dirac`, {
      [SelectAttributes.CurrentOption]: diracSlot
    });
  }

  private async handleIFV(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const arg = avrUpdates.argument as Record<string, string> | undefined;
    const videoInputValue = arg?.videoInputValue ?? "";
    const videoOutputValue = arg?.videoOutputValue ?? "";
    const videoOutputDisplay = arg?.outputDisplay ?? "";
    if (videoInputValue) {
      this.driver.updateEntityAttributes(`${entityId}_video_input_sensor`, {
        [uc.SensorAttributes.State]: uc.SensorStates.On,
        [uc.SensorAttributes.Value]: videoInputValue
      });
    }
    if (videoOutputValue) {
      this.driver.updateEntityAttributes(`${entityId}_video_output_sensor`, {
        [uc.SensorAttributes.State]: uc.SensorStates.On,
        [uc.SensorAttributes.Value]: videoOutputValue
      });
    }
    if (videoOutputDisplay) {
      this.driver.updateEntityAttributes(`${entityId}_output_display_sensor`, {
        [uc.SensorAttributes.State]: uc.SensorStates.On,
        [uc.SensorAttributes.Value]: videoOutputDisplay
      });
    }
  }

  private async handleToneFront(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const arg = avrUpdates.argument as Record<string, string | number> | undefined;
    const bass = arg?.bass;
    const treble = arg?.treble;
    if (bass !== undefined && bass !== null) {
      this.driver.updateEntityAttributes(`${entityId}_bass_sensor`, {
        [uc.SensorAttributes.State]: uc.SensorStates.On,
        [uc.SensorAttributes.Value]: String(bass)
      });
      this.updateNumberEntity(entityId, NUMBER_SUFFIX.bass, Number(bass));
    }
    if (treble !== undefined && treble !== null) {
      this.driver.updateEntityAttributes(`${entityId}_treble_sensor`, {
        [uc.SensorAttributes.State]: uc.SensorStates.On,
        [uc.SensorAttributes.Value]: String(treble)
      });
      this.updateNumberEntity(entityId, NUMBER_SUFFIX.treble, Number(treble));
    }
    log.info("%s [%s] tone-front bass=%s treble=%s", logSource, entityId, bass, treble);
  }

  private async handleVocal(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const level = Number(avrUpdates.argument);
    log.info("%s [%s] vocal set to: %s", logSource, entityId, level);
    this.driver.updateEntityAttributes(`${entityId}_vocal_sensor`, {
      [uc.SensorAttributes.State]: uc.SensorStates.On,
      [uc.SensorAttributes.Value]: Number.isNaN(level) ? String(avrUpdates.argument) : String(level)
    });
    this.updateNumberEntity(entityId, NUMBER_SUFFIX.vocal, level);
  }

  // The settable number entity of a value the AVR reported (only present with createNumberEntities; the library skips
  // entities that are not configured).
  private updateNumberEntity(entityId: string, suffix: string, value: number): void {
    if (!Number.isFinite(value)) return;
    this.driver.updateEntityAttributes(`${entityId}${suffix}`, { [uc.NumberAttributes.State]: uc.NumberStates.On, [uc.NumberAttributes.Value]: value });
  }

  private async handleBluetoothTx(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const setting = avrUpdates.argument as BluetoothTxSetting;
    log.info("%s [%s] bluetooth transmitter set to: %s", logSource, entityId, setting);
    this.avrContexts.forEntity(entityId)?.bluetoothTx.reported(setting);
    this.driver.updateEntityAttributes(`${entityId}${SELECT_SUFFIXES.bluetoothTx}`, {
      [SelectAttributes.CurrentOption]: BLUETOOTH_TX_OPTIONS[setting]
    });
  }

  private async handleSoundSetting(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    // The parser passes on the AVR's "N/A" as "undefined".
    const reported = String(avrUpdates.argument) === "undefined" ? "not available" : avrUpdates.argument;
    log.info("%s [%s] %s set to: %s", logSource, entityId, avrUpdates.command, reported);
    // First, so that an entity created for this report also gets its value.
    this.storeSoundSettingDiscovery(avrUpdates, entityId);
    const lateNightOptions = avrUpdates.command === LATE_NIGHT_COMMAND ? this.avrContexts.forEntity(entityId)?.lateNightOptions : undefined;
    const update = soundSettingUpdate(avrUpdates.command, avrUpdates.argument, lateNightOptions);
    if (update) this.driver.updateEntityAttributes(`${entityId}${update.suffix}`, update.attributes);
  }

  // Stored once: from then on the option is no longer "auto" (see soundSettingDiscoveryPatch).
  private storeSoundSettingDiscovery(avrUpdates: AvrUpdateEvent, entityId: string): void {
    const avr = this.configStore.get().avrs?.find((a) => buildEntityId(a.model, a.ip, a.zone) === entityId);
    const patch = soundSettingDiscoveryPatch(avr, avrUpdates.command, avrUpdates.argument);
    if (!avr || !patch) return;
    if (this.configStore.patchAvr(avr.ip, avr.zone, patch)) {
      log.info("%s [%s] %s found on the AVR, stored as discovered", logSource, entityId, avrUpdates.command);
      this.onSoundSettingDiscovered?.(entityId, avrUpdates.command);
    } else {
      log.warn("%s [%s] Could not store %s as discovered in the config", logSource, entityId, avrUpdates.command);
    }
  }

  // Offer the Late Night options of the format that plays. Other options name the AVR's setting differently, and the AVR
  // may have another setting for the new format, so it is then asked once. A format that is not known yet (while
  // switching) changes nothing.
  private async updateLateNightOptions(zoneEntityId: string, audioInputValue: string): Promise<void> {
    const context = this.avrContexts.forEntity(zoneEntityId);
    if (!context || isTransientAudioFormat(audioInputValue)) return;
    const options = lateNightOptionsFor(audioInputValue);
    // False when the Remote does not use this select (only the main zone has one, and it is optional).
    const inUse = this.driver.updateEntityAttributes(`${zoneEntityId}${SELECT_SUFFIXES.lateNight}`, { [SelectAttributes.Options]: optionLabels(options) });
    if (!inUse || context.lateNightOptions === options) return;
    context.lateNightOptions = options;
    log.info("%s [%s] Late Night options for '%s': %s", logSource, zoneEntityId, audioInputValue, optionLabels(options).join(", "));
    await this.eiscpInstance.command({ zone: "main", command: LATE_NIGHT_COMMAND, args: "query" });
  }

  private async handleCenterLevel(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const level = Number(avrUpdates.argument);
    log.info("%s [%s] center-temporary-level set to: %s", logSource, entityId, level);
    this.driver.updateEntityAttributes(`${entityId}_temp_center_sensor`, {
      [uc.SensorAttributes.State]: uc.SensorStates.On,
      [uc.SensorAttributes.Value]: Number.isNaN(level) ? String(avrUpdates.argument) : `${level.toFixed(1)} dB`
    });
    this.updateNumberEntity(entityId, NUMBER_SUFFIX.center, level);
  }

  private async handleSubwooferLevel(avrUpdates: AvrUpdateEvent, entityId: string): Promise<void> {
    const level = Number(avrUpdates.argument);
    log.info("%s [%s] subwoofer-temporary-level set to: %s", logSource, entityId, level);
    this.driver.updateEntityAttributes(`${entityId}_temp_subwoofer_sensor`, {
      [uc.SensorAttributes.State]: uc.SensorStates.On,
      [uc.SensorAttributes.Value]: Number.isNaN(level) ? String(avrUpdates.argument) : `${level.toFixed(1)} dB`
    });
    this.updateNumberEntity(entityId, NUMBER_SUFFIX.subwoofer, level);
  }

  private readonly eventHandlers: Record<string, (avrUpdates: AvrUpdateEvent, entityId: string, eventZone: string) => Promise<void>> = {
    "system-power": (u, e) => this.handleSystemPower(u, e),
    "audio-muting": (u, e) => this.handleAudioMuting(u, e),
    volume: (u, e) => this.handleVolume(u, e),
    preset: (u, e) => this.handlePreset(u, e),
    "input-selector": (u, e, z) => this.handleInputSelector(u, e, z),
    "listening-mode": (u, e, z) => this.handleListeningMode(u, e, z),
    dirac: (u, e) => this.handleDirac(u, e),
    IFV: async (u, e, z) => {
      await this.handleIFV(u, e);
      this.noteAvInfoReport("video", u.iscpCommand, false, z);
    },
    "tone-front": (u, e) => this.handleToneFront(u, e),
    vocal: (u, e) => this.handleVocal(u, e),
    "center-temporary-level": (u, e) => this.handleCenterLevel(u, e),
    "subwoofer-temporary-level": (u, e) => this.handleSubwooferLevel(u, e),
    [BLUETOOTH_TX_COMMAND]: (u, e) => this.handleBluetoothTx(u, e),
    ...Object.fromEntries([...SOUND_SWITCHES, ...SOUND_SELECTS].map(({ command }) => [command, (u: AvrUpdateEvent, e: string) => this.handleSoundSetting(u, e)]))
  };

  setupEiscpListener() {
    this.eiscpInstance.on("error", (err: Error) => {
      log.error("%s eiscp error: %s", logSource, err);
    });
    this.eiscpInstance.on("data", async (avrUpdates: AvrUpdateEvent) => {
      const eventZone = avrUpdates.zone || "main";
      const entityId = buildEntityId(avrUpdates.model, avrUpdates.host, eventZone);
      try {
        const handler = this.eventHandlers[avrUpdates.command];
        if (handler) {
          await handler(avrUpdates, entityId, eventZone);
          await this.zoneAgnosticProcessor.renderEntity(entityId);
          return;
        }

        if (await this.dispatchZoneAgnosticCommand(avrUpdates, entityId, eventZone)) {
          await this.zoneAgnosticProcessor.renderEntity(entityId);
          return;
        }

        log.debug("%s [%s] Received unknown command type: '%s' with argument: %s", logSource, entityId, avrUpdates.command, avrUpdates.argument);
        await this.zoneAgnosticProcessor.renderEntity(entityId);
      } catch (err) {
        log.warn("%s [%s] Failed to process AVR update '%s': %s", logSource, entityId, avrUpdates.command, err);
      }
    });
  }

  // Cleanup method to ensure no orphaned timers leak resources
  public cleanup(): void {
    this.resetAvInfoRequery();
  }
}

type AvInfoKind = "audio" | "video";

// Audio input formats the AVR reports while it has no stable one yet (switching, a NET source not playing).
function isTransientAudioFormat(value: string): boolean {
  return ["unknown", "n/a", "---", ""].includes(value.toLowerCase());
}
