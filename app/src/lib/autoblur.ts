// Auto Blur (Phase 6B): the categories of private details (faces, license plates, people, text, screens), YOLOX output
// decoding, per-category thresholds / padding, and the text filter (OCR lines → boxes, optionally only e-mail / phone /
// link / card / number words). Pure TS, no DOM: `node scripts/unit/autoblur.test.ts`.
import { extract, type Kind } from "./extractor.ts";
import { nms, type Box, type Det } from "./faces.ts";

export type Cat = "face" | "plate" | "person" | "text" | "screen";

export interface CatInfo {
  id: Cat;
  label: string;
  /** the word on a box ("Face 1") */
  noun: string;
  /** box colour on the picture */
  colour: string;
  /** share of the padding setting this category gets (OCR boxes are tight but wide, people boxes are already big) */
  padScale: number;
  hint: string;
}

export const CATS: CatInfo[] = [
  { id: "face", label: "Faces", noun: "Face", colour: "#5fd0a5", padScale: 1, hint: "YuNet face detector" },
  { id: "plate", label: "License plates", noun: "Plate", colour: "#f2b84b", padScale: 1, hint: "YOLOX plate detector (trained on US plates)" },
  { id: "person", label: "People", noun: "Person", colour: "#7aa7ff", padScale: 0.2, hint: "YOLOX (COCO): whole bodies, e.g. bystanders" },
  { id: "text", label: "Text", noun: "Text", colour: "#e58bd0", padScale: 0.5, hint: "Windows' built-in text recognition" },
  { id: "screen", label: "Screens", noun: "Screen", colour: "#c3a6ff", padScale: 0.2, hint: "YOLOX (COCO): laptops, phones and TVs" },
];
export const catInfo = (c: Cat | undefined) => CATS.find((x) => x.id === (c ?? "face")) ?? CATS[0];

/** A detection with its category. Faces from older code paths have no `cat` (= face). */
export interface CatDet extends Det { cat?: Cat }

export const DEFAULT_CATS: Record<Cat, boolean> = { face: true, plate: false, person: false, text: false, screen: false };

/**
 * Detections below this score are ignored. Faces: sensitivity 0..100 → 0.95..0.30 (as before); people and screens (YOLOX
 * scores run lower): 0.60..0.15; plates 0.85..0.35 (the plate model gives 0.5-ish scores to unrelated things, real plates 0.9+).
 */
export function catThreshold(cat: Cat | undefined, sens: number): number {
  const s = Math.max(0, Math.min(100, sens)) / 100;
  if (cat === "plate") return Math.round((0.85 - s * 0.5) * 100) / 100;
  if (cat === "person" || cat === "screen") return Math.round((0.6 - s * 0.45) * 100) / 100;
  return Math.round((0.95 - s * 0.65) * 100) / 100;
}

export const keepCat = (d: CatDet, on: Record<Cat, boolean>, sens: number) => on[d.cat ?? "face"] && d.score >= catThreshold(d.cat, sens);

// ------------------------------------------------------------------------------------------ YOLOX

export const YOLOX_SIZE = 640;
const STRIDES = [8, 16, 32];

/** COCO class ids Auto Blur uses: person, laptop, tv, cell phone. */
export const COCO_CATS: Record<number, Cat> = { 0: "person", 62: "screen", 63: "screen", 67: "screen" };
export const COCO_CLASSES = 80;

/** RGBA pixels of the 640×640 letterboxed canvas → CHW, BGR, 0..255 (YOLOX's own preprocessing; no mean/std). */
export function yoloxInput(rgba: Uint8ClampedArray, size = YOLOX_SIZE): Float32Array {
  const n = size * size, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = rgba[i * 4 + 2];
    out[n + i] = rgba[i * 4 + 1];
    out[2 * n + i] = rgba[i * 4];
  }
  return out;
}

/**
 * Decode the raw YOLOX output ([anchors, 5 + classes]: dx, dy, log w, log h, objectness, class scores; the three strides
 * 8/16/32 concatenated) into boxes in letterboxed pixels. Score = objectness × class score; per anchor the best class
 * among `classes` (all when omitted) is kept if it reaches `minScore`.
 */
