// Pure DSP and drawing maths for the Spectrogram & Waveform tool: FFT, analysis windows, dB conversion,
// colour maps, linear/log frequency mapping, peak/RMS/clipping detection, mid/side, loudnorm and ffprobe
// parsing, and axis ticks. No DOM or Tauri imports, so Node can unit-test it (scripts/unit/spectro.test.ts)
// and the spectrogram Web Worker can import it.

// ---------------------------------------------------------------- FFT

/** In-place iterative radix-2 FFT. `re`/`im` lengths must be the same power of two. */
export function fft(re: Float32Array | Float64Array, im: Float32Array | Float64Array): void {
  const n = re.length;
  if (n !== im.length || n < 1 || (n & (n - 1)) !== 0) throw new Error("FFT size must be a power of two");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci;
        const xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

export const FFT_SIZES = [512, 1024, 2048, 4096, 8192] as const;

// ---------------------------------------------------------------- windows

export type WindowKind = "hann" | "hamming" | "blackman-harris" | "rect";
export const WINDOWS: { value: WindowKind; label: string }[] = [
  { value: "hann", label: "Hann" },
  { value: "hamming", label: "Hamming" },
  { value: "blackman-harris", label: "Blackman-Harris" },
  { value: "rect", label: "Rectangular" },
];

/** Periodic (DFT-even) analysis window of length n. */
export function makeWindow(kind: WindowKind, n: number): Float32Array {
  const w = new Float32Array(n);
  const x = (i: number) => (2 * Math.PI * i) / n;
  for (let i = 0; i < n; i++) {
    switch (kind) {
      case "hann": w[i] = 0.5 - 0.5 * Math.cos(x(i)); break;
      case "hamming": w[i] = 0.54 - 0.46 * Math.cos(x(i)); break;
      case "blackman-harris":
        w[i] = 0.35875 - 0.48829 * Math.cos(x(i)) + 0.14128 * Math.cos(2 * x(i)) - 0.01168 * Math.cos(3 * x(i));
        break;
      default: w[i] = 1;
    }
  }
  return w;
}

export function windowSum(w: Float32Array): number {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i];
  return s;
}

// ---------------------------------------------------------------- dB

/** Amplitude (1 = full scale) to dBFS; 0 → -Infinity. */
export const ampToDb = (a: number) => (a > 0 ? 20 * Math.log10(a) : -Infinity);
export const dbToAmp = (db: number) => Math.pow(10, db / 20);

/** Spectrogram levels are cached as bytes: 0 = DB_FLOOR dB … 255 = 0 dBFS (≈0.6 dB per step). */
export const DB_FLOOR = -150;
export function quantDb(db: number): number {
  if (!(db > DB_FLOOR)) return 0;
  if (db >= 0) return 255;
  return Math.round(((db - DB_FLOOR) * 255) / -DB_FLOOR);
}
export const dequantDb = (q: number) => DB_FLOOR + (q * -DB_FLOOR) / 255;

/**
 * Magnitude spectra of `count` frames (each `size` samples, already one lane, -1..1), quantised with quantDb.
 * Amplitudes are scaled so a full-scale sine centred on a bin reads 0 dB whatever the window.
 * Returns count × (size/2+1) bytes, frame-major.
 */
