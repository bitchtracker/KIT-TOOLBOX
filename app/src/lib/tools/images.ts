import { baseName, extOf, stemOf, readFile, writeFile, writeText, fileSize, movePath, ocrImage, ocrLanguages, ocrMaxDimension, optimizePng, pathExists, removeFile, stripMetadata } from "../backend";
import { parseExiftoolJson, parseWriteResult, READ_ARGS } from "../exiftoolview";
import { buildPresetArgs, HASH_ARGS, planStrip, readProblem, PRESETS, STRIP_EXT, summarizeStrip, verifyStrip, type Preset, type StripResult } from "../metastrip";
import { outName } from "../jobs.svelte";
import { probe, fmtBytes, IMAGE_EXT } from "../media";
import CompressImagesPreview from "../../components/CompressImagesPreview.svelte";
import type { InFile, RunCtx, ToolDef, Choice } from "../types";

const STILL_EXT = IMAGE_EXT.filter((e) => e !== "gif");
const one = ["-frames:v", "1", "-update", "1"];
/** Formats ffmpeg can write as stills. HEIC/HEIF can be read but not written. */
const WRITABLE = ["jpg", "png", "webp", "avif", "bmp", "tiff", "gif"];
const normExt = (e: string) => (e === "jpeg" || e === "jfif" ? "jpg" : e === "tif" ? "tiff" : e);
/** Output format when "keep format" is requested. */
export const sameFmt = (f: InFile) => {
  const e = normExt(extOf(f.name));
  return WRITABLE.includes(e) && e !== "gif" ? e : "jpg";
};

const jpegQ = (quality: number) =>
  quality >= 95 ? 2 : quality >= 90 ? 3 : quality >= 85 ? 4 : quality >= 80 ? 5 : quality >= 75 ? 6 : quality >= 70 ? 7 : quality >= 60 ? 9 : 12;

/** Filters + encoder args for writing a still image in `fmt`. */
export function encodeImage(fmt: string, quality: number): { pre: string[]; args: string[] } {
  switch (fmt) {
    case "jpg":
      // flatten transparency onto white, then encode
      return {
        pre: ["format=rgba", "split[_a][_b];[_a]drawbox=c=white:t=fill[_bg];[_bg][_b]overlay=format=auto", `format=${quality >= 90 ? "yuvj444p" : "yuvj420p"}`],
        args: ["-c:v", "mjpeg", "-q:v", String(jpegQ(quality))],
      };
    case "png": return { pre: [], args: ["-c:v", "png", "-compression_level", "9", "-pred", "mixed"] };
    case "webp": return { pre: [], args: ["-c:v", "libwebp", "-quality", String(quality), "-compression_level", "6"] };
    case "avif": return { pre: ["format=yuv420p"], args: ["-c:v", "libaom-av1", "-still-picture", "1", "-crf", String(Math.round(63 - quality * 0.5)), "-cpu-used", "6"] };
    case "bmp": return { pre: ["format=bgr24"], args: ["-c:v", "bmp"] };
    case "tiff": return { pre: [], args: ["-c:v", "tiff", "-compression_algo", "lzw"] };
    case "gif": return { pre: ["split[_a][_b];[_a]palettegen[_p];[_b][_p]paletteuse"], args: [] };
  }
  throw new Error(`Can't write ${fmt}`);
}

/** Run one ffmpeg still-image transform. `vf` = filters applied before encoding. */
async function imageOp(f: InFile, ctx: RunCtx, vf: string[], fmt: string, quality: number, out: string) {
  const enc = encodeImage(fmt, quality);
  const chain = [...vf, ...enc.pre].join(",");
  await ctx.ffmpeg(["-i", f.path, ...(chain ? ["-filter_complex", `[0:v:0]${chain}`] : ["-map", "0:v:0"]), ...enc.args, ...one, "-map_metadata", "-1", out]);
}

