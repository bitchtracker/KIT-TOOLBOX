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


// ---------- selection overlay geometry (text rotation; pure, image pixel coordinates) ----------
// A text annotation is drawn unrotated inside its box, then turned by `rot` degrees (clockwise on screen,
// 0 = unrotated) around the box's centre. Everything below works in image pixels; `u` is the number of image
// pixels per CSS pixel on screen, so handles keep the same on-screen size at any zoom or display scaling.
export type Pt = [number, number];
/**
 * One grabbable handle of the selection overlay: "rotate", or a resize handle named after its compass
 * direction in the text's own (unrotated) frame: "nw" "n" "ne" "e" "se" "s" "sw" "w".
 */
export interface Handle { id: string; x: number; y: number; r: number }
export interface SelectionOverlay {
  center: Pt;
  /** Outline corners in image pixels: top-left, top-right, bottom-right, bottom-left of the (padded) box, rotated. */
  corners: Pt[];
  /** Short line from the outline's edge to the rotation handle. */
  stem: [Pt, Pt];
  handles: Handle[];
}

/** Angle in degrees normalised to [0, 360). */
export function normDeg(a: number): number {
  const r = ((a % 360) + 360) % 360;
  return r >= 360 - 1e-9 || Math.abs(r) < 1e-9 ? 0 : r;
}
/** Display form of an angle: one decimal, trailing ".0" dropped, normalised to [0, 360). */
export function fmtDeg(a: number): string {
  const r = Math.round(normDeg(a) * 10) / 10;
  return String(r >= 360 ? 0 : r);
}
export const boxCenter = (b: Rect): Pt => [b.x + b.w / 2, b.y + b.h / 2];