export function spectrumColumns(frames: Float32Array, count: number, size: number, win: Float32Array): Uint8Array {
  const nb = (size >> 1) + 1;
  const out = new Uint8Array(count * nb);
  const re = new Float32Array(size), im = new Float32Array(size);
  const scale = 2 / windowSum(win);
  for (let c = 0; c < count; c++) {
    const off = c * size;
    for (let i = 0; i < size; i++) { re[i] = frames[off + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const o = c * nb;
    for (let b = 0; b < nb; b++) {
      const a = Math.hypot(re[b], im[b]) * (b === 0 || b === nb - 1 ? scale / 2 : scale);
      out[o + b] = quantDb(ampToDb(a));
    }
  }
  return out;
}

// ---------------------------------------------------------------- mid / side, peak / RMS, clipping

/** Mid = (L+R)/2, side = (L-R)/2 (so a mono signal has side 0 and mid = the signal). */
export function midSide(l: ArrayLike<number>, r: ArrayLike<number>): { mid: Float32Array; side: Float32Array } {
  const n = Math.min(l.length, r.length);
  const mid = new Float32Array(n), side = new Float32Array(n);
  for (let i = 0; i < n; i++) { mid[i] = (l[i] + r[i]) / 2; side[i] = (l[i] - r[i]) / 2; }
  return { mid, side };
}

export function peakRms(s: ArrayLike<number>): { peak: number; rms: number } {
  let peak = 0, sq = 0;
  for (let i = 0; i < s.length; i++) {
    const a = Math.abs(s[i]);
    if (a > peak) peak = a;
    sq += s[i] * s[i];
  }
  return { peak, rms: s.length ? Math.sqrt(sq / s.length) : 0 };
}

/** Same rule as the Rust decoder (audioviz.rs): a run of ≥ CLIP_RUN samples at ≥ CLIP_LEVEL, or any sample over full scale. */
export const CLIP_LEVEL = 0.999;
export const CLIP_RUN = 3;
export interface ClipRun { start: number; len: number }
export function detectClips(s: ArrayLike<number>, level = CLIP_LEVEL, minRun = CLIP_RUN): ClipRun[] {
  const out: ClipRun[] = [];
  let run = 0, start = 0, over = false;
  const end = () => {
    if (run >= minRun || over) out.push({ start, len: run });
    run = 0; over = false;
  };
  for (let i = 0; i < s.length; i++) {
    const a = Math.abs(s[i]);
    if (a >= level) {
      if (run === 0) start = i;
      run++;
      if (a > 1) over = true;
    } else if (run) end();
  }
  if (run) end();
  return out;
}

// ---------------------------------------------------------------- colour maps

export type ColorMapName = "magma" | "inferno" | "viridis" | "grayscale";
export const COLOR_MAPS: { value: ColorMapName; label: string }[] = [
  { value: "magma", label: "Magma" },
  { value: "inferno", label: "Inferno" },
  { value: "viridis", label: "Viridis" },
  { value: "grayscale", label: "Grayscale" },
];
// Evenly spaced stops (0, 1/8, …, 1) of the perceptually uniform maps; interpolated linearly in between.
const STOPS: Record<ColorMapName, string[]> = {
  magma: ["000004", "1c1044", "4f127b", "812581", "b5367a", "e55064", "fb8761", "fec287", "fcfdbf"],
  inferno: ["000004", "1f0c48", "550f6d", "88226a", "ba3655", "e35933", "f98e09", "f9cb35", "fcffa4"],
  viridis: ["440154", "472d7b", "3b528b", "2c728e", "21918c", "28ae80", "5ec962", "addc30", "fde725"],
  grayscale: ["000000", "ffffff"],
};
const lutCache = new Map<ColorMapName, Uint8Array>();
/** 256 RGB triplets (768 bytes) for a colour map. */
export function colorMap(name: ColorMapName): Uint8Array {
  const hit = lutCache.get(name);
  if (hit) return hit;
  const stops = (STOPS[name] ?? STOPS.magma).map((h) => [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16)));
  const lut = new Uint8Array(768);
  const segs = stops.length - 1;
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * segs;
    const k = Math.min(segs - 1, Math.floor(t));
    const f = t - k;
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = Math.round(stops[k][c] + (stops[k + 1][c] - stops[k][c]) * f);
  }
  lutCache.set(name, lut);
  return lut;
}

/** Colour (packed little-endian RGBA for a Uint32Array view of ImageData) for each quantised level byte. */
export function levelColors(name: ColorMapName, dbMin: number, dbMax: number): Uint32Array {
  const lut = colorMap(name);
  const out = new Uint32Array(256);
  const span = Math.max(1, dbMax - dbMin);
  for (let q = 0; q < 256; q++) {
    const t = Math.max(0, Math.min(1, (dequantDb(q) - dbMin) / span));
    const i = Math.round(t * 255) * 3;
    out[q] = (0xff << 24) | (lut[i + 2] << 16) | (lut[i + 1] << 8) | lut[i];
  }
  return out;
}

// ---------------------------------------------------------------- frequency mapping

export const LOG_MIN_HZ = 20;

/** Frequency at vertical position y (0 = top = Nyquist, rows = bottom = 0 Hz or LOG_MIN_HZ). */
export function freqAtY(y: number, rows: number, nyquist: number, log: boolean, fMin = LOG_MIN_HZ): number {
  const t = 1 - y / rows;
  if (!log) return t * nyquist;
  const lo = Math.min(fMin, nyquist / 2);
  return lo * Math.pow(nyquist / lo, t);
}
export function yForFreq(f: number, rows: number, nyquist: number, log: boolean, fMin = LOG_MIN_HZ): number {
  if (!log) return (1 - f / nyquist) * rows;
  const lo = Math.min(fMin, nyquist / 2);
  return (1 - Math.log(Math.max(f, lo) / lo) / Math.log(nyquist / lo)) * rows;
}

