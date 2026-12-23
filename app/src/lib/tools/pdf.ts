import { PDFDocument, StandardFonts, rgb, degrees } from "pdf-lib";
import * as pdfjs from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { extOf, stemOf, joinPath, readFile, writeFile, writeText, makeDir, fileSize, compressPdfImages } from "../backend";
import { outName } from "../jobs.svelte";
import { probe, IMAGE_EXT, lastLines } from "../media";
import CompressPdfPreview from "../../components/CompressPdfPreview.svelte";
import { pageFrame, winAnsiSafe } from "../pdfpure";
import type { InFile, RunCtx, ToolDef } from "../types";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF = ["pdf"];

/** Parse "1-3, 5, 8-" against a page count → sorted unique 1-based page numbers. Empty = all pages. */
export function parsePages(spec: string, total: number): number[] {
  const s = (spec ?? "").trim().toLowerCase();
  if (!s || s === "all") return Array.from({ length: total }, (_, i) => i + 1);
  const out = new Set<number>();
  for (const part of s.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+|z|last)?\s*(-)?\s*(\d+|z|last)?$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new Error(`"${part}" is not a page or range`);
    const num = (x?: string) => (!x ? undefined : x === "z" || x === "last" ? total : Number(x));
    const a = num(m[1]) ?? 1;
    const b = m[2] ? num(m[3]) ?? total : a;
    if (a < 1 || b < 1 || a > total || b > total) throw new Error(`Page ${a > total ? a : b} doesn't exist (the PDF has ${total} pages)`);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

/** Compress a sorted page list into qpdf range syntax: [1,2,3,7] → "1-3,7" */
const toRanges = (pages: number[]) => {
  const r: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    r.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j + 1;
  }
  return r.join(",");
};

async function qpdf(ctx: RunCtx, args: string[], what = "PDF") {
  const r = await ctx.exec("qpdf", ["--warning-exit-0", ...args]);
  if (r.code !== 0 && r.code !== 3) {
    const msg = lastLines(r.stderr, 2);
    if (/invalid password/i.test(msg)) throw new Error("This PDF is password-protected. Remove the password first, or check the password you entered.");
    throw new Error(msg || `qpdf could not process the ${what}`);
  }
  return r;
}

async function pageCount(ctx: RunCtx, path: string) {
  const r = await qpdf(ctx, ["--show-npages", path]);
  return Number(r.stdout.trim());
}

export async function loadPdfLib(path: string) {
  const bytes = await readFile(path);
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (e) {
    if (/encrypt/i.test(String(e))) throw new Error("This PDF is password-protected. Use Remove Password first.");
    throw new Error("This PDF could not be opened.");
  }
}

const WATERMARK_CHARSET_ERROR = "The watermark contains characters the built-in PDF font can't show (only Latin text and common symbols are supported).";

export async function loadPdfJs(path: string) {
  const data = await readFile(path);
  try {
    return await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  } catch (e) {
    if (/password/i.test(String(e))) throw new Error("This PDF is password-protected. Use Remove Password first.");
    throw new Error("This PDF could not be opened.");
  }
}

