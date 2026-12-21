// Blur Faces: pure maths (no DOM): YuNet output decoding, box NMS, tiling, padding, IoU tracking with interpolation
// for video, and the ffmpeg filter builder. Runs unchanged in Node unit tests (node scripts/unit/faces.test.ts).

export interface Box { x: number; y: number; w: number; h: number }
/** A detection; `cat` is the Auto Blur category ("face" when missing). */
export interface Det extends Box { score: number; cat?: string }
/** A box shown over a picture: detected (`manual: false`) or drawn by hand; `on` = will be hidden. */
export interface StageBox { id: string; box: Box; on: boolean; manual: boolean; label: string; cat?: string }
export type FaceMode = "blur" | "pixelate" | "black";

export const YUNET_SIZE = 640;
export const YUNET_STRIDES = [8, 16, 32] as const;

export const area = (b: Box) => Math.max(0, b.w) * Math.max(0, b.h);

export function intersection(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function iou(a: Box, b: Box): number {
  const i = intersection(a, b);
  const u = area(a) + area(b) - i;
  return u > 0 ? i / u : 0;
}

/** Aspect-preserving fit of a W×H image into a size×size square (top-left aligned, rest padded). */
export function letterbox(W: number, H: number, size = YUNET_SIZE) {
  const scale = Math.min(size / W, size / H);
  return { scale, w: Math.max(1, Math.round(W * scale)), h: Math.max(1, Math.round(H * scale)) };
}

/** RGBA pixels of the size×size model input → planar BGR float32 0..255 (what YuNet expects). */
export function bgrInput(rgba: Uint8ClampedArray, size = YUNET_SIZE): Float32Array {
  const n = size * size;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgba[i * 4 + 2];
    out[n + i] = rgba[i * 4 + 1];
    out[2 * n + i] = rgba[i * 4];
  }
  return out;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Decode YuNet's 12 outputs (cls/obj/bbox/kps per stride, in that order) into boxes in the model's input pixels. */
export function decodeYunet(out: { cls: Float32Array[]; obj: Float32Array[]; bbox: Float32Array[] }, size = YUNET_SIZE, minScore = 0.3): Det[] {
  const dets: Det[] = [];
  YUNET_STRIDES.forEach((s, k) => {
    const cols = size / s;
    const n = cols * cols;
    for (let i = 0; i < n; i++) {
      const score = Math.sqrt(clamp01(out.cls[k][i]) * clamp01(out.obj[k][i]));
      if (score < minScore) continue;
      const r = Math.floor(i / cols), c = i % cols;
      const b = out.bbox[k];
      const cx = (c + b[i * 4]) * s, cy = (r + b[i * 4 + 1]) * s;
      const w = Math.exp(b[i * 4 + 2]) * s, h = Math.exp(b[i * 4 + 3]) * s;
      dets.push({ x: cx - w / 2, y: cy - h / 2, w, h, score });
    }
  });
  return dets;
}

/**
 * Non-maximum suppression: the best box wins; boxes that overlap it by IoU > `thr`, or that lie mostly inside it
 * (`contain`, the usual picture of a face cut by a tile border), are dropped.
 */
export function nms<T extends Det>(dets: T[], thr = 0.35, contain = 0.7): T[] {
  const sorted = [...dets].sort((a, b) => b.score - a.score);
  const keep: T[] = [];
  for (const d of sorted) {
    const dup = keep.some((k) => {
      const i = intersection(k, d);
      return i > 0 && (i / (area(k) + area(d) - i) > thr || i / Math.min(area(k), area(d)) > contain);
    });
    if (!dup) keep.push(d);
  }
  return keep;
}

export const clampBox = (b: Box, W: number, H: number): Box => {
  const x0 = Math.max(0, Math.min(W, b.x)), y0 = Math.max(0, Math.min(H, b.y));
  const x1 = Math.max(0, Math.min(W, b.x + b.w)), y1 = Math.max(0, Math.min(H, b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

/** Grow a box by `pct` percent of its own size on every side, clamped to the image. */
export const padBox = (b: Box, pct: number, W: number, H: number): Box =>
  clampBox({ x: b.x - (b.w * pct) / 100, y: b.y - (b.h * pct) / 100, w: b.w * (1 + (2 * pct) / 100), h: b.h * (1 + (2 * pct) / 100) }, W, H);

/** Overlapping square tiles (side `tile`) covering a W×H image; one tile when the image is smaller. */
export function tileGrid(W: number, H: number, tile: number, overlap: number): Box[] {
  const axis = (len: number) => {
    if (len <= tile) return [0];
    const step = tile - overlap;
    const n = Math.ceil((len - tile) / step) + 1;
    return Array.from({ length: n }, (_, i) => (i === n - 1 ? len - tile : i * step));
  };
  const xs = axis(W), ys = axis(H);
  return ys.flatMap((y) => xs.map((x) => ({ x, y, w: Math.min(tile, W), h: Math.min(tile, H) })));
}

// ------------------------------------------------------------------------------------------ video tracking

export interface Frame { t: number; boxes: Det[] }
export interface Key { t: number; box: Box; score: number }
export interface Track { id: number; keys: Key[]; /** hold the first/last box this long before/after (s) */ lead: number; tail: number; manual?: boolean; /** Auto Blur category */ cat?: string }

export interface TrackOpts {
  /** minimum IoU to continue a track */
  iou: number;
  /** samples a track may go undetected before it is closed (interpolated across when it is found again) */
  maxGap: number;
  /** drop tracks with fewer detections unless one scores >= `sureScore` */
  minHits: number;
  sureScore: number;
}
export const TRACK_DEFAULTS: TrackOpts = { iou: 0.2, maxGap: 2, minHits: 2, sureScore: 0.8 };

const centre = (b: Box) => [b.x + b.w / 2, b.y + b.h / 2] as const;

/** Match score of a detection to a track's last box: the IoU when it reaches `thr`; otherwise `thr` (lowest rank) if the centres are close (fast motion), else 0. */
function affinity(a: Box, b: Box, thr: number): number {
  const v = iou(a, b);
  if (v >= thr) return v;
  const [ax, ay] = centre(a), [bx, by] = centre(b);
  return Math.hypot(ax - bx, ay - by) < 0.9 * Math.max(a.w, b.w, a.h, b.h) ? thr : 0;
}

/** Link per-frame detections into tracks (greedy IoU matching); `interval` = sampling period in seconds. */
export function trackFaces(frames: Frame[], interval: number, o: Partial<TrackOpts> = {}): Track[] {
  const opt = { ...TRACK_DEFAULTS, ...o };
  const tracks: (Track & { miss: number; open: boolean })[] = [];
  for (const f of [...frames].sort((a, b) => a.t - b.t)) {
    const open = tracks.filter((t) => t.open);
    const pairs: { t: (typeof tracks)[number]; d: number; v: number }[] = [];
    open.forEach((t) => f.boxes.forEach((_, d) => {
      if ((t.cat ?? "face") !== (f.boxes[d].cat ?? "face")) return;
      const v = affinity(t.keys[t.keys.length - 1].box, f.boxes[d], opt.iou);
      if (v > 0) pairs.push({ t, d, v });
    }));
    pairs.sort((a, b) => b.v - a.v);
    const usedT = new Set<unknown>(), usedD = new Set<number>();
    for (const p of pairs) {
      if (usedT.has(p.t) || usedD.has(p.d)) continue;
      usedT.add(p.t);
      usedD.add(p.d);
      const { score, cat: _c, ...box } = f.boxes[p.d];
      p.t.keys.push({ t: f.t, box, score });
      p.t.miss = 0;
    }
    for (const t of open) if (!usedT.has(t) && ++t.miss > opt.maxGap) t.open = false;
    f.boxes.forEach((d, i) => {
      if (usedD.has(i)) return;
      const { score, cat, ...box } = d;
      tracks.push({ id: tracks.length + 1, keys: [{ t: f.t, box, score }], lead: interval, tail: interval, miss: 0, open: true, cat });
    });
  }
  return tracks
    .filter((t) => t.keys.length >= opt.minHits || t.keys.some((k) => k.score >= opt.sureScore))
    .map((t, i) => ({ id: i + 1, keys: t.keys, lead: t.lead, tail: t.tail, cat: t.cat }));
}

/** Time span (s) a track covers, hold zones included. */
export const trackSpan = (t: Track): [number, number] => [t.keys[0].t - t.lead, t.keys[t.keys.length - 1].t + t.tail];

/** The track's box at time `t` (linear between keyframes, held in the lead/tail zones), or null outside its span. */
export function boxAt(tr: Track, t: number): Box | null {
  const k = tr.keys;
  const [a, b] = trackSpan(tr);
  if (t < a - 1e-9 || t > b + 1e-9) return null;
  if (t <= k[0].t) return { ...k[0].box };
  if (t >= k[k.length - 1].t) return { ...k[k.length - 1].box };
  let i = 1;
  while (k[i].t < t) i++;
  const p = k[i - 1], q = k[i];
  const f = q.t === p.t ? 0 : (t - p.t) / (q.t - p.t);
  const m = (u: number, v: number) => u + (v - u) * f;
  return { x: m(p.box.x, q.box.x), y: m(p.box.y, q.box.y), w: m(p.box.w, q.box.w), h: m(p.box.h, q.box.h) };
}

/** A box that stays put for the whole clip (drawn by hand in the video view). */
export const staticTrack = (id: number, box: Box, duration: number): Track => ({ id, keys: [{ t: 0, box, score: 1 }, { t: Math.max(duration, 0.001), box, score: 1 }], lead: 0, tail: 0, manual: true });

// ------------------------------------------------------------------------------------------ ffmpeg filters

export interface FilterOpts {
  W: number;
  H: number;
  fps: number;
  /** seconds of video that are rendered (after `offset`) */
  duration: number;
  /** input seek (-ss) in seconds; track times are shifted by it */
  offset: number;
  mode: FaceMode;
  /** 1..10 */
  strength: number;
  /** extra growth of every box in percent */
  padding: number;
  /** share of `padding` per category (default 1) */
  padScale?: Record<string, number>;
}

const padOf = (tr: Track, o: { padding: number; padScale?: Record<string, number> }) => o.padding * (o.padScale?.[tr.cat ?? "face"] ?? 1);

const num = (v: number, d = 1) => String(Math.round(v * 10 ** d) / 10 ** d);
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export interface Segment { t0: number; t1: number; a: Box; b: Box }

/** Piecewise-linear segments (in clip time, shifted by `offset`, clamped to the clip) with padded, clamped boxes. */
export function trackSegments(tr: Track, o: Pick<FilterOpts, "W" | "H" | "offset" | "duration" | "padding" | "padScale">): Segment[] {
  const pad = (b: Box) => padBox(b, padOf(tr, o), o.W, o.H);
  const [s0, s1] = trackSpan(tr);
  const raw: Segment[] = [];
  const k = tr.keys;
  if (tr.lead > 0) raw.push({ t0: s0, t1: k[0].t, a: pad(k[0].box), b: pad(k[0].box) });
  for (let i = 1; i < k.length; i++) raw.push({ t0: k[i - 1].t, t1: k[i].t, a: pad(k[i - 1].box), b: pad(k[i].box) });
  if (tr.tail > 0) raw.push({ t0: k[k.length - 1].t, t1: s1, a: pad(k[k.length - 1].box), b: pad(k[k.length - 1].box) });
  if (k.length === 1 && raw.length === 0) raw.push({ t0: s0, t1: s1, a: pad(k[0].box), b: pad(k[0].box) });
  const out: Segment[] = [];
  for (const s of raw) {
    const t0 = s.t0 - o.offset, t1 = s.t1 - o.offset;
    if (t1 < 0 || t0 > o.duration) continue;
    out.push({ t0, t1, a: s.a, b: s.b });
  }
  return out;
}

export interface Step { t0: number; t1: number; box: Box }

/**
 * A moving box as a sequence of short static boxes: every keyframe interval is cut into steps of about `step` seconds.
 * Each step's box is the union of the interpolated box at its start and at its end, so a moving face never slips out
 * of the box between two steps. (drawbox only reads its x/y/w/h once, with the timestamp unknown, so a moving box
 * cannot be written as an expression.)
 */
export function trackSteps(tr: Track, o: Pick<FilterOpts, "W" | "H" | "offset" | "duration" | "padding" | "padScale">, step: number): Step[] {
  const out: Step[] = [];
  for (const s of trackSegments(tr, o)) {
    const still = s.a.x === s.b.x && s.a.y === s.b.y && s.a.w === s.b.w && s.a.h === s.b.h;
    const n = still ? 1 : Math.max(1, Math.round((s.t1 - s.t0) / step));
    const at = (f: number): Box => {
      const m = (u: number, v: number) => u + (v - u) * f;
      return { x: m(s.a.x, s.b.x), y: m(s.a.y, s.b.y), w: m(s.a.w, s.b.w), h: m(s.a.h, s.b.h) };
    };
    for (let i = 0; i < n; i++) {
      const p = at(i / n), q = at((i + 1) / n);
      const x0 = Math.min(p.x, q.x), y0 = Math.min(p.y, q.y);
      out.push({
        t0: s.t0 + ((s.t1 - s.t0) * i) / n,
        t1: s.t0 + ((s.t1 - s.t0) * (i + 1)) / n,
        box: { x: x0, y: y0, w: Math.max(p.x + p.w, q.x + q.w) - x0, h: Math.max(p.y + p.h, q.y + q.h) - y0 },
      });
    }
  }
  return out;
}

/**
 * Static drawboxes for `tracks`, each enabled only during its time step. `grow` extra mask cells on every side keep the
 * soft edge of a downscaled mask outside the box (the box itself stays fully covered).
 */
function drawboxes(tracks: Track[], o: FilterOpts, q: number, color: string, grow = 0): string[] {
  const step = Math.max(2 / o.fps, 0.1);
  return tracks.flatMap((tr) =>
    trackSteps(tr, o, step).map((s) => {
      const x = Math.max(0, Math.floor(s.box.x / q) - grow), y = Math.max(0, Math.floor(s.box.y / q) - grow);
      const w = Math.max(1, Math.ceil((s.box.x + s.box.w) / q) + grow - x), h = Math.max(1, Math.ceil((s.box.y + s.box.h) / q) + grow - y);
      return `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${color}:t=fill:enable='between(t\\,${num(s.t0, 3)}\\,${num(s.t1, 3)})'`;
    }),
  );
}

/** Size (px) a track's padded boxes have on the frame: the smaller side, median over its keyframes. This sets how strong its blur is. */
export function trackSize(tr: Track, padding: number): number {
  const s = tr.keys.map((k) => Math.min(k.box.w, k.box.h) * (1 + (2 * padding) / 100)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 100;
}

/**
 * The `-filter_complex` graph that blurs / pixelates / blacks out the boxes of `tracks`. Input `[0:v]`, output `[v]`.
 * Boxes are a chain of static drawboxes, each enabled only during its short time step. Blur and pixelate need a
 * processed copy of the frame: tracks of similar size share one copy whose strength comes from the largest of them
 * (blur radius = share of the face size, so a big face is as unreadable as a small one), and that copy is laid over
 * the frame through a mask (`alphamerge` + `overlay`). The mask is a full-range gray picture drawn at quarter size and
 * grown by one cell, so its soft edge lies outside the box and inside the box the copy is fully opaque.
 * (A limited-range yuv mask would let ~8 % of the original through, and its 128 chroma planes another 50 % of the colour.)
 * The mask source is 2 s longer than the clip: the caller cuts the output at `duration` with `-t`. Black boxes are drawn straight on the frame.
 */
export function buildFaceFilter(tracks: Track[], o: FilterOpts): string {
  if (o.mode === "black") {
    const d = drawboxes(tracks, o, 1, "black");
    return `[0:v]${d.length ? d.join(",") : "null"}[v]`;
  }
  if (!tracks.length) return "[0:v]null[v]";
  const groups = new Map<number, { size: number; tracks: Track[] }>();
  for (const t of tracks) {
    const size = trackSize(t, padOf(t, o));
    const key = Math.round(Math.log2(Math.max(size, 1)) * 3);
    const g = groups.get(key);
    if (g) { g.size = Math.max(g.size, size); g.tracks.push(t); } else groups.set(key, { size, tracks: [t] });
  }
  const list = [...groups.values()];
  const q = Math.min(o.W, o.H) >= 480 ? 4 : 1;
  const mw = even(o.W / q), mh = even(o.H / q);
  const parts = [`[0:v]format=yuv420p,split=${list.length + 1}[a]${list.map((_, i) => `[b${i}]`).join("")}`];
  let base = "a";
  list.forEach((g, i) => {
    const box = { x: 0, y: 0, w: g.size, h: g.size };
    const process =
      o.mode === "blur"
        ? `gblur=sigma=${faceSigma(box, o.strength)}:steps=3`
        : (() => {
            const block = even(faceBlock(box, o.strength));
            return `scale=${even(o.W / block)}:${even(o.H / block)}:flags=area,scale=${o.W}:${o.H}:flags=neighbor`;
          })();
    const d = drawboxes(g.tracks, o, q, "white", q > 1 ? 1 : 0);
    parts.push(`[b${i}]${process}[p${i}]`);
    parts.push(`color=c=black:s=${mw}x${mh}:r=${num(o.fps, 3)}:d=${num(o.duration + 2, 3)}${d.length ? "," + d.join(",") : ""},scale=${o.W}:${o.H}:flags=bilinear,format=gray[m${i}]`);
    parts.push(`[p${i}][m${i}]alphamerge[q${i}]`);
    const last = i === list.length - 1;
    parts.push(`[${base}][q${i}]overlay=format=yuv420[${last ? "v" : "o" + i}]`);
    base = "o" + i;
  });
  return parts.join(";");
}

// ------------------------------------------------------------------------------------------ images

/** Blur sigma (px) for one face on an image: relative to the face size so every strength is unreadable at the top. */
export const faceSigma = (b: Box, strength: number) => Math.max(4, Math.round(Math.min(b.w, b.h) * strength * 0.04));

/** Pixelation block size (px) for one face: `strength` 1..10 → ~13..4 blocks across. */
export const faceBlock = (b: Box, strength: number) => Math.max(3, Math.round(Math.min(b.w, b.h) / Math.max(3, 14 - strength)));

/**
 * Fine detail inside `box`: the mean absolute Laplacian of the luma (0 for a flat or smooth-gradient area). Used to
 * check that a blurred / pixelated box no longer holds recognisable structure.
 */
export function detailEnergy(rgba: Uint8ClampedArray, W: number, H: number, box: Box): number {
  const x0 = Math.max(1, Math.ceil(box.x)), y0 = Math.max(1, Math.ceil(box.y));
  const x1 = Math.min(W - 1, Math.floor(box.x + box.w)), y1 = Math.min(H - 1, Math.floor(box.y + box.h));
  const l = (x: number, y: number) => { const i = (y * W + x) * 4; return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]; };
  let sum = 0, n = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      sum += Math.abs(4 * l(x, y) - l(x - 1, y) - l(x + 1, y) - l(x, y - 1) - l(x, y + 1));
      n++;
    }
  return n ? sum / n : 0;
}
