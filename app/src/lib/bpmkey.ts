// BPM & Key Finder: pure DSP (no engines, no dependencies), so it runs in a Web Worker and in Node unit tests.
//
// Written from scratch for Kit. aubio (GPL-3) and Essentia (AGPL-3) are copyleft and don't fit Kit's closed, free
// distribution, so neither is used. The key profiles are published research data (Krumhansl & Kessler 1982).
//
// Tempo
//   1. Onset strength: log-compressed STFT magnitude (46 ms Hann frames, 11.6 ms hop), positive spectral flux summed
//      over all bins, minus a 0.5 s moving average, half-wave rectified.
//   2. Normalised, unbiased autocorrelation of that envelope (lags up to 12 s).
//   3. Coarse search 55–215 BPM: a 4-tooth comb (mean autocorrelation at 1–4 beat periods) times a log-normal tempo
//      prior (centre 130 BPM, σ = 1 octave). The comb can't tell a pulse from its slower octave (both fit every beat),
//      but it does punish the faster octave (half its teeth land between beats); the prior settles the slower/faster
//      tie towards the usual DJ range, which is how octave errors are handled (90 stays 90, 174 stays 174).
//   4. Fine search ±2 % around the winner with every beat multiple up to 12 s (0.02 BPM grid + parabolic peak).
//   Confidence (heuristic 0–1): 60 % periodicity (comb value, 0.45 counts as full) + 40 % margin over the best
//   candidate that is not an octave of the winner.
// Key
//   1. Pitch-class profile from spectral peaks (370 ms frames, 55 Hz–4 kHz, parabolic peak interpolation), tuning
//      estimated as the weighted circular mean of the peaks' cent offsets, cos² weighting over ±2/3 semitone
//      (HPCP-style), each frame normalised to its maximum, summed over the analysed section.
//   2. Krumhansl–Schmuckler: Pearson correlation with the Krumhansl–Kessler major/minor profiles rotated to all
//      24 keys. Confidence (heuristic 0–1): half the best correlation (0.8 counts as full), half its margin over
//      the runner-up (0.15 counts as full).

export const ANALYSIS_RATE = 22050;
/** At most this many seconds are analysed per track. */
export const MAX_SECONDS = 360;
/** Shorter than this and there's no tempo to find. */
export const MIN_TEMPO_SECONDS = 6;
export const MIN_BPM = 55;
export const MAX_BPM = 215;
const PRIOR_CENTER = 130;
const PRIOR_OCTAVES = 1;

/**
 * Which part of a track to analyse: tracks of 30 s or more start 10 % in (skips intros and fade-ins), and at most
 * MAX_SECONDS are used. Unknown durations start at 0.
 */
export function analysisWindow(duration: number): { start: number; length: number } {
  if (!(duration > 0) || !Number.isFinite(duration)) return { start: 0, length: MAX_SECONDS };
  const start = duration >= 30 ? duration * 0.1 : 0;
  return { start, length: Math.min(MAX_SECONDS, duration - start) };
}

/** Little-endian signed 16-bit PCM bytes → floats in [-1, 1). */
export function pcmFromS16(bytes: Uint8Array): Float32Array {
  const n = bytes.length >> 1;
  const out = new Float32Array(n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, true) / 32768;
  return out;
}

// ------------------------------------------------------------------------------------------------ FFT

