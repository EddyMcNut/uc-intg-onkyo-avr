// Per-AVR runtime state. Each physical AVR ("MODEL HOST") gets one AvrContext holding the stores for that AVR, so no
// module keeps AVR state in a hidden global. The driver owns the AvrContextRegistry and passes it to the components
// that need AVR state.
import { TunerPresetStore } from "./tunerPresetStore.js";
import { InputSourceStore } from "./inputSourceStore.js";
import { AvrInfoStore } from "./avrInfoStore.js";
import { TuneInPresetStore } from "./tuneInBrowserStore.js";
import { createMenuBrowseState, type MenuBrowseOption, type MenuBrowseState } from "./menuBrowseState.js";
import { physicalAvrIdFromEntityId } from "./configConstants.js";
import { NetPathTracker } from "./netPathTracker.js";
import { BluetoothTxControl } from "./bluetoothTransmitter.js";
import type { SoundOptions } from "./soundSettings.js";
import { NetMenuControl } from "./netMenuControl.js";
import { NetStartup } from "./netStartup.js";

export class AvrContext {
  readonly tunerPresets = new TunerPresetStore();
  readonly inputs = new InputSourceStore();
  readonly avrInfo = new AvrInfoStore();
  readonly tuneInPresets = new TuneInPresetStore();
  // TuneIn Full Menu browse state (see tuneInMenuStore.ts).
  readonly tuneInMenu: MenuBrowseState<MenuBrowseOption> = createMenuBrowseState<MenuBrowseOption>();
  private readonly menuBrowseStates = new Map<string, MenuBrowseState<MenuBrowseOption>>();
  // What the AVR's NET display shows, from the UI type in each NLT: "playback" (u = 2) after a track or station
  // starts, "list" otherwise. On the playback screen a select (NLSI/NLAI) does nothing and NTCRETURN only goes back to
  // the list played from (TX-RZ50: every time observed); NTCLIST on a list switches to the playback screen.
  netScreen: "list" | "playback" | "unknown" = "unknown";
  // Number of NLT headers received (each one sets netScreen), so a caller can wait for the next one.
  netHeaderCount = 0;
  // The list the last NLT header opened: its service ("F3" the NET top list, "0E" TuneIn) and layer (0 the NET top
  // list, 1 a service's own top list); undefined on the playback screen or for a header without a layer.
  netList: { service: string; layer: number } | undefined;
  // The service of the last NLT header, on a list or the playback screen ("0A" Spotify shows its playback screen).
  netService: string | undefined;
  // Where in each service's menu the AVR is, for the title-path media ids (titlePathIds.ts).
  readonly netPaths = new NetPathTracker();
  // Who may walk the NET menu, one sequence at a time (see netMenuControl.ts).
  readonly netMenu = new NetMenuControl();
  // Whether the AVR is still starting up after power-on, so NET commands wait (see netStartup.ts).
  readonly netStartup = new NetStartup();
  // Changes of the Bluetooth transmitter setting, one at a time (see bluetoothTransmitter.ts).
  readonly bluetoothTx = new BluetoothTxControl();
  // The Late Night options for the format playing in the main zone; unset until the AVR reported one.
  lateNightOptions: SoundOptions | undefined;
  // Zone entity ids with a listening mode selection the AVR has not answered yet (see listeningModeSelection.ts).
  readonly unansweredListeningModeSelections = new Set<string>();

  constructor(readonly physicalAvrId: string) {}

  // Browse state of a menu-browse service (Tidal, Deezer, Music Server; see menuBrowseStore.ts), created on first use.
  menuBrowseState(serviceId: string): MenuBrowseState<MenuBrowseOption> {
    let state = this.menuBrowseStates.get(serviceId);
    if (!state) {
      state = createMenuBrowseState<MenuBrowseOption>();
      this.menuBrowseStates.set(serviceId, state);
    }
    return state;
  }
}

export class AvrContextRegistry {
  private readonly contexts = new Map<string, AvrContext>();

  // The context of a physical AVR, created on first use.
  get(physicalAvrId: string): AvrContext {
    let context = this.contexts.get(physicalAvrId);
    if (!context) {
      context = new AvrContext(physicalAvrId);
      this.contexts.set(physicalAvrId, context);
    }
    return context;
  }

  // The context of the AVR a zone entity id ("MODEL HOST ZONE") belongs to; undefined when the id has no AVR part.
  forEntity(entityId: string): AvrContext | undefined {
    const physicalAvrId = physicalAvrIdFromEntityId(entityId);
    return physicalAvrId ? this.get(physicalAvrId) : undefined;
  }

  // Forget one AVR, e.g. when it is removed from the configuration.
  delete(physicalAvrId: string): void {
    this.contexts.delete(physicalAvrId);
  }

  // Forget every AVR, e.g. when the configuration is cleared.
  clear(): void {
    this.contexts.clear();
  }
}