/** ExifTool's error lines in plain words. */
function friendlyExifError(e: string) {
  if (/format error|Not a valid|Corrupt|Truncated|Bad .* (header|segment|offset)|Error reading|unexpected end/i.test(e)) return `This file is damaged or not a valid image (${e}).`;
  if (/Unknown file type|file type not supported|Writing of .* files is not (yet )?supported/i.test(e)) return `This file type can't be written by ExifTool (${e}).`;
  if (/Error opening file|No such file|File not found/i.test(e)) return "The file could not be opened (moved, deleted or in use?).";
  if (/Permission denied|Error renaming|Error creating/i.test(e)) return `Windows denied access to the file or folder (${e}).`;
  return e;
}

/** Shown by the tools that re-encode through ffmpeg: it writes a clean file, no EXIF or colour profile is carried over. */
const REENCODE_NOTE = "The new file is re-encoded and carries no metadata: date taken, camera, copyright and the embedded colour profile are not kept.";

export const QUALITY = { small: 60, balanced: 78, high: 90 } as Record<string, number>;

const ocrChoices: Choice[] = [{ value: "", label: "Automatic (your Windows languages)" }];
export async function loadOcrLanguages() {
  try {
    for (const l of await ocrLanguages()) ocrChoices.push({ value: l.tag, label: l.name });
  } catch { /* OCR not available */ }
}

