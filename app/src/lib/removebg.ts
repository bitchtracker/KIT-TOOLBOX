// Remove Background: pure maths (no DOM): model pre/post-processing and the mask refinement pipeline
// (grow/shrink → brush edits → feather → hardness). Runs unchanged in Node unit tests (node scripts/unit/removebg.test.ts).

export interface SegModel {
  /** id in src/lib/aimodels/removebg.models.ts */
  id: string;
  file: string;
  /** square input side */
  size: number;
  mean: [number, number, number];
  std: [number, number, number];
  /** apply a sigmoid to the output (raw logits) */
  sigmoid: boolean;
  /** name of the output holding the mask (first output when omitted) */
  output?: string;
}

/** Pre-/post-processing parameters of each model Kit can run (names match `removebg.models.ts`). */
export const SEG_MODELS: Record<string, SegModel> = {
  "u2netp": { id: "u2netp", file: "u2netp.onnx", size: 320, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225], sigmoid: false },
  "isnet-general": { id: "isnet-general", file: "isnet-general-use.onnx", size: 1024, mean: [0.485, 0.456, 0.406], std: [1, 1, 1], sigmoid: false },
};

/** RGBA pixels of the model-sized resized image → NCHW float32 (value/255, then (v-mean)/std). */
export function toInput(rgba: Uint8ClampedArray, size: number, m: Pick<SegModel, "mean" | "std">): Float32Array {
  const n = size * size;
  const out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) out[c * n + i] = (rgba[i * 4 + c] / 255 - m.mean[c]) / m.std[c];
  }
  return out;
}

/** Model output → 0..255 mask: optional sigmoid, then min-max normalised (what rembg does). */
export function toMask(out: Float32Array, sigmoid: boolean): Uint8Array {
  const n = out.length;
  const v = new Float32Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = sigmoid ? 1 / (1 + Math.exp(-out[i])) : out[i];
    v[i] = x;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  const r = hi - lo || 1;
  const m = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = Math.round(((v[i] - lo) / r) * 255);
  return m;
}

/** Working size: the longest side limited to `max`, aspect kept. */
export function workSize(w: number, h: number, max: number) {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), scale: s };
}

// ------------------------------------------------------------------------------------------ mask maths

/** Sliding min (dir -1) or max (dir 1) of a row/column of `n` values at `stride`, radius r (square window, clamped at the edges). */
function slide(src: Uint8Array, dst: Uint8Array, start: number, n: number, stride: number, r: number, max: boolean) {
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - r), b = Math.min(n - 1, i + r);
    let v = src[start + a * stride];
    for (let j = a + 1; j <= b; j++) {
      const x = src[start + j * stride];
      if (max ? x > v : x < v) v = x;
    }
    dst[start + i * stride] = v;
  }
}

/** Grow (radius > 0, dilate) or shrink (radius < 0, erode) the mask by |radius| px. Separable square window; a copy is returned. */
export function growMask(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const r = Math.round(Math.abs(radius));
  if (r === 0) return mask.slice();
  const max = radius > 0;
  const tmp = new Uint8Array(mask.length);
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) slide(mask, tmp, y * w, w, 1, r, max);
  for (let x = 0; x < w; x++) slide(tmp, out, x, h, w, r, max);
  return out;
}

/** Soft edge: three successive box blurs (≈ Gaussian) of radius `radius` px. */
export function featherMask(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const r = Math.round(radius);
  if (r <= 0) return mask.slice();
  let a = Float32Array.from(mask);
  let b = new Float32Array(a.length);
  const box = (src: Float32Array, dst: Float32Array, start: number, n: number, stride: number) => {
    // running window sum with edge clamping
    let sum = 0;
    const get = (i: number) => src[start + Math.min(n - 1, Math.max(0, i)) * stride];
    for (let j = -r; j <= r; j++) sum += get(j);
    const k = 2 * r + 1;
    for (let i = 0; i < n; i++) {
      dst[start + i * stride] = sum / k;
      sum += get(i + r + 1) - get(i - r);
    }
  };
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) box(a, b, y * w, w, 1);
    for (let x = 0; x < w; x++) box(b, a, x, h, w);
  }
  const out = new Uint8Array(a.length);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(a[i]);
  return out;
}

