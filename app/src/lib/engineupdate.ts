// Engine updates (Phase 5C), pure logic: where the latest version of each engine is published, how to read it from the
// release data, how to compare versions, and when a check is due. The network goes through the Rust command
// `engine_http` (allow-listed hosts, ETag); installing is `engine_install`. Unit-tested in scripts/unit/engineupdate.test.ts.

export type EngineId = "ffmpeg" | "yt-dlp" | "qpdf" | "7zip" | "exiftool";
export const ENGINE_IDS: EngineId[] = ["ffmpeg", "yt-dlp", "qpdf", "7zip", "exiftool"];
export type UpdateMode = "off" | "notify" | "auto";
export type CheckInterval = "startup" | "daily" | "weekly";

export interface Latest {
  version: string;
  /** what the installed copy must report after the update (substring), for the smoke test */
  expect: string;
  url: string;
  archive: "exe" | "zip" | "7z";
  /** SHA-256 the publisher lists; null = none published: the engine is then only installed after the user confirms it (never automatically) */
  sha256: string | null;
  notesUrl: string;
  /** where it comes from, for the table */
  source: string;
  /** FFmpeg only: when the rolling build was published (ISO) */
  published?: string;
}

export interface HttpReply {
  status: number;
  body: string;
  etag: string | null;
}
export type Http = (url: string, etag?: string | null) => Promise<HttpReply>;

export const SOURCES: Record<EngineId, string> = {
  ffmpeg: "github.com/BtbN/FFmpeg-Builds (GPL shared build)",
  "yt-dlp": "github.com/yt-dlp/yt-dlp",
  qpdf: "github.com/qpdf/qpdf (MSVC build)",
  "7zip": "github.com/ip7z/7zip",
  exiftool: "exiftool.org",
};

// ---------------------------------------------------------------- versions

/** "2026.12.12", "n9.1-55-g7b14-20261218", "v12.4.3", "26.06" → numbers ([9, 1], …). */
export function numeric(v: string): number[] {
  const m = /^[a-zA-Z]*(\d+(?:\.\d+)*)/.exec(v.trim());
  return m ? m[1].split(".").map(Number) : [];
}

export function compareNumeric(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The build date inside an FFmpeg version string ("…-20261218"), as a UTC time, or null. */
export function ffmpegBuildDate(v: string): number | null {
  const m = /-(\d{4})(\d{2})(\d{2})$/.exec(v.trim());
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
}

/** FFmpeg's rolling release-branch builds change daily; only a new branch, or a build that is this much newer, counts. */
export const FFMPEG_MIN_DAYS = 30;

/** Is `latest` newer than what is installed? (Installed = the version string the engine prints.) */
export function isNewer(id: EngineId, installed: string | null | undefined, latest: Pick<Latest, "version" | "published">): boolean {
  if (!installed) return false;
  if (id === "ffmpeg") {
    const have = numeric(installed).slice(0, 2);
    const want = numeric(latest.version).slice(0, 2);
    const c = compareNumeric(want, have);
    if (c !== 0) return c > 0;
    const built = ffmpegBuildDate(installed);
    const pub = latest.published ? Date.parse(latest.published) : NaN;
    return built != null && !Number.isNaN(pub) && pub - built >= FFMPEG_MIN_DAYS * 86400000;
  }
  return compareNumeric(numeric(latest.version), numeric(installed)) > 0;
}

// ---------------------------------------------------------------- parsing release data

interface GhAsset {
  name: string;
  browser_download_url: string;
  size?: number;
  updated_at?: string;
  digest?: string | null;
}
interface GhRelease {
  tag_name: string;
  html_url?: string;
  assets: GhAsset[];
}

/** "<hash>  <file>" lists (SHA2-256SUMS, checksums.sha256): the hash of one file. */
export function checksumFor(list: string, file: string): string | null {
  for (const line of list.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2].replace(/^.*[\\/]/, "") === file) return m[1].toLowerCase();
  }
  return null;
}

/** exiftool.org's list: "SHA2-256(exiftool-13.70_64.zip)= <hash>". */
export function exiftoolChecksum(list: string, file: string): string | null {
  for (const line of list.split(/\r?\n/)) {
    const m = /^SHA2-256\((.+)\)\s*=\s*([0-9a-fA-F]{64})\s*$/.exec(line.trim());
    if (m && m[1] === file) return m[2].toLowerCase();
  }
  return null;
}

const digestOf = (a: GhAsset | undefined) => {
  const m = a?.digest ? /^sha256:([0-9a-fA-F]{64})$/.exec(a.digest) : null;
  return m ? m[1].toLowerCase() : null;
};

