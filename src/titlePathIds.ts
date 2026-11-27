// Stable media ids for menu browsing: `<service>:path:<segment>/<segment>/…`, the titles from the
// service's root list to the item. The AVR's lists are addressed by position only, and positions change (a playlist
// gains a track, a server sorts differently), so an id saved for later (e.g. in an activity) must name the item
// instead. A title that occurs more than once in one list is told apart by its occurrence: `…/Title#2` (a music
// server can list identical entries, e.g. the same track twice under one artist).
//
// A segment escapes only `%`, `/` and `#`: spaces and other characters stay, as UC limits media ids to 255 characters
// (UCR-integration-asyncapi.yaml, BrowseMediaItem.media_id). An id that would be longer is not built (the caller keeps
// the positional id).

export type PathSegment = { title: string; occurrence: number }; // occurrence 1 = the first item with that title

export const MAX_MEDIA_ID_LENGTH = 255;

// The AVR's display rows (NLS, legacy navigation) cut titles at 64 characters (TX-RZ50: no row is longer;
// "18 - Can't Help Myself/2 Brothers On the 4th Floor - Gabber Top 100" shows as "… Gabber Top"), while the XML
// lists (modern) give the whole title. Titles are compared on their first 64 characters, so an id saved in one mode
// still finds its item in the other.
const DISPLAY_TITLE_LENGTH = 64;
const titleKey = (title: string): string => title.slice(0, DISPLAY_TITLE_LENGTH).trim();

const escapeTitle = (title: string): string => title.replace(/%/g, "%25").replace(/\//g, "%2F").replace(/#/g, "%23");

function unescapeTitle(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

export function formatSegment(segment: PathSegment): string {
  return escapeTitle(segment.title) + (segment.occurrence > 1 ? `#${segment.occurrence}` : "");
}

function parseSegment(text: string): PathSegment | undefined {
  const match = /^(.*?)(?:#(\d+))?$/.exec(text);
  const title = match ? unescapeTitle(match[1]) : undefined;
  if (!match || !title) return undefined;
  const occurrence = match[2] ? parseInt(match[2], 10) : 1;
  return occurrence >= 1 ? { title, occurrence } : undefined;
}

// The id of an item in the list at `path`; undefined when it would be longer than UC allows.
export function buildPathMediaId(service: string, path: readonly PathSegment[], item: PathSegment): string | undefined {
  const id = `${service}:path:${[...path, item].map(formatSegment).join("/")}`;
  return id.length <= MAX_MEDIA_ID_LENGTH ? id : undefined;
}

// The segments of a path id of this service, or undefined for any other id.
export function parsePathMediaId(service: string, mediaId: string | undefined): PathSegment[] | undefined {
  const prefix = `${service}:path:`;
  if (!mediaId?.startsWith(prefix) || mediaId.length === prefix.length) return undefined;
  const segments = mediaId.slice(prefix.length).split("/").map(parseSegment);
  return segments.every((segment): segment is PathSegment => segment !== undefined) ? segments : undefined;
}

export function sameSegment(a: PathSegment, b: PathSegment): boolean {
  return titleKey(a.title) === titleKey(b.title) && a.occurrence === b.occurrence;
}

export function samePath(a: readonly PathSegment[], b: readonly PathSegment[]): boolean {
  return a.length === b.length && a.every((segment, i) => sameSegment(segment, b[i]));
}

// The segment of each item of a list (in list order): its title and which occurrence of that title it is.
export function segmentsOf<T extends { title: string }>(items: readonly T[]): Map<T, PathSegment> {
  const seen = new Map<string, number>();
  const segments = new Map<T, PathSegment>();
  for (const item of items) {
    const key = titleKey(item.title);
    const occurrence = (seen.get(key) ?? 0) + 1;
    seen.set(key, occurrence);
    segments.set(item, { title: item.title, occurrence });
  }
  return segments;
}

// The item of a list (in list order) a segment names.
export function findBySegment<T extends { title: string }>(items: readonly T[], segment: PathSegment): T | undefined {
  for (const [item, itemSegment] of segmentsOf(items)) if (sameSegment(itemSegment, segment)) return item;
  return undefined;
}

// What a path id names, given where the AVR is (`path`, undefined = not known yet) and the list it shows:
// - "current": the list shown itself (the Remote pages it with the id it opened it with);
// - "item": an item of the list shown; `mismatch` when the id's parent is not the tracked path (callers navigate
//   there first, see titlePathNavigator.ts; a resolver reached without that takes the item by title from the list
//   shown, as with a positional id, and logs it);
// - undefined: not a path id of this service, or no such item in the list shown.
export type PathIdTarget<T> = { kind: "current"; segment: PathSegment } | { kind: "item"; option: T; segment: PathSegment; mismatch: boolean };

export function resolvePathMediaId<T extends { title: string }>(
  service: string,
  mediaId: string | undefined,
  path: readonly PathSegment[] | undefined,
  options: readonly T[]
): PathIdTarget<T> | undefined {
  const segments = parsePathMediaId(service, mediaId);
  if (!segments) return undefined;
  const leaf = segments[segments.length - 1];
  if (path && samePath(segments, path)) return { kind: "current", segment: leaf };
  const option = findBySegment(options, leaf);
  if (!option) return undefined;
  return { kind: "item", option, segment: leaf, mismatch: !path || !samePath(segments.slice(0, -1), path) };
}

// The path id of every item of the list shown (in list order); none when the path is not known yet. An item whose id
// would be too long is left out (the caller keeps its positional id).
export function pathMediaIdsOf<T extends { title: string }>(service: string, path: readonly PathSegment[] | undefined, options: readonly T[]): Map<T, string> {
  const ids = new Map<T, string>();
  if (!path) return ids;
  for (const [option, segment] of segmentsOf(options)) {
    const id = buildPathMediaId(service, path, segment);
    if (id) ids.set(option, id);
  }
  return ids;
}
