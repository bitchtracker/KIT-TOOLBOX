// Song Identifier: pure logic (response parsing, field mapping, error mapping, links, copy text).
// Erasable TS only, so `node scripts/unit/songid.test.ts` runs it directly.

export interface SongField {
  key: string;
  label: string;
  value: string;
  /** where the value came from (shown in the UI) */
  source: "Shazam" | "Apple Music";
}

export interface SongLink {
  key: "shazam" | "apple" | "spotify" | "youtube" | "youtubemusic" | "deezer";
  label: string;
  url: string;
  /** true when the link is a search for title + artist rather than a direct track page */
  search: boolean;
}

export interface SongMatch {
  title: string;
  artist: string;
  artwork?: string;
  fields: SongField[];
  links: SongLink[];
  /** Apple Music / iTunes track id and album id (for the optional lookup) */
  appleTrackId?: string;
  appleAlbumId?: string;
  /** recognised position inside the song, seconds */
  offset?: number;
  /** how many catalogue recordings matched (the service picks the first as its best guess) */
  candidates: number;
}

export type SongErrorCode =
  | "offline" | "nomatch" | "unsupported" | "corrupt" | "short" | "silent" | "unavailable" | "ratelimit"
  | "credentials" | "timeout" | "unexpected" | "cancelled" | "unreachable" | "network"
  | "invalid" | "download" | "private" | "age" | "geo" | "removed" | "live";

