// Song Identifier link mode: pure planning, scheduling, range merging, rate-limit backoff and yt-dlp error mapping.
// Erasable TS only (unit-tested directly with Node).
import { SongIdError, type SongMatch } from "./songid.ts";

export interface LinkSample {
  /** start of the downloaded clip in the video, seconds (0 for whole clips) */
  start: number;
  /** downloaded clip length, seconds (0 = whole clip / unknown length) */
  length: number;
  /** download the whole file (short clips and unknown-duration links) */
  whole: boolean;
  /** start of the fingerprint section inside the downloaded clip */
  fpOffset: number;
  /** fingerprint section length, seconds */
  fpLength: number;
  /** true when this sample exists only as a fallback after downloading the whole file */
  fromWhole?: boolean;
}

export const LINK_SEGMENT_SECS = 15;
export const LINK_SAMPLE_SECS = 12;
export const SHORT_CLIP_SECS = 30;
export const DEFAULT_SCAN_INTERVAL = 30;
export const DEFAULT_THROTTLE_MS = 7000;
export const DEFAULT_BACKOFF_MS = 30000;

const round2 = (x: number) => Math.round(x * 100) / 100;
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Validate a pasted link (syntax only; yt-dlp reports unsupported sites). */
export function validateLinkUrl(input: string): string | null {
  const s = (input ?? "").trim();
  if (!s) return "Paste a video link first.";
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "The link must start with http:// or https://.";
    if (!u.hostname) return "That doesn't look like a link.";
    return null;
  } catch {
    return "That doesn't look like a valid link.";
  }
}

export function linkUrlError(input: string): SongIdError | null {
  const msg = validateLinkUrl(input);
  return msg ? new SongIdError("invalid", msg) : null;
}

function wholeSample(duration: number, at?: number): LinkSample {
  if (!(duration > 0)) return { start: 0, length: 0, whole: true, fpOffset: 0, fpLength: LINK_SAMPLE_SECS };
  const fpLen = Math.min(LINK_SAMPLE_SECS, duration);
  if (at !== undefined && Number.isFinite(at)) {
    return { start: 0, length: duration, whole: true, fpOffset: round2(clamp(at, 0, duration - fpLen)), fpLength: round2(fpLen) };
  }
  // short clip: listen around the middle, like the file picker's default section
  const off = Math.max(0, Math.min(duration - fpLen, duration / 2 - fpLen / 2));
  return { start: 0, length: duration, whole: true, fpOffset: round2(off), fpLength: round2(fpLen) };
}

function segmentSample(start: number, duration: number): LinkSample {
  const seg = Math.min(LINK_SEGMENT_SECS, duration);
  const s = round2(clamp(start, 0, Math.max(0, duration - seg)));
  return { start: s, length: round2(seg), whole: false, fpOffset: 0, fpLength: round2(Math.min(LINK_SAMPLE_SECS, seg)) };
}

/** Default link flow: 3 samples around 20%, 50% and 80% in, or the whole clip when it's shorter than 30 s. */
export function defaultLinkSamples(duration: number): LinkSample[] {
  if (!(duration > SHORT_CLIP_SECS)) return [wholeSample(duration)];
  return [0.2, 0.5, 0.8].map((p) => segmentSample(duration * p, duration));
}

/** "Identify at…": one sample starting at the chosen timestamp (whole clip for short/unknown-length links). */
export function atSample(duration: number, at: number): LinkSample[] {
  if (!(duration > SHORT_CLIP_SECS)) return [wholeSample(duration, at)];
  return [segmentSample(at, duration)];
}

/** "Scan whole video": a sample every `interval` seconds (whole clip when shorter than 30 s). */
export function scanSamples(duration: number, interval = DEFAULT_SCAN_INTERVAL): LinkSample[] {
  const step = Math.max(5, Math.floor(interval || DEFAULT_SCAN_INTERVAL));
  if (!(duration > SHORT_CLIP_SECS)) return [wholeSample(duration)];
  const out: LinkSample[] = [];
  for (let t = 0; t < duration - 0.05; t += step) {
    const seg = segmentSample(t, duration);
    if (out.length && out[out.length - 1].start === seg.start) break;
    out.push(seg);
  }
  return out;
}

/** Estimated scan time in seconds (throttle between requests + time to download/fingerprint each sample). */
export function estimateScanSeconds(samples: number, throttleMs = DEFAULT_THROTTLE_MS, perSampleMs = 2500): number {
  if (samples <= 0) return 0;
  return Math.max(0, (samples - 1) * throttleMs + samples * perSampleMs) / 1000;
}

export function fmtEta(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `about ${s} s`;
  const m = Math.floor(s / 60), r = s % 60;
  return `about ${m} min${r ? ` ${r} s` : ""}`;
}

/** Exponential backoff after a 429 (attempt starts at 1). */
export function backoffMs(attempt: number, base = DEFAULT_BACKOFF_MS): number {
  const a = Math.max(1, Math.floor(attempt));
  return Math.min(300_000, base * Math.pow(2, a - 1));
}

