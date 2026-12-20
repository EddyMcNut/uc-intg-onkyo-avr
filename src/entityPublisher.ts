// Puts entity definitions and option lists in front of the Remote: (re-)registers available entities and pushes the
// option lists (input sources, tuner presets) to entities that already exist.
import * as uc from "@unfoldedcircle/integration-api";
import { SelectAttributes } from "@unfoldedcircle/integration-api";
import { buildEntityId, type AvrConfig } from "./configConstants.js";
import type EntityRegistrar from "./entityRegistrar.js";
import type { EntityRegistrationCoordinator } from "./entityRegistrationCoordinator.js";
import log from "./loggers.js";
import { REMOTE_SUFFIX, SELECT_SUFFIXES, baseEntityIdOf } from "./sensorSuffixes.js";
import type { AvrInstance } from "./types.js";

const logSource = "entityPublisher:";

type EntityHandler = { handle: (entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }) => Promise<uc.StatusCodes> };

export interface EntityPublisherDeps {
  driver: uc.IntegrationAPI;
  entityRegistrar: EntityRegistrar;
  inputSelectorHandler: EntityHandler;
  remoteEntityCommandHandler: EntityHandler;
  tunerPresetsHandler: EntityHandler;
  registrationCoordinator: () => EntityRegistrationCoordinator;
  createRawSend: (avrConfig: AvrConfig) => (cmd: string) => Promise<void>;
  avrInstances: ReadonlyMap<string, AvrInstance>;
}

export class EntityPublisher {
  constructor(private readonly d: EntityPublisherDeps) {}

  // Re-registration (e.g. after a config save) must replace the existing entity so updated definitions take effect:
  // addAvailableEntity silently keeps the old entity otherwise.
  registerEntity(entity: uc.Entity, avrEntry: string): void {
    const availablePool = this.d.driver.getAvailableEntities();
    if (availablePool.contains(entity.id)) {
      log.info("%s [%s] Re-registering existing entity with updated definition: %s", logSource, avrEntry, entity.id);
      availablePool.removeEntity(entity.id);
    }
    this.d.driver.addAvailableEntity(entity);
    log.info("%s [%s] Entity registered: %s", logSource, avrEntry, entity.id);
  }

  // Re-register a single media player, e.g. after the volume scale was resolved from the AVR.
  registerMediaPlayer(avrConfig: AvrConfig): void {
    this.d.registrationCoordinator().registerMediaPlayer(avrConfig, this.d.createRawSend);
  }

