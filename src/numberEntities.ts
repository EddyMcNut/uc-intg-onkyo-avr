// Number entities: tone and level settings the user can set from the Remote (slider or −/+), next to the read-only
// sensors of the same values. Optional (createNumberEntities); main zone only, the eISCP commands below are the main
// zone's. Needs Remote firmware 2.13.0 or newer (number entity).
//
// Ranges and steps follow the eISCP documentation (ISCP_AVR_146): tone in 1 dB steps, the temporary center and
// subwoofer levels in 0.5 dB steps (the TX-RZ50 reports them so, e.g. "CTL+0D" = +6.5 dB). The Remote reads the range
// once when the entity is configured; an AVR with a smaller range clamps the value and reports what it set.

import * as uc from "@unfoldedcircle/integration-api";
import { NumberAttributes, NumberCommands, NumberDeviceClasses, NumberOptions, NumberStates } from "@unfoldedcircle/integration-api";
import { buildPhysicalAvrId } from "./configConstants.js";
import type { IAvrInstanceLookup, IPhysicalConnectionLookup } from "./types.js";
import { ensureEiscpConnected } from "./utils.js";
import { NUMBER_SUFFIX } from "./sensorSuffixes.js";
import log from "./loggers.js";

const logSource = "numberEntityHandler:";

export interface NumberSetting {
  suffix: string;
  label: string;
  min: number;
  max: number;
  step: number;
  deviceClass?: NumberDeviceClasses;
  // The eISCP command that sets `value` (already clamped and on the step grid).
  encode: (value: number) => string;
  // Key under which a newer value replaces a queued one (see EiscpDriver.rawLatest): bass and treble share "TFR".
  latestKey: string;
  // Relative commands, for increment/decrement while the current value is not known yet.
  up: string;
  down: string;
}

// Signed eISCP level: sign + hex digits counting `unit` steps; zero is "0" + zeros ("00" for one digit, "000" for two).
export function encodeSignedLevel(value: number, unit: number, digits: number): string {
  const steps = Math.round(Math.abs(value) / unit);
  if (steps === 0) return "0".repeat(digits + 1);
  return (value < 0 ? "-" : "+") + steps.toString(16).toUpperCase().padStart(digits, "0");
}

export const NUMBER_SETTINGS: readonly NumberSetting[] = [
  {
    suffix: NUMBER_SUFFIX.bass,
    label: "Bass control",
    min: -10,
    max: 10,
    step: 1,
    deviceClass: NumberDeviceClasses.AudioLevel,
    encode: (v) => `TFRB${encodeSignedLevel(v, 1, 1)}`,
    latestKey: "TFRB",
    up: "TFRBUP",
    down: "TFRBDOWN"
  },
  {
    suffix: NUMBER_SUFFIX.treble,
    label: "Treble control",
    min: -10,
    max: 10,
    step: 1,
    deviceClass: NumberDeviceClasses.AudioLevel,
    encode: (v) => `TFRT${encodeSignedLevel(v, 1, 1)}`,
    latestKey: "TFRT",
    up: "TFRTUP",
    down: "TFRTDOWN"
  },
  {
    suffix: NUMBER_SUFFIX.vocal,
    label: "Vocal control",
    min: 0,
    max: 5,
    step: 1,
    encode: (v) => `VOC${String(Math.round(v)).padStart(2, "0")}`,
    latestKey: "VOC",
    up: "VOCUP",
    down: "VOCDOWN"
  },
  {
    suffix: NUMBER_SUFFIX.center,
    label: "Center level control",
    min: -12,
    max: 12,
    step: 0.5,
    deviceClass: NumberDeviceClasses.AudioLevel,
    encode: (v) => `CTL${encodeSignedLevel(v, 0.5, 2)}`,
    latestKey: "CTL",
    up: "CTLUP",
    down: "CTLDOWN"
  },
  {
    suffix: NUMBER_SUFFIX.subwoofer,
    label: "Subwoofer level control",
    min: -15,
    max: 12,
    step: 0.5,
    deviceClass: NumberDeviceClasses.AudioLevel,
    encode: (v) => `SWL${encodeSignedLevel(v, 0.5, 2)}`,
    latestKey: "SWL",
    up: "SWLUP",
    down: "SWLDOWN"
  }
];

// Clamp to the range and snap to the step grid.
export function normalizeValue(setting: NumberSetting, value: number): number {
  const clamped = Math.min(setting.max, Math.max(setting.min, value));
  return Math.round((clamped - setting.min) / setting.step) * setting.step + setting.min;
}

export function createNumberEntities(avrEntry: string, displayBaseName: string, cmdHandler: uc.CommandHandler): uc.Entity[] {
  return NUMBER_SETTINGS.map(
    (setting) =>
      new uc.Number(
        `${avrEntry}${setting.suffix}`,
        { en: `${displayBaseName} ${setting.label}` },
        {
          attributes: { [NumberAttributes.State]: NumberStates.Unknown, [NumberAttributes.Value]: null },
          ...(setting.deviceClass ? { deviceClass: setting.deviceClass } : {}),
          options: { [NumberOptions.Min]: setting.min, [NumberOptions.Max]: setting.max, [NumberOptions.Step]: setting.step },
          cmdHandler
        }
      )
  );
}

export class NumberEntityHandler {
  constructor(
    private readonly connectionManager: IPhysicalConnectionLookup,
    private readonly avrInstances: IAvrInstanceLookup
  ) {}

  async handle(entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }): Promise<uc.StatusCodes> {
    log.info("%s [%s] command: %s", logSource, entity.id, cmdId, params);
    const setting = NUMBER_SETTINGS.find((s) => entity.id.endsWith(s.suffix));
    if (!setting) return uc.StatusCodes.NotFound;
    const avrEntry = entity.id.slice(0, -setting.suffix.length);
    const instance = this.avrInstances.get(avrEntry);
    if (!instance) {
      log.error("%s [%s] No AVR instance found", logSource, entity.id);
      return uc.StatusCodes.NotFound;
    }
    const connection = this.connectionManager.getPhysicalConnection(buildPhysicalAvrId(instance.config.model, instance.config.ip));
    if (!connection) return uc.StatusCodes.ServiceUnavailable;
    if (!(await ensureEiscpConnected(connection.eiscp, { model: instance.config.model, host: instance.config.ip, port: instance.config.port }, entity.id, logSource))) {
      return uc.StatusCodes.Timeout;
    }

    const command = this.commandFor(setting, entity, cmdId, params);
    if (command === undefined) return uc.StatusCodes.BadRequest;
    try {
      await connection.eiscp.rawLatest(command, setting.latestKey);
      return uc.StatusCodes.Ok;
    } catch (err) {
      log.error("%s [%s] Failed to send %s: %s", logSource, entity.id, command, err);
      return uc.StatusCodes.ServerError;
    }
  }

  private commandFor(setting: NumberSetting, entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }): string | undefined {
    if (cmdId === NumberCommands.SetValue) {
      const value = Number(params?.value);
      return Number.isFinite(value) ? setting.encode(normalizeValue(setting, value)) : undefined;
    }
    if (cmdId !== NumberCommands.Increment && cmdId !== NumberCommands.Decrement) return undefined;
    const direction = cmdId === NumberCommands.Increment ? 1 : -1;
    const current = (entity.attributes ?? {})[NumberAttributes.Value];
    if (typeof current !== "number") return direction > 0 ? setting.up : setting.down;
    const step = Number(params?.step ?? setting.step);
    return setting.encode(normalizeValue(setting, current + direction * (Number.isFinite(step) && step > 0 ? step : setting.step)));
  }
}
