/*jslint node:true nomen:true*/
"use strict";

import * as uc from "@unfoldedcircle/integration-api";
import { EiscpDriver } from "./eiscp.js";
import type { EiscpConfig } from "./eiscpTypes.js";
import { CommandSender as CommandSenderClass } from "./commandSender.js";
import { CommandReceiver as CommandReceiverClass } from "./commandReceiver.js";
import { AvrConfig, IntegrationConfig } from "./configConstants.js";

export type EiscpInstance = EiscpDriver;
export type CommandSender = CommandSenderClass;
export type CommandReceiver = CommandReceiverClass;

export interface AvrInstance {
  config: AvrConfig;
  commandSender: CommandSender;
}

export type PhysicalConnection = {
  eiscp: EiscpInstance;
  commandReceiver: CommandReceiver;
  avrConfig?: AvrConfig;
};

export type CreateCommandReceiverFn = (eiscp: EiscpInstance) => CommandReceiver;
export type CreateCommandReceiverFactory = (avrConfig: AvrConfig) => CreateCommandReceiverFn;
export type CreateCommandSenderFn = (avrSpecificConfig: IntegrationConfig, eiscp: EiscpInstance, commandReceiver: CommandReceiver) => CommandSender;
export type QueryAvrStateFn = (avrEntry: string, eiscp: EiscpInstance, context: string) => Promise<void>;
export type QueryAllZonesStateFn = (physicalAvr: string, eiscp: EiscpInstance, context: string) => Promise<void>;

// Factory that creates a new EiscpDriver instance — inject this instead of calling `new EiscpDriver()` directly.
export type EiscpDriverFactory = (config: EiscpConfig) => EiscpInstance;

// Narrow interfaces — ISP: handlers declare only the methods they actually call; concrete classes satisfy these structurally.

// Slice of ConnectionManager used by the entity command handlers.
export interface IPhysicalConnectionLookup {
  getPhysicalConnection(physicalAVR: string): PhysicalConnection | undefined;
  ensureConnectedForCommand(physicalAVR: string, entityId: string): Promise<boolean>;
}

// One-method slice of the AVR instance map used by the select-entity handlers.
export interface IAvrInstanceLookup {
  get(entry: string): AvrInstance | undefined;
}

// DIP: subset of CommandReceiver that CommandSender and avrState call. Interface placed here to break circular import.
export interface ICommandReceiver {
  whileTuneInPreloadStopped<T>(entityId: string, play: (wasPreloading: boolean) => Promise<T>): Promise<T>;
  maybeUpdateImage(entityId: string, force?: boolean): Promise<void>;
}

// Reading the per-entity AVR state. Components that only look at the state depend on this, not on AvrStateApi.
export interface AvrStateView {
  getSource(entityId: string): string;
  getSubSource(entityId: string): string;
  getVolume(entityId: string): number;
  getAudioFormat(entityId: string): string;
  getPowerState(entityId: string): string;
  getPlaybackStatus(entityId: string): string;
  isEntityOn(entityId: string): boolean;
  getEntitiesBySourceAndSubSource(source: string, subSource: string): string[];
  getEntitiesByPhysicalAvrAndSource(physicalAvrId: string, source: string): string[];
  isServiceEntryPending(entityId: string, serviceId: string): boolean;
}

// The per-entity AVR state with its changes. The driver creates one AvrStateManager and injects it. Some changes also
// update the Remote's entities when given the driver (`driver` parameters).
export interface AvrStateApi extends AvrStateView {
  setAudioFormat(entityId: string, audioFormat: string): boolean;
  setPowerState(entityId: string, powerState: string, driver?: uc.IntegrationAPI): boolean;
  setVolume(entityId: string, volume: number): boolean;
  setSource(entityId: string, source: string, eiscpInstance?: EiscpDriver, zone?: string, _driver?: uc.IntegrationAPI): boolean;
  setSubSource(entityId: string, subSource: string, eiscpInstance?: EiscpDriver, zone?: string, _driver?: uc.IntegrationAPI): boolean;
  setPlaybackStatus(entityId: string, playbackStatus: string, driver?: uc.IntegrationAPI): boolean;
  markServiceEntryPending(entityId: string, serviceId: string): void;
  clearServiceEntryPending(entityId: string): void;
  clearState(entityId: string): void;
  clearAllState(): void;
  applyMediaPlayerState(entityId: string, driver?: uc.IntegrationAPI): void;
  applyRemoteState(entityId: string, driver?: uc.IntegrationAPI): void;
  refreshAvrState(entityId: string, eiscpInstance?: EiscpDriver, zone?: string, driver?: uc.IntegrationAPI, queueThreshold?: number, commandReceiver?: ICommandReceiver): Promise<void>;
}