/** Real-input radix-2 FFT (n real samples packed into an n/2 complex transform). */
class RealFFT {
  readonly n: number;
  private readonly m: number;
  private readonly rev: Uint32Array;
  private readonly twr: Float64Array; // e^{-2πi j/m}
  private readonly twi: Float64Array;
  private readonly cosN: Float64Array; // cos/sin of 2πk/n, k = 0..n/2
  private readonly sinN: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(n: number) {
    this.n = n;
    const m = (this.m = n >> 1);
    this.rev = new Uint32Array(m);
    const bits = Math.log2(m);
    for (let i = 0; i < m; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.twr = new Float64Array(m >> 1);
    this.twi = new Float64Array(m >> 1);
    for (let j = 0; j < m >> 1; j++) {
      this.twr[j] = Math.cos((2 * Math.PI * j) / m);
      this.twi[j] = -Math.sin((2 * Math.PI * j) / m);
    }
    this.cosN = new Float64Array(m + 1);
    this.sinN = new Float64Array(m + 1);
    for (let k = 0; k <= m; k++) {
      this.cosN[k] = Math.cos((2 * Math.PI * k) / n);
      this.sinN[k] = Math.sin((2 * Math.PI * k) / n);
    }
    this.re = new Float64Array(m);
    this.im = new Float64Array(m);
  }

  /** |X[k]| for k = 0..n/2 of the real frame `x` (length n), written into `out` (length n/2 + 1). */
  magnitude(x: Float64Array, out: Float64Array) {
    const { m, rev, twr, twi, re, im, cosN, sinN } = this;
    for (let i = 0; i < m; i++) {
      const r = rev[i];
      re[r] = x[2 * i];
      im[r] = x[2 * i + 1];
    }
    for (let size = 2; size <= m; size <<= 1) {
      const half = size >> 1;
      const step = m / size;
      for (let i = 0; i < m; i += size) {
        for (let j = 0, t = 0; j < half; j++, t += step) {
          const a = i + j;
          const b = a + half;
          const wr = twr[t];
          const wi = twi[t];
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    for (let k = 0; k <= m; k++) {
      const p = k % m;
      const q = (m - k) % m;
      const zr = re[p], zi = im[p];
      const cr = re[q], ci = -im[q];
      const er = (zr + cr) / 2, ei = (zi + ci) / 2; // even part
      const dr = (zi - ci) / 2, di = -(zr - cr) / 2; // odd part / i
      const c = cosN[k], s = sinN[k];
      const xr = er + dr * c + di * s;
      const xi = ei + di * c - dr * s;
      out[k] = Math.sqrt(xr * xr + xi * xi);
    }
  }
}

const pow2Near = (x: number) => 2 ** Math.round(Math.log2(x));

function hann(n: number) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** Calls `fn(t, mag)` with the magnitude spectrum of every frame (Hann window). */
function stft(pcm: Float32Array, n: number, hop: number, fn: (t: number, mag: Float64Array) => void) {
  const frames = pcm.length >= n ? Math.floor((pcm.length - n) / hop) + 1 : 0;
  const fft = new RealFFT(n);
  const win = hann(n);
  const frame = new Float64Array(n);
  const mag = new Float64Array(n / 2 + 1);
  for (let t = 0; t < frames; t++) {
    const o = t * hop;
    for (let i = 0; i < n; i++) frame[i] = pcm[o + i] * win[i];
    fft.magnitude(frame, mag);
    fn(t, mag);
  }
  return frames;
}

// ------------------------------------------------------------------------------------------------ tempo

/** Onset strength envelope (positive log-spectral flux minus its local mean), `fps` values per second. */
export function onsetEnvelope(pcm: Float32Array, sr: number): { env: Float32Array; fps: number } {
  const n = pow2Near(sr * 0.046);
  const hop = n / 4;
  const fps = sr / hop;
  const bins = n / 2 + 1;
  const scale = 4 / n; // Hann: a full-scale sine peaks at ~1
  const prev = new Float64Array(bins);
  const raw: number[] = [];
  stft(pcm, n, hop, (t, mag) => {
    let s = 0;
    for (let k = 1; k < bins; k++) {
      const y = Math.log1p(1000 * mag[k] * scale);
      if (t > 0 && y > prev[k]) s += y - prev[k];
      prev[k] = y;
    }
    raw.push(s);
  });
  const len = raw.length;
  const env = new Float32Array(len);
  const w = Math.max(1, Math.round(0.25 * fps));
  const pre = new Float64Array(len + 1);
  for (let i = 0; i < len; i++) pre[i + 1] = pre[i] + raw[i];
  for (let i = 0; i < len; i++) {
    const a = Math.max(0, i - w), b = Math.min(len, i + w + 1);
    env[i] = Math.max(0, raw[i] - (pre[b] - pre[a]) / (b - a));
  }
  return { env, fps };
}

export interface Tempo {
  bpm: number;
  /** 0..1 (heuristic) */
  confidence: number;
  half: number;
  double: number;
}

const prior = (bpm: number) => Math.exp(-0.5 * (Math.log2(bpm / PRIOR_CENTER) / PRIOR_OCTAVES) ** 2);
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Tempo from an onset envelope, or null when there's no usable pulse. */
export function estimateTempo(env: Float32Array, fps: number): Tempo | null {
  const N = env.length;
  if (N < fps * MIN_TEMPO_SECONDS) return null;
  let mean = 0;
  for (let i = 0; i < N; i++) mean += env[i];
  mean /= N;
  const x = new Float64Array(N);
  for (let i = 0; i < N; i++) x[i] = env[i] - mean;
  const maxLag = Math.min(Math.ceil(12 * fps), Math.floor(N / 2));
  const acf = new Float64Array(maxLag + 1);
  for (let l = 0; l <= maxLag; l++) {
    let s = 0;
    for (let i = 0, e = N - l; i < e; i++) s += x[i] * x[i + l];
    acf[l] = s / (N - l);
  }
  if (!(acf[0] > 1e-12)) return null;
  for (let l = maxLag; l >= 0; l--) acf[l] /= acf[0];
  const at = (lag: number) => {
    const i = Math.floor(lag);
    const f = lag - i;
    return acf[i] * (1 - f) + acf[i + 1] * f;
  };
  /** mean autocorrelation over the first `teeth` beat multiples that fit (all of them when teeth = Infinity) */
  const comb = (bpm: number, teeth: number) => {
    const L = (60 * fps) / bpm;
    let s = 0, c = 0;
    for (let m = 1; m <= teeth && m * L < maxLag; m++) {
      s += at(m * L);
      c++;
    }
    return c ? s / c : 0;
  };

  // coarse: comb × prior
  const grid: { bpm: number; score: number; comb: number }[] = [];
  let best = 0;
  for (let b = MIN_BPM; b <= MAX_BPM + 1e-9; b += 0.25) {
    const c = comb(b, 4);
    grid.push({ bpm: b, score: c * prior(b), comb: c });
    if (c * prior(b) > grid[best].score) best = grid.length - 1;
  }
  const top = grid[best];
  if (!(top.score > 0)) return null;

  // fine: every beat multiple up to maxLag, ±2 %
  const lo = top.bpm * 0.98, hi = top.bpm * 1.02, step = 0.02;
  const fine: number[] = [];
  for (let b = lo; b <= hi + 1e-9; b += step) fine.push(comb(b, Infinity));
  let fi = 0;
  for (let i = 1; i < fine.length; i++) if (fine[i] > fine[fi]) fi = i;
  let bpm = lo + fi * step;
  if (fi > 0 && fi < fine.length - 1) {
    const a = fine[fi - 1], b = fine[fi], c = fine[fi + 1];
    const d = a - 2 * b + c;
    if (d < 0) bpm += (step * 0.5 * (a - c)) / d;
  }

  // margin over the best candidate that isn't an octave of the winner
  let rival = 0;
  for (const g of grid) {
    const oct = Math.log2(g.bpm / top.bpm);
    if (Math.abs(oct - Math.round(oct)) < 0.04) continue;
    rival = Math.max(rival, g.score);
  }
  const periodicity = clamp01(top.comb / 0.45);
  const margin = clamp01((1 - rival / top.score) * 2.5);
  const confidence = clamp01(0.6 * periodicity + 0.4 * margin);
  return { bpm, confidence, half: bpm / 2, double: bpm * 2 };
}

// ------------------------------------------------------------------------------------------------ key

/** Krumhansl & Kessler (1982) probe-tone ratings, index 0 = tonic. */
export const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
export const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Pitch-class profile (index 0 = C, max = 1) and the estimated tuning offset in cents; null when silent. */
export function pitchClassProfile(pcm: Float32Array, sr: number): { pcp: Float64Array; tuningCents: number } | null {
  const n = pow2Near(sr * 0.37);
  const hop = n / 2;
  const scale = 4 / n;
  const hz = sr / n;
  const kmin = Math.max(2, Math.ceil(55 / hz));
  const kmax = Math.min(n / 2 - 1, Math.floor(4000 / hz));
  const frameOf: number[] = [];
  const pitch: number[] = [];
  const amp: number[] = [];
  const frames = stft(pcm, n, hop, (t, mag) => {
    let mx = 0;
    for (let k = kmin; k <= kmax; k++) if (mag[k] > mx) mx = mag[k];
    if (mx * scale < 1e-4) return; // silence
    const thr = mx * 0.01; // -40 dB
    for (let k = kmin; k <= kmax; k++) {
      const v = mag[k];
      if (v < thr || v <= mag[k - 1] || v < mag[k + 1]) continue;
      const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(v), c = Math.log(mag[k + 1] + 1e-12);
      const d = a - 2 * b + c;
      const p = d < 0 ? (0.5 * (a - c)) / d : 0;
      const f = (k + p) * hz;
      frameOf.push(t);
      pitch.push(69 + 12 * Math.log2(f / 440));
      amp.push(Math.exp(b - 0.25 * (a - c) * p));
    }
  });
  if (!amp.length || !frames) return null;

  // tuning: circular mean of the semitone fractions
  let cs = 0, sn = 0;
  for (let i = 0; i < amp.length; i++) {
    cs += amp[i] * Math.cos(2 * Math.PI * pitch[i]);
    sn += amp[i] * Math.sin(2 * Math.PI * pitch[i]);
  }
  const offset = Math.atan2(sn, cs) / (2 * Math.PI); // semitones, (-0.5, 0.5]

  const pcp = new Float64Array(12);
  const cur = new Float64Array(12);
  const W = 4 / 3; // window width in semitones
  const flush = () => {
    let mx = 0;
    for (let i = 0; i < 12; i++) mx = Math.max(mx, cur[i]);
    if (mx > 0) for (let i = 0; i < 12; i++) pcp[i] += cur[i] / mx;
    cur.fill(0);
  };
  for (let i = 0; i < amp.length; i++) {
    if (i > 0 && frameOf[i] !== frameOf[i - 1]) flush();
    const m = pitch[i] - offset;
    const near = Math.round(m);
    const d = m - near;
    const pc = ((near % 12) + 12) % 12;
    cur[pc] += amp[i] * Math.cos((Math.PI * d) / W) ** 2;
    const far = 1 - Math.abs(d);
    if (far < W / 2) cur[(pc + (d > 0 ? 1 : 11)) % 12] += amp[i] * Math.cos((Math.PI * far) / W) ** 2;
  }
  flush();
  let mx = 0;
  for (let i = 0; i < 12; i++) mx = Math.max(mx, pcp[i]);
  if (!(mx > 0)) return null;
  for (let i = 0; i < 12; i++) pcp[i] /= mx;
  return { pcp, tuningCents: offset * 100 };
}

export interface KeyRef {
  /** pitch class of the tonic, 0 = C */
  tonic: number;
  minor: boolean;
}
export interface KeyGuess extends KeyRef {
  /** 0..1 (heuristic) */
  confidence: number;
  /** Pearson correlation with the winning profile */
  score: number;
  runnerUp: KeyRef;
}

function pearson(a: ArrayLike<number>, b: ArrayLike<number>, rot: number) {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + rot) % 12] - ma; // chroma, starting at the candidate tonic
    const y = b[i] - mb;
    sab += x * y;
    saa += x * x;
    sbb += y * y;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
}

/** Krumhansl–Schmuckler key estimate from a 12-bin pitch-class profile (index 0 = C). */
export function estimateKey(pcp: ArrayLike<number>): KeyGuess | null {
  const scores: { tonic: number; minor: boolean; r: number }[] = [];
  for (let t = 0; t < 12; t++) {
    scores.push({ tonic: t, minor: false, r: pearson(pcp, KK_MAJOR, t) });
    scores.push({ tonic: t, minor: true, r: pearson(pcp, KK_MINOR, t) });
  }
  scores.sort((a, b) => b.r - a.r);
  const [a, b] = scores;
  if (!(a.r > 0)) return null;
  const confidence = clamp01(0.5 * clamp01(a.r / 0.8) + 0.5 * clamp01((a.r - b.r) / 0.15));
  return { tonic: a.tonic, minor: a.minor, score: a.r, confidence, runnerUp: { tonic: b.tonic, minor: b.minor } };
}

// ------------------------------------------------------------------------------------------------ both

export interface Analysis {
  tempo: Tempo | null;
  key: KeyGuess | null;
  tuningCents: number;
  /** seconds of audio analysed */
  seconds: number;
}

export function analyze(pcm: Float32Array, sr: number): Analysis {
  const { env, fps } = onsetEnvelope(pcm, sr);
  const tempo = estimateTempo(env, fps);
  const prof = pitchClassProfile(pcm, sr);
  return { tempo, key: prof ? estimateKey(prof.pcp) : null, tuningCents: prof?.tuningCents ?? 0, seconds: pcm.length / sr };
}

// ------------------------------------------------------------------------------------------------ names

const MAJOR_NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const MINOR_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];

/** "A minor", "F# major" */
export const keyName = (k: KeyRef) => `${(k.minor ? MINOR_NAMES : MAJOR_NAMES)[k.tonic]} ${k.minor ? "minor" : "major"}`;
/** Standard short form (ID3 TKEY style): "Am", "F#", "Ebm" */
export const keyShort = (k: KeyRef) => `${(k.minor ? MINOR_NAMES : MAJOR_NAMES)[k.tonic]}${k.minor ? "m" : ""}`;
/** Camelot wheel number 1–12 (C major / A minor = 8). */
function wheel(k: KeyRef) {
  const major = k.minor ? (k.tonic + 3) % 12 : k.tonic; // relative major
  return ((7 * major + 7) % 12) + 1;
}
/** Camelot code: "8A" (minor) / "8B" (major) */
export const camelot = (k: KeyRef) => `${wheel(k)}${k.minor ? "A" : "B"}`;
/** Open Key code: "1m" (A minor) / "1d" (C major) */
export const openKey = (k: KeyRef) => `${((wheel(k) + 4) % 12) + 1}${k.minor ? "m" : "d"}`;

export type KeyNotation = "musical" | "camelot" | "openkey";
export const KEY_NOTATIONS: { id: KeyNotation; label: string }[] = [
  { id: "musical", label: "Musical (Am)" },
  { id: "camelot", label: "Camelot (8A)" },
  { id: "openkey", label: "Open Key (1m)" },
];
export const keyIn = (k: KeyRef, notation: KeyNotation) =>
  notation === "camelot" ? camelot(k) : notation === "openkey" ? openKey(k) : keyShort(k);

/** All 24 keys, Camelot order (1A, 1B, 2A, …). */
export const KEY_TABLE: { key: KeyRef; name: string; short: string; camelot: string; openKey: string }[] = (() => {
  const all: KeyRef[] = [];
  for (let t = 0; t < 12; t++) all.push({ tonic: t, minor: false }, { tonic: t, minor: true });
  return all
    .map((key) => ({ key, name: keyName(key), short: keyShort(key), camelot: camelot(key), openKey: openKey(key) }))
    .sort((a, b) => parseInt(a.camelot) - parseInt(b.camelot) || a.camelot.localeCompare(b.camelot));
})();

export const fmtBpm = (b: number) => b.toFixed(1);
export const fmtConfidence = (c: number) => `${Math.round(c * 100)} %`;
export const confidenceLabel = (c: number) => (c >= 0.7 ? "high" : c >= 0.4 ? "medium" : "low");

// ------------------------------------------------------------------------------------------------ tap tempo

/** Taps more than this far apart start a new measurement. */
export const TAP_RESET_MS = 2000;
/** BPM is taken from (at most) this many recent taps. */
export const TAP_WINDOW = 9;

/** Adds a tap time (ms); resets after TAP_RESET_MS idle and keeps the last TAP_WINDOW taps. */
export function addTap(taps: number[], now: number): number[] {
  if (taps.length && now - taps[taps.length - 1] > TAP_RESET_MS) return [now];
  return [...taps, now].slice(-TAP_WINDOW);
}

/** Average tempo of the taps, or null with fewer than two. */
export function tapBpm(taps: number[]): number | null {
  if (taps.length < 2) return null;
  const span = taps[taps.length - 1] - taps[0];
  return span > 0 ? (60000 * (taps.length - 1)) / span : null;
}

// ------------------------------------------------------------------------------------------------ CSV

export interface CsvRow {
  name: string;
  path: string;
  status: string;
  tempo: Tempo | null;
  key: KeyGuess | null;
}

/** One cell; quoting alone doesn't stop spreadsheets from evaluating it, so formula-like text gets an apostrophe. */
export const csvCell = (s: string) => {
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",\r\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function resultsToCsv(rows: CsvRow[]): string {
  const out = ["File,BPM,BPM confidence,Key,Camelot,Open Key,Key confidence,Status,Path"];
  for (const r of rows) {
    const t = r.tempo, k = r.key;
    out.push(
      [
        r.name, t ? fmtBpm(t.bpm) : "", t ? String(Math.round(t.confidence * 100)) : "",
        k ? keyName(k) : "", k ? camelot(k) : "", k ? openKey(k) : "", k ? String(Math.round(k.confidence * 100)) : "",
        r.status, r.path,
      ].map(csvCell).join(","),
    );
  }
  return out.join("\r\n") + "\r\n";
}
