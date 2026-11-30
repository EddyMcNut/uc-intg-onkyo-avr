// A Driver built without its constructor (which starts the Integration API server), for tests that call single Driver
// methods. Tests set what they look at (driver API mock, config store, ...); completeDriverShell fills in every other
// collaborator those methods use, the way the constructor would, so production code needs no guards for missing ones.
import { AvrContextRegistry } from "../../src/avrContext.js";
import { AvrStateManager } from "../../src/avrState.js";
import EntityRegistrar from "../../src/entityRegistrar.js";
import { EntityPublisher } from "../../src/entityPublisher.js";
import { AvrInfoApplier } from "../../src/avrInfoApplier.js";
import { testMediaBrowser } from "./mediaBrowserServices.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function completeDriverShell(drv: any, Driver: any): void {
  drv.driver = {
    addAvailableEntity: () => true,
    setDeviceState: async () => {},
    getConfiguredEntities: () => ({}),
    updateEntityAttributes: () => true,
    getAvailableEntities: () => ({ contains: () => false, removeEntity: () => true }),
    ...drv.driver
  };
  drv.avrStateApi ??= new AvrStateManager();
  drv.avrContexts ??= new AvrContextRegistry();
  drv.avrInstances ??= new Map();
  drv.entityRegistrar ??= new EntityRegistrar(drv.avrStateApi, drv.avrContexts, testMediaBrowser(drv.avrStateApi), drv.configStore);
  drv.connectCoordinator ??= { reconcile: () => [] };
  drv.connectionManager ??= { getPhysicalConnection: () => undefined, clearAllConnections: () => {} };
  drv.avrInfoRefresh ??= { start: async () => {}, cancel: () => {}, noteReply: () => {} };
  const noHandler = { handle: async () => 200 };
  drv.entityPublisher ??= new EntityPublisher({
    driver: drv.driver,
    entityRegistrar: drv.entityRegistrar,
    inputSelectorHandler: drv.inputSelectorHandler ?? noHandler,
    remoteEntityCommandHandler: drv.remoteEntityCommandHandler ?? noHandler,
    tunerPresetsHandler: drv.tunerPresetsHandler ?? noHandler,
    registrationCoordinator: () => drv.entityRegistrationCoordinator,
    createRawSend: () => async () => {},
    avrInstances: drv.avrInstances
  });
  drv.avrInfoApplier ??= new AvrInfoApplier({
    configStore: drv.configStore,
    avrContexts: drv.avrContexts,
    publisher: drv.entityPublisher,
    getConfig: () => drv.config,
    setConfig: (config) => (drv.config = config),
    refreshZoneRuntimeConfig: () => {},
    noteReply: () => {}
  });
  drv.entityRegistrationCoordinator ??= Driver.prototype.createEntityRegistrationCoordinator.call(drv);
}
