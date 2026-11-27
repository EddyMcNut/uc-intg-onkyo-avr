import { isNetworkServiceDisplayName } from "./networkServices.js";

// TuneIn titles come as "<frequency> | <name (genre)>" ("828 | 4EVER49 Radio (Adult Hits)") and as "<name> |
// (<genre>)" ("103.2 Dublin City FM | (Adult Hits)"). Drop the part before "|" only when it is a frequency;
// otherwise keep the name: "<name> (<genre>)" (review item 26).
export function normalizeTuneInLabel(label: string): string {
  const pipeIndex = label.indexOf("|");
  if (pipeIndex === -1) {
    return label.trim();
  }
  const before = label.substring(0, pipeIndex).trim();
  const after = label.substring(pipeIndex + 1).trim();
  if (!before || /^\d+(?:[.,]\d+)?$/.test(before)) return after;
  return after ? `${before} ${after}` : before;
}

// Returns the part before the first "|", or the full string if there is no pipe. Used to match NTI station names against preset entries.
export function extractTuneInStationKey(label: string): string {
  const pipeIndex = label.indexOf("|");
  if (pipeIndex === -1) return label.trim();
  return label.substring(0, pipeIndex).trim();
}

export function looksLikeTuneInDirectory(title: string, iconId?: string): boolean {
  const normalized = title.trim().toLowerCase();
  const normalizedIconId = (iconId || "").trim().toUpperCase();

  if (["29", "2A", "2B", "2C", "38", "3A", "3B", "3C", "3D", "43", "44"].includes(normalizedIconId)) {
    return true;
  }

  if (isNetworkServiceDisplayName(normalized)) {
    return true;
  }

  return [
    "login",
    "logout",
    "log out",
    "search",
    "browse",
    "my presets",
    "my favorites",
    "recent",
    "location",
    "by location",
    "by language",
    "by genre",
    "local radio",
    "genre",
    "music",
    "sports",
    "stations",
    "shows",
    "language",
    "languages",
    "topics",
    "categories",
    "profile",
    "following",
    "podcast",
    "podcasts",
    "talk",
    "news",
    "recommended",
    "trending"
  ].some((prefix) => normalized.startsWith(prefix));
}

export function unescapeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function parseTuneInXmlItems(xmlPayload: string): Array<{ title: string; stationKey: string; rawLabel: string; iconId: string; selectable: boolean }> {
  const itemMatches = [...xmlPayload.matchAll(/<item\b([^>]*)\/?>/gi)];

  return itemMatches.map((match) => {
    const attributes = match[1] || "";
    const rawTitle = unescapeXml((attributes.match(/\btitle="([^"]*)"/i)?.[1] || "").trim());
    const iconId = (attributes.match(/\biconid="([^"]*)"/i)?.[1] || "").trim();
    const selectable = (attributes.match(/\bselectable="([^"]*)"/i)?.[1] || "1") !== "0";

    return {
      title: normalizeTuneInLabel(rawTitle),
      stationKey: extractTuneInStationKey(rawTitle),
      rawLabel: rawTitle,
      iconId,
      selectable
    };
  });
}
