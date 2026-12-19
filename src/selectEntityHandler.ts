// Generic handler for select-entity commands (Listening Mode, Input Selector).
// Entity suffix, EISCP command, log label, and options callback are parameterised to avoid duplication.

import * as uc from "@unfoldedcircle/integration-api";
import { SelectAttributes, SelectCommands } from "@unfoldedcircle/integration-api";
import { EiscpInstance, IPhysicalConnectionLookup, IAvrInstanceLookup } from "./types.js";
import { buildPhysicalAvrId } from "./configConstants.js";
import log from "./loggers.js";

// Returned by sendOptionToAvr when the option was not sent because an earlier change still waits for the AVR.
export const SELECT_OPTION_BUSY = Symbol("select option busy");

// What a select entity handled by SelectEntityHandler is and how its options reach the AVR.
export interface SelectEntitySpec {
  // Entity ID suffix to strip when deriving the AVR entry (e.g. "_listening_mode").
  entitySuffix: string;
  // EISCP command name to send (e.g. "listening-mode").
  eiscpCommand: string;
  // Human-readable label used in log messages (e.g. "Listening Mode").
  logLabel: string;
  // Returns the ordered list of valid option strings for the given AVR entry.
  getOptions: (avrEntry: string) => string[];
  // Translate a UI option label to the eiscp argument sent to the AVR (default: identity).
  optionToArg?: (option: string) => string;
  // Send a selection to the AVR in a way the command table cannot express. Defaults to `eiscp.command()` with the
  // configured command and `optionToArg`. Sends the option itself; may return the option it resolved to (e.g. a tuner
  // preset saved without its band) so the select shows one of its own options, or SELECT_OPTION_BUSY when it sent
  // nothing because an earlier change is not done yet (the command then answers Conflict).
  sendOptionToAvr?: (eiscp: EiscpInstance, avrEntry: string, zone: string, option: string) => Promise<string | void | typeof SELECT_OPTION_BUSY>;
  // The select shows a new option only when the AVR reports it, not as soon as it was sent (for a setting the AVR
  // applies with a delay).
  showOnlyAvrReports?: boolean;
  // The select shows a new option just before it is sent, so the AVR's answer comes after it: the AVR may refuse the
  // option and answer with the one that stays active, often before the send is done (it includes the pause between two
  // commands). If sending fails, the select shows the previous option again.
  showBeforeSending?: boolean;
}

export class SelectEntityHandler {
  private readonly logSource: string;
  private readonly entitySuffix: string;
  private readonly eiscpCommand: string;
  private readonly logLabel: string;
  private readonly getOptions: (avrEntry: string) => string[];
  private readonly optionToArg: (option: string) => string;
  private readonly sendOptionToAvr?: SelectEntitySpec["sendOptionToAvr"];
  private readonly showOnlyAvrReports: boolean;
  private readonly showBeforeSending: boolean;

  constructor(
    private readonly driver: uc.IntegrationAPI,
    private readonly connectionManager: IPhysicalConnectionLookup,
    private readonly avrInstanceManager: IAvrInstanceLookup,
    spec: SelectEntitySpec
  ) {
    this.entitySuffix = spec.entitySuffix;
    this.eiscpCommand = spec.eiscpCommand;
    this.logLabel = spec.logLabel;
    this.getOptions = spec.getOptions;
    this.optionToArg = spec.optionToArg ?? ((option) => option);
    this.sendOptionToAvr = spec.sendOptionToAvr;
    this.showOnlyAvrReports = spec.showOnlyAvrReports ?? false;
    this.showBeforeSending = spec.showBeforeSending ?? false;
    // Derive "listeningModeHandler:" / "inputSelectorHandler:" from the suffix.
    this.logSource = spec.entitySuffix.slice(1).replace(/_(\w)/g, (_, c: string) => c.toUpperCase()) + "Handler:";
  }

  public async handle(entity: uc.Entity, cmdId: string, params?: { [key: string]: string | number | boolean }): Promise<uc.StatusCodes> {
    log.info("%s [%s] %s command: %s", this.logSource, entity.id, this.logLabel, cmdId, params);

    const avrEntry = entity.id.replace(this.entitySuffix, "");
    const instance = this.avrInstanceManager.get(avrEntry);

    if (!instance) {
      log.error("%s [%s] No AVR instance found", this.logSource, entity.id);
      return uc.StatusCodes.NotFound;
    }

    const physicalAVR = buildPhysicalAvrId(instance.config.model, instance.config.ip);
    const physicalConnection = this.connectionManager.getPhysicalConnection(physicalAVR);

    if (!physicalConnection) {
      log.error("%s [%s] No physical connection found", this.logSource, entity.id);
      return uc.StatusCodes.ServiceUnavailable;
    }

    if (!(await this.connectionManager.ensureConnectedForCommand(physicalAVR, entity.id))) {
      return uc.StatusCodes.Timeout;
    }

    try {
      const options = this.getOptions(avrEntry);
      const currentOption = ((entity.attributes || {})[SelectAttributes.CurrentOption] as string) || "";
      let newOption: string | undefined;

      switch (cmdId) {
        case SelectCommands.SelectOption:
          newOption = params?.option as string;
          break;
        case SelectCommands.SelectFirst:
          newOption = options[0];
          break;
        case SelectCommands.SelectLast:
          newOption = options[options.length - 1];
          break;
        case SelectCommands.SelectNext: {
          const i = options.indexOf(currentOption);
          if (i >= 0 && i < options.length - 1) newOption = options[i + 1];
          // UC select spec: `cycle` defaults to true when omitted.
          else if (params?.cycle !== false) newOption = options[0];
          break;
        }
        case SelectCommands.SelectPrevious: {
          const i = options.indexOf(currentOption);
          if (i > 0) newOption = options[i - 1];
          else if (params?.cycle !== false) newOption = options[options.length - 1];
          break;
        }
        default:
          log.warn("%s [%s] Unknown command: %s", this.logSource, entity.id, cmdId);
          return uc.StatusCodes.BadRequest;
      }

      if (!newOption) {
        log.warn("%s [%s] No option selected", this.logSource, entity.id);
        return uc.StatusCodes.BadRequest;
      }

      log.info("%s [%s] Setting %s to: %s", this.logSource, entity.id, this.logLabel.toLowerCase(), newOption);
      if (this.showBeforeSending) this.showOption(entity.id, newOption);
      try {
        if (this.sendOptionToAvr) {
          const sent = await this.sendOptionToAvr(physicalConnection.eiscp, avrEntry, instance.config.zone, newOption);
          if (sent === SELECT_OPTION_BUSY) return uc.StatusCodes.Conflict;
          newOption = sent || newOption;
        } else {
          await physicalConnection.eiscp.command({
            zone: instance.config.zone,
            command: this.eiscpCommand,
            args: this.optionToArg(newOption)
          });
        }
      } catch (err) {
        if (this.showBeforeSending) this.showOption(entity.id, currentOption);
        throw err;
      }

      if (!this.showOnlyAvrReports && !this.showBeforeSending) this.showOption(entity.id, newOption);

      return uc.StatusCodes.Ok;
    } catch (err) {
      log.error("%s [%s] Failed to set %s:", this.logSource, entity.id, this.logLabel.toLowerCase(), err);
      return uc.StatusCodes.ServerError;
    }
  }

  private showOption(entityId: string, option: string): void {
    this.driver.updateEntityAttributes(entityId, { [SelectAttributes.CurrentOption]: option });
  }
}