/**
 * Alpha threshold / edge hardness: 0 leaves the mask alone, 1 turns it into a hard 0/255 cut at 50 %.
 * In between, a linear ramp of width (1 - hardness) around 50 %.
 */
export function hardenMask(mask: Uint8Array, hardness: number): Uint8Array {
  if (hardness <= 0) return mask.slice();
  const half = Math.max(0.0005, 0.5 * (1 - Math.min(1, hardness)));
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < out.length; i++) {
    const v = (mask[i] / 255 - 0.5) / (2 * half) + 0.5;
    out[i] = Math.round(255 * (v < 0 ? 0 : v > 1 ? 1 : v));
  }
  return out;
}

/** Brush layer: 0 = untouched, 1 = keep (fully opaque), 2 = erase (fully transparent). Same size as the mask. */
export const EDIT_KEEP = 1;
export const EDIT_ERASE = 2;

export function applyEdits(mask: Uint8Array, edits: Uint8Array | null): Uint8Array {
  if (!edits) return mask;
  const out = mask.slice();
  for (let i = 0; i < out.length; i++) {
    if (edits[i] === EDIT_KEEP) out[i] = 255;
    else if (edits[i] === EDIT_ERASE) out[i] = 0;
  }
  return out;
}

/** Paint a filled disc into the edit layer (`value` 0 clears). */
export function paintDisc(edits: Uint8Array, w: number, h: number, cx: number, cy: number, r: number, value: number) {
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) edits[y * w + x] = value;
}

/** Paint a stroke between two points (discs every half radius). */
export function paintLine(edits: Uint8Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number, r: number, value: number) {
  const d = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(1, Math.ceil(d / Math.max(1, r / 2)));
  for (let i = 0; i <= n; i++) paintDisc(edits, w, h, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, r, value);
}

export interface Refine {
  /** px at a 1000 px image: > 0 grows the cut-out, < 0 shrinks it */
  grow: number;
  /** px at a 1000 px image */
  feather: number;
  /** 0..1 */
  hardness: number;
}
export const REFINE_DEFAULTS: Refine = { grow: 0, feather: 1, hardness: 0 };

/** px radius for an option value given in "per 1000 px of the longest side" units. */
export const scaleRadius = (v: number, w: number, h: number) => (v * Math.max(w, h)) / 1000;

/** The whole edge pipeline up to (but not including) hardness: grow/shrink → brush edits → feather. */
export function refineMask(raw: Uint8Array, w: number, h: number, r: Refine, edits: Uint8Array | null): Uint8Array {
  const grown = growMask(raw, w, h, scaleRadius(r.grow, w, h));
  return featherMask(applyEdits(grown, edits), w, h, scaleRadius(r.feather, w, h));
}

// ------------------------------------------------------------------------------------------ compositing

/** Source rectangle that "covers" a dw×dh area with an sw×sh image (centre crop, no stretch). */
export function coverRect(sw: number, sh: number, dw: number, dh: number) {
  const s = Math.max(dw / sw, dh / sh);
  const w = dw / s, h = dh / s;
  return { x: (sw - w) / 2, y: (sh - h) / 2, w, h };
}

/** Write `alpha` (same pixel count) into the alpha channel of RGBA data. */
export function applyAlpha(rgba: Uint8ClampedArray, alpha: Uint8Array) {
  for (let i = 0; i < alpha.length; i++) rgba[i * 4 + 3] = Math.min(rgba[i * 4 + 3], alpha[i]);
}

/** Output file name stem: `photo` → `photo-nobg` (or `photo-newbg`). */
export const outName = (stem: string, kind: "nobg" | "newbg") => `${stem}-${kind}`;
