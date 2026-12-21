import { listServiceIdsWith } from "./networkServices.js";

// Timing constants
// Default delay for state query intervals (ms)
export const QUERY_DEFAULT_DELAY = 250;
// Default timeout for TCP connection attempts (ms)
export const CONNECTION_TIMEOUT = 3000;
// Delay before re-querying AV info after a changed or transient format (ms)
export const AV_INFO_REQUERY_DELAY = 4000;
// Delay of the re-query when a network service starts playing (ms): the AVR reports the audio input ('NETWORK')
// ~0.4 s after NST turned to playing (TX-RZ50, TuneIn).
export const AV_INFO_REQUERY_PLAYBACK_DELAY = 1000;
// Re-queries in a row while the format keeps changing or stays transient. NET sources (Spotify, TuneIn, ...) report 'N/A' for as long
// as they do not play, so without a limit every 'N/A' reply would schedule the next query, forever.
export const AV_INFO_REQUERY_MAX = 3;
// How long the AVR may stay silent after a command before the connection is doubted (ms). The AVR answers almost every
// command (PWR01 → PWR01, MVL… → the new volume) within ~50 ms. After a command without any answer, one power query
// follows (every eISCP model answers it, also in network standby); without an answer to that either, the connection is
// treated as lost. An AVR that lost mains power or network otherwise leaves a connection that looks open for as long
// as the operating system keeps retrying: commands vanish and the entities stay available. Checked only after a
// command: nothing is sent while the integration is idle.
export const REPLY_TIMEOUT = 5000;
// How long a command may wait for the connection to the AVR (ms), and the pause between connect attempts in that time.
export const COMMAND_CONNECT_DEADLINE = 8000;
// The pause is kept short because a connect takes ~10 ms once the network is up, so the pause is most of the delay
// before the AVR is back; it only applies within such a short window, so the extra attempts stay bounded.
export const COMMAND_CONNECT_RETRY_PAUSE = 250;
// How long after the Remote connected or woke up failed connect attempts follow each other quickly (ms), every
// COMMAND_CONNECT_RETRY_PAUSE. The Remote's Wi-Fi is often not back yet then, and the connect fails at once.
export const REMOTE_CONNECT_FAST_RETRY_WINDOW = 8000;
// How long one album art request to the AVR's web server may take (ms), body included. Updates of the same AVR wait for
// the running one, so a request that hangs would otherwise block all artwork.
export const ALBUM_ART_TIMEOUT = 5000;
// Default timeout for waitForConnect (ms)
export const WAIT_FOR_CONNECT_TIMEOUT = 5000;

// Network service ids with a capability, derived from the single service table in networkServices.ts. Their callers
// match them as substrings of a sub-source or service name ("tunein" in "tunein radio"); for an exact service id use
// `hasServiceCapability`.

// Service ids that support album art
export const ALBUM_ART = listServiceIdsWith("albumArt");

// Service ids that support media browsing
export const MEDIA_BROWSING = listServiceIdsWith("browse");

// Service ids that support song metadata
export const SONG_INFO = listServiceIdsWith("songInfo");
