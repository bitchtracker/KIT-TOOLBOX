// Make PDF Searchable (Phase 4D, 4.8): OCR with the Windows engine, then an invisible text layer written with pdf-lib.
// Pipeline per page: render (pdf.js) → [pick the upright orientation] → [deskew] → OCR words with boxes → map into the
// page's user space → render-mode-3 text. The page's own content is never changed.
import { invoke } from "@tauri-apps/api/core";
import { PDFDocument } from "pdf-lib";
import { ocrLanguages, ocrMaxDimension, readFile, stemOf, writeFile, fileSize } from "../../backend";
import {
  GOOD_ENOUGH, GOOD_RATIO, ORIENTATION_ORDER, TextLayerWriter, chooseOrientation, countWords, deskewAngle, estimateSkew, ocrToUser, displaySize, pageRuns, pagesToOcr, textChars, textQuality,
  turnedSize, quarterMatrix, rotateAbout, type OcrResultWords, type PageGeometry,
} from "../../ocrpdf";
import { loadPdfJs } from "../pdf";
import type { Choice, Job, JobReport, ToolDef } from "../../types";

const AUTO = "";
const ALL = "*";
const ocrChoices: Choice[] = [
  { value: AUTO, label: "Automatic (your Windows languages)" },
  { value: ALL, label: "Try every installed language (slower, best result per page)" },
];
let installed: string[] = [];
ocrLanguages()
  .then((ls) => {
    installed = ls.map((l) => l.tag);
    for (const l of ls) ocrChoices.push({ value: l.tag, label: l.name });
  })
  .catch(() => {
    /* OCR not available: the run explains it */
  });

const INSTALL_HINT =
  "Add the language in Windows: Settings → Time & language → Language & region → Add a language, and keep \"Optical character recognition\" ticked in its options. Then restart Kit.";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function recognise(path: string, lang: string): Promise<OcrResultWords> {
  try {
    return await invoke<OcrResultWords>("ocr_words_image", { path, lang: lang || null });
  } catch (e) {
    const m = errText(e);
    if (/not installed|0x8007|not found|invalid/i.test(m) && lang) throw new Error(`The Windows OCR language "${lang}" is not installed. ${INSTALL_HINT}`);
    if (/null|NoneType|no ocr|not supported/i.test(m)) throw new Error(`Windows has no OCR language available for your settings. ${INSTALL_HINT}`);
    throw new Error(m);
  }
}

