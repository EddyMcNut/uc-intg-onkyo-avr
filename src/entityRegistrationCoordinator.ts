import * as uc from "@unfoldedcircle/integration-api";
import { SelectAttributes } from "@unfoldedcircle/integration-api";
import { AvrConfig, buildEntityId, resolveVolumeScale } from "./configConstants.js";
import EntityRegistrar from "./entityRegistrar.js";
import { SelectEntityHandler } from "./selectEntityHandler.js";
import { remoteEntityCommandHandler } from "./remoteEntityCommandHandler.js";
import { isTunerPresetModeEnabled } from "./configConstants.js";
import type { NumberEntityHandler } from "./numberEntities.js";
import { SOUND_SETTINGS, hasSoundEntity, type SoundSelect, type SoundSetting, type SoundSwitchHandler } from "./soundSettings.js";

export interface EntityRegistration {
  enabled: (config: AvrConfig) => boolean;
  create: () => uc.Entity | uc.Entity[];
  afterRegister?: (entities: uc.Entity[]) => void;
  disabledMessage?: string;
}

export interface EntityRegistrationCoordinatorDependencies {
  entityRegistrar: EntityRegistrar;
  listeningModeHandler: SelectEntityHandler;
  inputSelectorHandler: SelectEntityHandler;
  tunerPresetsHandler: SelectEntityHandler;
  diracHandler: SelectEntityHandler;
  bluetoothTxHandler: SelectEntityHandler;
  numberHandler: NumberEntityHandler;
  soundSwitchHandler: SoundSwitchHandler;
  // The handler of each sound select entity, by entity suffix.
  soundSelectHandlers: ReadonlyMap<string, SelectEntityHandler>;
  remoteEntityCommandHandler: remoteEntityCommandHandler;
  sharedCommandHandler: (entity: uc.Entity, command: string, params?: { [key: string]: string | number | boolean }) => Promise<uc.StatusCodes>;
  registerEntity: (entity: uc.Entity, entityId: string) => void;
  logDisabled: (message: string) => void;
  updateEntityAttributes: (entityId: string, attributes: Record<string, unknown>) => void;
}

/** Executes entity registration policy without coupling it to the driver lifecycle. */
export class EntityRegistrationCoordinator {
  constructor(private readonly dependencies: EntityRegistrationCoordinatorDependencies) {}

  // Registers the entities of every zone; returns the ids of all entities registered.
  register(configs: readonly AvrConfig[], buildEntityId: (config: AvrConfig) => string, createRawSend: (config: AvrConfig) => (command: string) => Promise<void>): string[] {
    const registered: string[] = [];
    for (const config of configs) {
      const entityId = buildEntityId(config);
      for (const registration of this.buildRegistrations(entityId, config, createRawSend(config))) {
        if (!registration.enabled(config)) {
          if (registration.disabledMessage) this.dependencies.logDisabled(registration.disabledMessage);
          continue;
        }
        const entities = [registration.create()].flat() as uc.Entity[];
        for (const entity of entities) this.dependencies.registerEntity(entity, entityId);
        registered.push(...entities.map((entity) => entity.id));
        registration.afterRegister?.(entities);
      }
    }
    return registered;
  }

  // Registers the entity of one sound setting, when the config creates it: for a setting the AVR reported while running.
  registerSoundEntity(config: AvrConfig, setting: SoundSetting): void {
    if (!hasSoundEntity(setting, config)) return;
    const entityId = buildEntityId(config.model, config.ip, config.zone);
    this.dependencies.registerEntity(this.createSoundEntity(setting, entityId), entityId);
  }

  private createSoundEntity(setting: SoundSetting, entityId: string): uc.Entity {
    const d = this.dependencies;
    if ("options" in setting) {
      const handler = d.soundSelectHandlers.get(setting.suffix)!;
      return d.entityRegistrar.createSoundSelectEntity(setting as SoundSelect, entityId, handler.handle.bind(handler));
    }
    return d.entityRegistrar.createSoundSwitchEntity(setting, entityId, d.soundSwitchHandler.handle.bind(d.soundSwitchHandler));
  }