  // Re-register a single input selector, e.g. after the input source list was resolved from the AVR. Its options are
  // part of the entity definition, so a plain attribute update would not reach a manager that has not instantiated it
  // yet.
  registerInputSelector(avrConfig: AvrConfig): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    const handler = this.d.inputSelectorHandler.handle.bind(this.d.inputSelectorHandler);
    this.registerEntity(this.d.entityRegistrar.createInputSelectorSelectEntity(avrEntry, handler), avrEntry);
  }

  // Re-register the remote so its reported-source page reflects the latest NRI snapshot.
  registerRemoteEntity(avrConfig: AvrConfig): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    const handler = this.d.remoteEntityCommandHandler.handle.bind(this.d.remoteEntityCommandHandler);
    this.registerEntity(this.d.entityRegistrar.createRemoteEntity(avrEntry, handler), avrEntry);
  }

  // Replace the remote entity and tell the Remote (entity_available): it keeps the definition it read before, also when
  // the user removes the entity and adds it again, so a page that changed while connected would not reach it.
  updateRemoteEntity(avrConfig: AvrConfig): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    const handler = this.d.remoteEntityCommandHandler.handle.bind(this.d.remoteEntityCommandHandler);
    const entity = this.d.entityRegistrar.createRemoteEntity(avrEntry, handler);
    if (this.d.driver.updateAvailableEntity(entity)) log.info("%s [%s] Remote told about the updated entity: %s", logSource, avrEntry, entity.id);
  }

  // Offer simple commands learned since the entities were registered. Only adds, and tells the Remote only when there is
  // something new: a Remote that supports it then updates the entity, an older one when it loads the entities again.
  publishLearnedCommands(avrConfig: AvrConfig): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    const learned = this.d.entityRegistrar.getLearnedSimpleCommands(avrEntry);
    for (const entityId of [avrEntry, `${avrEntry}${REMOTE_SUFFIX}`]) {
      const entity = this.d.driver.getAvailableEntities().getEntity(entityId);
      if (!entity) continue;
      const offered = (entity.options?.simple_commands ?? []) as string[];
      const added = learned.filter((command) => !offered.includes(command));
      if (added.length === 0) continue;
      entity.options = { ...entity.options, simple_commands: [...offered, ...added] };
      this.d.driver.updateAvailableEntity(entity);
      log.info("%s [%s] new simple commands for names learned from the AVR: %s", logSource, entityId, added.join(", "));
    }
  }

  // Replace the available definition so managers that ignore updates to uninstantiated entities refresh it.
  registerTunerPresetsEntity(avrConfig: AvrConfig): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    const handler = this.d.tunerPresetsHandler.handle.bind(this.d.tunerPresetsHandler);
    this.registerEntity(this.d.entityRegistrar.createTunerPresetsSelectEntity(avrEntry, handler), avrEntry);
  }

  // Push the stations the AVR reported into the existing tuner presets select entity.
  updateTunerPresetsOptions(avrConfig: AvrConfig, logUpdate = true): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    const options = this.d.entityRegistrar.getTunerPresetOptions(avrEntry);
    if (logUpdate) {
      log.debug("%s [%s] Updating Tuner Presets select with %d station(s)", logSource, avrEntry, options.length);
    }
    this.d.driver.updateEntityAttributes(`${avrEntry}${SELECT_SUFFIXES.tunerPresets}`, { [SelectAttributes.Options]: options });
  }

  // Select a station in the existing tuner presets select entity.
  updateTunerPresetsCurrentOption(avrConfig: AvrConfig, label: string): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    this.d.driver.updateEntityAttributes(`${avrEntry}${SELECT_SUFFIXES.tunerPresets}`, { [SelectAttributes.CurrentOption]: label });
  }

  // Push the current AVR-reported names to both entities that expose source options.
  updateInputSourceOptions(avrConfig: AvrConfig): void {
    const avrEntry = buildEntityId(avrConfig.model, avrConfig.ip, avrConfig.zone);
    const options = this.d.entityRegistrar.getInputSelectorOptions(avrEntry);
    this.d.driver.updateEntityAttributes(`${avrEntry}${SELECT_SUFFIXES.inputSelector}`, { [SelectAttributes.Options]: options });
    this.d.driver.updateEntityAttributes(avrEntry, { [uc.MediaPlayerAttributes.SourceList]: options });
  }

  // Send the current option lists to a freshly subscribed entity. Updates sent before the Remote instantiated an
  // entity (e.g. presets read from NRI during setup) are dropped, so without this the select can stay empty.
  pushOptionsOnSubscribe(entityId: string): void {
    const avrEntry = baseEntityIdOf(entityId);
    if (!this.d.avrInstances.has(avrEntry)) {
      return;
    }
    const registrar = this.d.entityRegistrar;
    if (entityId === avrEntry) {
      this.d.driver.updateEntityAttributes(entityId, { [uc.MediaPlayerAttributes.SourceList]: registrar.getInputSelectorOptions(avrEntry) });
    } else if (entityId === `${avrEntry}${SELECT_SUFFIXES.inputSelector}`) {
      this.d.driver.updateEntityAttributes(entityId, { [SelectAttributes.Options]: registrar.getInputSelectorOptions(avrEntry) });
    } else if (entityId === `${avrEntry}${SELECT_SUFFIXES.tunerPresets}`) {
      this.d.driver.updateEntityAttributes(entityId, { [SelectAttributes.Options]: registrar.getTunerPresetOptions(avrEntry) });
    }
  }
}
