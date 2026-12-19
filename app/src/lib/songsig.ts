// Audio signature generator for the Song Identifier (Shazam-compatible fingerprint format).
//
// Written from scratch for Kit. The fingerprint format (16 kHz mono, 2048-sample Hann-windowed FFT every
// 128 samples, spectral peak picking in four frequency bands, CRC-32-protected binary container) was
// reverse-engineered and publicly documented by the SongRec project and ShazamIO (MIT). No code from those
// projects is included here; the unit test compares this implementation with an independent reference.
//
// Pure TypeScript (erasable syntax only) so `node scripts/unit/songid.test.ts` can run it directly.

export const SAMPLE_RATE = 16000;
const WIN = 2048;
const HOP = 128;
const BINS = WIN / 2 + 1; // 1025
const RING = 256;

export interface Peak {
  /** FFT pass number (one pass every 128 samples) */
  pass: number;
  /** log-magnitude, as stored in the signature */
  magnitude: number;
  /** FFT bin × 64, with parabolic sub-bin correction */
  bin: number;
}

export interface Signature {
  sampleRate: number;
  /** samples that went into the signature */
  samples: number;
  /** band id (0: 250–520 Hz, 1: 520–1450 Hz, 2: 1450–3500 Hz, 3: 3500–5500 Hz) → peaks in time order */
  bands: Map<number, Peak[]>;
}

// Hann window without its zero end points: numpy.hanning(2050)[1:-1]
const HANN = new Float64Array(WIN);
for (let i = 0; i < WIN; i++) HANN[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (WIN + 1));

// iterative radix-2 FFT tables
const BITREV = new Uint16Array(WIN);
{
  const bits = Math.log2(WIN);
  for (let i = 0; i < WIN; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    BITREV[i] = r;
  }
}
const COS = new Float64Array(WIN / 2);
const SIN = new Float64Array(WIN / 2);
for (let i = 0; i < WIN / 2; i++) {
  COS[i] = Math.cos((2 * Math.PI * i) / WIN);
  SIN[i] = -Math.sin((2 * Math.PI * i) / WIN);
}