type Surface = OffscreenCanvas;
const surface = (w: number, h: number): Surface => new OffscreenCanvas(w, h);
const ctx2d = (c: Surface) => c.getContext("2d", { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D;

/** Turn `src` by q clockwise quarter turns, then rotate it `delta` degrees clockwise about its centre on white. */
function transformed(src: Surface, q: number, delta: number): Surface {
  const [w, h] = turnedSize(q, src.width, src.height);
  const c = surface(w, h);
  const g = ctx2d(c);
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h);
  if (delta) g.setTransform(...rotateAbout(delta, w / 2, h / 2));
  g.transform(...quarterMatrix(q, src.width, src.height));
  g.drawImage(src, 0, 0);
  return c;
}

function grayOf(c: Surface): Uint8Array {
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data;
  const g = new Uint8Array(c.width * c.height);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return g;
}

interface PageData {
  pages: number;
  searchable: number;
  words: number;
  skipped: number;
  empty: number[];
  rotated: number[];
  deskewed: number[];
  languages: string[];
  note?: string;
}

const fmt = (n: number) => n.toLocaleString("en-US");

const tool: ToolDef = {
  id: "make-pdf-searchable",
  name: "Make PDF Searchable",
  desc: "Add an invisible text layer to scanned PDFs so you can search and copy their text",
  cat: "AI Tools",
  icon: "search",
  kind: "file",
  accept: ["pdf"],
  batch: "each",
  folders: true,
  keywords: "ocr scanned pdf searchable text layer recognise copy search deskew",
  aliases: ["ai", "ocr pdf", "scanned pdf", "searchable pdf", "text layer", "pdf ocr", "recognize text"],
  network: "none",
  ai: true,
  aiTask: "ocrpdf",
  note:
    "Uses the OCR engine built into Windows (nothing is uploaded). The pages look exactly as before: the recognised text is added as an invisible layer under the scan. Handwriting and very low-quality scans may not be recognised. Missing a language? Windows → Settings → Time & language → Language & region → Add a language (with “Optical character recognition”).",
  options: [
    {
      key: "lang", label: "Language", type: "select", default: AUTO, choices: ocrChoices,
      help: "Windows recognises one language at a time. “Try every installed language” runs each one on a page and keeps the best result, for documents that mix languages between pages.",
    },
    { key: "skipText", label: "Skip pages that already have text", type: "switch", default: true, help: "Pages with selectable text (20 or more characters) are copied as they are." },
    { key: "autoRotate", label: "Straighten upside-down and sideways pages", type: "switch", default: true, help: "Tries the page upright, turned 180°, and turned 90° either way, and keeps the way that reads as text. The page itself is not rotated." },
    { key: "deskew", label: "Correct slightly crooked scans", type: "switch", default: true, help: "Finds the tilt of the text lines (up to 10°) and straightens the page before recognising it. The text layer follows the tilt of the original." },
    {
      key: "dpi", label: "Recognition quality", type: "seg", default: "300",
      choices: [{ value: "150", label: "Fast (150 dpi)" }, { value: "200", label: "Balanced (200 dpi)" }, { value: "300", label: "Best (300 dpi)" }],
      help: "Resolution of the page image given to the OCR engine, up to what the engine accepts (about 2,600 pixels on the long side).",
    },
    { key: "optimize", label: "Optimise file size", type: "switch", default: true, help: "Repacks the result without changing any page (lossless): compressed object streams, recompressed internal data." },
  ],
  async runEach(f, ctx) {
    const o = ctx.opts;
    const lang: string = o.lang ?? AUTO;
    const langs = lang === ALL ? installed : [lang];
    if (lang === ALL && !langs.length) throw new Error(`No Windows OCR language is installed. ${INSTALL_HINT}`);
    const maxDim = (await ocrMaxDimension()) - 4;

    ctx.status("Opening the PDF…");
    const bytes = await readFile(f.path);
    let doc: PDFDocument;
    try {
      doc = await PDFDocument.load(bytes, { updateMetadata: false });
    } catch (e) {
      throw new Error(/encrypt/i.test(errText(e)) ? "This PDF is password-protected. Use Remove Password first." : "This PDF could not be opened.");
    }
    const pdf = await loadPdfJs(f.path);
    const total = pdf.numPages;
    const libPages = doc.getPages();
    if (libPages.length !== total) throw new Error("The page structure of this PDF is not supported.");

    const data: PageData = { pages: total, searchable: 0, words: 0, skipped: 0, empty: [], rotated: [], deskewed: [], languages: [] };
    const hasText = new Array<boolean>(total).fill(false);
    try {
      // which pages already carry text
      const chars: number[] = [];
      for (let i = 1; i <= total; i++) {
        const page = await pdf.getPage(i);
        chars.push(o.skipText ? textChars((await page.getTextContent()).items as { str?: unknown }[]) : 0);
        page.cleanup();
      }
      const todo = pagesToOcr(chars, !!o.skipText);
      data.skipped = total - todo.length;
      const layer = new TextLayerWriter(doc);
      const png = await ctx.tmp(`${stemOf(f.name)}-ocr.png`);
      const used = new Set<string>();

      const ocr = async (c: Surface, tag: string) => {
        const blob = await c.convertToBlob({ type: "image/png" });
        await writeFile(png, new Uint8Array(await blob.arrayBuffer()));
        const r = await recognise(png, tag);
        return { r, ...textQuality(r.lines) };
      };

      for (let k = 0; k < todo.length; k++) {
        if (ctx.isCancelled()) return;
        const no = todo[k];
        ctx.status(`Page ${no} of ${total}…`);
        const page = await pdf.getPage(no);
        const g: PageGeometry = { box: page.view as PageGeometry["box"], rotation: page.rotate };
        const [dw, dh] = displaySize(g);
        const scale = Math.min(Number(o.dpi) / 72, maxDim / Math.max(dw, dh));
        const vp = page.getViewport({ scale });
        const O = surface(Math.ceil(vp.width), Math.ceil(vp.height));
        const og = ctx2d(O);
        og.fillStyle = "#fff";
        og.fillRect(0, 0, O.width, O.height);
        await page.render({ canvasContext: og as unknown as CanvasRenderingContext2D, viewport: vp }).promise;
        page.cleanup();
        ctx.progress((k + 0.15) / todo.length);

        // 1. language (and the upright image) for this page
        let bestLang = langs[0];
        let cur = await ocr(O, bestLang);
        for (const l of langs.slice(1)) {
          if (ctx.isCancelled()) return;
          const alt = await ocr(O, l);
          if (alt.score > cur.score) (cur = alt), (bestLang = l);
        }
        // 2. orientation
        let q = 0;
        let P = O;
        if (o.autoRotate && (cur.score < GOOD_ENOUGH || cur.ratio < GOOD_RATIO)) {
          const scores: Record<number, number> = { 0: cur.score };
          const results: Record<number, typeof cur> = { 0: cur };
          for (const t of ORIENTATION_ORDER.slice(1)) {
            if (ctx.isCancelled()) return;
            results[t] = await ocr(transformed(O, t, 0), bestLang);
            scores[t] = results[t].score;
          }
          q = chooseOrientation(scores);
          if (q) (P = transformed(O, q, 0)), (cur = results[q]), data.rotated.push(no);
        }
        ctx.progress((k + 0.6) / todo.length);
        // 3. deskew
        let delta = 0;
        if (o.deskew) {
          const a = deskewAngle(estimateSkew(grayOf(P), P.width, P.height));
          if (a) {
            const re = await ocr(transformed(O, q, a), bestLang);
            if (re.score >= cur.score * 0.9) {
              (delta = a), (cur = re);
              data.deskewed.push(no);
            }
          }
        }
        const lines = cur.r.lines;
        const words = countWords(lines);
        used.add(cur.r.language || bestLang);
        if (words === 0) data.empty.push(no);
        else layer.addRuns(libPages[no - 1], pageRuns(lines, ocrToUser({ W: O.width, H: O.height, scale, q, delta }, g)));
        ctx.progress((k + 1) / todo.length);
      }
      layer.finish();
      data.languages = [...used];
    } finally {
      await pdf.destroy();
    }
    if (ctx.isCancelled()) return;

    // write, optimise, verify
    ctx.status("Saving…");
    const saved = await doc.save({ useObjectStreams: true });
    const out = await ctx.out(`${stemOf(f.name)} (searchable).pdf`);
    let note: string | undefined;
    if (o.optimize) {
      const tmp = await ctx.tmp(`${stemOf(f.name)}-raw.pdf`);
      await writeFile(tmp, saved);
      const r = await ctx.exec("qpdf", ["--warning-exit-0", "--object-streams=generate", "--compress-streams=y", "--recompress-flate", "--compression-level=9", tmp, out]);
      if (r.code !== 0 && r.code !== 3) {
        await writeFile(out, saved);
        note = "Size optimisation failed; saved without it.";
      }
    } else {
      await writeFile(out, saved);
    }
    ctx.addOutput(out);

    ctx.status("Checking the result…");
    const check = await loadPdfJs(out);
    try {
      if (check.numPages !== total) throw new Error(`The result has ${check.numPages} pages instead of ${total}. Do not use it.`);
      for (let i = 1; i <= total; i++) {
        const page = await check.getPage(i);
        const items = (await page.getTextContent()).items as { str?: unknown }[];
        const text = items.map((x) => (typeof x.str === "string" ? x.str : "")).join(" ");
        const words = text.split(/\s+/).filter(Boolean).length;
        page.cleanup();
        if (textChars(items) > 0) (hasText[i - 1] = true), (data.words += words);
      }
    } finally {
      await check.destroy();
    }
    data.searchable = hasText.filter(Boolean).length;
    data.note = note;
    const unsearchable = hasText.map((h, i) => (h ? 0 : i + 1)).filter(Boolean);
    const inSize = f.size || (await fileSize(f.path));
    const outSize = await fileSize(out);
    const sizeNote = `${(outSize / 1048576).toFixed(1)} MB (was ${(inSize / 1048576).toFixed(1)} MB)`;
    ctx.fileResult({
      outcome: unsearchable.length ? "partial" : "ok",
      detail: `${data.searchable} of ${total} pages searchable, ${fmt(data.words)} words · ${sizeNote}` +
        (data.skipped ? ` · ${data.skipped} already had text` : "") +
        (unsearchable.length ? ` · no text found on page${unsearchable.length > 1 ? "s" : ""} ${unsearchable.join(", ")}` : ""),
      data,
    });
  },
  summarize(job: Job): JobReport {
    const rows = job.files.filter((x) => x.status === "done" && x.data).map((x) => ({ name: x.name, d: x.data as PageData }));
    const sum = (k: "pages" | "searchable" | "words" | "skipped") => rows.reduce((a, r) => a + r.d[k], 0);
    const partial = rows.filter((r) => r.d.searchable < r.d.pages).length;
    const failed = job.files.filter((x) => x.status === "failed").length;
    const stats: JobReport["stats"] = [
      { label: "PDFs", value: String(rows.length) },
      { label: "Pages searchable", value: `${sum("searchable")} of ${sum("pages")}`, tone: sum("searchable") === sum("pages") ? "ok" : "warn" },
      { label: "Words found", value: fmt(sum("words")) },
      { label: "Already had text", value: String(sum("skipped")) },
      { label: "Failed", value: String(failed), tone: failed ? "bad" : undefined },
    ];
    const sections: JobReport["sections"] = [{ title: "Output folder", items: [job.outDir] }];
    const turned = rows.filter((r) => r.d.rotated.length).map((r) => `${r.name}: page${r.d.rotated.length > 1 ? "s" : ""} ${r.d.rotated.join(", ")}`);
    if (turned.length) sections.push({ title: "Pages that were upside down or sideways (text layer follows them)", items: turned });
    const crooked = rows.filter((r) => r.d.deskewed.length).map((r) => `${r.name}: ${r.d.deskewed.length} page${r.d.deskewed.length > 1 ? "s" : ""}`);
    if (crooked.length) sections.push({ title: "Crooked scans corrected for recognition", items: crooked });
    const empty = rows.filter((r) => r.d.searchable < r.d.pages).map((r) => `${r.name}: ${r.d.pages - r.d.searchable} page(s) without text (blank, a picture, or not recognisable)`);
    if (partial) sections.push({ title: "Pages with no text", items: empty, tone: "warn" });
    const notes = rows.flatMap((r) => (r.d.note ? [`${r.name}: ${r.d.note}`] : []));
    if (notes.length) sections.push({ title: "Notes", items: notes, tone: "warn" });
    const errors = job.files.filter((x) => x.error).map((x) => `${x.name}: ${x.error}`);
    if (errors.length) sections.push({ title: "Errors", items: errors, tone: "bad" });
    return { stats, sections };
  },
};

export default tool;
