// Core of "Make PDF Searchable": geometry, deskew estimation, orientation choice, and the invisible text layer.
// Pure TypeScript (no Tauri, no DOM) so the unit tests can drive it in Node.
//
// Coordinate chain for one page:
//   Q pixels (the image that was OCR'd: page render, turned by q quarter turns, deskewed by `delta` degrees)
//   → P pixels (turned page, not deskewed) → O pixels (the plain render of the page as displayed)
//   → display points (O / scale, y down) → PDF user space (page box + /Rotate).
import { PDFDocument, PDFName, PDFRef, PDFString, type PDFPage } from "pdf-lib";

export interface OcrWord { text: string; x: number; y: number; w: number; h: number }
export interface OcrLine { words: OcrWord[] }
export interface OcrResultWords { language: string; lines: OcrLine[] }

/** [a b c d e f]: x' = a·x + c·y + e, y' = b·x + d·y + f (same convention as PDF and canvas). */
export type Affine = [number, number, number, number, number, number];
export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** `m1` applied after `m2`. */
export function mul(m1: Affine, m2: Affine): Affine {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}
export const apply = (m: Affine, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** linear part only (directions) */
export const applyDir = (m: Affine, x: number, y: number): [number, number] => [m[0] * x + m[2] * y, m[1] * x + m[3] * y];

/** Rotate by `deg` clockwise on screen (y down) around (cx, cy). */
export function rotateAbout(deg: number, cx: number, cy: number): Affine {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy];
}

/** Size of the render after `q` clockwise quarter turns of a W×H image. */
export const turnedSize = (q: number, W: number, H: number): [number, number] => (((q % 4) + 4) % 4) % 2 ? [H, W] : [W, H];

/** O pixels → P pixels for `q` clockwise quarter turns. */
export function quarterMatrix(q: number, W: number, H: number): Affine {
  switch (((q % 4) + 4) % 4) {
    case 1: return [0, 1, -1, 0, H, 0];
    case 2: return [-1, 0, 0, -1, W, H];
    case 3: return [0, -1, 1, 0, 0, W];
    default: return IDENTITY;
  }
}