export class SongIdError extends Error {
  code: SongErrorCode;
  constructor(code: SongErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export const ERROR_TITLES: Record<SongErrorCode, string> = {
  offline: "No internet connection",
  nomatch: "No match found",
  unsupported: "Unsupported file",
  corrupt: "File can't be read",
  short: "Clip too short",
  silent: "Nothing to listen to",
  unavailable: "Service unavailable",
  ratelimit: "Too many requests",
  credentials: "Request refused",
  timeout: "Timed out",
  unexpected: "Unexpected response",
  cancelled: "Cancelled",
  unreachable: "Service unreachable",
  network: "Network error",
  invalid: "Not a valid link",
  download: "Download failed",
  private: "Private video",
  age: "Age-restricted video",
  geo: "Geo-blocked video",
  removed: "Video unavailable",
  live: "Live stream",
};

/** Shortest section worth sending (the service needs a few seconds of sound). */
export const MIN_SECONDS = 3;
export const MAX_SECONDS = 12;
export const DEFAULT_SECONDS = 10;

/** Default section: `len` seconds around the middle of the file (whole file when shorter). */
export function defaultSection(duration: number, len = DEFAULT_SECONDS): { start: number; length: number } {
  if (!(duration > 0)) return { start: 0, length: 0 };
  const length = Math.min(len, duration);
  const start = Math.max(0, Math.min(duration - length, duration / 2 - length / 2));
  return { start: round2(start), length: round2(length) };
}

/** Keep a section inside the file and within the allowed length. */
export function clampSection(start: number, length: number, duration: number): { start: number; length: number } {
  const maxLen = Math.min(MAX_SECONDS, duration);
  const minLen = Math.min(MIN_SECONDS, duration);
  const len = Math.max(minLen, Math.min(maxLen, length));
  const s = Math.max(0, Math.min(duration - len, start));
  return { start: round2(s), length: round2(len) };
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/** Error text from the Rust side is `code: message`. */
export function mapBackendError(e: unknown): SongIdError {
  if (e instanceof SongIdError) return e;
  const s = String((e as any)?.message ?? e ?? "");
  const m = /^([a-z]+): ?([\s\S]*)$/.exec(s);
  const code = m?.[1] ?? "";
  const msg = (m?.[2] ?? s).trim();
  switch (code) {
    case "cancelled": return new SongIdError("cancelled", "Identification was cancelled.");
    case "offline": return new SongIdError("offline", "You seem to be offline. Connect to the internet and try again.");
    case "timeout": return new SongIdError("timeout", "The recognition service did not answer within 20 seconds. Try again in a moment.");
    case "unreachable": return new SongIdError("unreachable", `${msg} Check your connection, firewall or proxy, then try again.`);
    case "tls": return new SongIdError("network", msg);
    case "network": return new SongIdError("network", msg || "A network error occurred.");
    case "decode": return decodeError(msg);
    default: return new SongIdError("unexpected", msg || "Something went wrong.");
  }
}

/** ffmpeg/ffprobe error text → corrupt vs unsupported. */
export function decodeError(msg: string): SongIdError {
  if (/does not contain any stream|matches no streams|no audio/i.test(msg)) {
    return new SongIdError("unsupported", "This file has no audio track.");
  }
  if (/could not find codec|Unknown format|Decoder .*not found|not supported|unsupported codec/i.test(msg)) {
    return new SongIdError("unsupported", `This audio format can't be decoded.${msg ? ` ffmpeg: ${msg}` : ""}`);
  }
  return new SongIdError("corrupt", `The audio in this file can't be decoded. The file may be damaged or not really an audio file.${msg ? ` ffmpeg: ${msg}` : ""}`);
}

/** File extensions the tool accepts (audio, plus videos whose soundtrack can be identified). */
export function isSupportedName(name: string, exts: string[]): boolean {
  const i = name.lastIndexOf(".");
  return i > 0 && exts.includes(name.slice(i + 1).toLowerCase());
}

/** HTTP reply from `songid_recognize` → parsed JSON, or a mapped error. */
export function checkReply(r: { status: number; body: string }): any {
  if (r.status === 429) throw new SongIdError("ratelimit", "The recognition service is limiting requests right now. Wait a minute and try again.");
  if (r.status === 401 || r.status === 403) throw new SongIdError("credentials", `The recognition service refused the request (HTTP ${r.status}). It may have changed or blocked this client.`);
  if (r.status >= 500) throw new SongIdError("unavailable", `The recognition service is unavailable (HTTP ${r.status}). Try again later.`);
  if (r.status === 404 || r.status === 410) throw new SongIdError("unavailable", `The recognition service address no longer works (HTTP ${r.status}). The unofficial endpoint may have changed.`);
  if (r.status < 200 || r.status >= 300) throw new SongIdError("unexpected", `The recognition service answered with HTTP ${r.status}.`);
  try {
    const j = JSON.parse(r.body);
    if (!j || typeof j !== "object" || Array.isArray(j)) throw 0;
    return j;
  } catch {
    throw new SongIdError("unexpected", "The recognition service sent a response Kit doesn't understand.");
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const digits = (v: unknown) => (/^\d+$/.test(str(v)) ? str(v) : "");
const isHttps = (u: string) => /^https:\/\/[a-z0-9.-]+(\/|$|\?)/i.test(u);

/** Cover art comes only from the recognition service's own image hosts; the same list is enforced in Rust (`songid_artwork`). */
export function isArtworkUrl(u: string): boolean {
  const m = /^https:\/\/([a-z0-9.-]+)(?:\/|$|\?)/i.exec(u);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return host === "images.shazam.com" || /^[a-z0-9-][a-z0-9.-]*\.mzstatic\.com$/.test(host);
}

/** Remove affiliate/tracking parameters from Apple Music links (keeps the track id `i`). */
export function cleanAppleUrl(u: string): string {
  try {
    const url = new URL(u);
    const keep = new URLSearchParams();
    const i = url.searchParams.get("i");
    if (i) keep.set("i", i);
    url.search = keep.toString();
    return url.toString();
  } catch {
    return u;
  }
}

/** Featured artists named in the title or artist text ("Song (feat. A & B)", "X ft. Y"). */
export function featuredArtists(title: string, artist: string): string {
  for (const s of [title, artist]) {
    const m = /[([]\s*(?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]/i.exec(s) ?? /\s(?:feat\.?|ft\.|featuring)\s+(.+)$/i.exec(s);
    if (m) return m[1].trim();
  }
  return "";
}

/** Parse a recognition response. Returns null when there is no match. Only returned values are used. */
export function parseRecognition(j: any): SongMatch | null {
  if (!Array.isArray(j?.matches)) throw new SongIdError("unexpected", "The recognition service sent a response without a match list.");
  if (!j.matches.length) return null;
  const t = j.track;
  if (!t || typeof t !== "object" || !str(t.title)) throw new SongIdError("unexpected", "The recognition service reported a match but sent no song details.");
  const title = str(t.title);
  const artist = str(t.subtitle);
  const fields: SongField[] = [];
  const add = (key: string, label: string, value: string, source: SongField["source"] = "Shazam") => {
    if (value && !fields.some((f) => f.key === key)) fields.push({ key, label, value, source });
  };
  add("title", "Title", title);
  if (artist) add("artist", "Artist", artist);
  add("featured", "Featured artists", featuredArtists(title, artist));
  const songSection = Array.isArray(t.sections) ? t.sections.find((s: any) => s?.type === "SONG") : null;
  const meta: Record<string, string> = {};
  for (const m of Array.isArray(songSection?.metadata) ? songSection.metadata : []) {
    const k = str(m?.title).toLowerCase();
    if (k && str(m?.text)) meta[k] = str(m.text);
  }
  add("album", "Album", meta.album ?? "");
  add("year", "Release year", /^\d{4}$/.test(meta.released ?? "") ? meta.released : "");
  add("genre", "Genre", str(t.genres?.primary));
  add("label", "Label", meta.label ?? "");
  add("isrc", "ISRC", /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(str(t.isrc)) ? str(t.isrc).toUpperCase() : "");

  const artworkRaw = str(t.images?.coverarthq) || str(t.images?.coverart);
  const artwork = isArtworkUrl(artworkRaw) ? artworkRaw : undefined;

  // links
  const links: SongLink[] = [];
  const q = encodeURIComponent(`${title} ${artist}`.trim());
  const shazamUrl = str(t.url) || str(t.share?.href);
  if (isHttps(shazamUrl) && /^https:\/\/www\.shazam\.com\//.test(shazamUrl)) links.push({ key: "shazam", label: "Shazam", url: shazamUrl, search: false });
  let apple = "";
  for (const opt of Array.isArray(t.hub?.options) ? t.hub.options : []) {
    for (const a of Array.isArray(opt?.actions) ? opt.actions : []) {
      const u = str(a?.uri);
      if (!apple && /^https:\/\/music\.apple\.com\//.test(u)) apple = u;
    }
  }
  if (!apple) {
    for (const a of Array.isArray(t.myshazam?.apple?.actions) ? t.myshazam.apple.actions : []) {
      const u = str(a?.uri);
      if (!apple && /^https:\/\/music\.apple\.com\//.test(u)) apple = u;
    }
  }
  if (apple) links.push({ key: "apple", label: "Apple Music", url: cleanAppleUrl(apple), search: false });
  const providers: any[] = Array.isArray(t.hub?.providers) ? t.hub.providers : [];
  const prov = (type: string) => providers.find((p) => str(p?.type).toUpperCase() === type);
  const spotify = prov("SPOTIFY");
  if (spotify) {
    const u = str(spotify.actions?.[0]?.uri);
    const sq = /^spotify:search:(.+)$/.exec(u)?.[1];
    links.push({ key: "spotify", label: "Spotify", url: `https://open.spotify.com/search/${sq ?? q}`, search: true });
  }
  const deezer = prov("DEEZER");
  if (deezer) links.push({ key: "deezer", label: "Deezer", url: `https://www.deezer.com/search/${q}`, search: true });
  // YouTube: a direct video only when the answer names one, otherwise a search
  let yt = "";
  for (const s of Array.isArray(t.sections) ? t.sections : []) {
    for (const a of Array.isArray(s?.youtubeurl?.actions) ? s.youtubeurl.actions : []) {
      const u = str(a?.uri);
      if (!yt && /^https:\/\/(www\.youtube\.com\/watch\?v=|youtu\.be\/)[\w-]{6,}/.test(u)) yt = u;
    }
  }
  const ytId = /(?:v=|youtu\.be\/)([\w-]{6,})/.exec(yt)?.[1];
  links.push(ytId
    ? { key: "youtube", label: "YouTube", url: `https://www.youtube.com/watch?v=${ytId}`, search: false }
    : { key: "youtube", label: "YouTube", url: `https://www.youtube.com/results?search_query=${q}`, search: true });
  links.push({ key: "youtubemusic", label: "YouTube Music", url: `https://music.youtube.com/search?q=${q}`, search: true });

  let appleTrackId = "";
  for (const a of Array.isArray(t.hub?.actions) ? t.hub.actions : []) if (!appleTrackId && a?.type === "applemusicplay") appleTrackId = digits(a.id);
  if (!appleTrackId && apple) appleTrackId = /[?&]i=(\d+)/.exec(apple)?.[1] ?? "";
  const appleAlbumId = digits(t.albumadamid) || (/\/album\/[^/]+\/(\d+)/.exec(apple)?.[1] ?? "");
  const offset = Number(j.matches[0]?.offset);
  return {
    title, artist, artwork, fields, links,
    appleTrackId: appleTrackId || undefined,
    appleAlbumId: appleAlbumId || undefined,
    offset: Number.isFinite(offset) && offset >= 0 ? offset : undefined,
    candidates: j.matches.length,
  };
}

export const lookupUrl = (m: SongMatch) =>
  m.appleTrackId ? `https://itunes.apple.com/lookup?id=${[m.appleTrackId, m.appleAlbumId].filter(Boolean).join(",")}` : "";

/**
 * Add fields from an iTunes lookup (only for the same track id; never overrides Shazam's values).
 * Album artist comes from the album record, release date and duration from the track record.
 */
export function mergeItunes(m: SongMatch, j: any): SongMatch {
  const results: any[] = Array.isArray(j?.results) ? j.results : [];
  const track = results.find((r) => r?.wrapperType === "track" && String(r?.trackId) === m.appleTrackId);
  if (!track) return m;
  const album = results.find((r) => r?.wrapperType === "collection" && String(r?.collectionId) === String(track.collectionId));
  const fields = [...m.fields];
  const add = (key: string, label: string, value: string, after?: string) => {
    if (!value || fields.some((f) => f.key === key)) return;
    const f: SongField = { key, label, value, source: "Apple Music" };
    const i = after ? fields.findIndex((x) => x.key === after) : -1;
    if (i >= 0) fields.splice(i + 1, 0, f);
    else fields.push(f);
  };
  add("album", "Album", str(track.collectionName), "featured");
  add("albumartist", "Album artist", str(album?.artistName) || str(track.collectionArtistName), "album");
  const date = /^(\d{4}-\d{2}-\d{2})T/.exec(str(track.releaseDate))?.[1] ?? "";
  add("date", "Release date", date, "albumartist");
  add("genre", "Genre", str(track.primaryGenreName));
  const ms = Number(track.trackTimeMillis);
  if (Number.isFinite(ms) && ms > 0) add("duration", "Duration", fmtDuration(ms / 1000), "genre");
  // keep a sensible order
  const order = ["title", "artist", "featured", "album", "albumartist", "date", "year", "genre", "duration", "label", "isrc"];
  fields.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  return { ...m, fields };
}

export function fmtDuration(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  const p = (x: number) => String(x).padStart(2, "0");
  return h ? `${h}:${p(mm)}:${p(ss)}` : `${mm}:${p(ss)}`;
}

/** Text for "Copy All Information". */
export function copyAllText(m: SongMatch): string {
  const lines = m.fields.map((f) => `${f.label}: ${f.value}`);
  for (const l of m.links) lines.push(`${l.label}${l.search ? " (search)" : ""}: ${l.url}`);
  return lines.join("\n");
}
