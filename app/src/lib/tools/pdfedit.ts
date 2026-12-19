// Core logic of the interactive PDF tools (Organize, Crop, Sign, Fill Forms, Redact).
// Kept separate from the UI so the test suite can drive it directly on real files.
//
// Coordinates: boxes are given in DISPLAY space, normalized 0..1 (x right, y down, of the page as a
// viewer shows it, i.e. after /Rotate). pdf.js's viewport converts them to PDF user space.
import { PDFDocument, PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField, StandardFonts, degrees } from "pdf-lib";
import * as pdfjs from "pdfjs-dist";
import { makeOutputDir, uniquePath, writeFile } from "../backend";
import { settings } from "../state.svelte";
import { loadPdfJs, loadPdfLib } from "./pdf";

export interface NBox { page: number; x: number; y: number; w: number; h: number }

export async function savePdfBytes(name: string, bytes: Uint8Array): Promise<string> {
  const dir = await makeOutputDir(settings.outputRoot);
  const path = await uniquePath(dir, name.replace(/[\\/:*?"<>|]/g, "_"));
  await writeFile(path, bytes);
  return path;
}

/** Display-space normalized rect → PDF user-space rect {minx, miny, maxx, maxy} for page `pageNo` (1-based). */
async function toPdfRect(doc: pdfjs.PDFDocumentProxy, b: NBox) {
  const page = await doc.getPage(b.page);
  const vp = page.getViewport({ scale: 1 });
  const [x1, y1] = vp.convertToPdfPoint(b.x * vp.width, b.y * vp.height);
  const [x2, y2] = vp.convertToPdfPoint((b.x + b.w) * vp.width, (b.y + b.h) * vp.height);
  return { minx: Math.min(x1, x2), miny: Math.min(y1, y2), maxx: Math.max(x1, x2), maxy: Math.max(y1, y2), rotation: ((page.rotate % 360) + 360) % 360 };
}

/** Render a page to a canvas at `scale` (1 = 72 dpi), as displayed (rotation applied). */
export async function renderPage(doc: pdfjs.PDFDocumentProxy, pageNo: number, scale: number): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNo);
  const vp = page.getViewport({ scale });
  const c = document.createElement("canvas");
  c.width = Math.ceil(vp.width);
  c.height = Math.ceil(vp.height);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return c;
}

// ---------- Organize / extract ----------
export interface PageRef { src: number; index: number; rotate: number } // index 0-based, rotate = extra degrees (multiple of 90)

export async function buildPdf(sources: string[], pages: PageRef[]): Promise<Uint8Array> {
  const docs = await Promise.all(sources.map(loadPdfLib));
  const out = await PDFDocument.create();
  for (const p of pages) {
    const [copied] = await out.copyPages(docs[p.src], [p.index]);
    const r = (((copied.getRotation().angle + p.rotate) % 360) + 360) % 360;
    copied.setRotation(degrees(r));
    out.addPage(copied);
  }
  return out.save();
}

// ---------- Crop ----------
/** Set the CropBox of the given pages (1-based) to the display-space box (x/y/w/h used, `page` ignored). */
export async function cropPdf(path: string, box: Omit<NBox, "page">, pages: number[]): Promise<Uint8Array> {
  const js = await loadPdfJs(path);
  const lib = await loadPdfLib(path);
  for (const n of pages) {
    const r = await toPdfRect(js, { ...box, page: n });
    const page = lib.getPage(n - 1);
    page.setCropBox(r.minx, r.miny, r.maxx - r.minx, r.maxy - r.miny);
  }
  await js.destroy();
  return lib.save();
}

/** Bounding box of non-white content on a page, normalized, with a small margin. Null if blank. */
export async function contentBox(doc: pdfjs.PDFDocumentProxy, pageNo: number): Promise<Omit<NBox, "page"> | null> {
  const c = await renderPage(doc, pageNo, 0.75);
  const { data, width, height } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  if (x1 < 0) return null;
  const m = 0.015;
  const nx = Math.max(0, x0 / width - m), ny = Math.max(0, y0 / height - m);
  return { x: nx, y: ny, w: Math.min(1, x1 / width + m) - nx, h: Math.min(1, y1 / height + m) - ny };
}

// ---------- Sign / stamp ----------
export interface Stamp extends NBox { png: Uint8Array } // image placed upright in display space

export async function stampPdf(path: string, stamps: Stamp[]): Promise<Uint8Array> {
  const js = await loadPdfJs(path);
  const lib = await loadPdfLib(path);
  for (const s of stamps) {
    const r = await toPdfRect(js, s);
    const img = await lib.embedPng(s.png);
    const W = r.maxx - r.minx, H = r.maxy - r.miny;
    // The viewer rotates the page clockwise by /Rotate, so draw the image rotated the same amount
    // counter-clockwise around the corner that ends up bottom-left on screen.
    const rot = r.rotation;
    const w = rot % 180 === 0 ? W : H; // image's own width along its x axis
    const h = rot % 180 === 0 ? H : W;
    const anchor = { 0: [r.minx, r.miny], 90: [r.maxx, r.miny], 180: [r.maxx, r.maxy], 270: [r.minx, r.maxy] }[rot as 0 | 90 | 180 | 270] ?? [r.minx, r.miny];
    lib.getPage(s.page - 1).drawImage(img, { x: anchor[0], y: anchor[1], width: w, height: h, rotate: degrees(rot) });
  }
  await js.destroy();
  return lib.save();
}

/** Turn a canvas into a tightly trimmed transparent PNG (bytes + aspect). */
export async function trimmedPng(c: HTMLCanvasElement): Promise<{ png: Uint8Array; w: number; h: number; url: string } | null> {
  const ctx = c.getContext("2d")!;
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const pad = 4;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
  const t = document.createElement("canvas");
  t.width = x1 - x0 + 1;
  t.height = y1 - y0 + 1;
  t.getContext("2d")!.drawImage(c, x0, y0, t.width, t.height, 0, 0, t.width, t.height);
  const url = t.toDataURL("image/png");
  const png = Uint8Array.from(atob(url.split(",")[1]), (ch) => ch.charCodeAt(0));
  return { png, w: t.width, h: t.height, url };
}

// ---------- Forms ----------
export interface FieldInfo { name: string; type: "text" | "checkbox" | "dropdown" | "radio" | "list" | "other"; value: string | boolean; options: string[]; multiline: boolean; readOnly: boolean }

export async function listFields(path: string): Promise<FieldInfo[]> {
  const lib = await loadPdfLib(path);
  const form = lib.getForm();
  return form.getFields().map((f) => {
    const base = { name: f.getName(), options: [] as string[], multiline: false, readOnly: f.isReadOnly() };
    if (f instanceof PDFTextField) return { ...base, type: "text", value: f.getText() ?? "", multiline: f.isMultiline() };
    if (f instanceof PDFCheckBox) return { ...base, type: "checkbox", value: f.isChecked() };
    if (f instanceof PDFDropdown) return { ...base, type: "dropdown", value: f.getSelected()[0] ?? "", options: f.getOptions() };
    if (f instanceof PDFOptionList) return { ...base, type: "list", value: f.getSelected()[0] ?? "", options: f.getOptions() };
    if (f instanceof PDFRadioGroup) return { ...base, type: "radio", value: f.getSelected() ?? "", options: f.getOptions() };
    return { ...base, type: "other", value: "" };
  });
}

// The standard Helvetica font only encodes Windows-1252. Characters outside it (Cyrillic, Greek, CJK,
// emoji…) make pdf-lib throw an unhelpful WinAnsi error, so check up front and say what's wrong.
const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
function winAnsiSafe(s: string): boolean {
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || c === 0x09 || c === 0x0a || c === 0x0d) continue;
    if (WIN_ANSI_EXTRA.has(ch)) continue;
    return false;
  }
  return true;
}