/** Rotate point `p` by `deg` (clockwise on screen, y points down) around `c`. Local frame → image. */
export function toImage(p: Pt, c: Pt, deg: number): Pt {
  if (!deg) return [p[0], p[1]];
  const a = (deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const dx = p[0] - c[0], dy = p[1] - c[1];
  return [c[0] + dx * cos - dy * sin, c[1] + dx * sin + dy * cos];
}
/** Inverse of toImage: an image point in the text's unrotated (local) frame. */
export const toLocal = (p: Pt, c: Pt, deg: number): Pt => toImage(p, c, -deg);

/** Corners (TL, TR, BR, BL) of `box` rotated by `deg` around `c` (default: the box's centre). */
export function rotatedCorners(box: Rect, deg: number, c: Pt = boxCenter(box)): Pt[] {
  const { x, y, w, h } = box;
  return ([[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as Pt[]).map((p) => toImage(p, c, deg));
}

/** Is `p` inside `box` rotated by `deg` around its centre? `tol` grows the box on every side. */
export function hitRotatedBox(p: Pt, box: Rect, deg: number, tol = 0): boolean {
  const [lx, ly] = toLocal(p, boxCenter(box), deg);
  return lx >= box.x - tol && lx <= box.x + box.w + tol && ly >= box.y - tol && ly <= box.y + box.h + tol;
}

/** Distance of the rotation handle from the outline and its radius, in CSS px. */
export const ROT_GAP = 24, HANDLE_R = 8;

/**
 * Editor overlay for a selected (possibly rotated) text box: outline corners, rotation handle and its stem.
 * The handle sits above the box's top edge (in the text's own frame, so it turns with the text); if that spot
 * is outside the image (W×H, when given) it moves below the box so it can always be reached.
 */
export function selectionOverlay(box: Rect, deg: number, u: number, W?: number, H?: number): SelectionOverlay {
  const c = boxCenter(box);
  const pad = 2 * u;
  const b = { x: box.x - pad, y: box.y - pad, w: box.w + 2 * pad, h: box.h + 2 * pad };
  const inside = (p: Pt) => W == null || H == null || (p[0] >= 0 && p[1] >= 0 && p[0] <= W && p[1] <= H);
  let from = toImage([c[0], b.y], c, deg);
  let at = toImage([c[0], b.y - ROT_GAP * u], c, deg);
  if (!inside(at)) {
    const below = toImage([c[0], b.y + b.h + ROT_GAP * u], c, deg);
    if (inside(below)) { from = toImage([c[0], b.y + b.h], c, deg); at = below; }
  }
  const handles: Handle[] = [{ id: "rotate", x: at[0], y: at[1], r: HANDLE_R * u }];
  // resize handles on the outline: corners always, edge midpoints only when the side is long enough on screen
  // that they don't crowd the corners (a tiny text would otherwise be all handles and nothing to grab)
  const showNS = b.w / u >= EDGE_MIN, showEW = b.h / u >= EDGE_MIN;
  for (const id of RESIZE_IDS) {
    if (((id === "n" || id === "s") && !showNS) || ((id === "e" || id === "w") && !showEW)) continue;
    const [fx, fy] = HANDLE_POS[id];
    const p = toImage([b.x + fx * b.w, b.y + fy * b.h], c, deg);
    handles.push({ id, x: p[0], y: p[1], r: RESIZE_R * u });
  }
  return { center: c, corners: rotatedCorners(b, deg, c), stem: [from, at], handles };
}

// ---------- text resizing (pure, image pixel coordinates) ----------
/** Half-size of a (square) resize handle and the minimum outline side for edge handles, in CSS px. */
export const RESIZE_R = 5, EDGE_MIN = 36;
/** Font size limits for text annotations, in image px. */
export const FONT_MIN = 8, FONT_MAX = 1000;
export const RESIZE_IDS = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type ResizeId = (typeof RESIZE_IDS)[number];
/** Position of each resize handle on its box as fractions of width/height (local, unrotated frame). */
export const HANDLE_POS: Record<ResizeId, Pt> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };
export const isResizeId = (id: string | null): id is ResizeId => !!id && id in HANDLE_POS;
/** The fixed point while dragging a handle: the opposite corner / edge midpoint (fractions of the box). */
export const anchorOf = (id: ResizeId): Pt => [1 - HANDLE_POS[id][0], 1 - HANDLE_POS[id][1]];

/** Font size clamped to FONT_MIN..FONT_MAX and rounded to 0.1 px; NaN/∞ → null. */
export function clampFont(v: number): number | null {
  if (!Number.isFinite(v)) return null;
  return Math.round(Math.min(FONT_MAX, Math.max(FONT_MIN, v)) * 10) / 10;
}
/** Display form of a font size: one decimal, trailing ".0" dropped. */
export const fmtSize = (v: number) => String(Math.round(v * 10) / 10);

/**
 * New font size while dragging resize handle `id` of a text whose box (unrotated) is `box`, turned by `deg`
 * around its centre, with font size `startSize` at the grab. The pointer is mapped into the text's local frame;
 * the scale is how far it now is from the anchor (the opposite corner / edge) relative to where it was at the
 * grab, so grabbing never jumps. Corners scale along the diagonal, edge handles along their axis; text is
 * always scaled proportionally (a font can't be stretched). Crossing over the anchor stops at FONT_MIN.
 */
export function resizeFromDrag(box: Rect, deg: number, id: ResizeId, startSize: number, start: Pt, now: Pt): number {
  const c = boxCenter(box);
  const [ax, ay] = anchorOf(id), [hx, hy] = HANDLE_POS[id];
  const A: Pt = [box.x + ax * box.w, box.y + ay * box.h];
  // direction from the anchor to the handle; edge handles only measure along their own axis
  const D: Pt = [(hx - ax) * box.w, (hy - ay) * box.h];
  const p0 = toLocal(start, c, deg), p1 = toLocal(now, c, deg);
  const proj = (p: Pt) => (p[0] - A[0]) * D[0] + (p[1] - A[1]) * D[1];
  const dd = D[0] * D[0] + D[1] * D[1];
  let ref = proj(p0);
  if (!(ref > dd * 0.05)) ref = dd; // grabbed (almost) at the anchor: measure against the handle instead
  return clampFont((startSize * proj(p1)) / ref) ?? startSize;
}

/**
 * Shift for a text's anchor (x1/y1) after its box changed from `oldBox` to `newBox` (both computed at the same
 * x1/y1, e.g. after a font-size change) so the point at fractions (fx, fy) of the box stays at the same place on
 * the image, measured in the rotated frame: (0,0) = top-left, (0.5,0.5) = centre, (1,1) = bottom-right.
 */
export function anchorShift(oldBox: Rect, newBox: Rect, deg: number, fx: number, fy: number): Pt {
  const o = toImage([oldBox.x + fx * oldBox.w, oldBox.y + fy * oldBox.h], boxCenter(oldBox), deg);
  const n = toImage([newBox.x + fx * newBox.w, newBox.y + fy * newBox.h], boxCenter(newBox), deg);
  return [o[0] - n[0], o[1] - n[1]];
}

const RESIZE_CURSORS = ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"];
const HANDLE_DIR: Record<ResizeId, number> = { e: 0, se: 45, s: 90, sw: 135, w: 180, nw: 225, n: 270, ne: 315 };
/**
 * CSS resize cursor for handle `id` of a text turned by `deg`: the handle's compass direction plus the
 * rotation, snapped to the closest of the four double arrows (corners show diagonals whatever the box's shape).
 */
export function resizeCursor(id: ResizeId, deg: number): string {
  const a = (((HANDLE_DIR[id] + deg) % 180) + 180) % 180; // a double arrow is the same both ways
  return RESIZE_CURSORS[Math.round(a / 45) % 4];
}

/** Id of the overlay handle under `p` (with a few CSS px of slack for easy grabbing), or null. */
export function handleAt(o: SelectionOverlay, p: Pt, u: number): string | null {
  for (const h of o.handles) if (Math.hypot(p[0] - h.x, p[1] - h.y) <= h.r + 4 * u) return h.id;
  return null;
}

/** Direction from `c` to `p` in degrees (0 = right, clockwise on screen). */
export const pointerAngle = (c: Pt, p: Pt) => (Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI;

/** The question to ask before replacing the image (which discards all annotations and the undo history), or null when nothing would be lost. */
export function replaceQuestion(shapeCount: number): string | null {
  if (shapeCount <= 0) return null;
  return `Replace the image? Your ${shapeCount} annotation${shapeCount === 1 ? "" : "s"} will be discarded and cannot be undone.`;
}

/** A user-facing failure line: "Could not save: <reason>". */
export function failMessage(action: string, e: unknown): string {
  const why = e instanceof Error ? e.message : String(e);
  return why ? `Could not ${action}: ${why}` : `Could not ${action}.`;
}

/**
 * Rotation while dragging the handle: the start angle plus how far the pointer has turned around the centre
 * since the grab. Relative, so grabbing never makes the text jump; continuous over the full 360°, no snapping.
 */
export function rotateFromDrag(startRot: number, c: Pt, start: Pt, now: Pt): number {
  return normDeg(startRot + pointerAngle(c, now) - pointerAngle(c, start));
}

/**
 * How far to move a text's anchor when its unrotated box changes from `oldBox` to `newBox` (e.g. after editing
 * the text) so the rotated top-left corner stays in place on the image instead of the text pivoting around
 * the new centre. Returns 0/0 for unrotated text whose top-left didn't change.
 */
export function pinnedShift(oldBox: Rect, newBox: Rect, deg: number): Pt {
  const tl = toImage([oldBox.x, oldBox.y], boxCenter(oldBox), deg);
  const nc = boxCenter(newBox);
  const ntl = toImage([newBox.x, newBox.y], nc, deg);
  return [tl[0] - ntl[0], tl[1] - ntl[1]];
}