  registerMediaPlayer(config: AvrConfig, createRawSend: (config: AvrConfig) => (command: string) => Promise<void>): void {
    const entityId = buildEntityId(config.model, config.ip, config.zone);
    const registration = this.buildMediaPlayerRegistration(entityId, config, createRawSend(config));
    const entities = [registration.create()].flat() as uc.Entity[];
    for (const entity of entities) this.dependencies.registerEntity(entity, entityId);
    registration.afterRegister?.(entities);
  }

  private buildRegistrations(entityId: string, config: AvrConfig, rawSend: (command: string) => Promise<void>): EntityRegistration[] {
    const d = this.dependencies;
    return [
      this.buildMediaPlayerRegistration(entityId, config, rawSend),
      {
        enabled: (c) => c.createSensors !== false,
        create: () => d.entityRegistrar.createSensorEntities(entityId),
        disabledMessage: `[${entityId}] Sensor entities disabled by user preference`
      },
      {
        enabled: (c) => c.createRemoteEntity === true,
        create: () => d.entityRegistrar.createRemoteEntity(entityId, d.remoteEntityCommandHandler.handle.bind(d.remoteEntityCommandHandler)),
        disabledMessage: `[${entityId}] Remote entity disabled by user preference`
      },
      {
        enabled: () => true,
        create: () => d.entityRegistrar.createListeningModeSelectEntity(entityId, d.listeningModeHandler.handle.bind(d.listeningModeHandler)),
        afterRegister: () => d.updateEntityAttributes(`${entityId}_listening_mode`, { [SelectAttributes.Options]: d.entityRegistrar.getListeningModeOptions(undefined, entityId) })
      },
      {
        enabled: () => true,
        create: () => d.entityRegistrar.createInputSelectorSelectEntity(entityId, d.inputSelectorHandler.handle.bind(d.inputSelectorHandler)),
        afterRegister: () => d.updateEntityAttributes(`${entityId}_input_selector`, { [SelectAttributes.Options]: d.entityRegistrar.getInputSelectorOptions(entityId) })
      },
      {
        enabled: (c) => isTunerPresetModeEnabled(c.createTunerPresets),
        create: () => d.entityRegistrar.createTunerPresetsSelectEntity(entityId, d.tunerPresetsHandler.handle.bind(d.tunerPresetsHandler)),
        disabledMessage: `[${entityId}] Tuner presets select entity disabled by user preference`,
        afterRegister: () => d.updateEntityAttributes(`${entityId}_tuner_presets`, { [SelectAttributes.Options]: d.entityRegistrar.getTunerPresetOptions(entityId) })
      },
      {
        enabled: (c) => c.createDiracSelectEntity !== false,
        create: () => d.entityRegistrar.createDiracSelectEntity(entityId, d.diracHandler.handle.bind(d.diracHandler)),
        disabledMessage: `[${entityId}] Dirac select entity disabled by user preference`
      },
      {
        // An AVR-wide setting: one select, with the main zone.
        enabled: (c) => c.createBluetoothTxSelectEntity !== false && c.zone === "main",
        create: () => d.entityRegistrar.createBluetoothTxSelectEntity(entityId, d.bluetoothTxHandler.handle.bind(d.bluetoothTxHandler))
      },
      {
        // Extra entities next to the sensors; the eISCP commands they send are the main zone's.
        enabled: (c) => c.createNumberEntities !== false && c.zone === "main",
        create: () => d.entityRegistrar.createNumberEntities(entityId, d.numberHandler.handle.bind(d.numberHandler))
      },
      ...SOUND_SETTINGS.map((setting): EntityRegistration => ({
        enabled: (c) => hasSoundEntity(setting, c),
        create: () => this.createSoundEntity(setting, entityId)
      }))
    ];
  }

  private buildMediaPlayerRegistration(entityId: string, config: AvrConfig, rawSend: (command: string) => Promise<void>): EntityRegistration {
    const d = this.dependencies;
    return {
      enabled: () => true,
      create: () => d.entityRegistrar.createMediaPlayerEntity(entityId, resolveVolumeScale(config.volumeScale), d.sharedCommandHandler, rawSend),
      afterRegister: () => d.updateEntityAttributes(entityId, { [uc.MediaPlayerAttributes.SourceList]: d.entityRegistrar.getInputSelectorOptions(entityId) })
    };
  }
}