export const pdfTools: ToolDef[] = [
  {
    id: "merge-pdfs",
    name: "Merge PDFs",
    desc: "Combine several PDFs into one document, in your order",
    cat: "PDF",
    icon: "merge",
    kind: "file",
    accept: PDF,
    batch: "all",
    minFiles: 2,
    ordered: true,
    keywords: "combine join append",
    async runAll(files, ctx) {
      const out = await ctx.out(`${stemOf(files[0].name)}-merged.pdf`);
      await qpdf(ctx, ["--empty", "--pages", ...files.map((f) => f.path), "--", out]);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "split-pdf",
    name: "Split PDF",
    desc: "Break a PDF into single pages or page ranges",
    cat: "PDF",
    icon: "pages",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "separate pages ranges",
    options: [
      { key: "mode", label: "Split", type: "seg", default: "each", choices: [
        { value: "each", label: "Every page" }, { value: "n", label: "Every N pages" }, { value: "ranges", label: "Custom ranges" }] },
      { key: "n", label: "Pages per file", type: "number", default: 2, min: 1, max: 1000, show: (o) => o.mode === "n" },
      { key: "ranges", label: "Ranges", type: "text", default: "1-3, 4-", placeholder: "1-3, 4-6, 7-", show: (o) => o.mode === "ranges",
        help: "Each range becomes its own PDF. \"7-\" means page 7 to the end." },
    ],
    async runEach(f, ctx) {
      const n = await pageCount(ctx, f.path);
      const dir = await ctx.out(`${stemOf(f.name)}-split`);
      await makeDir(dir);
      if (ctx.opts.mode === "ranges") {
        const parts = String(ctx.opts.ranges).split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
        for (let i = 0; i < parts.length; i++) {
          const pages = parsePages(parts[i], n);
          const name = `${stemOf(f.name)} p${pages[0]}${pages.length > 1 ? `-${pages[pages.length - 1]}` : ""}.pdf`;
          await qpdf(ctx, ["--empty", "--pages", f.path, toRanges(pages), "--", joinPath(dir, name)]);
          ctx.progress((i + 1) / parts.length);
        }
      } else {
        const per = ctx.opts.mode === "n" ? Math.max(1, Number(ctx.opts.n)) : 1;
        await qpdf(ctx, [f.path, `--split-pages=${per}`, joinPath(dir, `${stemOf(f.name)}.pdf`)]);
      }
      ctx.addOutput(dir);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "compress-pdf",
    name: "Compress PDF",
    desc: "Make PDFs smaller by recompressing images and streams",
    cat: "PDF",
    icon: "compress",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "smaller reduce size shrink email",
    options: [
      { key: "level", label: "Compression", type: "seg", default: "balanced", choices: [
        { value: "lossless", label: "Lossless" }, { value: "balanced", label: "Balanced" }, { value: "strong", label: "Strong" }],
        help: "Lossless only repacks the file. Balanced and Strong also shrink and recompress the images (scans, photos)." },
    ],
    preview: CompressPdfPreview,
    async runEach(f, ctx) {
      const out = await ctx.out(outName(f, "-compressed", "pdf"));
      const lvl = ctx.opts.level as string;
      let src = f.path;
      if (lvl !== "lossless") {
        ctx.status(`Recompressing images: ${f.name}`);
        src = await ctx.tmp(`${stemOf(f.name)}-img.pdf`);
        const st = await compressPdfImages(f.path, src, lvl === "strong" ? 50 : 72, lvl === "strong" ? 1600 : 2400);
        if (st.recompressed) ctx.note(`${f.name}: ${st.recompressed} of ${st.images} images recompressed`);
        ctx.progress(0.6);
      }
      ctx.status(f.name);
      await qpdf(ctx, ["--object-streams=generate", "--recompress-flate", "--compression-level=9", "--remove-unreferenced-resources=yes", src, out]);
      if ((await fileSize(out)) >= f.size) {
        // Nothing to gain: hand back an identical copy rather than a bigger file.
        await writeFile(out, await readFile(f.path));
        ctx.note(`${f.name} is already as small as it gets. Kept the original.`);
      }
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "rotate-pdf",
    name: "Rotate PDF",
    desc: "Turn pages that are sideways or upside down",
    cat: "PDF",
    icon: "rotate",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "turn orientation landscape portrait",
    options: [
      { key: "angle", label: "Rotation", type: "seg", default: "+90", choices: [
        { value: "+90", label: "90° right" }, { value: "-90", label: "90° left" }, { value: "+180", label: "180°" }] },
      { key: "pages", label: "Pages", type: "text", default: "", placeholder: "all pages, or e.g. 1, 3-5" },
    ],
    async runEach(f, ctx) {
      const n = await pageCount(ctx, f.path);
      const pages = parsePages(ctx.opts.pages, n);
      const out = await ctx.out(outName(f, "-rotated", "pdf"));
      await qpdf(ctx, [`--rotate=${ctx.opts.angle}:${toRanges(pages)}`, f.path, out]);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "delete-pages",
    name: "Remove Pages",
    desc: "Delete the pages you don't need from a PDF",
    cat: "PDF",
    icon: "x",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "delete remove pages",
    options: [{ key: "pages", label: "Pages to remove", type: "text", default: "", placeholder: "e.g. 2, 5-7, last" }],
    validate: (_f, o) => (String(o.pages ?? "").trim() ? null : "Enter the pages to remove."),
    async runEach(f, ctx) {
      const n = await pageCount(ctx, f.path);
      const drop = new Set(parsePages(ctx.opts.pages, n));
      const keep = Array.from({ length: n }, (_, i) => i + 1).filter((p) => !drop.has(p));
      if (!keep.length) throw new Error("That would remove every page.");
      const out = await ctx.out(outName(f, "-edited", "pdf"));
      await qpdf(ctx, ["--empty", "--pages", f.path, toRanges(keep), "--", out]);
      ctx.addOutput(out);
      ctx.note(`${f.name}: removed ${drop.size} of ${n} pages`);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "add-password",
    name: "Add Password",
    desc: "Protect PDFs with a password and limit printing or copying",
    cat: "PDF",
    icon: "lock",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "encrypt protect secure lock",
    options: [
      { key: "pw", label: "Password", type: "password", default: "" },
      { key: "pw2", label: "Repeat password", type: "password", default: "" },
      { key: "print", label: "Allow printing", type: "switch", default: true },
      { key: "copy", label: "Allow copying text", type: "switch", default: true },
      { key: "edit", label: "Allow editing", type: "switch", default: false },
    ],
    validate: (_f, o) => (!o.pw ? "Enter a password." : o.pw !== o.pw2 ? "The passwords don't match." : null),
    async runEach(f, ctx) {
      const owner = crypto.getRandomValues(new Uint8Array(18)).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");
      const out = await ctx.out(outName(f, "-protected", "pdf"));
      // The passwords go through a qpdf @argument file (in the job's temp folder, deleted after the job)
      // so they never appear on a process command line.
      const argFile = await ctx.tmp("qpdf-args.txt");
      await writeText(argFile, [
        "--encrypt", `--user-password=${ctx.opts.pw}`, `--owner-password=${owner}`, "--bits=256",
        `--print=${ctx.opts.print ? "full" : "none"}`, `--extract=${ctx.opts.copy ? "y" : "n"}`, `--modify=${ctx.opts.edit ? "all" : "none"}`, "--",
      ].join("\n"));
      await qpdf(ctx, [`@${argFile}`, f.path, out]);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "remove-password",
    name: "Remove Password",
    desc: "Save an unlocked copy of a protected PDF you own",
    cat: "PDF",
    icon: "unlock",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "decrypt unlock",
    options: [{ key: "pw", label: "Password", type: "password", default: "", placeholder: "leave empty if it opens without one" }],
    async runEach(f, ctx) {
      const out = await ctx.out(outName(f, "-unlocked", "pdf"));
      const pw = String(ctx.opts.pw ?? "");
      let pwArg = "--password=";
      if (pw) {
        // password in a temp file, not on the command line
        const pwFile = await ctx.tmp("qpdf-password.txt");
        await writeText(pwFile, pw);
        pwArg = `--password-file=${pwFile}`;
      }
      await qpdf(ctx, [pwArg, "--decrypt", f.path, out]);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "watermark-pdf",
    name: "Watermark PDF",
    desc: "Stamp text like CONFIDENTIAL or DRAFT across pages",
    cat: "PDF",
    icon: "stamp",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "stamp confidential draft copy",
    options: [
      { key: "text", label: "Text", type: "text", default: "CONFIDENTIAL" },
      { key: "layout", label: "Placement", type: "seg", default: "diagonal", choices: [
        { value: "diagonal", label: "Diagonal" }, { value: "center", label: "Center" }, { value: "footer", label: "Footer" }] },
      { key: "size", label: "Size", type: "number", default: 60, min: 6, max: 300, suffix: "pt", show: (o) => o.layout !== "footer" },
      { key: "opacity", label: "Opacity", type: "number", default: 20, min: 5, max: 100, step: 5, suffix: "%" },
      { key: "color", label: "Colour", type: "seg", default: "gray", choices: [
        { value: "gray", label: "Gray" }, { value: "red", label: "Red" }, { value: "blue", label: "Blue" }, { value: "black", label: "Black" }] },
      { key: "pages", label: "Pages", type: "text", default: "", placeholder: "all pages, or e.g. 1, 3-5" },
    ],
    validate: (_f, o) => (!String(o.text ?? "").trim() ? "Enter the watermark text." : !winAnsiSafe(String(o.text)) ? WATERMARK_CHARSET_ERROR : null),
    async runEach(f, ctx) {
      const doc = await loadPdfLib(f.path);
      const font = await doc.embedFont(StandardFonts.HelveticaBold);
      const text = String(ctx.opts.text).replace(/\s+/g, " ").trim();
      if (!winAnsiSafe(text)) throw new Error(WATERMARK_CHARSET_ERROR);
      const color = { gray: rgb(0.5, 0.5, 0.5), red: rgb(0.85, 0.1, 0.1), blue: rgb(0.1, 0.25, 0.8), black: rgb(0, 0, 0) }[ctx.opts.color as string]!;
      const opacity = Number(ctx.opts.opacity) / 100;
      const pages = doc.getPages();
      const sel = new Set(parsePages(ctx.opts.pages, pages.length));
      pages.forEach((page, i) => {
        if (!sel.has(i + 1)) return;
        // draw in the page as displayed: CropBox origin and /Rotate taken into account
        const frame = pageFrame(page);
        const { width, height } = frame;
        if (ctx.opts.layout === "footer") {
          const size = 10;
          const w = font.widthOfTextAtSize(text, size);
          const at = frame.toUser((width - w) / 2, 18);
          page.drawText(text, { x: at.x, y: at.y, size, font, color, opacity, rotate: degrees(at.angle) });
        } else {
          const diag = ctx.opts.layout === "diagonal";
          let size = Number(ctx.opts.size) || 60;
          const maxW = (diag ? Math.hypot(width, height) : width) * 0.85;
          size = Math.min(size, (size * maxW) / Math.max(1, font.widthOfTextAtSize(text, size)));
          const w = font.widthOfTextAtSize(text, size);
          const h = font.heightAtSize(size) * 0.7;
          const a = diag ? Math.atan2(height, width) : 0;
          const x = width / 2 - (Math.cos(a) * w) / 2 + (Math.sin(a) * h) / 2;
          const y = height / 2 - (Math.sin(a) * w) / 2 - (Math.cos(a) * h) / 2;
          const at = frame.toUser(x, y, (a * 180) / Math.PI);
          page.drawText(text, { x: at.x, y: at.y, size, font, color, opacity, rotate: degrees(at.angle) });
        }
        ctx.progress((i + 1) / pages.length);
      });
      const out = await ctx.out(outName(f, "-watermarked", "pdf"));
      await writeFile(out, await doc.save());
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "page-numbers",
    name: "Page Numbers",
    desc: "Add page numbers to the header or footer",
    cat: "PDF",
    icon: "numbers",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "numbering paginate footer",
    options: [
      { key: "pos", label: "Position", type: "select", default: "bc", choices: [
        { value: "bc", label: "Bottom center" }, { value: "br", label: "Bottom right" }, { value: "bl", label: "Bottom left" },
        { value: "tc", label: "Top center" }, { value: "tr", label: "Top right" }, { value: "tl", label: "Top left" }] },
      { key: "format", label: "Format", type: "select", default: "n", choices: [
        { value: "n", label: "1" }, { value: "page", label: "Page 1" }, { value: "nN", label: "1 / 12" }, { value: "pageof", label: "Page 1 of 12" }] },
      { key: "start", label: "Start at", type: "number", default: 1, min: 0, max: 100000 },
      { key: "size", label: "Size", type: "number", default: 10, min: 5, max: 48, suffix: "pt" },
      { key: "skipFirst", label: "Skip the first page", type: "switch", default: false },
    ],
    async runEach(f, ctx) {
      const doc = await loadPdfLib(f.path);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const pages = doc.getPages();
      const size = Number(ctx.opts.size) || 10;
      const start = Number(ctx.opts.start) || 0;
      const skip = ctx.opts.skipFirst ? 1 : 0;
      const total = pages.length - skip;
      pages.forEach((page, i) => {
        if (i < skip) return;
        const n = i - skip + start;
        const label = { n: `${n}`, page: `Page ${n}`, nN: `${n} / ${total}`, pageof: `Page ${n} of ${total}` }[ctx.opts.format as string]!;
        const frame = pageFrame(page);
        const { width, height } = frame;
        const w = font.widthOfTextAtSize(label, size);
        const pos = ctx.opts.pos as string;
        const margin = 28;
        const x = pos[1] === "l" ? margin : pos[1] === "r" ? width - margin - w : (width - w) / 2;
        const y = pos[0] === "t" ? height - margin : margin - size / 2;
        const at = frame.toUser(x, y);
        page.drawText(label, { x: at.x, y: at.y, size, font, color: rgb(0.2, 0.2, 0.2), rotate: degrees(at.angle) });
      });
      const out = await ctx.out(outName(f, "-numbered", "pdf"));
      await writeFile(out, await doc.save());
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "images-to-pdf",
    name: "Images to PDF",
    desc: "Turn photos and scans into a single PDF",
    cat: "PDF",
    icon: "Images",
    kind: "file",
    accept: IMAGE_EXT.filter((e) => e !== "gif").concat("gif"),
    batch: "all",
    minFiles: 1,
    ordered: true,
    keywords: "jpg to pdf scan photos combine",
    options: [
      { key: "size", label: "Page size", type: "seg", default: "fit", choices: [
        { value: "fit", label: "Fit image" }, { value: "a4", label: "A4" }, { value: "letter", label: "Letter" }] },
      { key: "margin", label: "Margin", type: "seg", default: "small", show: (o) => o.size !== "fit", choices: [
        { value: "none", label: "None" }, { value: "small", label: "Small" }, { value: "large", label: "Large" }] },
    ],
    async runAll(files, ctx) {
      const doc = await PDFDocument.create();
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const e = extOf(f.name);
        let bytes: Uint8Array;
        let kind: "jpg" | "png";
        const p = await probe(f.path).catch(() => null);
        if ((e === "jpg" || e === "jpeg") && p && p.rotation === 0) {
          bytes = await readFile(f.path); kind = "jpg";
        } else if (e === "png") {
          bytes = await readFile(f.path); kind = "png";
        } else {
          // HEIC/WebP/TIFF/rotated JPEG… → normalise to JPEG (or PNG when transparent)
          const alpha = !!p?.hasAlpha;
          const tmp = await ctx.tmp(`${stemOf(f.name)}.${alpha ? "png" : "jpg"}`);
          await ctx.ffmpeg(["-i", f.path, "-map", "0:v:0", ...(alpha ? ["-c:v", "png"] : ["-q:v", "2", "-pix_fmt", "yuvj444p"]), "-frames:v", "1", "-update", "1", tmp]);
          bytes = await readFile(tmp); kind = alpha ? "png" : "jpg";
        }
        const img = kind === "jpg" ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
        if (ctx.opts.size === "fit") {
          // 1 px = 0.75 pt keeps a 96-dpi feel; cap huge scans to A3-ish page sizes
          const k = Math.min(0.75, 1190 / Math.max(img.width, img.height));
          const page = doc.addPage([img.width * k, img.height * k]);
          page.drawImage(img, { x: 0, y: 0, width: img.width * k, height: img.height * k });
        } else {
          let [W, H] = ctx.opts.size === "a4" ? [595.28, 841.89] : [612, 792];
          if (img.width > img.height) [W, H] = [H, W];
          const m = { none: 0, small: 24, large: 56 }[ctx.opts.margin as string] ?? 24;
          const s = Math.min((W - 2 * m) / img.width, (H - 2 * m) / img.height);
          const page = doc.addPage([W, H]);
          page.drawImage(img, { x: (W - img.width * s) / 2, y: (H - img.height * s) / 2, width: img.width * s, height: img.height * s });
        }
        ctx.progress((i + 1) / files.length);
      }
      const out = await ctx.out(`${stemOf(files[0].name)}${files.length > 1 ? "-and-more" : ""}.pdf`);
      await writeFile(out, await doc.save());
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "pdf-to-images",
    name: "PDF to Images",
    desc: "Save every page of a PDF as a PNG or JPEG image",
    cat: "PDF",
    icon: "Images",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "pdf to jpg png pages render",
    options: [
      { key: "format", label: "Format", type: "seg", default: "png", choices: [{ value: "png", label: "PNG" }, { value: "jpg", label: "JPEG" }] },
      { key: "dpi", label: "Resolution", type: "seg", default: "150", choices: [
        { value: "72", label: "72 dpi" }, { value: "150", label: "150 dpi" }, { value: "300", label: "300 dpi" }] },
      { key: "pages", label: "Pages", type: "text", default: "", placeholder: "all pages, or e.g. 1, 3-5" },
    ],
    async runEach(f, ctx) {
      const pdf = await loadPdfJs(f.path);
      const sel = parsePages(ctx.opts.pages, pdf.numPages);
      const dir = await ctx.out(`${stemOf(f.name)}-pages`);
      await makeDir(dir);
      const scale = Number(ctx.opts.dpi) / 72;
      const jpg = ctx.opts.format === "jpg";
      for (let k = 0; k < sel.length; k++) {
        if (ctx.isCancelled()) break;
        const page = await pdf.getPage(sel[k]);
        const vp = page.getViewport({ scale });
        const canvas = new OffscreenCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
        const c2d = canvas.getContext("2d")!;
        c2d.fillStyle = "#fff";
        c2d.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: c2d as unknown as CanvasRenderingContext2D, viewport: vp }).promise;
        const blob = await canvas.convertToBlob({ type: jpg ? "image/jpeg" : "image/png", quality: 0.92 });
        const name = `${stemOf(f.name)} page ${String(sel[k]).padStart(String(pdf.numPages).length, "0")}.${jpg ? "jpg" : "png"}`;
        await writeFile(joinPath(dir, name), new Uint8Array(await blob.arrayBuffer()));
        page.cleanup();
        ctx.progress((k + 1) / sel.length);
      }
      await pdf.destroy();
      ctx.addOutput(dir);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "extract-text-pdf",
    name: "Extract Text from PDF",
    desc: "Save the text of a PDF as a plain text file",
    cat: "PDF",
    icon: "text",
    kind: "file",
    accept: PDF,
    batch: "each",
    keywords: "pdf to text txt copy",
    note: "Works for PDFs with selectable text. Scanned pages need OCR (coming in a later add-on).",
    options: [{ key: "separators", label: "Mark page breaks", type: "switch", default: true }],
    async runEach(f, ctx) {
      const pdf = await loadPdfJs(f.path);
      const parts: string[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        if (ctx.isCancelled()) break;
        const page = await pdf.getPage(i);
        const tc = await page.getTextContent();
        let s = "";
        for (const it of tc.items as any[]) {
          if (typeof it.str !== "string") continue;
          s += it.str;
          if (it.hasEOL) s += "\n";
        }
        parts.push((ctx.opts.separators ? `--- Page ${i} ---\n` : "") + s.replace(/[ \t]+\n/g, "\n").trim());
        page.cleanup();
        ctx.progress(i / pdf.numPages);
      }
      await pdf.destroy();
      if (ctx.isCancelled()) return; // don't write a truncated text file
      const text = parts.join("\n\n").trim();
      const empty = !text.replace(/--- Page \d+ ---/g, "").trim();
      if (empty) {
        ctx.addText(f.name, "(no selectable text found; this looks like a scanned PDF)");
        return;
      }
      const out = await ctx.out(outName(f, "", "txt"));
      await writeText(out, text + "\n");
      ctx.addOutput(out);
      ctx.addText(f.name, text.length > 20000 ? text.slice(0, 20000) + "\n…" : text);
    },
    network: "none",
    aliases: [],
  },
];