function parseJson<T>(r: HttpReply, what: string): T {
  if (r.status !== 200) throw new Error(`${what}: the server answered HTTP ${r.status}${r.status === 403 || r.status === 429 ? " (rate limit; it resets within the hour)" : ""}.`);
  try {
    return JSON.parse(r.body) as T;
  } catch {
    throw new Error(`${what}: the answer was not understood.`);
  }
}

export interface Endpoints {
  /** GitHub API origin */
  gh: string;
  /** exiftool.org origin */
  exiftool: string;
}
export const REAL_ENDPOINTS: Endpoints = { gh: "https://api.github.com", exiftool: "https://exiftool.org" };

export type Fetched = { notModified: true } | { notModified: false; latest: Latest; etag: string | null };

/** Ask the publisher for the latest stable release of an engine. `etag` makes the main request conditional. */
export async function fetchLatest(id: EngineId, http: Http, ep: Endpoints = REAL_ENDPOINTS, etag?: string | null): Promise<Fetched> {
  switch (id) {
    case "yt-dlp": {
      const r = await http(`${ep.gh}/repos/yt-dlp/yt-dlp/releases/latest`, etag);
      if (r.status === 304) return { notModified: true };
      const rel = parseJson<GhRelease>(r, "yt-dlp");
      const asset = rel.assets.find((a) => a.name === "yt-dlp.exe");
      if (!asset) throw new Error("yt-dlp: the release has no yt-dlp.exe.");
      let sha = digestOf(asset);
      const sums = rel.assets.find((a) => a.name === "SHA2-256SUMS");
      if (sums) {
        const s = await http(sums.browser_download_url);
        if (s.status === 200) sha = checksumFor(s.body, "yt-dlp.exe") ?? sha;
      }
      return { notModified: false, etag: r.etag, latest: { version: rel.tag_name, expect: rel.tag_name, url: asset.browser_download_url, archive: "exe", sha256: sha, notesUrl: rel.html_url ?? "https://github.com/yt-dlp/yt-dlp/releases", source: SOURCES[id] } };
    }
    case "ffmpeg": {
      const r = await http(`${ep.gh}/repos/BtbN/FFmpeg-Builds/releases/tags/latest`, etag);
      if (r.status === 304) return { notModified: true };
      const rel = parseJson<GhRelease>(r, "FFmpeg");
      let best: { a: GhAsset; v: number[] } | null = null;
      for (const a of rel.assets) {
        const m = /^ffmpeg-n(\d+)\.(\d+)-latest-win64-gpl-shared-\d+\.\d+\.zip$/.exec(a.name);
        if (!m) continue;
        const v = [+m[1], +m[2]];
        if (!best || compareNumeric(v, best.v) > 0) best = { a, v };
      }
      if (!best) throw new Error("FFmpeg: no matching GPL shared build in the latest release.");
      const sums = rel.assets.find((a) => /^checksums\.sha256$/i.test(a.name));
      let sha = digestOf(best.a);
      if (sums) {
        const s = await http(sums.browser_download_url);
        if (s.status === 200) sha = checksumFor(s.body, best.a.name) ?? sha;
      }
      const day = (best.a.updated_at ?? "").slice(0, 10).replace(/-/g, "");
      const branch = `n${best.v[0]}.${best.v[1]}`;
      return {
        notModified: false,
        etag: r.etag,
        latest: { version: day ? `${branch}-${day}` : branch, expect: branch, url: best.a.browser_download_url, archive: "zip", sha256: sha, notesUrl: "https://ffmpeg.org/index.html#news", source: SOURCES[id], published: best.a.updated_at },
      };
    }
    case "qpdf": {
      const r = await http(`${ep.gh}/repos/qpdf/qpdf/releases/latest`, etag);
      if (r.status === 304) return { notModified: true };
      const rel = parseJson<GhRelease>(r, "qpdf");
      const asset = rel.assets.find((a) => /msvc64\.zip$/.test(a.name));
      if (!asset) throw new Error("qpdf: the release has no 64-bit Windows zip.");
      const version = rel.tag_name.replace(/^v/, "");
      return { notModified: false, etag: r.etag, latest: { version, expect: version, url: asset.browser_download_url, archive: "zip", sha256: digestOf(asset), notesUrl: rel.html_url ?? "https://github.com/qpdf/qpdf/releases", source: SOURCES[id] } };
    }
    case "7zip": {
      const r = await http(`${ep.gh}/repos/ip7z/7zip/releases/latest`, etag);
      if (r.status === 304) return { notModified: true };
      const rel = parseJson<GhRelease>(r, "7-Zip");
      const asset = rel.assets.find((a) => /-x64\.exe$/.test(a.name));
      if (!asset) throw new Error("7-Zip: the release has no 64-bit installer.");
      const version = rel.tag_name.replace(/^v/, "");
      return { notModified: false, etag: r.etag, latest: { version, expect: version, url: asset.browser_download_url, archive: "7z", sha256: digestOf(asset), notesUrl: rel.html_url ?? "https://github.com/ip7z/7zip/releases", source: SOURCES[id] } };
    }
    case "exiftool": {
      const r = await http(`${ep.exiftool}/ver.txt`, etag);
      if (r.status === 304) return { notModified: true };
      if (r.status !== 200) throw new Error(`ExifTool: the server answered HTTP ${r.status}.`);
      const version = r.body.trim();
      if (!/^\d+\.\d+$/.test(version)) throw new Error("ExifTool: the version file was not understood.");
      const file = `exiftool-${version}_64.zip`;
      let sha: string | null = null;
      const s = await http(`${ep.exiftool}/checksums.txt`);
      if (s.status === 200) sha = exiftoolChecksum(s.body, file);
      const url = ep.exiftool === REAL_ENDPOINTS.exiftool ? `https://sourceforge.net/projects/exiftool/files/${file}/download` : `${ep.exiftool}/files/${file}`;
      return { notModified: false, etag: r.etag, latest: { version, expect: version, url, archive: "zip", sha256: sha, notesUrl: "https://exiftool.org/history.html", source: SOURCES[id] } };
    }
  }
}

