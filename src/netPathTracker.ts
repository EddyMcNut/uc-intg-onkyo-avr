// Where in each network service's menu the AVR is: the titles from the service's root list to the list it shows,
// for the title-path media ids (titlePathIds.ts).
//
// Taken from the AVR itself: every service's root list is NLT layer 01 (its title is the service name) and every
// deeper list's NLT title is the title of the item selected to open it (TX-RZ50: TuneIn, Tidal, Deezer and Music
// Server alike). So
// a list NLT at layer L gives the path's first L-1 titles: Back, Main Menu and even the AVR's front panel need no
// bookkeeping. The NLT cannot tell two items with the same title apart; when the integration itself opens a folder
// it notes that item's segment (with its occurrence) for the next layer.
import type { BrowseServiceId } from "./browseServiceContract.js";
import type { PathSegment } from "./titlePathIds.js";

const titleMatches = (selected: string, shown: string): boolean => shown.length > 0 && (selected === shown || selected.startsWith(shown));

export class NetPathTracker {
  private readonly paths = new Map<BrowseServiceId, PathSegment[]>();
  // The folder the integration opened last, per service: the segment for the list at `depth` (path length).
  private readonly pending = new Map<BrowseServiceId, { depth: number; segment: PathSegment }>();

  // A list NLT (not the playback screen) of a service, with its layer (01 = the service's root list) and title.
  onListHeader(service: BrowseServiceId, layer: number, title: string): void {
    if (layer < 1) return;
    const depth = layer - 1;
    const previous = this.paths.get(service) ?? [];
    // A list whose parents are not known (the first list seen after a (re)connect is a deep one, e.g. TuneIn Dublin
    // at layer 05): the NLT gives only its own title, so the path stays unknown rather than being just that title.
    if (depth - 1 > previous.length) {
      this.paths.delete(service);
      this.pending.delete(service);
      return;
    }
    const path = previous.slice(0, Math.max(0, depth - 1));
    const pending = this.pending.get(service);
    if (depth >= 1) {
      const kept = previous[depth - 1];
      // The folder the integration opened (the NLT may cut a long title short).
      if (pending && pending.depth === depth && titleMatches(pending.segment.title, title)) path.push(pending.segment);
      // Back to a level whose list is known: keep its segment (its occurrence).
      else if (kept && kept.title === title) path.push(kept);
      else path.push({ title, occurrence: 1 });
    }
    // Kept while the AVR first returns from the playback screen to the list the folder is in (a shallower NLT).
    if (pending && depth >= pending.depth) this.pending.delete(service);
    this.paths.set(service, path);
  }

  // The integration opens a folder of the list the AVR shows: its segment names the next list.
  noteFolderOpened(service: BrowseServiceId, segment: PathSegment): void {
    const path = this.path(service);
    if (path) this.pending.set(service, { depth: path.length + 1, segment });
  }

  // The titles from the service's root list to the list the AVR shows ([] = the root list); undefined until the AVR
  // has shown a list of that service (e.g. the integration started while the AVR was deep in a menu).
  path(service: BrowseServiceId): readonly PathSegment[] | undefined {
    return this.paths.get(service);
  }

  // Unknown again, e.g. after a reconnect.
  clear(): void {
    this.paths.clear();
    this.pending.clear();
  }
}
