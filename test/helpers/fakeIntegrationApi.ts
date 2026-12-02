// A stand-in for the UC Integration API, for tests that build the real Driver: the real API starts a WebSocket server
// and mDNS when initialized. Records what the driver registers and sends; `overrides` replaces single methods.
import type { IntegrationAPI } from "@unfoldedcircle/integration-api";

export function fakeIntegrationApi(configDir: string, overrides: Record<string, unknown> = {}): IntegrationAPI {
  const available = new Map<string, unknown>();
  const api = {
    init: () => {},
    getConfigDirPath: () => configDir,
    on: () => {},
    setDeviceState: async () => {},
    addAvailableEntity: (entity: { id: string }) => {
      if (available.has(entity.id)) return false;
      available.set(entity.id, entity);
      return true;
    },
    getAvailableEntities: () => ({
      contains: (id: string) => available.has(id),
      removeEntity: (id: string) => available.delete(id),
      getEntities: () => [...available.values()]
    }),
    getConfiguredEntities: () => ({ getEntity: () => undefined, contains: () => false }),
    updateEntityAttributes: () => true,
    ...overrides
  };
  return api as unknown as IntegrationAPI;
}
