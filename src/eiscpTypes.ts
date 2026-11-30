/** Configuration shared by the transport and AVR command workflow layers. */
export interface EiscpConfig {
  host?: string;
  port?: number;
  model?: string;
  sendDelay?: number;
  receiveDelay?: number;
  netMenuDelay?: number;
  tuneinPresetPosition?: number;
  configuredZones?: string[];
  idInputSources?: import("./configConstants.js").InputSourceSettings;
  networkNavigationMode?: import("./configConstants.js").NetworkNavigationMode;
  // How long the AVR may stay silent after a command before the connection is doubted (ms; see REPLY_TIMEOUT).
  replyTimeoutMs?: number;
}