export async function fillForm(path: string, values: Record<string, string | boolean>, flatten: boolean): Promise<Uint8Array> {
  const lib = await loadPdfLib(path);
  const form = lib.getForm();
  const font = await lib.embedFont(StandardFonts.Helvetica);
  for (const [name, v] of Object.entries(values)) {
    const f = form.getFieldMaybe(name);
    if (!f || f.isReadOnly()) continue;
    if (f instanceof PDFTextField) {
      const text = String(v ?? "");
      if (!winAnsiSafe(text)) throw new Error(`The field "${name}" contains characters the built-in PDF font can't show (only Latin text and common symbols are supported).`);
      f.setText(text);
    }
    else if (f instanceof PDFCheckBox) (v ? f.check() : f.uncheck());
    else if (f instanceof PDFDropdown || f instanceof PDFOptionList) { if (v) f.select(String(v)); else f.clear(); }
    else if (f instanceof PDFRadioGroup) { if (v) f.select(String(v)); else f.clear(); }
  }
  form.updateFieldAppearances(font);
  if (flatten) form.flatten();
  return lib.save();
}

// ---------- Redact ----------
/** Find text on all pages; returns display-space boxes (approximate per character width). */
export async function findText(doc: pdfjs.PDFDocumentProxy, query: string | RegExp): Promise<(NBox & { text: string })[]> {
  const out: (NBox & { text: string })[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    for (const it of tc.items as any[]) {
      const str: string = it.str ?? "";
      if (!str.trim()) continue;
      const re = typeof query === "string" ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi") : new RegExp(query.source, query.flags.includes("g") ? query.flags : query.flags + "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(str))) {
        if (!m[0]) { re.lastIndex++; continue; }
        const tx = pdfjs.Util.transform(vp.transform, it.transform);
        const fh = Math.hypot(tx[2], tx[3]);
        const totalW = it.width * vp.scale;
        const x = tx[4] + (m.index / str.length) * totalW;
        const w = (m[0].length / str.length) * totalW;
        const pad = fh * 0.15;
        out.push({ page: n, x: (x - pad) / vp.width, y: (tx[5] - fh - pad) / vp.height, w: (w + 2 * pad) / vp.width, h: (fh * 1.25 + 2 * pad) / vp.height, text: m[0] });
      }
    }
  }
  return out;
}

