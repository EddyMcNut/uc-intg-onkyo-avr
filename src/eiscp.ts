import { findAvrConfig, type ConfigSource } from "./configManager.js";
import net from "net";
import dgram from "dgram";
import log from "./loggers.js";

import EventEmitter from "events";
import { eiscpMappings } from "./eiscp-mappings.js";
import { DEFAULT_QUEUE_THRESHOLD, buildEntityId, buildPhysicalAvrId } from "./configConstants.js";
import type { NetMenuControl } from "./netMenuControl.js";
import type { NetStartup } from "./netStartup.js";
import { delay } from "./utils.js";
import { IscpCommandParser } from "./eiscp-command-parser.js";
import { createDefaultParserEffects } from "./parserEffects.js";
import { resolveIscpCommand, type IscpCommandContext } from "./iscpCommandResolver.js";
import { resolveLearnedSimpleCommand } from "./learnedSimpleCommands.js";
import type { AvrContextRegistry } from "./avrContext.js";
import { createEiscpPacket, extractIscpMessage, extractAllIscpMessages } from "./eiscp-packet.js";
import { ListRequestTracker } from "./listRequestTracker.js";
import { buildMultiZoneVolumeCommands, buildMultiZoneMuteCommands } from "./eiscp-multi-zone.js";
import { WAIT_FOR_CONNECT_TIMEOUT, CONNECTION_TIMEOUT, REPLY_TIMEOUT } from "./constants.js";
import type { AvrStateReader } from "./eiscp-command-parser.js";
import { EiscpCommandWorkflow } from "./eiscpCommandWorkflow.js";
import type { EiscpConfig } from "./eiscpTypes.js";

const NOOP_STATE_READER: AvrStateReader = {
  getSource: () => "unknown",
  getSubSource: () => "unknown"
};

const COMMAND_MAPPINGS = eiscpMappings.command_mappings;
const VALUE_MAPPINGS = eiscpMappings.value_mappings;
const logSource = "eISCP:";
const IGNORED_COMMANDS = new Set(["NMS", "NPB", "NJA", "EDV", "NFI", "NDN", "NTR", "NDS", "NLU"]); // Commands to ignore from AVR (NMS=menu, NPB=playback info, NLU=list URL info)
const THROTTLED_COMMANDS = new Set(["IFA", "IFV", "FLD"]); // Commands to send to incoming queue for throttling
// Power on of any zone: from standby it starts the AVR up (see netStartup.ts).
const POWER_ON = /^(PWR|ZPW|PW3|PW4)01/;
// The AVR's power report of a zone: zone and state.
const POWER_STATE = /^(PWR|ZPW|PW3|PW4)(00|01)/;
const FLD_VOLUME_HEX_PREFIX = "566F6C756D65"; // "Volume" in hex - skip these FLD messages
// Largest ISCP frame accepted. The largest real messages are the NRI info document (~10–20 KB) and album-art chunks;
// a header claiming more is garbage (or a different protocol on the port), and waiting for that many bytes would only
// grow the receive buffer.
const MAX_ISCP_FRAME_SIZE = 1024 * 1024;

// Data payload emitted on 'data' event
interface DataPayload {
  command: string | undefined;
  argument: string | number | string[] | Record<string, string> | undefined;
  zone: string | undefined;
  iscpCommand: string;
  host: string | undefined;
  port: number | undefined;
  model: string | undefined;
}

// Discovered AVR device info
interface DiscoveredDevice {
  host: string;
  port: string;
  model: string;
  mac: string;
  areacode: string;
}

// Command input as object
interface CommandInput {
  zone?: string;
  command: string;
  args: string | number;
}

export class EiscpDriver extends EventEmitter {
  public get connected(): boolean {
    return this.isConnected;
  }

  // Read-only access to the current driver configuration.
  public get eiscpConfig(): Readonly<EiscpConfig> {
    return this.config;
  }

