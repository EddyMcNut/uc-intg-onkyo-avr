# Architecture

_this doc is generated_

This is an event-driven Unfolded Circle integration for Onkyo, Pioneer and Integra AVRs.

## Way of working

- First make it work; then iterate towards nicer implementations.
- Aim for the pragmatic sweet spot between **SOLID** and **KISS**
- Perfect is the enemy of good.
- Prefer small, testable responsibilities, but do not create abstractions without a useful reason.

## Event-based setup

The integration does not wait for a response to complete normal commands.

```mermaid
flowchart LR
  Remote[UC Remote] -->|command/event| API[Integration API]
  API --> Driver[Driver]
  Driver --> AVR[AVR]
  AVR -->|async state event| Driver
  Driver -->|entity update| API
  API --> Remote
```

Outbound commands are queued by `EiscpDriver`. Inbound AVR events are parsed, emitted as `data` events, and applied to entity state by `CommandReceiver` and its processors.

There is no polling: the integration only queries the AVR in response to an event (connection, subscription, input change, start of playback, a transient reply such as `N/A`), each such follow-up is capped, and no timer repeats by itself.

### Detecting a dead connection without polling

An AVR that loses mains power or network does not close the TCP connection: no FIN arrives, so the connection looks open for as long as the operating system keeps retrying (minutes). Commands written to it vanish while the entities stay available.

The usual answer would be a heartbeat: TCP keep-alive, or a query every minute while the AVR is silent. Both keep sending for as long as the Remote is awake, which costs battery and radio wake-ups for nothing most of the time. Instead, `EiscpDriver` checks the connection only after it sent a command, because the AVR answers almost every command within ~50 ms (`PWR01` echoes `PWR01`, `MVLUP` reports the new volume):

```mermaid
sequenceDiagram
  participant I as EiscpDriver
  participant A as AVR
  I->>A: command (e.g. MVLUP)
  alt AVR sends anything within REPLY_TIMEOUT (5 s)
    A-->>I: reply (or any other message)
    Note over I: check ends
  else nothing within 5 s
    I->>A: PWRQSTN (one power query)
    alt AVR answers
      A-->>I: PWR00 / PWR01
      Note over I: check ends (the command had no reply of its own)
    else nothing within 5 s
      Note over I: close the socket → connectionLost → ReconnectionManager (first attempt after 3 s)
    end
  end
```

- Any data from the AVR ends the check; a check already running covers further commands.
- The power query keeps a command without a reply of its own from dropping a healthy connection: the connection is only closed when the AVR stays silent twice.
- Nothing is sent while the integration is idle: no keep-alive, no timer.
- Trade-off: a dead connection is found at the first command after it died. That command is lost; the next one works once the reconnect is done.

The same pattern, an event-triggered follow-up with a cap, is used elsewhere:

- AV info re-query (`CommandReceiver`): audio and video are both asked once more 4 s after either of them changed, or while the audio format is transient such as `N/A`; a report that changes nothing ends it, and at most 3 in a row.
- AVR info document (NRI, `AvrInfoRefresh`): asked once at connect or setup save; asked again after 10 s only by an AVR that did not answer or whose answer still changed presets, inputs or settings (some AVRs first report an incomplete preset list), at most twice.

## Configuration and zones

### Schema

The persisted configuration is an `IntegrationConfig` containing an array of `AvrConfig` entries. Each entry represents one physical AVR and one zone.

The physical connection key is `model + ip`. Zone entity IDs additionally include `zone`.

Listening-mode preferences and input-source preferences are physical-AVR settings. They are
stored on the configured AVR-zone entries for compatibility with the current configuration schema,
but the setup flow applies the same settings to every configured zone belonging to that physical
AVR. AVR-reported input catalogs and learned listening-mode names are also kept per physical AVR,
not per zone.

The options that choose which optional entities are created ("Create … entity?" on the last setup page) are
described once, in `ENTITY_OPTIONS` (`configConstants.ts`): key, default, how a value is read and the message for one
that cannot be read. Defaults, the config types, normalizing, validation, the setup prefill and both save paths are
derived from it; the form texts are in `ENTITY_OPTION_FIELDS` (`setupFormBuilder.ts`), which the compiler keeps
complete. A new entity option is one entry in each, plus its own use.

During initial setup, the integration applies the default preferences. Users can configure them
afterward through setup. When more than one physical AVR is configured, setup first asks which AVR
should be reconfigured; zones are not selected separately.

### One AVR, one zone