/** A Song Identifier match with one or more time ranges in the video. */
export interface LinkMatch {
  match: SongMatch;
  times: number[];
  ranges: { start: number; end: number }[];
}

export const songKey = (m: { title: string; artist: string }) => `${m.title.trim().toLowerCase()}\u0000${m.artist.trim().toLowerCase()}`;

/** Add a scan result: consecutive hits of the same song extend the last range, other songs start a new one. */
export function mergeScanHit(hits: LinkMatch[], sampleStart: number, sampleLength: number, match: SongMatch): LinkMatch {
  const key = songKey(match);
  const end = sampleStart + sampleLength;
  const last = hits[hits.length - 1];
  if (last && songKey(last.match) === key) {
    last.times.push(sampleStart);
    const r = last.ranges[last.ranges.length - 1];
    if (r) r.end = Math.max(r.end, end);
    else last.ranges.push({ start: sampleStart, end });
    return last;
  }
  const hit: LinkMatch = { match, times: [sampleStart], ranges: [{ start: sampleStart, end }] };
  hits.push(hit);
  return hit;
}

/** Merge default / identify-at results of the same song into one card. */
export function mergeTimedMatch(hits: LinkMatch[], time: number, match: SongMatch): LinkMatch {
  const key = songKey(match);
  const existing = hits.find((h) => songKey(h.match) === key);
  if (existing) {
    if (!existing.times.includes(time)) existing.times.push(time);
    existing.times.sort((a, b) => a - b);
    return existing;
  }
  const hit: LinkMatch = { match, times: [time], ranges: [] };
  hits.push(hit);
  return hit;
}

/** Read the metadata fields the link flow needs from `yt-dlp -J`. */
export function parseYtdlpInfo(j: unknown, url: string): { title: string; duration: number; uploader: string; thumbnail: string; isLive: boolean } {
  const o: Record<string, unknown> = j && typeof j === "object" ? (j as Record<string, unknown>) : {};
  const isLive = o.is_live === true || o.live_status === "is_live" || o.live_status === "is_upcoming";
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    title: text(o.title).trim() || url,
    duration: typeof o.duration === "number" && Number.isFinite(o.duration) && o.duration > 0 ? o.duration : 0,
    uploader: text(o.uploader) || text(o.channel),
    thumbnail: text(o.thumbnail),
    isLive,
  };
}

/** Map yt-dlp's error output to clear Song Identifier errors. */
export function mapYtdlpError(stderr: string, online = true): SongIdError {
  const s = stderr || "";
  const line = s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).pop() ?? "";
  const msg = line.replace(/^ERROR:\s*/i, "");
  if (!online || /Unable to download webpage|getaddrinfo|Name or service not known|Network is unreachable|Failed to resolve|Temporary failure in name resolution|ConnectionError|MaxRetryError|timed out/i.test(s)) {
    return new SongIdError("offline", "You seem to be offline. Connect to the internet and try again.");
  }
  if (/Private video|This video is private/i.test(s)) return new SongIdError("private", "This video is private, so Kit can't download it. Try a public link.");
  if (/Sign in to confirm your age|age[- ]restricted|confirm your age/i.test(s)) return new SongIdError("age", "This video is age-restricted, so Kit can't download it without signing in.");
  if (/not available in your country|not available from your location|available in your country|blocked it in your country|geo[- ]?block|region[- ]?lock/i.test(s)) {
    return new SongIdError("geo", "This video is geo-blocked (not available in your country).");
  }
  if (/live event will begin|is live|premieres in|live stream|This live event/i.test(s)) {
    return new SongIdError("live", "Live streams can't be identified. Wait until the video is a normal recording.");
  }
  if (/Video unavailable|has been removed|does not exist|no longer available|404: Not Found|Incomplete YouTube ID|This video is unavailable/i.test(s)) {
    return new SongIdError("removed", "This video was deleted or doesn't exist.");
  }
  if (/Unsupported URL|no suitable extractor|is not a valid URL/i.test(s)) {
    return new SongIdError("download", "This link isn't supported by Download Video. Try a public YouTube, TikTok, Instagram, X, SoundCloud or similar link.");
  }
  return new SongIdError("download", msg ? `The download failed: ${msg}` : "The download failed. Try updating yt-dlp in Settings.");
}

/** Text for "Copy result" including where the song was found in the video. */
export function linkCopyText(hit: LinkMatch, source: string): string {
  const lines: string[] = [];
  lines.push(`Found in: ${source}`);
  for (const l of hit.match.fields.map((f) => `${f.label}: ${f.value}`)) lines.push(l);
  for (const l of hit.match.links) lines.push(`${l.label}${l.search ? " (search)" : ""}: ${l.url}`);
  if (hit.ranges.length) for (const r of hit.ranges) lines.push(`Time in video: ${fmtPos(r.start)} – ${fmtPos(r.end)}`);
  else if (hit.times.length) lines.push(`Matched at: ${hit.times.map(fmtPos).join(", ")}`);
  return lines.join("\n");
}

export function fmtPos(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(r)}` : `${m}:${p(r)}`;
}