  // Merge a partial config patch into the current configuration.
  public updateConfig(patch: Partial<EiscpConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  private config: EiscpConfig;
  private eiscp: net.Socket | null = null;
  private isConnected = false;
  private disconnectRequested = false;
  private connectPromise: Promise<{ model: string; host: string; port: number } | null> | null = null;
  // Sockets given up while still connecting (see abandonConnect). Their late timeout, error and close events must not
  // touch the driver's state: by then a newer socket may be connecting or connected.
  private readonly abandonedSockets = new WeakSet<net.Socket>();
  private sendQueue: Promise<void> = Promise.resolve();
  private pendingSendCount = 0;
  private lastSendTime = 0;
  private receiveQueue: Promise<void> = Promise.resolve();
  private readonly pendingIncoming = new Map<string, DataPayload>();
  // Values waiting in the send queue for rawLatest(), per ISCP command (e.g. "MVL").
  private readonly latestPending = new Map<string, string>();
  private incomingDrainScheduled = false;
  private tcpBuffer: Buffer = Buffer.alloc(0);
  // Whether the AVR still answers (see REPLY_TIMEOUT): how many data events it sent so far, the pending check after a
  // command, and whether that check already sent its power query.
  private receivedCount = 0;
  private replyCheckTimer: NodeJS.Timeout | null = null;
  private replyCheckQueried = false;
  // Drops list pages that arrive after a navigation (see listRequestTracker.ts).
  private readonly listRequests = new ListRequestTracker();
  private readonly commandParser: IscpCommandParser;
  private readonly commandWorkflow: EiscpCommandWorkflow;

  constructor(
    config: EiscpConfig | undefined,
    private readonly avrContexts: AvrContextRegistry,
    private readonly configSource: ConfigSource,
    private readonly stateReader: AvrStateReader = NOOP_STATE_READER
  ) {
    super();
    this.config = {
      host: config?.host,
      port: config?.port ?? 60128,
      model: config?.model,
      sendDelay: config?.sendDelay ?? DEFAULT_QUEUE_THRESHOLD,
      receiveDelay: config?.receiveDelay ?? DEFAULT_QUEUE_THRESHOLD,
      netMenuDelay: config?.netMenuDelay ?? 2500,
      tuneinPresetPosition: config?.tuneinPresetPosition ?? 1,
      configuredZones: config?.configuredZones,
      idInputSources: config?.idInputSources,
      networkNavigationMode: config?.networkNavigationMode,
      replyTimeoutMs: config?.replyTimeoutMs ?? REPLY_TIMEOUT
    };
    this.commandParser = new IscpCommandParser((zone) => buildEntityId(this.config.model!, this.config.host!, zone), this.stateReader, createDefaultParserEffects(this.avrContexts), this.avrContexts);
    this.commandWorkflow = new EiscpCommandWorkflow({
      avrContexts: this.avrContexts,
      getConfig: () => this.config,
      showsTuneInPresets: () =>
        (this.config.configuredZones ?? ["main"]).some((zone) => findAvrConfig(this.configSource, buildEntityId(this.config.model!, this.config.host!, zone))?.tuneinMenuStyle !== "full"),
      raw: (...args) => this.raw(...args),
      netMenu: () => this.netMenu(),
      publishMetadata: (metadata, command) => {
        this.commandParser.patchMetadata(metadata);
        this.emit("data", {
          command: "metadata",
          argument: { ...this.commandParser.getMetadata() },
          zone: "main",
          iscpCommand: command,
          host: this.config.host,
          port: this.config.port,
          model: this.config.model
        });
      },
      getMetadata: () => this.commandParser.getMetadata()
    });
    if (this.listenerCount("error") === 0) {
      this.on("error", (err: Error) => {
        log.error("%s eiscp error (unhandled):", logSource, err);
      });
    }
  }

  async discover(options?: { devices?: number; timeout?: number; address?: string; port?: number; subnetBroadcast?: string }): Promise<DiscoveredDevice[]> {
    return new Promise((resolve, reject) => {
      const result: DiscoveredDevice[] = [];
      // Always default to broadcast unless address is explicitly provided
      const opts = {
        devices: options?.devices ?? 1,
        timeout: options?.timeout ?? 10,
        address: typeof options?.address === "string" ? options.address : "255.255.255.255",
        port: options?.port ?? 60128
      };
      const client = dgram.createSocket("udp4");
      let timeoutTimer: NodeJS.Timeout;
      function close() {
        try {
          client.close();
        } catch {}
        resolve(result);
      }
      client
        .on("error", (err: Error) => {
          log.error("%s UDP error:", logSource, err);
          try {
            client.close();
          } catch {}
          // Don't reject immediately - allow timeout to complete for graceful handling, Only reject if timeout hasn't been set yet (meaning bind failed)
          if (!timeoutTimer) {
            reject(err);
          }
        })
        .on("message", (packet: Buffer, rinfo: dgram.RemoteInfo) => {
          const message = extractAllIscpMessages(packet)[0] ?? extractIscpMessage(packet);
          const command = message.slice(0, 3);
          if (command === "ECN") {
            const data = message.slice(3).split("/");
            if (data.length < 4 || !data[0] || !data[1] || !data[2] || !data[3]) {
              log.warn("%s Ignoring malformed ECN discovery response from %s", logSource, rinfo.address);
              return;
            }
            result.push({
              host: rinfo.address,
              port: data[1],
              model: data[0],
              mac: data[3].slice(0, 12),
              areacode: data[2]
            });
            if (result.length >= opts.devices) {
              clearTimeout(timeoutTimer);
              close();
            }
          }
        })
        .on("listening", () => {
          client.setBroadcast(true);
          const buffer = createEiscpPacket("!xECNQSTN");
          client.send(buffer, 0, buffer.length, opts.port, opts.address, (err) => {
            if (err) {
              // Log but don't fail - network might not be ready yet (ENETUNREACH)
              log.error("%s UDP send error (network may not be ready):", logSource, err);
              // Close client and resolve with empty result - configured AVRs will still be tried
              clearTimeout(timeoutTimer);
              close();
            }
          });
          timeoutTimer = setTimeout(close, opts.timeout * 1000);
        })
        .on("close", () => {
          log.info("%s UDP socket closed", logSource);
        })
        .bind(0, undefined, (err?: Error) => {
          if (err) log.error("%s UDP bind error:", logSource, err);
        });
    });
  }

  // `connectTimeoutMs` bounds the TCP connection establishment of a new socket; a reconnect attempt passes its own
  // timeout, so a longer attempt really gets the longer time.
  async connect(options?: EiscpConfig, connectTimeoutMs: number = CONNECTION_TIMEOUT): Promise<{ model: string; host: string; port: number } | null> {
    if (this.connectPromise) return this.connectPromise;
    const attempt = this.connectInternal(options, connectTimeoutMs);
    this.connectPromise = attempt;
    try {
      return await attempt;
    } finally {
      if (this.connectPromise === attempt) this.connectPromise = null;
    }
  }

  private async connectInternal(options: EiscpConfig | undefined, connectTimeoutMs: number): Promise<{ model: string; host: string; port: number } | null> {
    this.config = { ...this.config, ...options };
    // Discover host/model if missing
    if (!this.config.host || !this.config.model) {
      // Always use broadcast address for autodiscover if host is missing
      const hosts = await this.discover({ address: "255.255.255.255" });
      if (hosts && hosts.length > 0) {
        const h = hosts[0];
        this.config.host = h.host;
        this.config.port = Number(h.port);
        this.config.model = h.model;
      } else {
        log.error("%s No AVR found during discovery.", logSource);
        return null;
      }
    }
    // Ensure port is always a number
    const port = typeof this.config.port === "number" ? this.config.port : 60128;
    // If already connected, return info
    if (this.isConnected && this.eiscp) {
      return { model: this.config.model!, host: this.config.host!, port };
    }
    // A connection attempt may already be in progress. Reuse its socket rather
    // than calling socket.connect() a second time.
    if (this.eiscp) {
      return { model: this.config.model!, host: this.config.host!, port };
    }
    // Create new socket and connect
    const socket = net.connect(port, this.config.host!);
    this.eiscp = socket;
    // Bound connection establishment so failed attempts fail fast instead of hanging on
    // the OS-level TCP timeout. Disabled once the connection is established.
    this.eiscp.setTimeout(connectTimeoutMs);
    this.eiscp
      .on("timeout", () => {
        if (this.abandonedSockets.has(socket)) return;
        this.isConnected = false;
        socket.destroy();
      })
      .on("connect", () => {
        this.eiscp?.setTimeout(0); // no inactivity timeout on a live connection; replies are checked after commands
        this.tcpBuffer = Buffer.alloc(0); // Clear any stale bytes from a previous connection.
        this.listRequests.reset();
        this.isConnected = true;
        this.netStartup().connected();
        this.emit("connect"); // Emit connect event for waitForConnect()
      })
      .on("close", () => {
        if (this.abandonedSockets.has(socket)) return;
        const intentionalDisconnect = this.disconnectRequested;
        this.disconnectRequested = false;
        this.stopReplyCheck();
        this.tcpBuffer = Buffer.alloc(0);
        const wasConnected = this.isConnected;
        this.isConnected = false;
        if (this.eiscp === socket) this.eiscp = null;
        // `wasConnected` tells a dropped connection apart from a connection attempt that failed.
        this.emit("close", wasConnected);
        if (wasConnected) {
          log.warn("%s Connection closed for %s at %s:%d", logSource, this.config.model, this.config.host, this.config.port || 60128);
          // An established connection that we did not close ourselves: the AVR (or the network) dropped it, e.g. an
          // AVR reboot, or the AVR closing it because another client connected (setup's input-source probe).
          if (!intentionalDisconnect) this.emit("connectionLost");
        }
      })
      .on("error", (err) => {
        if (this.abandonedSockets.has(socket)) return;
        log.error("%s Socket error for %s at %s:%d - %s", logSource, this.config.model, this.config.host, this.config.port || 60128, err.message);
        this.isConnected = false;
        socket.destroy();
      })
      .on("data", (data: Buffer) => {
        this.receivedCount++;
        this.stopReplyCheck();
        // Accumulate into a stream buffer — ISCP frames can be split across TCP segments.
        this.tcpBuffer = Buffer.concat([this.tcpBuffer, data]);

        let offset = 0;
        while (offset + 16 <= this.tcpBuffer.length) {
          // Verify ISCP magic at current offset.
          if (this.tcpBuffer.toString("ascii", offset, offset + 4) !== "ISCP") {
            // Out of sync — advance one byte and retry.
            offset++;
            continue;
          }

          const headerSize = this.tcpBuffer.readUInt32BE(offset + 4);
          const dataSize = this.tcpBuffer.readUInt32BE(offset + 8);
          if (headerSize < 16 || dataSize < 4 || headerSize + dataSize > MAX_ISCP_FRAME_SIZE) {
            offset++;
            continue;
          }

          const frameEnd = offset + headerSize + dataSize;
          if (frameEnd > this.tcpBuffer.length) {
            // Incomplete frame — wait for more TCP data.
            break;
          }

          // Extract the complete ISC message (strip "!1" prefix and "\r\n" suffix). The AVR sends text as UTF-8
          // ("RTÉ Radio 1"); ascii decoding drops the high bit and turned "É" into "C" + a tab.
          const iscpMessage = this.tcpBuffer.toString("utf8", offset + headerSize + 2, frameEnd - 2);
          offset = frameEnd;

          let command = iscpMessage.slice(0, 3);
          let value = iscpMessage.slice(3);

          // log.info("%s RAW (0) RECEIVE: [%s] %s %s", logSource, command, value);

          const power = POWER_STATE.exec(iscpMessage);
          if (command === "NDS") this.netStartup().netStatusReported();
          else if (power) this.netStartup().powerReported(power[1], power[2] === "01");

          if (IGNORED_COMMANDS.has(command)) {
            continue;
          }

          if (command === "NLA" && this.listRequests.isStale(value)) {
            log.info("%s dropped a late list page (NLA%s…): requested before the last navigation", logSource, value.slice(0, 6));
            continue;
          }

          if (command === "FLD" && value.slice(0, 12) === FLD_VOLUME_HEX_PREFIX) {
            continue;
          }

          value = String(value)
            .replace(/[\x00-\x1F]/g, "")
            .trim();

          const parsed = this.commandParser.parse(command, value);
          if (!parsed) {
            continue;
          }

          const dataPayload: DataPayload = {
            command: parsed.command,
            argument: parsed.argument,
            zone: parsed.zone,
            iscpCommand: iscpMessage,
            host: this.config.host,
            port: this.config.port,
            model: this.config.model
          };

          if (THROTTLED_COMMANDS.has(command)) {
            this.enqueueIncoming(dataPayload);
          } else {
            this.emit("data", dataPayload);
          }
        }

        // Keep any unconsumed bytes for the next data event.
        this.tcpBuffer = offset > 0 ? this.tcpBuffer.subarray(offset) : this.tcpBuffer;
      });
    return { model: this.config.model!, host: this.config.host!, port: this.config.port! };
  }

  // After a command: expect the AVR to send something within REPLY_TIMEOUT. Nothing at all → one power query; nothing
  // to that either → the connection is closed, which reports it lost and starts the normal reconnect. Any data from the
  // AVR ends the check. A check already running covers further commands.
  private startReplyCheck(socket: net.Socket): void {
    if (this.replyCheckTimer) return;
    const seen = this.receivedCount;
    const timeoutMs = this.config.replyTimeoutMs ?? REPLY_TIMEOUT;
    this.replyCheckTimer = setTimeout(() => {
      this.replyCheckTimer = null;
      if (this.eiscp !== socket || !this.isConnected || this.receivedCount !== seen) return;
      if (!this.replyCheckQueried) {
        log.debug("%s No reply from %s at %s within %dms after a command, asking its power state", logSource, this.config.model, this.config.host, timeoutMs);
        this.replyCheckQueried = true;
        this.raw("PWRQSTN").catch(() => {}); // its send starts the next check
        return;
      }
      log.warn("%s No reply from %s at %s to a command nor to a power query, closing the connection", logSource, this.config.model, this.config.host);
      this.replyCheckQueried = false;
      // Destroying the socket ends in its close event, which reports the connection as lost.
      socket.destroy();
    }, timeoutMs);
    this.replyCheckTimer.unref();
  }

  private stopReplyCheck(): void {
    if (this.replyCheckTimer) clearTimeout(this.replyCheckTimer);
    this.replyCheckTimer = null;
    this.replyCheckQueried = false;
  }

  // Give up a connection attempt that is still connecting, so the next attempt opens a fresh socket. Otherwise the next
  // attempt reuses the pending socket (see connectInternal) and fails as soon as that socket's own connect timeout
  // closes it, without getting its own time. Does nothing once connected.
  abandonConnect(): void {
    const socket = this.eiscp;
    if (!socket || this.isConnected) return;
    this.abandonedSockets.add(socket);
    this.eiscp = null;
    socket.destroy();
  }

  disconnect() {
    this.stopReplyCheck();
    const socket = this.eiscp;
    this.disconnectRequested = Boolean(socket);
    this.isConnected = false;
    this.eiscp = null;
    if (socket) {
      socket.destroy();
    }
  }

  // Enqueue a command to be sent with proper delay between commands. A function is called when the command's turn
  // comes, so the value can still change while it waits (see rawLatest).
  private enqueueSend(data: string | string[] | (() => string)): Promise<void> {
    const prevQueue = this.sendQueue;
    this.pendingSendCount++;
    if (typeof data !== "function") for (const cmd of typeof data === "string" ? [data] : data) this.listRequests.noteQueued(cmd.replace(/^![0-9a-zA-Z]/, ""));
    const task = (async () => {
      try {
        await prevQueue;
        const commands = typeof data === "function" ? [data()] : typeof data === "string" ? [data] : data;
        if (this.isConnected && this.eiscp) {
          for (const cmd of commands) {
            if (POWER_ON.test(cmd.replace(/^![0-9a-zA-Z]/, ""))) this.netStartup().powerOnSent();
            this.eiscp.write(createEiscpPacket(cmd));
          }
          this.lastSendTime = Date.now();
          this.startReplyCheck(this.eiscp);
          await delay(this.config.sendDelay! ?? DEFAULT_QUEUE_THRESHOLD);
        } else {
          throw new Error("Send command while not connected");
        }
      } finally {
        this.pendingSendCount--;
      }
    })();
    this.sendQueue = task.catch(() => {});
    return task;
  }

  // Enqueue an incoming message to be emitted with throttle delay
  private enqueueIncoming(data: DataPayload): void {
    // Coalesce throttled stream commands: only the latest value per command matters,
    // so stale intermediate frames (e.g. FLD scroll text) are dropped. This reduces
    // memory pressure and wasted work without losing the final state.
    this.pendingIncoming.set(data.command ?? data.iscpCommand, data);
    if (this.incomingDrainScheduled) {
      return;
    }
    this.incomingDrainScheduled = true;
    const prevQueue = this.receiveQueue;
    this.receiveQueue = (async () => {
      await prevQueue;
      try {
        await delay(this.config.receiveDelay ?? DEFAULT_QUEUE_THRESHOLD);
        this.incomingDrainScheduled = false;
        const batch = [...this.pendingIncoming.values()];
        this.pendingIncoming.clear();
        for (const payload of batch) {
          this.emit("data", payload);
        }
      } catch (err) {
        this.incomingDrainScheduled = false;
        log.error("%s Error processing queued incoming message:", logSource, err);
      }
    })();
  }

  // Send a raw ISCP command. Rejects when it belongs to a NET menu sequence that was stopped (see netMenuControl.ts).
  // `onSent` is called right before the command goes out, which can be a while after it was queued.
  async raw(data: string, onSent?: () => void): Promise<void> {
    if (!data) {
      throw new Error("No data provided");
    }
    this.netMenu().assertCurrent();
    if (!onSent) return this.enqueueSend(data);
    this.listRequests.noteQueued(data.replace(/^![0-9a-zA-Z]/, ""));
    return this.enqueueSend(() => {
      onSent();
      return data;
    });
  }

  // Drop a command when the transport is still pacing a previous send. This is
  // used for repeat-style commands such as volume up/down, where queuing stale
  // requests would continue changing the AVR after the button is released.
  // Returns once the command is accepted, not after the pause that follows it: the caller answers the Remote with it,
  // and a held button repeats only after that answer. The pause itself still holds for the next command.
  async rawIfAvailable(data: string): Promise<boolean> {
    if (!data) {
      throw new Error("No data provided");
    }
    const sendDelay = this.config.sendDelay ?? DEFAULT_QUEUE_THRESHOLD;
    const elapsed = Date.now() - this.lastSendTime;
    const reason =
      !this.isConnected || !this.eiscp
        ? "not connected"
        : this.pendingSendCount > 0
          ? `transport busy (${this.pendingSendCount} pending)`
          : elapsed < sendDelay
            ? `send pacing (${elapsed}ms/${sendDelay}ms)`
            : undefined;
    if (reason) {
      log.debug("%s Dropping paced raw command %s: %s", logSource, data, reason);
      return false;
    }
    log.debug("%s Accepting paced raw command %s", logSource, data);
    this.enqueueSend(data).catch((err) => log.warn("%s Paced raw command %s was not sent: %s", logSource, data, err));
    return true;
  }

  // Send a command of which only the latest value matters, such as an absolute volume from a slider: while one is
  // waiting in the send queue, a newer value replaces it instead of being queued after it or dropped. Dropping (as
  // rawIfAvailable does) would lose the value the slider was released at; queuing every value would replay the drag.
  // `key` says which values replace each other (default: the ISCP command, e.g. "MVL"); bass and treble are both "TFR"
  // commands but must not replace each other, so they pass "TFRB" and "TFRT".
  async rawLatest(data: string, key: string = data.slice(0, 3)): Promise<void> {
    if (!data) {
      throw new Error("No data provided");
    }
    const waiting = this.latestPending.has(key);
    this.latestPending.set(key, data);
    if (waiting) {
      log.debug("%s Replacing queued %s value with %s", logSource, key, data);
      return;
    }
    await this.enqueueSend(() => {
      const latest = this.latestPending.get(key) ?? data;
      this.latestPending.delete(key);
      return latest;
    });
  }

  private async sendIscp(iscpCommand: string, zone: string = "main"): Promise<void> {
    // Hot path: most commands are plain ISCP and do not require TIP/NSS special handling.
    if (!iscpCommand.startsWith("TIP") && iscpCommand.indexOf("NSS") === -1 && !iscpCommand.startsWith("NSV")) {
      if (iscpCommand.startsWith("NTC") && this.commandWorkflow.holdsPlayback(iscpCommand)) {
        // Answered at once: the start-up can take 20 s.
        this.commandWorkflow.sendPlaybackAfterStartup(iscpCommand).catch((err) => log.warn("%s %s not carried out: %s", logSource, iscpCommand, err));
        return;
      }
      await this.raw(iscpCommand);
      return;
    }

    // Handle TuneIn preset navigation.
    const done = this.commandWorkflow.send(iscpCommand, zone);
    if (this.netMenu().isNavigating() || !this.commandWorkflow.answersAtOnce()) {
      await done;
      return;
    }
    // Answered before it is carried out: the Remote only needs to know the command was accepted, and the walk can take
    // long (waiting for the AVR to start up, for its lists). Within a sequence the caller waits for its parts.
    done.catch((err) => log.warn("%s %s not carried out: %s", logSource, iscpCommand, err));
  }

  // Send a simple command for a name learned from the AVR. Returns false when `commandId` is not one.
  async learnedSimpleCommand(commandId: string, zone: string): Promise<boolean> {
    const iscpCommand = resolveLearnedSimpleCommand(commandId, zone, this.commandContext());
    if (!iscpCommand) return false;
    log.info("%s executing learned simple command '%s' → %s", logSource, commandId, iscpCommand);
    await this.sendIscp(iscpCommand, zone);
    return true;
  }

  // Send a command to the AVR
  async command(data: string | CommandInput): Promise<void> {
    let command: string, args: string | number, zone: string;

    if (typeof data === "string") {
      const normalizedData = data.toLowerCase();

      // Fast path: most commands are not multi-zone, so only check detailed variants when needed.
      if (normalizedData.startsWith("multi-zone-")) {
        if (normalizedData.startsWith("multi-zone-volume")) {
          await this.handleMultiZoneCommand(data, "volume");
          return;
        }
        if (normalizedData.startsWith("multi-zone-muting")) {
          await this.handleMultiZoneCommand(data, "muting");
          return;
        }
      }

      const parts = normalizedData.split(/[\s.=:]/).filter((item) => item !== "");
      if (parts.length === 3) {
        zone = parts[0];
        command = parts[1];
        args = parts[2];
      } else if (parts.length === 2) {
        zone = "main";
        command = parts[0];
        args = parts[1];
      } else {
        await this.sendIscp(this.commandToIscp(data, undefined, "main"), "main");
        return;
      }
    } else if (typeof data === "object" && data !== null) {
      zone = data.zone ?? "main";
      command = data.command;
      args = data.args;
    } else {
      await this.sendIscp(this.commandToIscp(String(data), undefined, "main"), "main");
      return;
    }
    await this.sendIscp(this.commandToIscp(command, args, zone), zone);
  }

  private async handleMultiZoneCommand(data: string, commandType: "volume" | "muting"): Promise<void> {
    const parts = data
      .toLowerCase()
      .split(/[\s]+/)
      .filter((item) => item !== "");

    if (parts.length !== 2) {
      log.warn("%s Invalid multi-zone-%s command format: %s", logSource, commandType, data);
      return;
    }

    const action = parts[1];
    const configuredZones = this.config.configuredZones ?? ["main"];
    const commands = commandType === "volume" ? buildMultiZoneVolumeCommands(action, configuredZones) : buildMultiZoneMuteCommands(action, configuredZones);

    if (commands.length === 0) {
      log.warn("%s No zones configured for multi-zone-%s action: %s (configured zones: %s)", logSource, commandType, action, configuredZones.join(", "));
      return;
    }

    log.info("%s Multi-zone %s command: %s -> sending %d zone commands (configured zones: %s)", logSource, commandType, data, commands.length, configuredZones.join(", "));
    this.enqueueSend(commands);
  }

  private netMenu(): NetMenuControl {
    return this.avrContexts.get(buildPhysicalAvrId(this.config.model ?? "", this.config.host ?? "")).netMenu;
  }

  private netStartup(): NetStartup {
    return this.avrContexts.get(buildPhysicalAvrId(this.config.model ?? "", this.config.host ?? "")).netStartup;
  }

  private commandToIscp(command: string, args: string | number | undefined, zone: string): string {
    return resolveIscpCommand(command, args, zone, this.commandContext());
  }

  private commandContext(): IscpCommandContext {
    return { config: this.config, stateReader: this.stateReader, avrContexts: this.avrContexts, configSource: this.configSource };
  }

  // Get all available commands
  getCommands(): string[] {
    const mappings = COMMAND_MAPPINGS as Record<string, string>;
    return Object.keys(mappings);
  }

  // Get all available values for a command
  getCommandValues(command: string): string[] {
    const parts = command.split(".");
    const cmd = parts.length === 2 ? parts[1] : parts[0];
    const prefix = (COMMAND_MAPPINGS as Record<string, string>)[cmd];
    const valueMap = (VALUE_MAPPINGS as Record<string, Record<string, unknown>>)[prefix] ?? {};
    return Object.keys(valueMap);
  }

  waitForConnect(timeoutMs = WAIT_FOR_CONNECT_TIMEOUT): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.isConnected) {
        resolve();
        return;
      }
      let timer: NodeJS.Timeout;
      const cleanup = () => {
        clearTimeout(timer);
        this.off("connect", onConnect);
        this.off("close", onClose);
        this.off("error", onError);
      };
      const onConnect = () => {
        cleanup();
        resolve();
      };
      const onClose = () => {
        cleanup();
        reject(new Error("Connection closed before AVR responded"));
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      timer = setTimeout(() => {
        cleanup();
        reject(new Error("Timeout waiting for AVR connection"));
      }, timeoutMs);
      this.on("connect", onConnect);
      this.on("close", onClose);
      this.on("error", onError);
    });
  }
}

export default EiscpDriver;