```mermaid
flowchart LR
  Config[config.json<br/>1 AvrConfig] --> Driver[Driver]
  Driver --> Register[EntityRegistrationCoordinator]
  Driver --> Connect[ConnectCoordinator]
  Connect --> Physical[1 physical AVR]
  Physical --> Transport[1 EiscpDriver]
  Physical --> Receiver[1 CommandReceiver]
  Physical --> Zone[1 zone instance<br/>main]
  Zone --> Sender[1 CommandSender]
  Sender --> Transport
  Receiver --> Entities[media player + configured entities]
```

### Two AVRs, four zones

```mermaid
flowchart LR
  Config[config.json<br/>4 AvrConfig entries] --> Driver[Driver]
  Driver --> Connect[ConnectCoordinator]
  Connect --> A[Physical AVR A]
  Connect --> B[Physical AVR B]
  A --> AT[1 EiscpDriver]
  A --> AR[1 CommandReceiver]
  A --> A1[main zone]
  A1 --> AS1[1 CommandSender]
  B --> BT[1 EiscpDriver]
  B --> BR[1 CommandReceiver]
  B --> B1[main zone]
  B --> B2[zone2]
  B --> B3[zone3]
  B1 --> BS1[CommandSender]
  B2 --> BS2[CommandSender]
  B3 --> BS3[CommandSender]
```

One `EiscpDriver` and one `CommandReceiver` are created per physical AVR. `ConnectCoordinator` deduplicates physical connections, then creates one `AvrInstance` and one `CommandSender` per configured zone.

Therefore the one-zone example has **1 transport, 1 receiver and 1 sender**. The two-AVR example has **2 transports, 2 receivers and 4 senders**: one sender for AVR A and three senders for AVR B.

## Command flow

Volume, simple commands, text commands and remote commands converge on the same eISCP transport path. The entry adapter differs; the AVR connection and event path do not.

```mermaid
flowchart TD
  Volume[Volume command] --> Sender[CommandSender]
  Simple[Simple command] --> Sender
  Text[Text/raw command] --> RemoteHandler[remoteEntityCommandHandler]
  Remote[Remote command] --> RemoteHandler
  RemoteHandler --> Eiscp[EiscpDriver.command/raw]
  Sender --> Eiscp
  Eiscp --> Workflow[EiscpCommandWorkflow<br/>only for multi-step AVR workflows]
  Workflow --> Queue[send queue]
  Eiscp --> Queue
  Queue --> AVR[AVR]
  AVR -->|async response| Receiver[CommandReceiver]
  Receiver --> State[AvrStateManager / zone processors]
  State --> Entities[Integration API entity attributes]
```

### Asynchronous volume example

```mermaid
sequenceDiagram
  participant U as UC Remote
  participant S as CommandSender
  participant E as EiscpDriver
  participant A as AVR
  participant R as CommandReceiver
  participant I as Integration API

  U->>S: volume up
  S->>E: raw("MVLUP1")
  E-->>E: enqueue and return
  E->>A: eISCP packet
  A-->>E: MVL update
  E->>R: data event
  R->>I: updated volume attributes
```

The command result means that the command was accepted or queued. The authoritative volume value comes from the AVR's later state event.

## Layers and main classes

### Platform / application layer

- `Driver` — integration entry point and lifecycle orchestration.
- `SetupHandler` — setup UI and configuration flow.
- `EntityRegistrationCoordinator` — applies entity-registration policy.
- `EntityRegistrar` — builds media players, sensors, selects, numbers, switches and remotes.
- `EntityPublisher` — (re-)registers entities and pushes option lists (input sources, tuner presets).
- `AvrInfoApplier` — applies an AVR info reply: stores resolved settings, updates the entities that carry them.
- `AvrInfoRefresh` — when to ask the AVR info (NRI) again: only while an AVR did not answer or its answer still changed something, at most twice.

### Connection / infrastructure layer

- `ConnectCoordinator` — creates physical connections and zone instances.
- `ConnectionManager` — owns physical AVR connections. Holds the reconnect of an AVR while setup's input-source probe talks to it: the AVR keeps one connection per source address, so reconnecting would drop the probe. Reports an AVR unavailable once per outage, not after every failed attempt. `ensureConnected` is the one way to bring a connection back, for the Remote connecting or waking, a subscription and a command (`ensureConnectedForCommand`: quick attempts, an answer within 8 s): it shares running attempts, queries the state of all zones afterwards and schedules retries when it fails.
- `ReconnectionManager` — retry and backoff scheduling. Runs one reconnection round per AVR at a time (Remote connects, subscriptions and commands during a round share its result; a waiting command speeds it up); each attempt gets its own timeout and waits it out even when it fails at once (unreachable host).
- `SetupInputSourceProbe` — temporary setup-time discovery/NRI connection.
- `EiscpDriver` — TCP/UDP transport, framing, queues, lifecycle events and the reply check after commands.

