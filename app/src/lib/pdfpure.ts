// Pure helpers of the PDF tools (no Tauri/pdf.js imports so unit tests can run them under plain node).
import { degrees, type PDFDocument, type PDFPage } from "pdf-lib";

// ---------- Text encoding ----------
// The standard Helvetica font only encodes Windows-1252. Characters outside it (Cyrillic, Greek, CJK,
// emoji…) can't be drawn, so tools check up front and say what's wrong instead of printing "?".
const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
export function winAnsiSafe(s: string): boolean {
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || c === 0x09 || c === 0x0a || c === 0x0d) continue;
    if (WIN_ANSI_EXTRA.has(ch)) continue;
    return false;
  }
  return true;
}

// ---------- Page geometry (rotation + CropBox) ----------
export interface DisplayFrame {
  /** size of the page as a viewer shows it (CropBox, after /Rotate) */
  width: number;
  height: number;
  /** display point (x right, y up from the displayed bottom-left) + text angle (deg, counter-clockwise on screen) → PDF user space */
  toUser(x: number, y: number, angle?: number): { x: number; y: number; angle: number };
}

/** Frame for drawing on the visible part of a page: `box` = CropBox (or MediaBox), `rotation` = /Rotate. */
export function displayFrame(box: { x: number; y: number; width: number; height: number }, rotation: number): DisplayFrame {
  const rot = (((Math.round(rotation / 90) * 90) % 360) + 360) % 360;
  const { x: ox, y: oy, width: W, height: H } = box;
  const swap = rot === 90 || rot === 270;
  return {
    width: swap ? H : W,
    height: swap ? W : H,
    toUser(x, y, angle = 0) {
      const a = angle + rot;
      if (rot === 90) return { x: ox + W - y, y: oy + x, angle: a };
      if (rot === 180) return { x: ox + W - x, y: oy + H - y, angle: a };
      if (rot === 270) return { x: ox + y, y: oy + H - x, angle: a };
      return { x: ox + x, y: oy + y, angle: a };
    },
  };
}

export const pageFrame = (page: PDFPage) => displayFrame(page.getCropBox(), page.getRotation().angle);

// ---------- Copying pages ----------
export interface PageRef { src: number; index: number; rotate: number } // index 0-based, rotate = extra degrees (multiple of 90)

/**
 * Copy `pages` (in order) from `docs` into `out`. Each source document is copied with ONE copyPages call, so
 * fonts/images shared by many pages are copied once instead of once per page.
 */
export async function copyPagesInto(out: PDFDocument, docs: PDFDocument[], pages: PageRef[]) {
  const bySrc = new Map<number, number[]>(); // src → positions in `pages`
  pages.forEach((p, i) => bySrc.set(p.src, [...(bySrc.get(p.src) ?? []), i]));
  const copied: PDFPage[] = new Array(pages.length);
  for (const [src, positions] of bySrc) {
    const got = await out.copyPages(docs[src], positions.map((i) => pages[i].index));
    positions.forEach((pos, k) => (copied[pos] = got[k]));
  }
  pages.forEach((p, i) => {
    copied[i].setRotation(degrees((((copied[i].getRotation().angle + p.rotate) % 360) + 360) % 360));
    out.addPage(copied[i]);
  });
}

// ---------- Text search boxes (Redact) ----------
/** The parts of a pdf.js text item that the matcher needs. */
export interface TextItem { str: string; transform: number[]; width: number; hasEOL?: boolean; fontName?: string }
export interface MatchBox { x: number; y: number; w: number; h: number; text: string } // normalized 0..1, y down

