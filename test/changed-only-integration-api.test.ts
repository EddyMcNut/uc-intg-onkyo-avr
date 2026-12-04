import { describe, expect, it, vi } from "vitest";
import * as uc from "@unfoldedcircle/integration-api";
import { ChangedOnlyIntegrationAPI } from "../src/changedOnlyIntegrationApi.js";

// The real library class (not initialized, so no server): an entity the Remote subscribed is in the configured pool,
// and every update that reaches the library becomes an entity_change event to the Remote.
function apiWithConfigured(entity: uc.Entity) {
  const api = new ChangedOnlyIntegrationAPI();
  api.getConfiguredEntities().addAvailableEntity(entity);
  const sent = vi.fn();
  api.getConfiguredEntities().on(uc.Events.EntityAttributesUpdated, (_id: string, _type: string, attributes: Record<string, unknown>) => sent(structuredClone(attributes)));
  return { api, sent };
}

const player = () => new uc.MediaPlayer("avr main", { en: "AVR" }, { attributes: { state: uc.MediaPlayerStates.On, volume: 40, source_list: ["DAB", "FM"] } });

describe("ChangedOnlyIntegrationAPI", () => {
  it("sends nothing when every attribute already has that value", () => {
    const { api, sent } = apiWithConfigured(player());
    expect(api.updateEntityAttributes("avr main", { state: uc.MediaPlayerStates.On, volume: 40 })).toBe(true);
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends only the attributes that changed", () => {
    const { api, sent } = apiWithConfigured(player());
    api.updateEntityAttributes("avr main", { state: uc.MediaPlayerStates.On, volume: 41, media_title: "Sky Xmas" });
    expect(sent).toHaveBeenCalledWith({ volume: 41, media_title: "Sky Xmas" });
    // And the next identical update is dropped again.
    api.updateEntityAttributes("avr main", { volume: 41, media_title: "Sky Xmas" });
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("compares lists by content", () => {
    const { api, sent } = apiWithConfigured(player());
    api.updateEntityAttributes("avr main", { source_list: ["DAB", "FM"] });
    expect(sent).not.toHaveBeenCalled();
    api.updateEntityAttributes("avr main", { source_list: ["DAB", "FM", "NET"] });
    expect(sent).toHaveBeenCalledWith({ source_list: ["DAB", "FM", "NET"] });
  });

  it("a list the caller changes after sending it is still sent again", () => {
    const { api, sent } = apiWithConfigured(player());
    const options = ["DAB", "FM", "NET"];
    api.updateEntityAttributes("avr main", { source_list: options });
    options.push("BLUETOOTH");
    api.updateEntityAttributes("avr main", { source_list: options });
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent).toHaveBeenLastCalledWith({ source_list: ["DAB", "FM", "NET", "BLUETOOTH"] });
  });

  it("leaves entities the Remote has not subscribed to the library (which ignores them)", () => {
    const api = new ChangedOnlyIntegrationAPI();
    expect(api.updateEntityAttributes("not configured", { state: uc.MediaPlayerStates.On })).toBe(false);
  });
});
