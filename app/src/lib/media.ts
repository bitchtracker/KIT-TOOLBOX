// Media helpers: ffprobe parsing, time parsing/formatting, ffmpeg progress.
import { fileSize, runCapture } from "./backend";

export interface Probe {
  duration: number;
  width: number;
  height: number;
  /** display size after rotation metadata */
  dispW: number;
  dispH: number;
  rotation: number;
  fps: number;
  vcodec: string;
  acodec: string;
  hasVideo: boolean;
  hasAudio: boolean;
  isImage: boolean;
  formatName: string;
  bitrate: number;
  audioChannels: number;
  audioRate: number;
  pixFmt: string;
  hasAlpha: boolean;
}

const probeCache = new Map<string, { size: number; p: Promise<Probe> }>();

/** Probe a file. Results are reused while the path and file size are unchanged; a replaced or rewritten file is probed again. */
export async function probe(path: string): Promise<Probe> {
  const size = await fileSize(path).catch(() => -1);
  const hit = probeCache.get(path);
  if (hit && hit.size === size) return hit.p;
  const p = doProbe(path);
  const entry = { size, p };
  probeCache.set(path, entry);
  p.catch(() => {
    if (probeCache.get(path) === entry) probeCache.delete(path);
  });
  return p;
}

/** Forget what is known about a file (call after a tool overwrote it in place). */
export const forgetProbe = (path: string) => probeCache.delete(path);

async function doProbe(path: string): Promise<Probe> {
  const r = await runCapture("ffprobe", [
    "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path,
  ]);
  if (r.code !== 0) throw new Error(lastLines(r.stderr) || "Could not read this file");
  const j = JSON.parse(r.stdout || "{}");
  const streams: any[] = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = streams.find((s) => s.codec_type === "audio");
  let rotation = 0;
  for (const sd of v?.side_data_list ?? []) if (typeof sd.rotation === "number") rotation = sd.rotation;
  if (v?.tags?.rotate) rotation = -Number(v.tags.rotate);
  rotation = ((Math.round(rotation) % 360) + 360) % 360;
  const width = v?.width ?? 0;
  const height = v?.height ?? 0;
  const swap = rotation === 90 || rotation === 270;
  const fr = String(v?.avg_frame_rate || v?.r_frame_rate || "0/1").split("/");
  const fps = Number(fr[1]) ? Number(fr[0]) / Number(fr[1]) : 0;
  const formatName: string = j.format?.format_name ?? "";
  const isImage =
    /image2|_pipe|png|webp|bmp|tiff|heif|avif|gif/.test(formatName) &&
    !(Number(j.format?.duration) > 0.5 && /gif|webp/.test(formatName) && (v?.nb_frames ?? 1) > 1) &&
    !a;
  const pixFmt: string = v?.pix_fmt ?? "";
  return {
    duration: Number(j.format?.duration ?? v?.duration ?? a?.duration ?? 0) || 0,
    width,
    height,
    dispW: swap ? height : width,
    dispH: swap ? width : height,
    rotation,
    fps,
    vcodec: v?.codec_name ?? "",
    acodec: a?.codec_name ?? "",
    hasVideo: !!v,
    hasAudio: !!a,
    isImage,
    formatName,
    bitrate: Number(j.format?.bit_rate ?? 0),
    audioChannels: a?.channels ?? 0,
    audioRate: Number(a?.sample_rate ?? 0),
    pixFmt,
    hasAlpha: /a$|^ya|rgba|bgra|argb|abgr|yuva|gbrap/.test(pixFmt),
  };
}

export function lastLines(s: string, n = 3) {
  const lines = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(frame=|size=|progress=|\s*Last message repeated)/.test(l));
  return lines.slice(-n).join("\n");
}

/** Parse "83", "1:23", "1:02:03.5" → seconds. Empty → null. */
export function parseTime(s: string | undefined | null): number | null {
  const t = String(s ?? "").trim().replace(",", ".");
  if (!t) return null;
  const parts = t.split(":").map(Number);
  if (parts.some((x) => Number.isNaN(x) || x < 0)) throw new Error(`"${t}" is not a valid time`);
  return parts.reduce((acc, x) => acc * 60 + x, 0);
}

export function fmtTime(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return "–";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const pad = (x: number) => String(x).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function fmtBytes(n: number) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? (n / 1024 ** i < 10 ? 1 : 0) : 0)} ${u[i]}`;
}

/** ffmpeg atempo chain for any factor (each stage limited to 0.5..2 for compatibility). */
export function atempoChain(speed: number) {
  const out: string[] = [];
  let s = speed;
  while (s > 2) {
    out.push("atempo=2");
    s /= 2;
  }
  while (s < 0.5) {
    out.push("atempo=0.5");
    s /= 0.5;
  }
  out.push(`atempo=${s.toFixed(5)}`);
  return out.join(",");
}

export const VIDEO_EXT = ["mp4", "mov", "mkv", "webm", "avi", "m4v", "wmv", "flv", "mpg", "mpeg", "ts", "mts", "m2ts", "3gp", "ogv", "vob"];
export const AUDIO_EXT = ["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "wma", "aiff", "aif", "alac", "amr", "ac3", "mka", "m4b"];
export const IMAGE_EXT = ["jpg", "jpeg", "jfif", "png", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "gif"];

/** Escape a Windows path for use inside an ffmpeg filter option value.
 *  ffmpeg unescapes twice (option value level, then filtergraph level) and a single quote can't be escaped
 *  inside a quoted string, so escape both levels and leave the value unquoted. */
export const filterPath = (p: string) => {
  const l1 = p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  return l1.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\[/g, "\\[").replace(/\]/g, "\\]").replace(/,/g, "\\,").replace(/;/g, "\\;");
};