/** For each display row (top first) the FFT bin range [b0, b1) it shows; nb = size/2+1 bins over 0..nyquist. */
export function rowBins(rows: number, nb: number, nyquist: number, log: boolean, fMin = LOG_MIN_HZ): Int32Array {
  const out = new Int32Array(rows * 2);
  const df = nyquist / (nb - 1);
  for (let r = 0; r < rows; r++) {
    const fTop = freqAtY(r, rows, nyquist, log, fMin), fBot = freqAtY(r + 1, rows, nyquist, log, fMin);
    let b0 = Math.round(fBot / df), b1 = r === 0 ? nb : Math.round(fTop / df);
    b0 = Math.max(0, Math.min(nb - 1, b0));
    b1 = Math.max(b0 + 1, Math.min(nb, b1));
    out[r * 2] = b0;
    out[r * 2 + 1] = b1;
  }
  return out;
}

/**
 * Paint cached columns [c0, c1) into a Uint32 RGBA image (`width` px wide, rows tall). Column c goes to x = c.
 * Each pixel shows the loudest bin of its row's range.
 */
export function paintColumns(cache: Uint8Array, nb: number, c0: number, c1: number, ranges: Int32Array, colors: Uint32Array, img: Uint32Array, width: number, done?: Uint8Array): void {
  const rows = ranges.length >> 1;
  for (let c = c0; c < c1; c++) {
    if (done && !done[c]) continue;
    const base = c * nb;
    for (let r = 0; r < rows; r++) {
      let q = 0;
      for (let b = ranges[r * 2], e = ranges[r * 2 + 1]; b < e; b++) if (cache[base + b] > q) q = cache[base + b];
      img[r * width + c] = colors[q];
    }
  }
}

/** Axis labels for the frequency axis. */
export function freqTicks(nyquist: number, rows: number, log: boolean): { f: number; y: number }[] {
  let fs: number[];
  if (log) {
    fs = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000].filter((f) => f > LOG_MIN_HZ && f < nyquist * 0.97);
  } else {
    const want = Math.max(2, Math.floor(rows / 40));
    const step = niceStep(nyquist / want);
    fs = [];
    for (let f = step; f < nyquist * 0.97; f += step) fs.push(f);
  }
  return fs.map((f) => ({ f, y: yForFreq(f, rows, nyquist, log) })).filter((t) => t.y > 8 && t.y < rows - 4);
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

export const fmtHz = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(f >= 10000 ? 1 : 2)} kHz` : `${Math.round(f)} Hz`);
export const fmtHzShort = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(1)}k` : `${Math.round(f)}`);

const NOTES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
/** Nearest note name (A4 = 440 Hz) and the offset in cents, e.g. "A4 +3¢". */
export function noteName(f: number): string {
  if (!(f > 0)) return "";
  const m = 69 + 12 * Math.log2(f / 440);
  const n = Math.round(m);
  const cents = Math.round((m - n) * 100);
  return `${NOTES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}${cents ? ` ${cents > 0 ? "+" : "−"}${Math.abs(cents)}¢` : ""}`;
}

// ---------------------------------------------------------------- time

const TIME_STEPS = [0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
/** Tick times for a ruler spanning [start, start+len] seconds over `px` pixels, at least `minPx` apart. */
export function timeTicks(start: number, len: number, px: number, minPx = 90): { step: number; ticks: number[] } {
  const want = (len * minPx) / Math.max(1, px);
  const step = TIME_STEPS.find((s) => s >= want) ?? TIME_STEPS[TIME_STEPS.length - 1];
  const ticks: number[] = [];
  for (let t = Math.ceil(start / step) * step; t <= start + len + 1e-9; t += step) ticks.push(+t.toFixed(6));
  return { step, ticks };
}

/** "1:02:03.5", "2:03.25" or "0.125 s" style clock text; `step` decides the decimals. */
export function fmtTime(sec: number, step = 0.1): string {
  if (!Number.isFinite(sec)) sec = 0;
  const neg = sec < 0;
  sec = Math.abs(sec);
  const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  let whole = Math.floor(sec);
  let frac = (sec - whole).toFixed(dec);
  if (frac.startsWith("1")) { whole += 1; frac = (0).toFixed(dec); }
  const h = Math.floor(whole / 3600), m = Math.floor((whole % 3600) / 60), s = whole % 60;
  const ss = `${String(s).padStart(h || m ? 2 : 1, "0")}${dec ? frac.slice(1) : ""}`;
  const body = h ? `${h}:${String(m).padStart(2, "0")}:${ss.padStart(dec ? 3 + dec : 2, "0")}` : `${m}:${ss.padStart(dec ? 3 + dec : 2, "0")}`;
  return (neg ? "−" : "") + body;
}

// ---------------------------------------------------------------- ffmpeg / ffprobe parsing

export interface Loudness { i: number; tp: number; lra: number }
/** The JSON block ffmpeg's `loudnorm=print_format=json` writes to stderr (same parsing as Normalize Volume). */
export function parseLoudnorm(stderr: string): Loudness | null {
  const m = /\{[\s\S]*?"input_i"[\s\S]*?\}/.exec(stderr);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const n = (v: unknown) => (v === "-inf" ? -Infinity : Number(v));
    const r = { i: n(j.input_i), tp: n(j.input_tp), lra: n(j.input_lra) };
    return Number.isNaN(r.i) ? null : r;
  } catch {
    return null;
  }
}