/** Power spectrum |X[k]|² / 2^17 (clamped to 1e-10) of a 2048-sample real frame. */
export function powerSpectrum(frame: Float64Array, out: Float64Array = new Float64Array(BINS)): Float64Array {
  const re = new Float64Array(WIN);
  const im = new Float64Array(WIN);
  for (let i = 0; i < WIN; i++) re[BITREV[i]] = frame[i];
  for (let size = 2; size <= WIN; size <<= 1) {
    const half = size >> 1;
    const step = WIN / size;
    for (let start = 0; start < WIN; start += size) {
      for (let k = 0; k < half; k++) {
        const c = COS[k * step], s = SIN[k * step];
        const a = start + k, b = a + half;
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
  for (let k = 0; k < BINS; k++) out[k] = Math.max((re[k] * re[k] + im[k] * im[k]) / (1 << 17), 1e-10);
  return out;
}

const NEIGHBOURS = [-10, -7, -4, -3, 1, 2, 5, 8];
const OTHER_PASSES = [-53, -45, 165, 172, 179, 186, 193, 200, 214, 221, 228, 235, 242, 249];

const logMag = (v: number) => Math.log(Math.max(1 / 64, v)) * 1477.3 + 6144;

function bandOf(hz: number): number {
  if (hz < 250) return -1;
  if (hz < 520) return 0;
  if (hz < 1450) return 1;
  if (hz < 3500) return 2;
  if (hz <= 5500) return 3;
  return -1;
}

/**
 * Make a signature from signed 16-bit, 16 kHz mono samples. Every complete block of 128 samples is
 * used (a trailing partial block is ignored, like the reference implementations).
 */
export function makeSignature(samples: Int16Array): Signature {
  const ring = new Float64Array(WIN);
  let ringPos = 0;
  const fft: Float64Array[] = Array.from({ length: RING }, () => new Float64Array(BINS));
  const spread: Float64Array[] = Array.from({ length: RING }, () => new Float64Array(BINS));
  let pos = 0; // shared write position of both ring buffers (they advance together)
  let written = 0;
  const frame = new Float64Array(WIN);
  const bands = new Map<number, Peak[]>();
  const blocks = Math.floor(samples.length / HOP);
  const idx = (o: number) => (((pos + o) % RING) + RING) % RING;

  for (let blk = 0; blk < blocks; blk++) {
    // 1. FFT of the newest 2048 samples (oldest first), Hann-windowed
    for (let i = 0; i < HOP; i++) ring[ringPos + i] = samples[blk * HOP + i];
    ringPos = (ringPos + HOP) % WIN;
    for (let i = 0; i < WIN; i++) frame[i] = ring[(ringPos + i) % WIN] * HANN[i];
    const cur = fft[pos];
    powerSpectrum(frame, cur);

    // 2. peak spreading: in frequency (max of 3 neighbouring bins), then in time into older frames
    const sp = spread[pos];
    sp.set(cur);
    for (let k = 0; k < BINS - 2; k++) sp[k] = Math.max(sp[k], sp[k + 1], sp[k + 2]);
    const f1 = spread[idx(-1)], f3 = spread[idx(-3)], f6 = spread[idx(-6)];
    for (let k = 0; k < BINS; k++) {
      let m = sp[k];
      m = f1[k] = Math.max(f1[k], m);
      m = f3[k] = Math.max(f3[k], m);
      f6[k] = Math.max(f6[k], m);
    }
    pos = (pos + 1) % RING;
    written++;

    // 3. peak recognition on the frame 46 passes back (enough future context has been spread)
    if (written < 46) continue;
    const f46 = fft[idx(-46)];
    const s49 = spread[idx(-49)];
    for (let b = 10; b < 1015; b++) {
      const v = f46[b];
      if (v < 1 / 64 || v < s49[b - 1]) continue;
      let maxN = 0;
      for (const o of NEIGHBOURS) maxN = Math.max(maxN, s49[b + o]);
      if (v <= maxN) continue;
      let maxT = maxN;
      for (const o of OTHER_PASSES) maxT = Math.max(maxT, spread[idx(o)][b - 1]);
      if (v <= maxT) continue;
      const mag = logMag(v);
      const before = logMag(f46[b - 1]);
      const after = logMag(f46[b + 1]);
      const var1 = mag * 2 - before - after;
      if (!(var1 > 0)) continue;
      const var2 = ((after - before) * 32) / var1;
      const corrected = b * 64 + var2;
      const band = bandOf(corrected * (SAMPLE_RATE / 2 / 1024 / 64));
      if (band < 0) continue;
      let list = bands.get(band);
      if (!list) bands.set(band, (list = []));
      list.push({ pass: written - 46, magnitude: Math.trunc(mag), bin: Math.trunc(corrected) });
    }
  }
  return { sampleRate: SAMPLE_RATE, samples: blocks * HOP, bands };
}

// ---- binary container ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const RATE_ID: Record<number, number> = { 8000: 1, 11025: 2, 16000: 3, 32000: 4, 44100: 5, 48000: 6 };

export function encodeSignature(sig: Signature): Uint8Array {
  const body: number[] = [];
  const u32 = (arr: number[], v: number) => arr.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  const u16 = (arr: number[], v: number) => arr.push(v & 0xff, (v >>> 8) & 0xff);
  for (const band of [...sig.bands.keys()].sort((a, b) => a - b)) {
    const peaks: number[] = [];
    let last = 0;
    for (const p of sig.bands.get(band)!) {
      if (p.pass - last >= 255) {
        peaks.push(0xff);
        u32(peaks, p.pass);
        last = p.pass;
      }
      peaks.push(p.pass - last);
      u16(peaks, p.magnitude);
      u16(peaks, p.bin);
      last = p.pass;
    }
    u32(body, 0x60030040 + band);
    u32(body, peaks.length);
    body.push(...peaks);
    while (body.length % 4) body.push(0);
  }
  const out = new Uint8Array(48 + 8 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0xcafe2580, true);
  dv.setUint32(8, body.length + 8, true);
  dv.setUint32(12, 0x94119c00, true);
  dv.setUint32(28, (RATE_ID[sig.sampleRate] ?? 3) * 2 ** 27, true);
  dv.setUint32(40, Math.trunc(sig.samples + sig.sampleRate * 0.24), true);
  dv.setUint32(44, (15 << 19) + 0x40000, true);
  dv.setUint32(48, 0x40000000, true);
  dv.setUint32(52, body.length + 8, true);
  out.set(body, 56);
  dv.setUint32(4, crc32(out.subarray(8)), true);
  return out;
}

/** Decode a signature container (validates magic values, sizes and the CRC). */
export function decodeSignature(data: Uint8Array): Signature {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 56 || dv.getUint32(0, true) !== 0xcafe2580 || dv.getUint32(12, true) !== 0x94119c00) throw new Error("not a signature");
  if (dv.getUint32(8, true) !== data.length - 48) throw new Error("bad size");
  if (crc32(data.subarray(8)) !== dv.getUint32(4, true)) throw new Error("bad CRC");
  const rateId = dv.getUint32(28, true) >>> 27;
  const sampleRate = Number(Object.keys(RATE_ID).find((k) => RATE_ID[Number(k)] === rateId) ?? 16000);
  const samples = Math.round(dv.getUint32(40, true) - sampleRate * 0.24);
  const bands = new Map<number, Peak[]>();
  let o = 56;
  while (o + 8 <= data.length) {
    const band = dv.getUint32(o, true) - 0x60030040;
    const size = dv.getUint32(o + 4, true);
    o += 8;
    const end = o + size;
    const list: Peak[] = [];
    let pass = 0;
    while (o < end) {
      const off = data[o++];
      if (off === 0xff) {
        pass = dv.getUint32(o, true);
        o += 4;
        continue;
      }
      pass += off;
      list.push({ pass, magnitude: dv.getUint16(o, true), bin: dv.getUint16(o + 2, true) });
      o += 4;
    }
    bands.set(band, list);
    o = end + ((4 - (size % 4)) % 4);
  }
  return { sampleRate, samples, bands };
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export const SIG_URI_PREFIX = "data:audio/vnd.shazam.sig;base64,";
export const signatureUri = (sig: Signature) => SIG_URI_PREFIX + toBase64(encodeSignature(sig));
export const peakCount = (sig: Signature) => [...sig.bands.values()].reduce((n, l) => n + l.length, 0);

/** Little-endian s16 PCM bytes → samples. */
export function pcmFromBytes(bytes: Uint8Array): Int16Array {
  const n = bytes.length >> 1;
  const out = new Int16Array(n);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, true);
  return out;
}