export const REDACT_PRESETS: Record<string, { label: string; re: RegExp }> = {
  email: { label: "Email addresses", re: /[\w.+-]+@[\w-]+\.[\w.-]+/g },
  phone: { label: "Phone numbers", re: /(?:\+|00)?\d[\d\s/()-]{6,}\d/g },
  iban: { label: "IBANs", re: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g },
  date: { label: "Dates", re: /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/g },
};

/**
 * Truly remove content under the boxes: every page with at least one box is rendered to an image at
 * `dpi`, the boxes are painted solid black, and the page is replaced by that image. Pages without
 * boxes are copied unchanged. Metadata is not carried over.
 */
export async function redactPdf(path: string, boxes: NBox[], dpi = 200, onProgress?: (f: number) => void): Promise<{ bytes: Uint8Array; pages: number }> {
  const js = await loadPdfJs(path);
  const lib = await loadPdfLib(path);
  const out = await PDFDocument.create();
  const byPage = new Map<number, NBox[]>();
  for (const b of boxes) byPage.set(b.page, [...(byPage.get(b.page) ?? []), b]);
  for (let n = 1; n <= js.numPages; n++) {
    const bs = byPage.get(n);
    if (!bs) {
      const [p] = await out.copyPages(lib, [n - 1]);
      out.addPage(p);
    } else {
      const c = await renderPage(js, n, dpi / 72);
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#000";
      for (const b of bs) ctx.fillRect(Math.floor(b.x * c.width), Math.floor(b.y * c.height), Math.ceil(b.w * c.width) + 1, Math.ceil(b.h * c.height) + 1);
      const url = c.toDataURL("image/jpeg", 0.9);
      const img = await out.embedJpg(Uint8Array.from(atob(url.split(",")[1]), (ch) => ch.charCodeAt(0)));
      const vp = (await js.getPage(n)).getViewport({ scale: 1 });
      const page = out.addPage([vp.width, vp.height]);
      page.drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
    }
    onProgress?.(n / js.numPages);
  }
  out.setProducer("Kit");
  out.setCreator("Kit");
  await js.destroy();
  return { bytes: await out.save(), pages: byPage.size };
}
