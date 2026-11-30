// Recalls a tuner preset chosen in the Tuner Presets select entity.
import type { AvrContextRegistry } from "./avrContext.js";
import { physicalAvrIdFromEntityId } from "./configConstants.js";
import log from "./loggers.js";
import { tunerBandOfSource, tunerPresetCommandValue } from "./tunerPresetStore.js";
import type { AvrStateView, EiscpInstance } from "./types.js";

const logSource = "tunerPresetRecall:";

// The option from the select entity is mapped back to the slot number the AVR reported it in, and sent as
// `PRS<slot in hex>`. An option without a band ("STRKSTAD", saved in an activity before such names got one) is still
// accepted: it recalls the slot on the current band. The raw command is used on purpose: `PRS` is documented as
// "Preset No. 1-40 in hexadecimal", so the value has to be exactly that hex slot. Presets are a property of the AVR,
// not of a zone, so the command is sent for the main zone. Returns the option label to show for the recalled slot.
export function createTunerPresetRecall(avrContexts: AvrContextRegistry, avrStateApi: Pick<AvrStateView, "getSource">) {
  return async (eiscp: EiscpInstance, avrEntry: string, _zone: string, option: string): Promise<string | undefined> => {
    const physicalAVR = physicalAvrIdFromEntityId(avrEntry);
    const presets = physicalAVR ? avrContexts.get(physicalAVR).tunerPresets : undefined;
    const preset = presets?.findByLabel(option) ?? presets?.findByName(option, tunerBandOfSource(avrStateApi.getSource(avrEntry)));
    if (!preset) {
      log.warn("%s Tuner preset '%s' is not one of the stations the AVR reported, nothing sent", logSource, option);
      throw new Error(`Unknown tuner preset: ${option}`);
    }

    const value = tunerPresetCommandValue(preset.slot);
    log.debug("%s [%s] Selecting tuner preset '%s': slot %d (band %s) -> PRS%s", logSource, physicalAVR, preset.name, preset.slot, preset.band, value);
    await eiscp.raw(`PRS${value}`);
    return presets?.labelBySlot(preset.slot);
  };
}