export interface AudioTrack { index: number; codec: string; channels: number; rate: number; language: string; title: string; layout: string }
export interface ProbeInfo { duration: number; tracks: AudioTrack[]; hasVideo: boolean }
/** ffprobe `-show_entries format=duration:stream=…  -of json` output → audio tracks in file order. */
interface ProbeStream {
  codec_type?: string; codec_name?: string; channels?: number; sample_rate?: string; channel_layout?: string;
  tags?: { language?: string; title?: string }; disposition?: { attached_pic?: number };
}
export function parseProbe(json: string): ProbeInfo {
  // ffprobe's JSON writer output; fields are read defensively below
  const j: { streams?: unknown; format?: { duration?: unknown } } = JSON.parse(json || "{}");
  const streams = (Array.isArray(j.streams) ? j.streams : []) as ProbeStream[];
  const tracks: AudioTrack[] = streams
    .filter((s) => s.codec_type === "audio")
    .map((s, k) => ({
      index: k,
      codec: String(s.codec_name ?? ""),
      channels: Number(s.channels) || 0,
      rate: Number(s.sample_rate) || 0,
      language: String(s.tags?.language ?? ""),
      title: String(s.tags?.title ?? ""),
      layout: String(s.channel_layout ?? ""),
    }));
  const d = Number(j.format?.duration);
  return { duration: Number.isFinite(d) && d > 0 ? d : 0, tracks, hasVideo: streams.some((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1) };
}

/** Decode settings for a track: at most stereo, 8–96 kHz (same clamp as audioviz.rs). */
export function decodeFormat(t: Pick<AudioTrack, "channels" | "rate">): { channels: 1 | 2; rate: number } {
  return { channels: t.channels === 1 ? 1 : 2, rate: Math.max(8000, Math.min(t.rate || 48000, 96000)) };
}

export function trackLabel(t: AudioTrack): string {
  const ch = t.channels === 1 ? "mono" : t.channels === 2 ? "stereo" : t.layout || `${t.channels} ch`;
  const bits = [`Track ${t.index + 1}`, t.codec.toUpperCase(), ch, t.rate ? `${+(t.rate / 1000).toFixed(1)} kHz` : "", t.language && t.language !== "und" ? t.language : "", t.title];
  return bits.filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------- stats text

export const fmtDb = (db: number, unit = "dBFS") => (Number.isFinite(db) ? `${db.toFixed(1)} ${unit}` : `−∞ ${unit}`);

export interface LaneStats { name: string; peak: number; rms: number }
export interface StatsBlock { label: string; from: number; to: number; lanes: LaneStats[]; clips: number; loudness?: Loudness | null }
/** Plain-text report of the measurements (copy / save). */
export function statsText(file: string, meta: string, blocks: StatsBlock[]): string {
  const out = [`Audio statistics: ${file}`, meta, ""];
  for (const b of blocks) {
    out.push(`${b.label} (${fmtTime(b.from, 0.01)} – ${fmtTime(b.to, 0.01)})`);
    for (const l of b.lanes) out.push(`  ${l.name.padEnd(6)} peak ${fmtDb(ampToDb(l.peak)).padStart(12)}   RMS ${fmtDb(ampToDb(l.rms)).padStart(12)}`);
    out.push(`  Clipping: ${b.clips ? `${b.clips} place${b.clips === 1 ? "" : "s"}` : "none"}`);
    if (b.loudness) {
      out.push(`  Integrated loudness: ${fmtDb(b.loudness.i, "LUFS")}`);
      out.push(`  True peak: ${fmtDb(b.loudness.tp, "dBTP")}`);
      out.push(`  Loudness range: ${Number.isFinite(b.loudness.lra) ? b.loudness.lra.toFixed(1) : "–"} LU`);
    }
    out.push("");
  }
  out.push("RMS is unweighted (a full-scale sine reads −3.0 dBFS). Loudness is EBU R128 (ffmpeg loudnorm).");
  return out.join("\n");
}