/** pdf.js `Util.transform`: m1 × m2 for 2D affine matrices. */
export function multiply(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/**
 * Find regex matches across the whole page text and return one box per matched line. Items are joined in
 * content order, so a number split over several runs is still found; a box edge inside an item comes from
 * `measure(item, text)` (the width of `text` in the item's font), so proportional fonts are handled.
 * Rotated text gets the axis-aligned box around its rotated rectangle.
 */
export function findMatchBoxes(
  items: TextItem[],
  re: RegExp,
  viewport: { transform: number[]; width: number; height: number },
  measure: (item: TextItem, text: string) => number,
): MatchBox[] {
  type Seg = { item: TextItem; tx: number[]; fh: number; start: number };
  const segs: Seg[] = [];
  let text = "";
  let prev: { item: TextItem; tx: number[]; fh: number } | null = null;
  for (const item of items) {
    if (!item.str) continue;
    const tx = multiply(viewport.transform, item.transform);
    const fh = Math.hypot(tx[2], tx[3]) || 1;
    if (prev) {
      // Separate lines with \0 (never matched by \s or \w); a visible gap on the same line counts as a space.
      const ux = prev.tx[0] / (Math.hypot(prev.tx[0], prev.tx[1]) || 1), uy = prev.tx[1] / (Math.hypot(prev.tx[0], prev.tx[1]) || 1);
      const endX = prev.tx[4] + ux * prev.item.width, endY = prev.tx[5] + uy * prev.item.width;
      const dx = tx[4] - endX, dy = tx[5] - endY;
      const along = dx * ux + dy * uy, across = -dx * uy + dy * ux;
      if (prev.item.hasEOL || Math.abs(across) > 0.5 * prev.fh) text += "\0";
      else if (along > 0.15 * prev.fh && !/\s$/.test(text) && !/^\s/.test(item.str)) text += " ";
    }
    segs.push({ item, tx, fh, start: text.length });
    text += item.str;
    prev = { item, tx, fh };
  }
  const out: MatchBox[] = [];
  const rx = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text))) {
    if (!m[0]) { rx.lastIndex++; continue; }
    const end = m.index + m[0].length;
    const pieces: { minx: number; miny: number; maxx: number; maxy: number; fh: number }[] = [];
    for (const s of segs) {
      const a = Math.max(m.index, s.start) - s.start, b = Math.min(end, s.start + s.item.str.length) - s.start;
      if (b <= a) continue;
      const full = measure(s.item, s.item.str);
      const f0 = full > 0 ? measure(s.item, s.item.str.slice(0, a)) / full : a / s.item.str.length;
      const f1 = full > 0 ? measure(s.item, s.item.str.slice(0, b)) / full : b / s.item.str.length;
      const len = Math.hypot(s.tx[0], s.tx[1]) || 1;
      const ux = s.tx[0] / len, uy = s.tx[1] / len;
      const pad = s.fh * 0.2;
      const s0 = f0 * s.item.width - pad, s1 = f1 * s.item.width + pad;
      // rectangle from -descent to +ascent around the baseline; (tx[2], tx[3]) points "up" and has length fh
      const lo = -0.35, hi = 1.15;
      const xs: number[] = [], ys: number[] = [];
      for (const along of [s0, s1]) for (const up of [lo, hi]) {
        xs.push(s.tx[4] + ux * along + s.tx[2] * up);
        ys.push(s.tx[5] + uy * along + s.tx[3] * up);
      }
      pieces.push({ minx: Math.min(...xs), miny: Math.min(...ys), maxx: Math.max(...xs), maxy: Math.max(...ys), fh: s.fh });
    }
    // merge pieces that sit on the same line into one box
    const merged: typeof pieces = [];
    for (const p of pieces) {
      const q = merged[merged.length - 1];
      const overlapY = q ? Math.min(q.maxy, p.maxy) - Math.max(q.miny, p.miny) : 0;
      if (q && overlapY > 0.5 * Math.min(q.maxy - q.miny, p.maxy - p.miny) && p.minx - q.maxx < p.fh && q.minx - p.maxx < p.fh) {
        q.minx = Math.min(q.minx, p.minx); q.miny = Math.min(q.miny, p.miny);
        q.maxx = Math.max(q.maxx, p.maxx); q.maxy = Math.max(q.maxy, p.maxy);
      } else merged.push({ ...p });
    }
    for (const q of merged) {
      out.push({ x: q.minx / viewport.width, y: q.miny / viewport.height, w: (q.maxx - q.minx) / viewport.width, h: (q.maxy - q.miny) / viewport.height, text: m[0] });
    }
  }
  return out;
}