### Domain / application behavior layer

- `CommandSender` — standard media-player command adapter.
- `remoteEntityCommandHandler` — remote and text-command adapter.
- `CommandReceiver` — inbound event dispatcher.
- `ZoneAgnosticUpdateProcessor` — routes events shared across zones.
- `AvrStateManager` — per-zone state and entity-state projection.
- `EiscpCommandWorkflow` — TuneIn and network-service multi-command workflows.
- `PlayMediaCommandHandler` — media-service playback decisions.
- `NetMenuControl` (`netMenuControl.ts`, one per AVR in its `AvrContext`) — who may walk the NET menu, which all zones share: one sequence at a time. An action of the user (preset, service, media item, Back) stops the running one; loading the TuneIn presets in the background only starts when nothing runs. `EiscpDriver.raw()` refuses commands of a stopped sequence. New code that navigates the menu in several steps runs inside `navigate()`.
- `learnedSimpleCommands.ts` — simple commands for the names learned from the AVR, on top of the fixed ones in `simpleCommands.ts`. Input commands are stored per AVR in the config (`inputCommands`) so an earlier name keeps working after a rename; listening mode commands follow from the learned modes in `listeningModes`. `EntityPublisher.publishLearnedCommands()` adds new ones to the media player and remote entity, `EiscpDriver.learnedSimpleCommand()` sends them.
- `BluetoothTxControl` (`bluetoothTransmitter.ts`, one per AVR in its `AvrContext`) — the Bluetooth transmitter setting (setup command `sBTC`): one change at a time, confirmed by asking the AVR right after the change (queue threshold) and then every second (at most 4 checks), since the AVR reports no change by itself; used by its select entity and its simple commands.
- `NumberEntityHandler` — the optional number entities (tone, vocal, temporary center and subwoofer level): `NUMBER_SETTINGS` in `numberEntities.ts` holds each one's range, step and eISCP encoding; reports reach them through `CommandReceiver`, next to the sensors of the same values.
- `soundSettings.ts` — the optional sound switch entities (`SoundSwitchHandler`) and sound select entities (`SelectEntityHandler` with `soundSelectSpec`): `SOUND_SWITCHES` and `SOUND_SELECTS` hold each one's command and options. They show only what the AVR reports, so each change is followed by one query; the state query asks only the settings a zone has entities for. The Late Night options follow the audio format in the IFA reports (`AvrContext.lateNightOptions`).
- `remoteFirmware.ts` — what the connected Remote's firmware supports. `Driver` asks the version on each connect; from 2.15.0 the remote entity's page gets a power switch, older firmware keeps the power icon.

### Protocol / pure-function layer

- `eiscp-packet.ts` — eISCP frame encoding and extraction.
- `eiscp-command-parser.ts` — raw command parsing and state mapping.
- `eiscp-commands.ts` — the command and value definitions: the only place to add or correct a code.
- `eiscp-mappings.ts` — the same definitions by name, for sending: built from `eiscp-commands.ts` at startup, plus the few names and number ranges that table cannot express.
- `zoneMappings.ts` — zone-specific command prefixes.
- `audioFormatClassifier.ts`, `menuEntryParser.ts`, `eiscp-multi-zone.ts` — isolated parsing and transformation helpers.
- `volumeConversion.ts` — slider position ↔ AVR display value ↔ ISCP volume, and the volume sensor's dB display.
- `tunerPresetRecall.ts` — maps a Tuner Presets option to the `PRS` slot command.
- `listeningModeSelection.ts` — sends a Listening Mode option. The select shows it just before it is sent, so the AVR's answer (the mode that stays active when it refuses one) has the last word; after the answer `N/A` the receiver asks the mode once.

### State and service modules

- `avrInfoStore`, `inputSourceStore`, `tunerPresetStore` — learned AVR data.
- `NetPathTracker` — where the AVR is in each network service's menu, taken from its list headers; the basis for the title-path media ids.
- TuneIn, Tidal, Deezer and Music Server browser modules — service-specific browsing state and behavior.
- `ZoneAgnosticMediaStateStore` and `ZoneMediaRenderer` — shared playback metadata and artwork.

The intended dependency direction is: platform/application → connection/domain behavior → transport/protocol, with pure functions kept independent wherever practical.