export const imageTools: ToolDef[] = [
  {
    id: "compress-images",
    name: "Compress Images",
    desc: "Make photos smaller without visible loss in quality",
    cat: "Images",
    icon: "compress",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "smaller reduce jpg png webp optimize",
    note: "Location and camera data are removed. PNGs are optimised losslessly unless you allow fewer colours.",
    preview: CompressImagesPreview,
    options: [
      { key: "quality", label: "Quality", type: "seg", default: "balanced", choices: [
        { value: "small", label: "Small" }, { value: "balanced", label: "Balanced" }, { value: "high", label: "High" }] },
      { key: "format", label: "Format", type: "select", default: "same", choices: [
        { value: "same", label: "Keep format (HEIC becomes JPEG)" }, { value: "jpg", label: "JPEG" }, { value: "webp", label: "WebP – smallest" }] },
      { key: "maxdim", label: "Max size", type: "select", default: "orig", choices: [
        { value: "orig", label: "Keep dimensions" }, { value: "3840", label: "3840 px" }, { value: "2560", label: "2560 px" },
        { value: "1920", label: "1920 px" }, { value: "1280", label: "1280 px" }, { value: "800", label: "800 px" }] },
      { key: "lossyPng", label: "PNG: allow fewer colours", type: "switch", default: false, help: "256-colour PNGs are much smaller; good for screenshots and graphics." },
    ],
    async runEach(f, ctx) {
      const fmt = ctx.opts.format === "same" ? sameFmt(f) : (ctx.opts.format as string);
      const q = QUALITY[ctx.opts.quality as string] ?? 78;
      const m = Number(ctx.opts.maxdim);
      const vf = m ? [`scale='min(${m},iw)':'min(${m},ih)':force_original_aspect_ratio=decrease:flags=lanczos`] : [];
      const out = await ctx.out(outName(f, "-compressed", fmt));
      if (fmt === "png") {
        let src = f.path;
        if (vf.length || ctx.opts.lossyPng) {
          src = await ctx.tmp(`${stemOf(f.name)}.png`);
          const pal = ctx.opts.lossyPng ? ["split[_a][_b];[_a]palettegen=max_colors=256:reserve_transparent=1[_p];[_b][_p]paletteuse=dither=sierra2_4a"] : [];
          await ctx.ffmpeg(["-i", f.path, "-filter_complex", `[0:v:0]${[...vf, ...pal].join(",") || "null"}`, "-c:v", "png", ...one, src]);
        }
        ctx.progress(0.5);
        await optimizePng(src, out, ctx.opts.quality === "high" ? 2 : 4, true);
      } else {
        await imageOp(f, ctx, vf, fmt, q, out);
      }
      const after = await fileSize(out);
      if (after >= f.size && normExt(extOf(f.name)) === fmt && !m) {
        // Not smaller than the original: keep the original pixels, but only when its metadata can be stripped
        // without re-encoding (jpg/png/webp). Otherwise the re-encoded file (already metadata-free) is the result.
        const stripped = ["jpg", "png", "webp"].includes(fmt) && (await stripMetadata(f.path, out).then(() => true, () => false));
        if (stripped) ctx.note(`${f.name} was already well compressed. Kept the original image without its location and camera data.`);
        else ctx.note(`${f.name} could not be made smaller; the re-encoded copy (${fmtBytes(after)} vs ${fmtBytes(f.size)}) is kept because it carries no location or camera data.`);
      }
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "convert-images",
    name: "Convert Images",
    desc: "Save photos as JPEG, PNG, WebP, AVIF, TIFF or BMP",
    cat: "Images",
    icon: "convert",
    kind: "file",
    accept: IMAGE_EXT,
    batch: "each",
    keywords: "heic to jpg png webp avif format",
    options: [
      { key: "format", label: "Format", type: "seg", default: "jpg", choices: [
        { value: "jpg", label: "JPEG" }, { value: "png", label: "PNG" }, { value: "webp", label: "WebP" },
        { value: "avif", label: "AVIF" }, { value: "tiff", label: "TIFF" }, { value: "bmp", label: "BMP" }] },
      { key: "quality", label: "Quality", type: "number", default: 90, min: 10, max: 100, step: 5, suffix: "%", show: (o) => ["jpg", "webp", "avif"].includes(o.format) },
    ],
    note: `Transparent areas become white in JPEG and BMP. Animated GIFs use their first frame. ${REENCODE_NOTE}`,
    async runEach(f, ctx) {
      const fmt = ctx.opts.format as string;
      const out = await ctx.out(outName(f, normExt(extOf(f.name)) === fmt ? "-converted" : "", fmt));
      await imageOp(f, ctx, [], fmt, Number(ctx.opts.quality) || 90, out);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "resize-images",
    name: "Resize Images",
    desc: "Scale photos by percentage, longest side or exact size",
    cat: "Images",
    icon: "resize",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "scale smaller dimensions pixels thumbnail",
    note: REENCODE_NOTE,
    options: [
      { key: "mode", label: "Resize by", type: "seg", default: "long", choices: [
        { value: "pct", label: "Percent" }, { value: "long", label: "Longest side" }, { value: "box", label: "Width × height" }] },
      { key: "pct", label: "Scale", type: "number", default: 50, min: 1, max: 400, step: 5, suffix: "%", show: (o) => o.mode === "pct" },
      { key: "long", label: "Longest side", type: "number", default: 1920, min: 16, max: 16384, step: 10, suffix: "px", show: (o) => o.mode === "long" },
      { key: "w", label: "Width", type: "number", default: 1080, min: 1, max: 16384, suffix: "px", show: (o) => o.mode === "box" },
      { key: "h", label: "Height", type: "number", default: 1080, min: 1, max: 16384, suffix: "px", show: (o) => o.mode === "box" },
      { key: "fit", label: "Fit", type: "seg", default: "inside", show: (o) => o.mode === "box", choices: [
        { value: "inside", label: "Keep proportions" }, { value: "fill", label: "Crop to fill" }, { value: "exact", label: "Stretch" }] },
      { key: "noUp", label: "Never enlarge", type: "switch", default: true },
    ],
    async runEach(f, ctx) {
      const o = ctx.opts;
      const noUp = !!o.noUp;
      let vf: string;
      if (o.mode === "pct") {
        const k = Number(o.pct) / 100;
        vf = `scale='max(1,${noUp ? `min(iw,iw*${k})` : `iw*${k}`})':-1:flags=lanczos`;
      } else if (o.mode === "long") {
        const L = Number(o.long);
        const lim = (x: string) => (noUp ? `min(${L},${x})` : `${L}`);
        vf = `scale='if(gte(iw,ih),${lim("iw")},-1)':'if(gte(iw,ih),-1,${lim("ih")})':flags=lanczos`;
      } else {
        const W = Number(o.w), H = Number(o.h);
        if (o.fit === "exact") vf = `scale=${W}:${H}:flags=lanczos`;
        else if (o.fit === "fill") vf = `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}`;
        else vf = `scale='${noUp ? `min(${W},iw)` : W}':'${noUp ? `min(${H},ih)` : H}':force_original_aspect_ratio=decrease:flags=lanczos`;
      }
      const fmt = sameFmt(f);
      const out = await ctx.out(outName(f, "-resized", fmt));
      await imageOp(f, ctx, [vf], fmt, 92, out);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "crop-images",
    name: "Crop Images",
    desc: "Crop photos to an aspect ratio or exact area",
    cat: "Images",
    icon: "crop",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "square 1:1 aspect ratio cut",
    note: REENCODE_NOTE,
    options: [
      { key: "aspect", label: "Aspect ratio", type: "select", default: "1:1", choices: [
        { value: "1:1", label: "1:1 – square" }, { value: "4:5", label: "4:5 – portrait" }, { value: "3:2", label: "3:2" }, { value: "2:3", label: "2:3" },
        { value: "4:3", label: "4:3" }, { value: "16:9", label: "16:9" }, { value: "9:16", label: "9:16 – story" }, { value: "custom", label: "Exact area (pixels)" }] },
      { key: "pos", label: "Keep", type: "seg", default: "center", show: (o) => o.aspect !== "custom", choices: [
        { value: "start", label: "Left / top" }, { value: "center", label: "Center" }, { value: "end", label: "Right / bottom" }] },
      { key: "cw", label: "Width", type: "number", default: 1000, min: 1, suffix: "px", show: (o) => o.aspect === "custom" },
      { key: "ch", label: "Height", type: "number", default: 1000, min: 1, suffix: "px", show: (o) => o.aspect === "custom" },
      { key: "cx", label: "From left", type: "number", default: 0, min: 0, suffix: "px", show: (o) => o.aspect === "custom" },
      { key: "cy", label: "From top", type: "number", default: 0, min: 0, suffix: "px", show: (o) => o.aspect === "custom" },
    ],
    async runEach(f, ctx) {
      const o = ctx.opts;
      let vf: string;
      if (o.aspect === "custom") {
        vf = `crop='min(${Number(o.cw)},iw-${Number(o.cx)})':'min(${Number(o.ch)},ih-${Number(o.cy)})':${Number(o.cx)}:${Number(o.cy)}`;
      } else {
        const [a, b] = String(o.aspect).split(":").map(Number);
        const k = o.pos === "start" ? 0 : o.pos === "end" ? 1 : 0.5;
        const r = a / b;
        vf = `crop='if(gt(iw/ih,${r}),ih*${r},iw)':'if(gt(iw/ih,${r}),ih,iw/${r})':'(iw-ow)*${k}':'(ih-oh)*${k}'`;
      }
      const fmt = sameFmt(f);
      const out = await ctx.out(outName(f, "-cropped", fmt));
      await imageOp(f, ctx, [vf], fmt, 93, out);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "rotate-images",
    name: "Rotate Images",
    desc: "Rotate or flip many photos at once",
    cat: "Images",
    icon: "rotate",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "turn flip mirror orientation",
    note: REENCODE_NOTE,
    options: [
      { key: "rot", label: "Rotation", type: "seg", default: "cw", choices: [
        { value: "cw", label: "90° right" }, { value: "ccw", label: "90° left" }, { value: "180", label: "180°" },
        { value: "hflip", label: "Mirror" }, { value: "vflip", label: "Flip" }] },
    ],
    async runEach(f, ctx) {
      const vf = { cw: "transpose=1", ccw: "transpose=2", "180": "hflip,vflip", hflip: "hflip", vflip: "vflip" }[ctx.opts.rot as string]!;
      const fmt = sameFmt(f);
      const out = await ctx.out(outName(f, "-rotated", fmt));
      await imageOp(f, ctx, [vf], fmt, 94, out);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "remove-metadata",
    name: "Bulk Remove Metadata",
    desc: "Remove all, personal (location, camera, dates) or only AI metadata from many photos",
    cat: "Images",
    icon: "x",
    kind: "file",
    accept: STRIP_EXT,
    batch: "each",
    folders: true,
    keywords: "bulk batch remove strip clean metadata exif gps location privacy camera date iptc xmp ai prompt stable diffusion comfyui midjourney c2pa exiftool",
    note: "Uses ExifTool: tags are removed without re-encoding, so pixels and quality stay identical. Every result is re-read and verified.",
    options: [
      { key: "preset", label: "Preset", type: "cards", default: "standard", choices: PRESETS },
      { key: "keepIcc", label: "Keep colour profile", type: "switch", default: true, show: (o) => o.preset === "all",
        help: "Recommended. Without the ICC profile, wide-gamut photos (Adobe RGB, Display P3) can look dull or shifted." },
      { key: "keepOrientation", label: "Keep orientation", type: "switch", default: true, show: (o) => o.preset === "all",
        help: "Without it, photos taken in portrait may show sideways." },
      { key: "overwrite", label: "Overwrite original files", type: "switch", default: false,
        help: "Off: cleaned copies go to the output folder and the originals stay untouched. On: files are changed in place and ExifTool keeps a backup next to each one (NAME.ext_original)." },
    ],
    inPlace: (o) => !!o.overwrite,
    summarize: (job, o) => summarizeStrip(
      job.files.map((f) => ({ name: f.name, status: f.status, error: f.error, result: f.data as StripResult | undefined })),
      job.outDir, !!o.overwrite, (o.preset ?? "standard") as Preset),
    async runEach(f, ctx) {
      const preset = (ctx.opts.preset ?? "standard") as Preset;
      const inPlace = !!ctx.opts.overwrite;
      const readMeta = async (p: string) => {
        const r = await ctx.exiftool([...READ_ARGS, ...HASH_ARGS, p], { timeout: 300, aiTags: true });
        const j = parseExiftoolJson(r.stdout || "[]");
        const problem = readProblem(j);
        if (problem) throw new Error(friendlyExifError(problem));
        return j;
      };
      ctx.status(`Reading ${f.name}`);
      const before = await readMeta(f.path);
      ctx.progress(0.25);
      const plan = planStrip(before.rows, preset, { keepIcc: ctx.opts.keepIcc !== false, keepOrientation: ctx.opts.keepOrientation !== false });
      let target = f.path;
      let warnings: string[] = [];
      const cleanup: string[] = [];
      try {
        if (!plan.args.length) {
          // nothing the preset removes: copies still get an (unchanged) file so the output set is complete
          if (!inPlace) {
            target = await ctx.out(outName(f, "-clean", extOf(f.name)));
            cleanup.push(target);
            await writeFile(target, await readFile(f.path));
          }
        } else {
          if (!inPlace) {
            target = await ctx.out(outName(f, "-clean", extOf(f.name)));
            cleanup.push(target, `${target}_exiftool_tmp`);
          } else cleanup.push(`${f.path}_exiftool_tmp`);
          ctx.status(`Removing metadata: ${f.name}`);
          const r = await ctx.exiftool(buildPresetArgs(f.path, plan, inPlace ? { overwrite: true } : { out: target }), { timeout: 600, aiTags: plan.aiConfig });
          const w = parseWriteResult(r.stdout, r.stderr, r.code);
          warnings = w.warnings;
          if (!w.ok) {
            throw new Error(w.errors[0] ? friendlyExifError(w.errors[0])
              : /\b(copied|unchanged)\b/.test(r.stdout) ? `ExifTool could not remove any of the selected metadata${w.warnings[0] ? `: ${w.warnings[0]}` : "."}`
              : "ExifTool could not write this file.");
          }
        }
        ctx.progress(0.7);
        ctx.status(`Verifying ${f.name}`);
        const after = await readMeta(target);
        const v = verifyStrip(before.rows, after.rows, plan, warnings);
        if (v.status === "failed") {
          if (inPlace && plan.args.length && v.imageUnchanged === false) {
            // put the original back: ExifTool kept it as NAME_original
            await removeFile(f.path).catch(() => {});
            await movePath(`${f.path}_original`, f.path).catch(() => {});
          }
          throw new Error(v.message);
        }
        cleanup.length = 0;
        ctx.progress(1);
        const extra = inPlace && plan.args.length ? ` · backup: ${baseName(f.path)}_original` : "";
        ctx.fileResult({ outcome: v.status === "ok" ? "ok" : "partial", detail: v.message + extra, data: v });
        if (!inPlace) ctx.addOutput(target);
      } finally {
        // failed or cancelled: no half-written copies or ExifTool temp files are left behind
        for (const c of cleanup) if (await pathExists(c).catch(() => false)) await removeFile(c).catch(() => {});
      }
    },
    network: "none",
    aliases: [],
  },
  {
    id: "images-to-gif",
    name: "Images to GIF",
    desc: "Turn a series of photos into an animated GIF",
    cat: "Images",
    icon: "gif",
    kind: "file",
    accept: STILL_EXT,
    batch: "all",
    minFiles: 2,
    ordered: true,
    keywords: "animation slideshow frames",
    options: [
      { key: "delay", label: "Time per image", type: "number", default: 0.5, min: 0.02, max: 10, step: 0.1, suffix: "sec" },
      { key: "width", label: "Width", type: "select", default: "600", choices: [
        { value: "320", label: "320 px" }, { value: "480", label: "480 px" }, { value: "600", label: "600 px" }, { value: "800", label: "800 px" }, { value: "1080", label: "1080 px" }] },
      { key: "loop", label: "Loop forever", type: "switch", default: true },
    ],
    async runAll(files, ctx) {
      const p0 = await probe(files[0].path);
      const W = Number(ctx.opts.width);
      const H = Math.max(2, Math.round(((p0.dispH || 1) / (p0.dispW || 1)) * W / 2) * 2);
      const d = Number(ctx.opts.delay) || 0.5;
      // One input per image (formats may differ), each flattened onto white and fitted into W×H.
      const args: string[] = [];
      const parts: string[] = [];
      files.forEach((f, i) => {
        args.push("-loop", "1", "-framerate", "10", "-t", String(d), "-i", f.path);
        parts.push(`[${i}:v]format=rgba,scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=white@0,split[f${i}][g${i}];[f${i}]drawbox=c=white:t=fill[w${i}];[w${i}][g${i}]overlay=format=auto,format=rgb24,setsar=1,fps=10[v${i}]`);
      });
      parts.push(`${files.map((_, i) => `[v${i}]`).join("")}concat=n=${files.length}:v=1:a=0,fps=${(1 / d).toFixed(4)},split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a`);
      const out = await ctx.out(`${stemOf(files[0].name)}-animation.gif`);
      await ctx.ffmpeg([...args, "-filter_complex", parts.join(";"), "-loop", ctx.opts.loop ? "0" : "-1", out], d * files.length);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "extract-text-images",
    name: "Text from Images",
    desc: "Recognise text in photos, screenshots and scans (OCR)",
    cat: "Images",
    icon: "text",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "ocr recognize copy text screenshot scan",
    note: "Uses the OCR engine built into Windows. Languages come from your Windows language settings.",
    options: [
      { key: "lang", label: "Language", type: "select", default: "", choices: ocrChoices },
      { key: "save", label: "Save as .txt files", type: "switch", default: true },
    ],
    async runEach(f, ctx) {
      const max = await ocrMaxDimension();
      const png = await ctx.tmp(`${stemOf(f.name)}.png`);
      // normalise every input (HEIC, WebP, rotated JPEG, huge scans) into a PNG the OCR engine accepts
      await ctx.ffmpeg(["-i", f.path, "-map", "0:v:0", "-vf", `scale='min(${max},iw)':'min(${max},ih)':force_original_aspect_ratio=decrease`, "-c:v", "png", ...one, png]);
      ctx.progress(0.4);
      const r = await ocrImage(png, ctx.opts.lang || undefined);
      ctx.progress(1);
      const text = r.text.trim();
      ctx.addText(f.name, text || "(no text found)");
      if (ctx.opts.save && text) {
        const out = await ctx.out(outName(f, "", "txt"));
        await writeText(out, text + "\n");
        ctx.addOutput(out);
      }
    },
    network: "none",
    aliases: ["ocr", "text recognition", "scan text"],
  },
];
