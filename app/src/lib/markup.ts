// Pixel helpers for Annotate Screenshot / Redact Image. Plain TypeScript on RGBA byte arrays (no DOM), so the
// logic runs unchanged in Node unit tests (node scripts/unit/markup.test.ts).

export interface Rect { x: number; y: number; w: number; h: number }
export type RGB = [number, number, number];

/** Integer rect clipped to the image; null if nothing is left. */
export function clipRect(r: Rect, W: number, H: number): Rect | null {
  const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(W, Math.ceil(r.x + r.w)), y1 = Math.min(H, Math.ceil(r.y + r.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/**
 * Blur strength (Gaussian sigma, px) for a w×h area on a W×H image: strong enough that text becomes unreadable
 * and word shapes don't give it away. Grows with the image and with the area (a bigger area usually holds
 * bigger text), clamped to 12..60.
 */
export const blurSigma = (W: number, H: number, w = 0, h = 0) =>
  Math.round(Math.min(60, Math.max(12, Math.min(W, H) / 50, Math.min(w, h) / 6)));

/** Box sizes whose three successive box blurs approximate a Gaussian of `sigma` (Kovesi). */
function boxesForGauss(sigma: number, n = 3): number[] {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}

/** One horizontal + vertical box-blur pass of radius r over a w×h single-channel float buffer (edges clamped). */
function boxBlur(src: Float32Array, tmp: Float32Array, w: number, h: number, r: number) {
  const iarr = 1 / (r + r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const first = src[row];
    let acc = (r + 1) * first;
    for (let j = 0; j < r; j++) acc += src[row + Math.min(j, w - 1)];
    for (let x = 0; x < w; x++) {
      acc += src[row + Math.min(x + r, w - 1)] - (x - r - 1 >= 0 ? src[row + x - r - 1] : first);
      tmp[row + x] = acc * iarr;
    }
  }
  for (let x = 0; x < w; x++) {
    const first = tmp[x];
    let acc = (r + 1) * first;
    for (let j = 0; j < r; j++) acc += tmp[Math.min(j, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      acc += tmp[Math.min(y + r, h - 1) * w + x] - (y - r - 1 >= 0 ? tmp[(y - r - 1) * w + x] : first);
      src[y * w + x] = acc * iarr;
    }
  }
}

/**
 * Real Gaussian blur (3 box passes) of the pixels inside `rect`, written back into `data` (RGBA, W×H).
 * Neighbouring pixels up to 3σ outside the rect are used as input so the edges blend naturally, but only
 * pixels inside the rect are changed. Colour is blurred premultiplied by alpha so transparent pixels don't
 * darken the result; opaque images stay fully opaque.
 */
export function gaussianBlurRect(data: Uint8ClampedArray, W: number, H: number, rect: Rect, sigma: number) {
  const r = clipRect(rect, W, H);
  if (!r || sigma <= 0) return;
  const pad = Math.ceil(sigma * 3);
  const src = clipRect({ x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad }, W, H)!;
  const n = src.w * src.h;
  const ch = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const i = ((src.y + y) * W + src.x + x) * 4, k = y * src.w + x;
      const a = data[i + 3] / 255;
      ch[0][k] = data[i] * a;
      ch[1][k] = data[i + 1] * a;
      ch[2][k] = data[i + 2] * a;
      ch[3][k] = data[i + 3];
    }
  }
  const tmp = new Float32Array(n);
  for (const b of boxesForGauss(sigma)) {
    const br = (b - 1) / 2;
    for (const c of ch) boxBlur(c, tmp, src.w, src.h, br);
  }
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) {
      const i = (y * W + x) * 4, k = (y - src.y) * src.w + (x - src.x);
      const a = ch[3][k];
      const m = a > 0 ? 255 / a : 0;
      data[i] = ch[0][k] * m;
      data[i + 1] = ch[1][k] * m;
      data[i + 2] = ch[2][k] * m;
      data[i + 3] = a;
    }
  }
}

/**
 * Dominant background colour around a selection: samples a thin ring of pixels just OUTSIDE the rect (where
 * the text being hidden usually isn't), buckets them by colour and averages the most common bucket, so a few
 * stray foreground pixels (text crossing the edge, anti-aliasing) don't skew the result. If the ring is
 * empty (the selection covers the whole image) the rect's own border is used instead.
 */
export function detectBackground(data: Uint8ClampedArray, W: number, H: number, rect: Rect): RGB {
  const r = clipRect(rect, W, H) ?? { x: 0, y: 0, w: W, h: H };
  const t = Math.max(2, Math.min(6, Math.round(Math.min(r.w, r.h) * 0.15)));
  const gap = 1; // skip the pixel right at the edge: it is often anti-aliased against the content
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  let count = 0;
  const add = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    if (data[i + 3] < 128) return; // ignore transparent pixels
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += data[i]; e.g += data[i + 1]; e.b += data[i + 2];
    buckets.set(key, e);
    count++;
  };
  const ring = (x0: number, y0: number, x1: number, y1: number, inside: boolean) => {
    // band of thickness t around [x0,x1)×[y0,y1), outside (or inside) the rect
    for (let d = 0; d < t; d++) {
      const o = inside ? -d : d + gap; // distance from the edge
      const top = inside ? y0 + d : y0 - 1 - o, bottom = inside ? y1 - 1 - d : y1 + o;
      const left = inside ? x0 + d : x0 - 1 - o, right = inside ? x1 - 1 - d : x1 + o;
      for (let x = left; x <= right; x++) { add(x, top); add(x, bottom); }
      for (let y = top + 1; y < bottom; y++) { add(left, y); add(right, y); }
    }
  };
  ring(r.x, r.y, r.x + r.w, r.y + r.h, false);
  if (count < 8) ring(r.x, r.y, r.x + r.w, r.y + r.h, true);
  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (const e of buckets.values()) if (!best || e.n > best.n) best = e;
  if (!best) return [255, 255, 255];
  return [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)];
}

export const toHex = ([r, g, b]: RGB) => "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");

/** Sharp arrow geometry: shaft end point and the head triangle, scaled to the line width. */
export function arrowGeometry(x1: number, y1: number, x2: number, y2: number, width: number) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const ux = len ? (x2 - x1) / len : 1, uy = len ? (y2 - y1) / len : 0;
  let L = Math.max(12, width * 4.8); // head length
  let hw = Math.max(6, width * 2.4); // half of the head's base width (always wider than the shaft)
  if (L > len * 0.6 && len > 0) {
    const k = (len * 0.6) / L;
    L *= k;
    hw = Math.max(width * 0.75, hw * k);
  }
  const bx = x2 - ux * L, by = y2 - uy * L; // centre of the head's base
  // the (butt-capped) shaft stops inside the head, where the head is wider than the shaft, so no seam shows
  const inset = Math.min(L, L * 0.5 + 1);
  return {
    shaftEnd: [x2 - ux * inset, y2 - uy * inset] as [number, number],
    head: [[x2, y2], [bx - uy * hw, by + ux * hw], [bx + uy * hw, by - ux * hw]] as [number, number][],
  };
}