export function decodeYolox(out: ArrayLike<number>, nClasses: number, minScore: number, classes?: number[], size = YOLOX_SIZE): (Det & { cls: number })[] {
  const stride = 5 + nClasses;
  const res: (Det & { cls: number })[] = [];
  let a = 0;
  for (const s of STRIDES) {
    const n = size / s;
    for (let gy = 0; gy < n; gy++) {
      for (let gx = 0; gx < n; gx++, a++) {
        const o = a * stride;
        const obj = out[o + 4];
        if (obj < minScore) continue;
        let best = -1, bs = 0;
        for (const c of classes ?? Array.from({ length: nClasses }, (_, i) => i)) {
          const v = out[o + 5 + c];
          if (v > bs) { bs = v; best = c; }
        }
        const score = obj * bs;
        if (best < 0 || score < minScore) continue;
        const w = Math.exp(out[o + 2]) * s, h = Math.exp(out[o + 3]) * s;
        const cx = (out[o] + gx) * s, cy = (out[o + 1] + gy) * s;
        res.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, cls: best });
      }
    }
  }
  return res;
}

/** Per-class NMS (a laptop and the person behind it both stay). */
export function nmsByClass<T extends Det & { cls: number }>(dets: T[], thr = 0.45): T[] {
  const out: T[] = [];
  for (const c of new Set(dets.map((d) => d.cls))) out.push(...nms(dets.filter((d) => d.cls === c), thr, 0.85));
  return out;
}

// ------------------------------------------------------------------------------------------ text

export interface OcrWord { text: string; x: number; y: number; w: number; h: number }
export interface OcrLine { words: OcrWord[] }

/** What kind of text to hide. "all" = every recognised line; the others only words that look like it (the Extractor's patterns). */
export type TextFilter = "all" | "email" | "phone" | "url" | "card" | "number";
export const TEXT_FILTERS: { id: TextFilter; label: string }[] = [
  { id: "all", label: "All text" },
  { id: "email", label: "E-mail addresses" },
  { id: "phone", label: "Phone numbers" },
  { id: "url", label: "Web addresses" },
  { id: "card", label: "Card numbers" },
  { id: "number", label: "Numbers (house numbers, IDs)" },
];
const KIND: Record<Exclude<TextFilter, "all">, Kind> = { email: "email", phone: "phone", url: "url", card: "card", number: "number" };

const union = (ws: Box[]): Box => {
  const x0 = Math.min(...ws.map((w) => w.x)), y0 = Math.min(...ws.map((w) => w.y));
  const x1 = Math.max(...ws.map((w) => w.x + w.w)), y1 = Math.max(...ws.map((w) => w.y + w.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

/**
 * Boxes for OCR lines (coordinates multiplied by `scale` to get back to the original image). "all": one box per line.
 * Otherwise one box per run of words that make up a match of the chosen pattern, so a phone number across three words
 * becomes one box and the rest of the line stays readable.
 */
export function textBoxes(lines: OcrLine[], filter: TextFilter, scale = 1): CatDet[] {
  const out: CatDet[] = [];
  const add = (ws: OcrWord[]) => {
    const b = union(ws);
    out.push({ x: b.x * scale, y: b.y * scale, w: b.w * scale, h: b.h * scale, score: 1, cat: "text" });
  };
  for (const line of lines) {
    const words = line.words.filter((w) => w.w > 0 && w.h > 0);
    if (!words.length) continue;
    if (filter === "all") { add(words); continue; }
    // word offsets in the line text (words joined by one space)
    const spans: [number, number][] = [];
    let text = "", pos = 0;
    for (const w of words) { spans.push([pos, pos + w.text.length]); text += w.text + " "; pos += w.text.length + 1; }
    const marked = new Set<number>();
    for (const g of extract(text, [KIND[filter]], { unique: false, sort: false, maskCards: false })) {
      for (const v of g.values) {
        for (let at = text.indexOf(v); at >= 0; at = text.indexOf(v, at + v.length)) {
          const end = at + v.length;
          spans.forEach(([a, b], i) => { if (a < end && b > at) marked.add(i); });
        }
      }
    }
    let run: OcrWord[] = [];
    words.forEach((w, i) => {
      if (marked.has(i)) run.push(w);
      else if (run.length) { add(run); run = []; }
    });
    if (run.length) add(run);
  }
  return out;
}

/** Toast text after a batch. Files with nothing to hide are not written (a "-blurred" copy of untouched pixels would be a false assurance). */
export function batchSummary(r: { ok: number; failed: number; nothing: number; stopped: boolean }): string {
  const files = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
  const parts: string[] = [];
  if (r.nothing) parts.push(`${files(r.nothing)} had nothing to hide and ${r.nothing === 1 ? "was" : "were"} not saved`);
  if (r.failed) parts.push(`${r.failed} failed`);
  const head = r.stopped ? `Stopped after ${files(r.ok)}` : `Saved ${files(r.ok)}`;
  return [head, ...parts].join(", ");
}