// ---------------------------------------------------------------- installing

/** May Kit install this download without asking? Only when the publisher lists a checksum (Rust refuses it otherwise). */
export function installsUnattended(l: Pick<Latest, "sha256">): boolean {
  return l.sha256 !== null;
}

/** The arguments of the `engine_install` command. `allow_unverified` is set only after the user confirmed "no published checksum". */
export function installArgs(id: EngineId, l: Latest, expect: boolean, allowUnverified: boolean) {
  return { id, version: l.version, url: l.url, sha256: l.sha256, allow_unverified: allowUnverified && l.sha256 === null, archive: l.archive, expect: expect ? l.expect : null };
}

// ---------------------------------------------------------------- scheduling

const DAY = 86400000;
/** Automatic checks never happen more than once a day per engine (GitHub allows ~60 unauthenticated requests an hour). */
export const MIN_CHECK_MS = DAY;

/** Is an automatic check due? `startup` runs when Kit starts if a day has passed; `daily` also while it keeps running. */
export function checkDue(interval: CheckInterval, lastCheckedMs: number | null | undefined, now: number): boolean {
  if (!lastCheckedMs) return true;
  const age = now - lastCheckedMs;
  if (age < MIN_CHECK_MS) return false;
  return interval === "weekly" ? age >= 7 * DAY : true;
}

export interface Prefs {
  mode: UpdateMode;
  interval: CheckInterval;
}
export const DEFAULT_PREFS: Prefs = { mode: "notify", interval: "daily" };

/** The three choices with their one-line explanation (Settings → Engine updates and the first-run setup). */
export const UPDATE_MODES: { v: UpdateMode; label: string; help: string }[] = [
  { v: "off", label: "Off", help: "Kit never asks the internet about engine versions." },
  { v: "notify", label: "Notify me", help: "Checks and asks before installing." },
  { v: "auto", label: "Install automatically", help: "Checks and installs (waits until no job is running); you still see the notification." },
];

export function cleanPrefs(p: unknown): Prefs {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  return {
    mode: o.mode === "off" || o.mode === "notify" || o.mode === "auto" ? o.mode : DEFAULT_PREFS.mode,
    interval: o.interval === "startup" || o.interval === "daily" || o.interval === "weekly" ? o.interval : DEFAULT_PREFS.interval,
  };
}

export const stepLabel: Record<string, string> = {
  downloading: "Downloading",
  verifying: "Verifying",
  extracting: "Extracting",
  testing: "Testing",
  switching: "Switching",
  waiting: "Waiting for running jobs",
  ready: "Ready",
};
export const STEPS = ["downloading", "verifying", "extracting", "testing", "switching"] as const;

/** Version for people: "n9.1-55-g7b14643730-20261218" → "9.1 (build 20261218)"; others unchanged. */
export function shortVersion(id: EngineId, v: string | null | undefined): string {
  if (!v) return "—";
  if (id === "ffmpeg") {
    const m = /^n(\d+\.\d+)(?:-\d+-g[0-9a-f]+)?(?:-(\d{8}))?$/.exec(v);
    if (m) return m[2] ? `${m[1]} (build ${m[2]})` : m[1];
  }
  return v;
}