export function invert(m: Affine): Affine {
  const det = m[0] * m[3] - m[1] * m[2];
  const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export interface PageGeometry {
  /** page box in user space [x0, y0, x1, y1] (pdf.js `page.view`) */
  box: [number, number, number, number];
  /** page /Rotate: 0, 90, 180, 270 */
  rotation: number;
}

export const normRotation = (r: number) => ((Math.round(r / 90) * 90) % 360 + 360) % 360;

/** Displayed page size in points (after /Rotate). */
export function displaySize(g: PageGeometry): [number, number] {
  const w = g.box[2] - g.box[0], h = g.box[3] - g.box[1];
  return normRotation(g.rotation) % 180 ? [h, w] : [w, h];
}

/** Display points (u right, v down, as a viewer shows the page) → PDF user space. */
export function displayToUser(g: PageGeometry): Affine {
  const [x0, y0, x1, y1] = g.box;
  switch (normRotation(g.rotation)) {
    case 90: return [0, 1, 1, 0, x0, y0];
    case 180: return [-1, 0, 0, 1, x1, y0];
    case 270: return [0, -1, -1, 0, x1, y1];
    default: return [1, 0, 0, -1, x0, y1];
  }
}

export interface OcrFrame {
  /** O: size in pixels of the plain render, and pixels per point */
  W: number;
  H: number;
  scale: number;
  /** quarter turns applied before OCR (clockwise) */
  q: number;
  /** deskew rotation applied before OCR, degrees clockwise (0 = none) */
  delta: number;
}

/** OCR image pixels → PDF user space. */
export function ocrToUser(f: OcrFrame, g: PageGeometry): Affine {
  const [pw, ph] = turnedSize(f.q, f.W, f.H);
  const qToP = rotateAbout(-f.delta, pw / 2, ph / 2);
  const pToO = invert(quarterMatrix(f.q, f.W, f.H));
  return mul(displayToUser(g), mul([1 / f.scale, 0, 0, 1 / f.scale, 0, 0], mul(pToO, qToP)));
}

// ---------------------------------------------------------------------------------------------------- word → text runs

export interface TextRun {
  text: string;
  /** text matrix in user space; the font is drawn at `size` with one em per character */
  tm: Affine;
  size: number;
  /** number of visible characters (spaces don't count) */
  chars: number;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

const isCjk = (ch: string) => /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/u.test(ch);

/** Does a word break need a space after `prev` before `next`? (No for East Asian text, which isn't written with spaces.) */
export const needsSpace = (prev: string, next: string) => !(isCjk([...prev].at(-1) ?? "") && isCjk([...next][0] ?? ""));

/**
 * One OCR line → one invisible text run per word, with the word's rectangle mapped into user space.
 * Font size and baseline are estimated per line (median over its words) so the runs of a line sit on one baseline.
 * A word is followed by a space character (zero width) unless it ends the line or East Asian text follows.
 */
export function lineRuns(line: OcrLine, toUser: Affine): TextRun[] {
  const words = line.words.filter((w) => w.text.trim() && w.w > 0 && w.h > 0);
  if (!words.length) return [];
  const size = Math.max(1, median(words.map((w) => w.h)) / 0.75);
  const baseline = median(words.map((w) => w.y + w.h)) - 0.1 * size;
  const runs: TextRun[] = [];
  words.forEach((w, i) => {
    const text = w.text.trim();
    const chars = [...text.replace(/\s/g, "")].length;
    if (!chars) return;
    const sx = w.w / (chars * size);
    const [ux, uy] = applyDir(toUser, sx, 0);
    const [vx, vy] = applyDir(toUser, 0, -1);
    const [ox, oy] = apply(toUser, w.x, baseline);
    const spaced = i < words.length - 1 && needsSpace(text, words[i + 1].text);
    runs.push({ text: text + (spaced ? " " : ""), tm: [ux, uy, vx, vy, ox, oy], size, chars });
  });
  return runs;
}

export function pageRuns(lines: OcrLine[], toUser: Affine): TextRun[] {
  return lines.flatMap((l) => lineRuns(l, toUser));
}

export const countWords = (lines: OcrLine[]) => lines.reduce((n, l) => n + l.words.filter((w) => w.text.trim()).length, 0);

// ---------------------------------------------------------------------------------------------------- orientation / skip

const LETTERS = /^\p{L}+(?:['’-]\p{L}+)*$/u;
const NUMBER = /^\p{N}[\p{N}.,:/-]*$/u;
/** A word that reads like a real one: letters only (outer punctuation allowed), no capital inside a lowercase run; or a number. */
export function cleanWord(raw: string): boolean {
  const t = raw.trim().replace(/^[("'“‘[]+/u, "").replace(/[.,;:!?)"'”’\]]+$/u, "");
  if ([...t].length < 2) return false;
  if (NUMBER.test(t)) return true;
  return LETTERS.test(t) && !/\p{Ll}\p{Lu}/u.test(t);
}

export interface TextQuality {
  /** weighted count of clean words */
  score: number;
  /** clean words / all words */
  ratio: number;
}

/**
 * How text-like a recognition result is. Upside-down or sideways text still yields many "words" (mirrored letters,
 * bullets, digits in the middle of words), so the share of clean words matters as much as the count.
 */
export function textQuality(lines: OcrLine[]): TextQuality {
  let score = 0, clean = 0, all = 0;
  for (const l of lines) {
    for (const w of l.words) {
      if (!w.text.trim()) continue;
      all++;
      if (cleanWord(w.text)) (clean++, (score += Math.min([...w.text.trim()].length, 6)));
    }
  }
  return { score, ratio: all ? clean / all : 0 };
}

/** Orientations are tried in this order; the plain one is accepted early when its score reaches GOOD_ENOUGH with a clean ratio of at least GOOD_RATIO. */
export const ORIENTATION_ORDER = [0, 2, 1, 3] as const;
export const GOOD_ENOUGH = 120;
export const GOOD_RATIO = 0.8;

/** Pick the quarter turn with the best score; another orientation must beat the plain one clearly to win. */
export function chooseOrientation(scores: Partial<Record<number, number>>): number {
  const base = scores[0] ?? 0;
  let best = 0, bestScore = base;
  for (const q of ORIENTATION_ORDER) {
    const s = scores[q];
    if (q !== 0 && s !== undefined && s > bestScore && s >= base * 1.3 + 6) (best = q), (bestScore = s);
  }
  return best;
}

/** Visible characters on a page, from pdf.js text items. */
export function textChars(items: readonly { str?: unknown }[]): number {
  let n = 0;
  for (const it of items) if (typeof it.str === "string") n += it.str.replace(/\s/g, "").length;
  return n;
}

/** A page "already has text" when it carries a handful of real characters (a stray page-number stamp doesn't count). */
export const PAGE_HAS_TEXT_MIN = 20;
export const pageHasText = (chars: number) => chars >= PAGE_HAS_TEXT_MIN;

/** Pages to OCR (1-based), given the visible text length of each page. */
export function pagesToOcr(charsPerPage: number[], skipTextPages: boolean): number[] {
  const out: number[] = [];
  charsPerPage.forEach((c, i) => {
    if (!(skipTextPages && pageHasText(c))) out.push(i + 1);
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------- deskew

/** Otsu threshold of an 8-bit gray image. */
function otsu(gray: ArrayLike<number>): number {
  const hist = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let wB = 0, sumB = 0, best = 0, thr = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) (best = between), (thr = t);
  }
  return thr;
}

export interface Skew {
  /** degrees to rotate the page clockwise to make its text lines horizontal */
  angle: number;
  /** projection-profile sharpness at `angle` relative to 0° (1 = no better than upright) */
  gain: number;
}

/**
 * Estimate the skew of a page of text with the projection-profile method: the page is rotated virtually and the angle at
 * which the horizontal ink histogram is sharpest (text lines line up in rows) wins. Searches ±`max` degrees, coarse to fine.
 */
export function estimateSkew(gray: ArrayLike<number>, w: number, h: number, max = 10): Skew {
  const f = Math.max(1, Math.floor(w / 1000));
  const bw = Math.floor(w / f), bh = Math.floor(h / f);
  if (bw < 20 || bh < 20) return { angle: 0, gain: 1 };
  const thr = Math.min(otsu(gray), 200);
  const xs: number[] = [], ys: number[] = [];
  const dark = (x: number, y: number) => gray[y * w + x] <= thr;
  // darkest-pixel pooling keeps thin strokes alive when the image is reduced
  const blocks: boolean[] = new Array(bw * bh);
  let ink = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let d = false;
      for (let y = by * f; y < by * f + f && !d; y++) for (let x = bx * f; x < bx * f + f; x++) if (dark(x, y)) { d = true; break; }
      blocks[by * bw + bx] = d;
      if (d) ink++;
    }
  }
  const invert = ink > bw * bh * 0.5; // light text on a dark page
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) if (blocks[by * bw + bx] !== invert) (xs.push(bx - bw / 2), ys.push(by - bh / 2));
  if (xs.length < 50) return { angle: 0, gain: 1 };
  const span = Math.ceil(Math.hypot(bw, bh)) + 4;
  const hist = new Float64Array(span);
  const score = (deg: number) => {
    const r = (deg * Math.PI) / 180, s = Math.sin(r), c = Math.cos(r);
    hist.fill(0);
    for (let i = 0; i < xs.length; i++) hist[Math.round(xs[i] * s + ys[i] * c + span / 2)]++;
    let sc = 0;
    for (let i = 0; i < span; i++) sc += hist[i] * hist[i];
    return sc;
  };
  let best = 0, bestScore = score(0);
  const base = bestScore;
  const scan = (from: number, to: number, step: number) => {
    for (let a = from; a <= to + 1e-9; a += step) {
      const sc = score(a);
      if (sc > bestScore) (bestScore = sc), (best = a);
    }
  };
  scan(-max, max, 0.5);
  const c1 = best;
  scan(c1 - 0.5, c1 + 0.5, 0.1);
  const c2 = best;
  scan(c2 - 0.1, c2 + 0.1, 0.02);
  return { angle: Math.round(best * 100) / 100, gain: bestScore / base };
}

export const DESKEW_MIN_ANGLE = 0.25;
export const DESKEW_MIN_GAIN = 1.03;
/** The rotation worth applying (0 when the page is straight enough or the estimate isn't convincing). */
export const deskewAngle = (s: Skew) => (Math.abs(s.angle) >= DESKEW_MIN_ANGLE && s.gain >= DESKEW_MIN_GAIN ? s.angle : 0);

// ---------------------------------------------------------------------------------------------------- invisible font + layer

const be16 = (n: number) => [(n >> 8) & 255, n & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function checksum(b: number[]): number {
  let s = 0;
  for (let i = 0; i < b.length; i += 4) s = (s + (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0))) >>> 0;
  return s;
}

/** A valid TrueType file with a single empty glyph: nothing to draw, so the text layer adds no visible mark and no font weight. */
export function glyphlessTtf(): Uint8Array {
  const head = [...be32(0x00010000), ...be32(0x00010000), ...be32(0), ...be32(0x5f0f3cf5), ...be16(3), ...be16(1000), ...new Array(16).fill(0),
    ...be16(0), ...be16(0), ...be16(0), ...be16(0), ...be16(0), ...be16(8), ...be16(2), ...be16(0), ...be16(0)];
  const hhea = [...be32(0x00010000), ...be16(800), ...be16(0xff38), ...be16(0), ...be16(1000), ...be16(0), ...be16(0), ...be16(0), ...be16(1), ...be16(0), ...be16(0),
    ...new Array(8).fill(0), ...be16(0), ...be16(1)];
  const maxp = [...be32(0x00010000), ...be16(1), ...be16(0), ...be16(0), ...be16(0), ...be16(0), ...be16(1), ...be16(0), ...be16(0), ...be16(0), ...be16(0), ...be16(0), ...be16(0), ...be16(0), ...be16(0)];
  const hmtx = [...be16(1000), ...be16(0)];
  const loca = [...be16(0), ...be16(0)];
  const glyf = [0, 0, 0, 0];
  const cmap = [...be16(0), ...be16(1), ...be16(3), ...be16(1), ...be32(12),
    ...be16(4), ...be16(24), ...be16(0), ...be16(2), ...be16(2), ...be16(0), ...be16(0), ...be16(0xffff), ...be16(0), ...be16(0xffff), ...be16(1), ...be16(0)];
  const post = [...be32(0x00030000), ...new Array(28).fill(0)];
  const tables: [string, number[]][] = [["cmap", cmap], ["glyf", glyf], ["head", head], ["hhea", hhea], ["hmtx", hmtx], ["loca", loca], ["maxp", maxp], ["post", post]];
  const n = tables.length;
  let offset = 12 + 16 * n;
  const dir: number[] = [...be32(0x00010000), ...be16(n), ...be16(128), ...be16(3), ...be16(n * 16 - 128)];
  const body: number[] = [];
  let headOffset = 0;
  for (const [tag, data] of tables) {
    const padded = [...data, ...new Array((4 - (data.length % 4)) % 4).fill(0)];
    if (tag === "head") headOffset = offset;
    dir.push(...[...tag].map((c) => c.charCodeAt(0)), ...be32(checksum(padded)), ...be32(offset), ...be32(data.length));
    body.push(...padded);
    offset += padded.length;
  }
  const out = [...dir, ...body];
  const adj = (0xb1b0afba - checksum(out)) >>> 0;
  out.splice(headOffset + 8, 4, ...be32(adj));
  return Uint8Array.from(out);
}

const hex4 = (n: number) => n.toString(16).padStart(4, "0");
const utf16hex = (cp: number) => (cp > 0xffff ? hex4(0xd800 + ((cp - 0x10000) >> 10)) + hex4(0xdc00 + ((cp - 0x10000) & 0x3ff)) : hex4(cp));

/** Assigns a character id to every distinct character of the text layer (space = 1, zero width) and builds the PDF font. */
export class InvisibleFont {
  private cids = new Map<number, number>([[0x20, 1]]);
  private next = 2;

  /** Hex string for a Tj operator. */
  encode(text: string): string {
    let s = "";
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (cp < 0x20 && cp !== 0x20) continue;
      let cid = this.cids.get(cp);
      if (cid === undefined) {
        if (this.next > 0xffff) cid = this.cids.get(0xfffd) ?? this.assign(0xfffd);
        else cid = this.assign(cp);
      }
      s += hex4(cid);
    }
    return s;
  }
  private assign(cp: number) {
    const cid = this.next++;
    this.cids.set(cp, cid);
    return cid;
  }

  toUnicode(): string {
    const entries = [...this.cids].map(([cp, cid]) => `<${hex4(cid)}> <${utf16hex(cp)}>`);
    const blocks: string[] = [];
    for (let i = 0; i < entries.length; i += 100) {
      const part = entries.slice(i, i + 100);
      blocks.push(`${part.length} beginbfchar\n${part.join("\n")}\nendbfchar`);
    }
    return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${blocks.join("\n")}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
  }

  /** Write the font objects (call after every page was encoded). */
  embed(doc: PDFDocument): PDFRef {
    const ctx = doc.context;
    const ttf = glyphlessTtf();
    const file = ctx.register(ctx.flateStream(ttf, { Length1: ttf.length }));
    const desc = ctx.register(ctx.obj({
      Type: "FontDescriptor", FontName: "KitInvisible", Flags: 4, FontBBox: [0, -200, 1000, 800], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, FontFile2: file,
    }));
    const toGid = ctx.register(ctx.flateStream(new Uint8Array(2 * this.next)));
    const cidFont = ctx.register(ctx.obj({
      Type: "Font", Subtype: "CIDFontType2", BaseFont: "KitInvisible",
      CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 },
      FontDescriptor: desc, DW: 1000, W: [1, [0]], CIDToGIDMap: toGid,
    }));
    const uni = ctx.register(ctx.flateStream(new TextEncoder().encode(this.toUnicode())));
    return ctx.register(ctx.obj({ Type: "Font", Subtype: "Type0", BaseFont: "KitInvisible", Encoding: "Identity-H", DescendantFonts: [cidFont], ToUnicode: uni }));
  }
}

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(4).replace(/0+$/, "").replace(/\.$/, ""));

/** Content stream operators for the runs: render mode 3 (invisible), one text-matrix placement per word. */
export function textOperators(runs: TextRun[], font: InvisibleFont, tag: string): string {
  const lines: string[] = ["q", "BT", "3 Tr"];
  let size = NaN;
  for (const r of runs) {
    if (r.size !== size) (lines.push(`/${tag} ${num(r.size)} Tf`), (size = r.size));
    lines.push(`${r.tm.map(num).join(" ")} Tm <${font.encode(r.text)}> Tj`);
  }
  lines.push("ET", "Q");
  return lines.join("\n");
}

/**
 * Append invisible text to pages without touching their content: the existing content is wrapped in q…Q so it can't leak
 * graphics state into the new stream, then one extra content stream is added per page.
 */
export class TextLayerWriter {
  readonly font = new InvisibleFont();
  private tag = "KitOcr";
  private fontRef: PDFRef | null = null;
  private pages = new Set<PDFPage>();
  private used = new Set<PDFPage>();
  private doc: PDFDocument;
  constructor(doc: PDFDocument) {
    this.doc = doc;
  }

  addRuns(page: PDFPage, runs: TextRun[]) {
    if (!runs.length) return;
    const ctx = this.doc.context;
    page.node.normalize();
    if (!this.pages.has(page)) {
      page.node.wrapContentStreams(ctx.register(ctx.stream("q")), ctx.register(ctx.stream("Q")));
      this.pages.add(page);
    }
    const stream = ctx.register(ctx.stream(textOperators(runs, this.font, this.tag)));
    page.node.addContentStream(stream);
    this.used.add(page);
  }

  /** Embed the font and register it on every page that got text. Call once, before saving. */
  finish() {
    if (!this.used.size) return;
    this.fontRef = this.font.embed(this.doc);
    for (const p of this.used) p.node.setFontDictionary(PDFName.of(this.tag), this.fontRef);
  }
}
