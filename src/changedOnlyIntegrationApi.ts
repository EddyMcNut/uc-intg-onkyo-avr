// The Integration API, sending only entity attributes whose value changed. Many AVR reports repeat what the Remote
// already shows (the same metadata block after every tuner update, the same state, source list, volume): about half of
// all entity_change messages carried nothing new. Every message costs the Remote work and battery, since the
// integration runs on it.
//
// The comparison is against the library's own copy of each configured entity's attributes, which is what the Remote
// was last sent (and what it gets on get_entity_states). Values are handed to the library as copies, so a caller that
// later changes an array it passed (an option list, say) cannot make an outdated stored value look current.
import * as uc from "@unfoldedcircle/integration-api";

type Attributes = Parameters<uc.IntegrationAPI["updateEntityAttributes"]>[1];

export class ChangedOnlyIntegrationAPI extends uc.IntegrationAPI {
  override updateEntityAttributes(entityId: string, attributes: Attributes): boolean {
    const current = this.getConfiguredEntities().getEntity(entityId)?.attributes;
    // Not configured (not subscribed by the Remote): the library ignores it, so there is nothing to compare.
    if (!current) return super.updateEntityAttributes(entityId, attributes);
    const changed = Object.fromEntries(Object.entries(attributes).filter(([key, value]) => !sameValue((current as Record<string, unknown>)[key], value)));
    if (Object.keys(changed).length === 0) return true;
    return super.updateEntityAttributes(entityId, structuredClone(changed) as Attributes);
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
