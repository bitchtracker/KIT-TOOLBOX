// Phase 2b: extra tools picked from the FMHY multi-tool sites (file tools that run on the bundled engines).
import Papa from "papaparse";
import ImageTracer from "imagetracerjs";
import {
  baseName, dirName, extOf, stemOf, engines, joinFiles, listDir, makeDir, readFile, readHead, readText, splitFile,
  writeFile, writeText, extractPdfImages, fileSize, movePath,
} from "../backend";
import { outName } from "../jobs.svelte";
import { probe, parseTime, fmtBytes, lastLines, filterPath, VIDEO_EXT, AUDIO_EXT, IMAGE_EXT } from "../media";
import { x264, aac, faststart } from "./video";
import { filterAudio } from "./audio";
import { encodeImage, sameFmt, QUALITY } from "./images";
import { soffice, ARCHIVES, CALC, sevenProgress } from "./docs";
import { canvasBytes, loadImagePath } from "../imaging";
import { buildIco } from "../ico";
import { decodeSubtitle, parseCues, retime, retimeAss, toSrt, toVtt, FPS } from "../subtitles";
import { detectType } from "../filetype";
import type { InFile, RunCtx, ToolDef } from "../types";

const STILL_EXT = IMAGE_EXT.filter((e) => e !== "gif");
const one = ["-frames:v", "1", "-update", "1"];
const FONTS: Record<string, string> = {
  arial: "arial.ttf", arialbd: "arialbd.ttf", segoe: "segoeui.ttf", segoebd: "segoeuib.ttf", impact: "impact.ttf", consolas: "consola.ttf", georgia: "georgia.ttf",
};
const fontPath = (k: string) => filterPath(`C:\\Windows\\Fonts\\${FONTS[k] ?? "arial.ttf"}`);
const hexColor = (c: string) => String(c || "#ffffff").replace("#", "0x");
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Temporary folder inside the job's temp area (removed after the job). */
async function tmpDir(ctx: RunCtx, name: string) {
  const d = await ctx.tmp(name);
  await makeDir(d);
  return d;
}

/** Output folder named after the input (e.g. "clip-parts"). */
async function outFolder(ctx: RunCtx, name: string) {
  const d = await ctx.out(name);
  await makeDir(d);
  return d;
}

/** Decode any image ffmpeg can read (HEIC, AVIF, rotated JPEG…) to an upright PNG and load it for canvas work. */
async function loadUpright(f: InFile | string, ctx: RunCtx, maxDim = 0): Promise<HTMLImageElement> {
  const path = typeof f === "string" ? f : f.path;
  const tmp = await ctx.tmp(`${stemOf(baseName(path))}.png`);
  const vf = maxDim ? [`scale='min(${maxDim},iw)':'min(${maxDim},ih)':force_original_aspect_ratio=decrease`] : [];
  await ctx.ffmpeg(["-i", path, ...(vf.length ? ["-vf", vf.join(",")] : []), ...one, "-c:v", "png", tmp]);
  return loadImagePath(tmp);
}

async function saveCanvasTo(c: HTMLCanvasElement, ctx: RunCtx, name: string, fmt: "png" | "jpg" | "webp", q = 0.92) {
  const out = await ctx.out(name);
  await writeFile(out, await canvasBytes(c, fmt, q));
  ctx.addOutput(out);
  return out;
}

const SIZE_CHOICES = [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }];

// =====================================================================================
// VIDEO
// =====================================================================================
const videoTools: ToolDef[] = [
  {
    id: "compress-to-size",
    name: "Compress to Size",
    desc: "Make a video fit a size limit, like Discord's 10 MB or email's 25 MB",
    cat: "Video",
    icon: "compress",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "target size mb discord email whatsapp limit fit two-pass bitrate",
    options: [
      { key: "target", label: "Target size", type: "seg", default: "10", choices: [
        { value: "10", label: "10 MB (Discord)" }, { value: "25", label: "25 MB (email)" }, { value: "50", label: "50 MB" }, { value: "100", label: "100 MB" }, { value: "custom", label: "Custom" }] },
      { key: "custom", label: "Size", type: "number", default: 16, min: 1, max: 4000, step: 1, suffix: "MB", show: (o) => o.target === "custom" },
      { key: "audio", label: "Audio", type: "seg", default: "96k", choices: [{ value: "64k", label: "Low" }, { value: "96k", label: "Normal" }, { value: "160k", label: "High" }, { value: "none", label: "Remove" }] },
    ],
    note: "Uses two passes so the result lands just under the limit. Resolution is lowered automatically when needed.",
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo || !(p.duration > 0)) throw new Error("No video stream with a known length found.");
      const mb = ctx.opts.target === "custom" ? Number(ctx.opts.custom) : Number(ctx.opts.target);
      if (f.size && f.size <= mb * 1e6 * 0.98) ctx.note(`${f.name} was already under ${mb} MB; it was re-encoded anyway.`);
      const audioK = ctx.opts.audio === "none" || !p.hasAudio ? 0 : parseInt(ctx.opts.audio);
      // 1 MB = 1,000,000 bytes (what Discord/mail clients count); keep 4% for container overhead
      const totalK = (mb * 1e6 * 8 * 0.96) / 1000 / p.duration;
      const videoK = Math.floor(totalK - audioK);
      if (videoK < 60) throw new Error(`This video is too long to fit in ${mb} MB with watchable quality (${Math.round(totalK)} kb/s available). Trim it first or pick a bigger size.`);
      // pick a resolution that suits the bitrate
      const short = Math.min(p.dispW, p.dispH);
      const cap = videoK < 400 ? 360 : videoK < 900 ? 480 : videoK < 2000 ? 720 : videoK < 4500 ? 1080 : 0;
      const vf = cap && short > cap ? [p.dispW >= p.dispH ? `scale=-2:${cap}` : `scale=${cap}:-2`] : [];
      const dir = await tmpDir(ctx, "pass");
      const log = `${dir}\\x264`;
      const common = ["-map", "0:v:0", ...(vf.length ? ["-vf", vf.join(",")] : []), "-c:v", "libx264", "-preset", "medium", "-b:v", `${videoK}k`, "-maxrate", `${Math.round(videoK * 1.5)}k`, "-bufsize", `${videoK * 2}k`, "-pix_fmt", "yuv420p", "-passlogfile", log];
      ctx.status("Pass 1 of 2…");
      await ctx.ffmpeg(["-i", f.path, ...common, "-pass", "1", "-an", "-f", "null", "NUL"], p.duration, [0, 0.45]);
      ctx.status("Pass 2 of 2…");
      const out = await ctx.out(outName(f, `-${mb}MB`, "mp4"));
      await ctx.ffmpeg(["-i", f.path, ...common, "-pass", "2", ...(audioK ? ["-map", "0:a:0", ...aac(`${audioK}k`)] : ["-an"]), ...faststart, out], p.duration, [0.45, 1]);
      const size = await fileSize(out);
      if (size > mb * 1e6) ctx.note(`${baseName(out)} came out at ${fmtBytes(size)}, slightly over ${mb} MB. Try a smaller target.`);
      if (vf.length) ctx.note(`Resolution lowered to ${cap}p to keep it sharp at this size.`);
      ctx.addOutput(out);
    },
  },
  {
    id: "split-video",
    name: "Split Video",
    desc: "Cut a video into equal parts, pieces of a set length, or at chosen times",
    cat: "Video",
    icon: "trim",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "split cut parts segments chunks pieces stories status 30 seconds",
    options: [
      { key: "mode", label: "Split", type: "seg", default: "length", choices: [{ value: "length", label: "Every…" }, { value: "parts", label: "Into equal parts" }, { value: "times", label: "At times" }] },
      { key: "length", label: "Part length", type: "number", default: 30, min: 1, max: 36000, step: 1, suffix: "s", show: (o) => o.mode === "length", help: "30 s fits WhatsApp status / Instagram stories." },
      { key: "parts", label: "Number of parts", type: "number", default: 2, min: 2, max: 100, step: 1, show: (o) => o.mode === "parts" },
      { key: "times", label: "Cut at", type: "text", default: "", placeholder: "1:30, 4:00, 10:15", show: (o) => o.mode === "times" },
      { key: "exact", label: "Exact cuts", type: "switch", default: true, help: "Re-encodes so every cut is frame-exact. Off = instant, but cuts snap to the nearest keyframe." },
    ],
    validate: (_f, o) => (o.mode === "times" && !String(o.times ?? "").trim() ? "Enter the times to cut at." : null),
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!(p.duration > 0)) throw new Error("Could not read the video's length.");
      let cuts: number[] = [];
      if (ctx.opts.mode === "length") {
        const L = Number(ctx.opts.length);
        for (let t = L; t < p.duration - 0.2; t += L) cuts.push(t);
      } else if (ctx.opts.mode === "parts") {
        const n = Number(ctx.opts.parts);
        for (let i = 1; i < n; i++) cuts.push((p.duration * i) / n);
      } else {
        cuts = String(ctx.opts.times).split(/[,;\s]+/).filter(Boolean).map((t) => parseTime(t) ?? 0).filter((t) => t > 0 && t < p.duration).sort((a, b) => a - b);
      }
      if (!cuts.length) throw new Error("Nothing to split: the video is shorter than one part.");
      const ext = ["mp4", "mov", "mkv", "webm"].includes(extOf(f.name)) && !ctx.opts.exact ? extOf(f.name) : "mp4";
      const dir = await outFolder(ctx, `${stemOf(f.name)}-parts`);
      const bounds = [0, ...cuts, p.duration];
      for (let i = 0; i < bounds.length - 1; i++) {
        const s = bounds[i], len = bounds[i + 1] - bounds[i];
        const out = `${dir}\\${stemOf(f.name)}-part${String(i + 1).padStart(3, "0")}.${ext}`;
        const enc = ctx.opts.exact ? [...x264(20), ...(p.hasAudio ? aac("160k") : [])] : ["-c", "copy", "-avoid_negative_ts", "make_zero"];
        ctx.status(`Part ${i + 1} of ${bounds.length - 1}…`);
        await ctx.ffmpeg(["-ss", s.toFixed(3), "-i", f.path, "-t", len.toFixed(3), "-map", "0:v:0", "-map", "0:a:0?", ...enc, ...(ext === "mp4" || ext === "mov" ? faststart : []), out],
          len, [i / (bounds.length - 1), (i + 1) / (bounds.length - 1)]);
      }
      if (!ctx.opts.exact) ctx.note("Fast mode cuts at the nearest keyframe, so parts can be a little longer or shorter.");
      const n = (await listDir(dir)).length;
      ctx.note(`${f.name}: ${n} parts.`);
      ctx.addOutput(dir);
    },
  },
  {
    id: "stabilize-video",
    name: "Stabilize Video",
    desc: "Smooth out shaky phone and action-cam footage",
    cat: "Video",
    icon: "Video",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "stabilize stabilise shaky shake steady deshake gopro vidstab smooth",
    options: [
      { key: "strength", label: "Smoothing", type: "seg", default: "medium", choices: [{ value: "low", label: "Light" }, { value: "medium", label: "Medium" }, { value: "high", label: "Strong" }] },
      { key: "edges", label: "Moving edges", type: "seg", default: "zoom", choices: [{ value: "zoom", label: "Zoom in to hide" }, { value: "black", label: "Keep (black borders)" }] },
    ],
    note: "Analyses the motion first, then corrects it. Takes about twice as long as a normal conversion.",
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo) throw new Error("No video stream found.");
      const [shaky, smooth] = ({ low: [4, 10], medium: [6, 20], high: [9, 40] } as Record<string, number[]>)[ctx.opts.strength as string] ?? [6, 20];
      const dir = await tmpDir(ctx, "vidstab");
      const trf = filterPath(`${dir}\\motion.trf`);
      ctx.status("Analysing motion…");
      await ctx.ffmpeg(["-i", f.path, "-map", "0:v:0", "-vf", `vidstabdetect=shakiness=${shaky}:accuracy=15:result=${trf}`, "-f", "null", "NUL"], p.duration, [0, 0.45]);
      ctx.status("Stabilizing…");
      const zoom = ctx.opts.edges === "zoom" ? "optzoom=1:zoomspeed=0.2" : "optzoom=0:crop=black";
      const out = await ctx.out(outName(f, "-stabilized", "mp4"));
      await ctx.ffmpeg(["-i", f.path, "-map", "0:v:0", "-map", "0:a:0?", "-vf", `vidstabtransform=input=${trf}:smoothing=${smooth}:${zoom},unsharp=5:5:0.8:3:3:0.4`,
        ...x264(20), "-c:a", "copy", ...faststart, out], p.duration, [0.45, 1]);
      ctx.addOutput(out);
    },
  },
  {
    id: "loop-video",
    name: "Loop Video",
    desc: "Repeat a clip several times, to a set length, or as a boomerang",
    cat: "Video",
    icon: "reverse",
    kind: "file",
    accept: [...VIDEO_EXT, "gif"],
    batch: "each",
    keywords: "loop repeat boomerang forward backward ping pong replay",
    options: [
      { key: "mode", label: "Loop", type: "seg", default: "times", choices: [{ value: "times", label: "Number of times" }, { value: "length", label: "Until length" }, { value: "boomerang", label: "Boomerang" }] },
      { key: "times", label: "Play", type: "number", default: 3, min: 2, max: 100, step: 1, suffix: "×", show: (o) => o.mode !== "length" },
      { key: "length", label: "Total length", type: "time", default: "1:00", placeholder: "1:00", show: (o) => o.mode === "length" },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo || !(p.duration > 0)) throw new Error("No video with a known length found.");
      const gif = extOf(f.name) === "gif";
      const out = await ctx.out(outName(f, ctx.opts.mode === "boomerang" ? "-boomerang" : "-loop", "mp4"));
      const evenScale = "scale=trunc(iw/2)*2:trunc(ih/2)*2";
      if (ctx.opts.mode === "boomerang") {
        if (p.duration > 60) throw new Error("Boomerang works with clips up to 60 seconds.");
        const n = Number(ctx.opts.times);
        const total = p.duration * 2 * n;
        await ctx.ffmpeg(["-i", f.path, "-filter_complex", `[0:v:0]${evenScale},split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1:a=0,loop=loop=${n - 1}:size=32767:start=0,format=yuv420p[v]`,
          "-map", "[v]", "-an", ...x264(20), ...faststart, out], total);
        if (p.hasAudio) ctx.note("Boomerang videos have no sound.");
      } else {
        const total = ctx.opts.mode === "length" ? parseTime(ctx.opts.length) ?? 60 : p.duration * Number(ctx.opts.times);
        const loops = ctx.opts.mode === "length" ? -1 : Number(ctx.opts.times) - 1;
        // stream copy where possible (instant); GIFs need encoding
        const enc = gif ? ["-vf", `${evenScale},format=yuv420p`, ...x264(20)] : ["-c", "copy"];
        await ctx.ffmpeg(["-stream_loop", String(loops), "-i", f.path, "-map", "0:v:0", "-map", "0:a:0?", "-t", total.toFixed(3), ...enc, ...faststart, out], total);
      }
      ctx.addOutput(out);
    },
  },
  {
    id: "gif-to-video",
    name: "GIF to MP4",
    desc: "Turn animated GIFs and WebPs into small MP4 or WebM videos",
    cat: "Video",
    icon: "convert",
    kind: "file",
    accept: ["gif", "webp"],
    batch: "each",
    keywords: "gif mp4 webm convert animated smaller video",
    options: [
      { key: "format", label: "Format", type: "seg", default: "mp4", choices: [{ value: "mp4", label: "MP4" }, { value: "webm", label: "WebM" }] },
      { key: "repeat", label: "Repeat", type: "number", default: 1, min: 1, max: 50, step: 1, suffix: "×", help: "Short GIFs can be repeated so the video plays longer." },
      { key: "bg", label: "Transparent areas", type: "color", default: "#ffffff" },
    ],
    note: "Videos are usually 5–20× smaller than the GIF.",
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo) throw new Error("This file has no animation frames ffmpeg can read.");
      const W = even(p.width), H = even(p.height);
      const graph = `color=c=${hexColor(ctx.opts.bg)}:s=${W}x${H}[bg];[0:v:0]scale=${W}:${H},format=rgba[fg];[bg][fg]overlay=shortest=1,format=yuv420p[v]`;
      const webm = ctx.opts.format === "webm";
      const out = await ctx.out(outName(f, "", ctx.opts.format));
      const reps = Number(ctx.opts.repeat) || 1;
      await ctx.ffmpeg(["-stream_loop", String(reps - 1), "-i", f.path, "-filter_complex", graph, "-map", "[v]", "-an",
        ...(webm ? ["-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-row-mt", "1"] : [...x264(22), ...faststart]), out], p.duration * reps);
      ctx.addOutput(out);
    },
  },
  {
    id: "add-text-video",
    name: "Add Text to Video",
    desc: "Put a title, caption or label on a video, for all of it or a time range",
    cat: "Video",
    icon: "text",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "text title caption label overlay drawtext lower third meme",
    options: [
      { key: "text", label: "Text", type: "text", default: "", placeholder: "Your text (use \\n for a new line)" },
      { key: "pos", label: "Position", type: "select", default: "bottom", choices: [
        { value: "top", label: "Top" }, { value: "center", label: "Center" }, { value: "bottom", label: "Bottom" },
        { value: "tl", label: "Top left" }, { value: "tr", label: "Top right" }, { value: "bl", label: "Bottom left" }, { value: "br", label: "Bottom right" }] },
      { key: "size", label: "Size", type: "seg", default: "m", choices: SIZE_CHOICES },
      { key: "font", label: "Font", type: "select", default: "arialbd", choices: [
        { value: "arialbd", label: "Arial Bold" }, { value: "arial", label: "Arial" }, { value: "segoebd", label: "Segoe UI Bold" }, { value: "segoe", label: "Segoe UI" },
        { value: "impact", label: "Impact (meme)" }, { value: "georgia", label: "Georgia" }, { value: "consolas", label: "Consolas" }] },
      { key: "color", label: "Color", type: "color", default: "#ffffff" },
      { key: "style", label: "Style", type: "seg", default: "outline", choices: [{ value: "outline", label: "Outline" }, { value: "box", label: "Box behind" }, { value: "plain", label: "Plain" }] },
      { key: "start", label: "Show from", type: "time", default: "", placeholder: "start" },
      { key: "end", label: "Until", type: "time", default: "", placeholder: "end" },
    ],
    validate: (_f, o) => (String(o.text ?? "").trim() ? null : "Enter the text to show."),
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo) throw new Error("No video stream found.");
      const o = ctx.opts;
      const textFile = await ctx.tmp("text.txt");
      await writeText(textFile, String(o.text).replace(/\\n/g, "\n"));
      const fs = Math.round(p.dispH * (({ s: 0.045, m: 0.07, l: 0.11 } as Record<string, number>)[o.size as string] ?? 0.07));
      const m = Math.round(Math.min(p.dispW, p.dispH) * 0.05);
      const xy: Record<string, [string, string]> = {
        top: ["(w-tw)/2", `${m}`], center: ["(w-tw)/2", "(h-th)/2"], bottom: ["(w-tw)/2", `h-th-${m}`],
        tl: [`${m}`, `${m}`], tr: [`w-tw-${m}`, `${m}`], bl: [`${m}`, `h-th-${m}`], br: [`w-tw-${m}`, `h-th-${m}`],
      };
      const [x, y] = xy[o.pos as string] ?? xy.bottom;
      const style = o.style === "box" ? `:box=1:boxcolor=black@0.55:boxborderw=${Math.round(fs * 0.35)}`
        : o.style === "outline" ? `:borderw=${Math.max(2, Math.round(fs / 14))}:bordercolor=black` : "";
      const a = parseTime(o.start), b = parseTime(o.end);
      const enable = a !== null || b !== null ? `:enable='between(t,${a ?? 0},${b ?? 1e9})'` : "";
      const vf = `drawtext=fontfile=${fontPath(o.font)}:textfile=${filterPath(textFile)}:expansion=none:fontsize=${fs}:fontcolor=${hexColor(o.color)}:line_spacing=${Math.round(fs * 0.2)}:text_align=C:x=${x}:y=${y}${style}${enable}`;
      const out = await ctx.out(outName(f, "-text", "mp4"));
      await ctx.ffmpeg(["-i", f.path, "-map", "0:v:0", "-map", "0:a:0?", "-vf", vf, ...x264(20), "-c:a", "copy", ...faststart, out], p.duration);
      ctx.addOutput(out);
    },
  },
  {
    id: "photos-to-slideshow",
    name: "Photos to Slideshow",
    desc: "Make a video from photos, with fades and background music",
    cat: "Video",
    icon: "Images",
    kind: "file",
    accept: STILL_EXT,
    batch: "all",
    minFiles: 1,
    ordered: true,
    keywords: "slideshow photos pictures video music montage memories fade",
    options: [
      { key: "seconds", label: "Each photo", type: "number", default: 3, min: 0.5, max: 60, step: 0.5, suffix: "s" },
      { key: "transition", label: "Transition", type: "seg", default: "fade", choices: [{ value: "none", label: "Cut" }, { value: "fade", label: "Crossfade" }, { value: "slide", label: "Slide" }] },
      { key: "size", label: "Video size", type: "select", default: "1920x1080", choices: [
        { value: "1920x1080", label: "1080p landscape" }, { value: "1280x720", label: "720p landscape" }, { value: "1080x1920", label: "Portrait 9:16 (stories)" }, { value: "1080x1080", label: "Square" }] },
      { key: "fit", label: "Photos that don't fit", type: "seg", default: "blur", choices: [{ value: "blur", label: "Blurred background" }, { value: "pad", label: "Black bars" }, { value: "fill", label: "Fill (crop)" }] },
      { key: "music", label: "Music (optional)", type: "file", default: "", accept: AUDIO_EXT },
    ],
    note: "Photos play in the order of the list; drag them to reorder.",
    async runAll(files, ctx) {
      const o = ctx.opts;
      const [W, H] = String(o.size).split("x").map(Number);
      const D = Number(o.seconds);
      const T = o.transition === "none" || files.length < 2 ? 0 : Math.min(1, D / 3);
      const args: string[] = [];
      // decode every photo to an upright PNG first (HEIC/AVIF can't be looped directly; EXIF rotation applied)
      for (let i = 0; i < files.length; i++) {
        ctx.status(`Preparing ${files[i].name}…`);
        const png = await ctx.tmp(`slide-${i}.png`);
        await ctx.ffmpeg(["-i", files[i].path, "-vf", "scale='min(3840,iw)':'min(3840,ih)':force_original_aspect_ratio=decrease", ...one, "-c:v", "png", png]);
        args.push("-loop", "1", "-framerate", "30", "-t", (D + T).toFixed(3), "-i", png);
      }
      ctx.status("Making the video…");
      const parts: string[] = [];
      files.forEach((_f, i) => {
        const fitted = o.fit === "fill"
          ? `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`
          : o.fit === "pad"
            ? `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`
            : `[${i}:v]split[_a${i}][_b${i}];[_a${i}]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=8:2,scale=${W}:${H}[_bg${i}];[_b${i}]scale=${W}:${H}:force_original_aspect_ratio=decrease[_fg${i}];[_bg${i}][_fg${i}]overlay=(W-w)/2:(H-h)/2`;
        parts.push(`${fitted},setsar=1,fps=30,format=yuv420p[s${i}]`);
      });
      let last = "s0";
      if (T > 0) {
        const kind = o.transition === "slide" ? "slideleft" : "fade";
        for (let i = 1; i < files.length; i++) {
          // every clip lasts D+T and overlaps the next by T, so clip i starts at i*D
          parts.push(`[${last}][s${i}]xfade=transition=${kind}:duration=${T.toFixed(3)}:offset=${(i * D).toFixed(3)}[x${i}]`);
          last = `x${i}`;
        }
      } else if (files.length > 1) {
        parts.push(`${files.map((_f, i) => `[s${i}]`).join("")}concat=n=${files.length}:v=1:a=0[cat]`);
        last = "cat";
      }
      const total = files.length * D + T;
      const music = o.music ? ["-stream_loop", "-1", "-i", o.music] : [];
      const ai = files.length;
      if (o.music) parts.push(`[${ai}:a]afade=t=out:st=${Math.max(0, total - 2).toFixed(3)}:d=2[a]`);
      const out = await ctx.out(`Slideshow.mp4`);
      await ctx.ffmpeg([...args, ...music, "-filter_complex", parts.join(";"), "-map", `[${last}]`, ...(o.music ? ["-map", "[a]", ...aac("192k")] : []),
        "-t", total.toFixed(3), ...x264(21), "-r", "30", ...faststart, out], total);
      ctx.addOutput(out);
    },
  },
  {
    id: "subtitle-tools",
    name: "Subtitle Tools",
    desc: "Shift, sync and convert subtitles between SRT, VTT and ASS",
    cat: "Video",
    icon: "text",
    kind: "file",
    accept: ["srt", "vtt", "ass", "ssa"],
    batch: "each",
    keywords: "subtitles srt vtt ass sync shift delay offset timing fps convert captions",
    options: [
      { key: "to", label: "Save as", type: "seg", default: "same", choices: [{ value: "same", label: "Same format" }, { value: "srt", label: "SRT" }, { value: "vtt", label: "VTT" }, { value: "ass", label: "ASS" }] },
      { key: "shift", label: "Shift by", type: "number", default: 0, min: -36000, max: 36000, step: 0.1, suffix: "s", help: "Positive = subtitles appear later, negative = earlier." },
      { key: "fps", label: "Frame-rate fix", type: "select", default: "none", choices: [
        { value: "none", label: "None" },
        ...FPS.flatMap((a) => FPS.filter((b) => b !== a).map((b) => ({ value: `${a}>${b}`, label: `${a} → ${b} fps` }))),
      ], help: "For subtitles that drift more and more out of sync." },
    ],
    async runEach(f, ctx) {
      const inExt = extOf(f.name) === "ssa" ? "ass" : extOf(f.name);
      const to = ctx.opts.to === "same" ? inExt : ctx.opts.to;
      const shift = Number(ctx.opts.shift) || 0;
      const [a, b] = ctx.opts.fps === "none" ? [1, 1] : String(ctx.opts.fps).split(">").map(Number);
      const factor = a / b;
      const text = decodeSubtitle(await readFile(f.path));
      const out = await ctx.out(`${stemOf(f.name)}${shift || factor !== 1 ? "-synced" : ""}.${to}`);
      if (inExt === "ass") {
        const timed = retimeAss(text, shift, factor);
        if (to === "ass") await writeText(out, timed);
        else {
          const tmp = await ctx.tmp("in.ass");
          await writeText(tmp, timed);
          await ctx.ffmpeg(["-i", tmp, "-c:s", to === "vtt" ? "webvtt" : "srt", out]);
          ctx.note("Styling (fonts, colours, positions) can't be kept outside ASS.");
        }
      } else {
        const cues = retime(parseCues(text), shift, factor);
        if (!cues.length) throw new Error("No subtitle lines found in this file.");
        if (to === "srt") await writeText(out, toSrt(cues));
        else if (to === "vtt") await writeText(out, toVtt(cues));
        else {
          const tmp = await ctx.tmp("in.srt");
          await writeText(tmp, toSrt(cues));
          await ctx.ffmpeg(["-i", tmp, "-c:s", "ass", out]);
        }
        ctx.note(`${f.name}: ${cues.length} lines.`);
      }
      ctx.addOutput(out);
    },
  },
];

// =====================================================================================
// AUDIO
// =====================================================================================
const AUDIOISH = [...AUDIO_EXT, ...VIDEO_EXT];
const audioTools: ToolDef[] = [
  {
    id: "change-pitch",
    name: "Change Pitch",
    desc: "Make voices or music higher or lower without changing the speed",
    cat: "Audio",
    icon: "music",
    kind: "file",
    accept: AUDIOISH,
    batch: "each",
    keywords: "pitch key transpose semitone higher lower chipmunk deep voice karaoke",
    options: [
      { key: "semitones", label: "Shift", type: "number", default: 2, min: -12, max: 12, step: 0.5, suffix: "semitones" },
      { key: "formant", label: "Keep voice natural", type: "switch", default: true, help: "Preserves the voice's character (no chipmunk effect)." },
    ],
    validate: (_f, o) => (Number(o.semitones) === 0 ? "Choose a shift other than 0." : null),
    async runEach(f, ctx) {
      const ratio = Math.pow(2, Number(ctx.opts.semitones) / 12).toFixed(6);
      const s = Number(ctx.opts.semitones);
      await filterAudio(f, ctx, `rubberband=pitch=${ratio}:pitchq=quality${ctx.opts.formant ? ":formant=preserved" : ""}`, `-pitch${s > 0 ? "+" : ""}${s}`);
    },
  },
  {
    id: "reverse-audio",
    name: "Reverse Audio",
    desc: "Play sound backwards",
    cat: "Audio",
    icon: "reverse",
    kind: "file",
    accept: AUDIO_EXT,
    batch: "each",
    keywords: "reverse backwards backmasking",
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (p.duration > 3600) throw new Error("Reversing works for files up to 1 hour.");
      await filterAudio(f, ctx, "areverse", "-reversed");
    },
  },
  {
    id: "fade-audio",
    name: "Fade In / Out",
    desc: "Smoothly fade the start and end of songs and recordings",
    cat: "Audio",
    icon: "volume",
    kind: "file",
    accept: AUDIOISH,
    batch: "each",
    keywords: "fade in out ending smooth volume intro outro",
    options: [
      { key: "fin", label: "Fade in", type: "number", default: 2, min: 0, max: 60, step: 0.5, suffix: "s" },
      { key: "fout", label: "Fade out", type: "number", default: 3, min: 0, max: 60, step: 0.5, suffix: "s" },
    ],
    validate: (_f, o) => (Number(o.fin) <= 0 && Number(o.fout) <= 0 ? "Set a fade-in or fade-out length." : null),
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const fin = Number(ctx.opts.fin), fout = Number(ctx.opts.fout);
      if (fin + fout > p.duration) throw new Error(`The fades (${fin + fout} s) are longer than the file (${p.duration.toFixed(1)} s).`);
      const chain = [fin > 0 ? `afade=t=in:st=0:d=${fin}` : "", fout > 0 ? `afade=t=out:st=${(p.duration - fout).toFixed(3)}:d=${fout}` : ""].filter(Boolean);
      await filterAudio(f, ctx, chain.join(","), "-faded");
    },
  },
  {
    id: "make-ringtone",
    name: "Make Ringtone",
    desc: "Cut the best part of a song into an iPhone or Android ringtone",
    cat: "Audio",
    icon: "Audio",
    kind: "file",
    accept: AUDIOISH,
    batch: "each",
    keywords: "ringtone iphone m4r android notification alarm sound",
    options: [
      { key: "start", label: "Start at", type: "time", default: "0:00", placeholder: "0:45" },
      { key: "length", label: "Length", type: "number", default: 30, min: 3, max: 40, step: 1, suffix: "s", help: "iPhone ringtones can be up to 40 seconds." },
      { key: "phone", label: "For", type: "seg", default: "both", choices: [{ value: "iphone", label: "iPhone (.m4r)" }, { value: "android", label: "Android (.mp3)" }, { value: "both", label: "Both" }] },
      { key: "fade", label: "Fade in and out", type: "switch", default: true },
    ],
    note: "iPhone: drag the .m4r onto your phone in Apple Devices / Finder (or iTunes) under Tones.",
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasAudio) throw new Error("No audio found in this file.");
      const start = parseTime(ctx.opts.start) ?? 0;
      if (start >= p.duration) throw new Error(`Start time is after the end (${p.duration.toFixed(1)} s).`);
      const len = Math.min(Number(ctx.opts.length), p.duration - start);
      const af = ctx.opts.fade ? `afade=t=in:d=1,afade=t=out:st=${Math.max(0, len - 1.5).toFixed(3)}:d=1.5` : "anull";
      const base = ["-ss", start.toFixed(3), "-t", len.toFixed(3), "-i", f.path, "-map", "0:a:0", "-af", af, "-map_metadata", "-1"];
      const phones = ctx.opts.phone === "both" ? ["iphone", "android"] : [ctx.opts.phone];
      for (const ph of phones) {
        const out = await ctx.out(`${stemOf(f.name)} ringtone.${ph === "iphone" ? "m4r" : "mp3"}`);
        await ctx.ffmpeg([...base, ...(ph === "iphone" ? ["-c:a", "aac", "-b:a", "256k", "-f", "ipod"] : ["-c:a", "libmp3lame", "-b:a", "192k"]), out], len);
        ctx.addOutput(out);
      }
    },
  },
];

// =====================================================================================
// IMAGES
// =====================================================================================
const imageTools: ToolDef[] = [
  {
    id: "gif-tools",
    name: "GIF Tools",
    desc: "Compress, resize, speed up, reverse or split animated GIFs",
    cat: "Images",
    icon: "Images",
    kind: "file",
    accept: ["gif", "webp"],
    batch: "each",
    keywords: "gif compress optimize smaller resize speed reverse frames split animated",
    options: [
      { key: "action", label: "Do", type: "select", default: "compress", choices: [
        { value: "compress", label: "Compress" }, { value: "resize", label: "Resize" }, { value: "speed", label: "Change speed" },
        { value: "reverse", label: "Reverse" }, { value: "frames", label: "Split into frames (PNG)" }] },
      { key: "colors", label: "Colors", type: "seg", default: "128", choices: [{ value: "256", label: "256" }, { value: "128", label: "128" }, { value: "64", label: "64" }, { value: "32", label: "32" }], show: (o) => o.action === "compress" },
      { key: "fps", label: "Max frame rate", type: "seg", default: "15", choices: [{ value: "0", label: "Keep" }, { value: "20", label: "20" }, { value: "15", label: "15" }, { value: "10", label: "10" }], show: (o) => o.action === "compress" },
      { key: "width", label: "Width", type: "number", default: 480, min: 16, max: 4000, step: 10, suffix: "px", show: (o) => o.action === "resize" || o.action === "compress", help: "Height follows. Images are never enlarged." },
      { key: "speed", label: "Speed", type: "seg", default: "2", choices: [{ value: "0.5", label: "0.5×" }, { value: "0.75", label: "0.75×" }, { value: "1.5", label: "1.5×" }, { value: "2", label: "2×" }, { value: "3", label: "3×" }], show: (o) => o.action === "speed" },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo) throw new Error("No animation frames found.");
      const o = ctx.opts;
      if (o.action === "frames") {
        const dir = await outFolder(ctx, `${stemOf(f.name)}-frames`);
        await ctx.ffmpeg(["-i", f.path, "-fps_mode", "passthrough", `${dir}\\frame-%04d.png`], p.duration);
        ctx.addOutput(dir);
        return;
      }
      const vf: string[] = [];
      const w = Math.min(Number(o.width), p.width);
      if (o.action === "compress" && Number(o.fps)) vf.push(`fps='min(${o.fps},source_fps)'`);
      if ((o.action === "resize" || o.action === "compress") && w < p.width) vf.push(`scale=${w}:-1:flags=lanczos`);
      if (o.action === "speed") vf.push(`setpts=PTS/${o.speed}`);
      if (o.action === "reverse") vf.push("reverse");
      const colors = o.action === "compress" ? Number(o.colors) : 256;
      const graph = `[0:v:0]${vf.length ? vf.join(",") + "," : ""}split[_a][_b];[_a]palettegen=max_colors=${colors}:stats_mode=diff[_p];[_b][_p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
      const suffix = { compress: "-small", resize: `-${w}px`, speed: `-${o.speed}x`, reverse: "-reversed" }[o.action as string] ?? "";
      const out = await ctx.out(outName(f, suffix, "gif"));
      await ctx.ffmpeg(["-i", f.path, "-filter_complex", graph, "-loop", "0", out], p.duration);
      if (o.action === "compress") {
        const a = f.size, b = await fileSize(out);
        ctx.note(b < a ? `${f.name}: ${fmtBytes(a)} → ${fmtBytes(b)} (−${Math.round((1 - b / a) * 100)}%).` : `${f.name} couldn't be made smaller with these settings; try fewer colors or a smaller width.`);
      }
      ctx.addOutput(out);
    },
  },
  {
    id: "collage",
    name: "Collage / Join Images",
    desc: "Combine pictures side by side, stacked, or in a grid",
    cat: "Images",
    icon: "Images",
    kind: "file",
    accept: STILL_EXT,
    batch: "all",
    minFiles: 2,
    ordered: true,
    keywords: "collage join stitch combine merge side by side grid montage panorama",
    options: [
      { key: "layout", label: "Layout", type: "seg", default: "grid", choices: [{ value: "h", label: "Side by side" }, { value: "v", label: "Stacked" }, { value: "grid", label: "Grid" }] },
      { key: "cols", label: "Columns", type: "number", default: 2, min: 1, max: 20, step: 1, show: (o) => o.layout === "grid" },
      { key: "gap", label: "Gap", type: "number", default: 10, min: 0, max: 200, step: 2, suffix: "px" },
      { key: "bg", label: "Background", type: "color", default: "#ffffff" },
      { key: "cell", label: "Grid cells", type: "seg", default: "fit", choices: [{ value: "fit", label: "Fit whole picture" }, { value: "fill", label: "Fill (crop)" }], show: (o) => o.layout === "grid" },
      { key: "format", label: "Save as", type: "seg", default: "jpg", choices: [{ value: "jpg", label: "JPG" }, { value: "png", label: "PNG" }, { value: "webp", label: "WebP" }] },
    ],
    async runAll(files, ctx) {
      const o = ctx.opts;
      const imgs: HTMLImageElement[] = [];
      for (let i = 0; i < files.length; i++) {
        ctx.status(`Loading ${files[i].name}…`);
        imgs.push(await loadUpright(files[i], ctx, 4000));
        ctx.progress((i + 1) / (files.length + 1));
      }
      const gap = Number(o.gap);
      const c = document.createElement("canvas");
      const g = c.getContext("2d")!;
      const MAX = 12000;
      if (o.layout === "h" || o.layout === "v") {
        const horiz = o.layout === "h";
        // same height (side by side) or same width (stacked): use the smallest so nothing is upscaled
        const common = Math.min(...imgs.map((im) => (horiz ? im.height : im.width)));
        const sizes = imgs.map((im) => (horiz ? [Math.round((im.width * common) / im.height), common] : [common, Math.round((im.height * common) / im.width)]));
        let W = horiz ? sizes.reduce((s, [w]) => s + w, 0) + gap * (imgs.length + 1) : common + 2 * gap;
        let H = horiz ? common + 2 * gap : sizes.reduce((s, [, h]) => s + h, 0) + gap * (imgs.length + 1);
        const k = Math.min(1, MAX / Math.max(W, H));
        c.width = Math.round(W * k); c.height = Math.round(H * k);
        g.fillStyle = o.bg; g.fillRect(0, 0, c.width, c.height);
        let pos = gap;
        imgs.forEach((im, i) => {
          const [w, h] = sizes[i];
          if (horiz) g.drawImage(im, pos * k, gap * k, w * k, h * k); else g.drawImage(im, gap * k, pos * k, w * k, h * k);
          pos += (horiz ? w : h) + gap;
        });
      } else {
        const cols = Math.min(Number(o.cols), imgs.length);
        const rows = Math.ceil(imgs.length / cols);
        // cell size: median-ish of the inputs, capped
        const cw = Math.min(2000, Math.round(imgs.map((im) => im.width).sort((a, b) => a - b)[Math.floor(imgs.length / 2)]));
        const ratio = imgs.map((im) => im.height / im.width).sort((a, b) => a - b)[Math.floor(imgs.length / 2)];
        const ch = Math.round(cw * ratio);
        const W = cols * cw + gap * (cols + 1), H = rows * ch + gap * (rows + 1);
        const k = Math.min(1, MAX / Math.max(W, H));
        c.width = Math.round(W * k); c.height = Math.round(H * k);
        g.fillStyle = o.bg; g.fillRect(0, 0, c.width, c.height);
        imgs.forEach((im, i) => {
          const x = (gap + (i % cols) * (cw + gap)) * k, y = (gap + Math.floor(i / cols) * (ch + gap)) * k;
          const s = o.cell === "fill" ? Math.max((cw * k) / im.width, (ch * k) / im.height) : Math.min((cw * k) / im.width, (ch * k) / im.height);
          const w = im.width * s, h = im.height * s;
          g.save();
          g.beginPath(); g.rect(x, y, cw * k, ch * k); g.clip();
          g.drawImage(im, x + (cw * k - w) / 2, y + (ch * k - h) / 2, w, h);
          g.restore();
        });
      }
      await saveCanvasTo(c, ctx, `Collage.${o.format}`, o.format, 0.92);
    },
  },
  {
    id: "split-image",
    name: "Split into Grid",
    desc: "Cut a picture into tiles, e.g. for an Instagram carousel or grid",
    cat: "Images",
    icon: "crop",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "split slice tiles grid carousel instagram panorama puzzle cut",
    options: [
      { key: "preset", label: "Grid", type: "seg", default: "3x1", choices: [{ value: "2x1", label: "2 × 1" }, { value: "3x1", label: "3 × 1 (carousel)" }, { value: "3x3", label: "3 × 3" }, { value: "2x2", label: "2 × 2" }, { value: "custom", label: "Custom" }] },
      { key: "cols", label: "Columns", type: "number", default: 4, min: 1, max: 20, step: 1, show: (o) => o.preset === "custom" },
      { key: "rows", label: "Rows", type: "number", default: 2, min: 1, max: 20, step: 1, show: (o) => o.preset === "custom" },
    ],
    note: "Tiles are numbered left to right, top to bottom.",
    async runEach(f, ctx) {
      const [cols, rows] = ctx.opts.preset === "custom" ? [Number(ctx.opts.cols), Number(ctx.opts.rows)] : String(ctx.opts.preset).split("x").map(Number);
      if (cols * rows < 2) throw new Error("Choose at least 2 tiles.");
      const p = await probe(f.path);
      const tw = Math.floor(p.dispW / cols), th = Math.floor(p.dispH / rows);
      const fmt = sameFmt(f);
      const enc = encodeImage(fmt, QUALITY.high);
      const dir = await outFolder(ctx, `${stemOf(f.name)}-tiles`);
      let n = 0;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        n++;
        const chain = [`crop=${tw}:${th}:${c * tw}:${r * th}`, ...enc.pre].join(",");
        await ctx.ffmpeg(["-i", f.path, "-filter_complex", `[0:v:0]${chain}`, ...enc.args, ...one, "-map_metadata", "-1", `${dir}\\${stemOf(f.name)}-${String(n).padStart(2, "0")}.${fmt}`]);
        ctx.progress(n / (cols * rows));
      }
      ctx.addOutput(dir);
    },
  },
  {
    id: "adjust-image",
    name: "Image Adjust",
    desc: "Grayscale, sepia, brightness, contrast, sharpen, border and round corners",
    cat: "Images",
    icon: "Images",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "grayscale black white sepia invert brightness contrast saturation sharpen blur border frame rounded corners filter",
    options: [
      { key: "look", label: "Look", type: "seg", default: "none", choices: [{ value: "none", label: "Original" }, { value: "gray", label: "Black & white" }, { value: "sepia", label: "Sepia" }, { value: "invert", label: "Invert" }] },
      { key: "brightness", label: "Brightness", type: "number", default: 0, min: -100, max: 100, step: 5 },
      { key: "contrast", label: "Contrast", type: "number", default: 0, min: -100, max: 100, step: 5 },
      { key: "saturation", label: "Saturation", type: "number", default: 100, min: 0, max: 300, step: 10, suffix: "%" },
      { key: "sharpen", label: "Sharpen", type: "seg", default: "off", choices: [{ value: "off", label: "Off" }, { value: "light", label: "Light" }, { value: "strong", label: "Strong" }] },
      { key: "blur", label: "Blur", type: "number", default: 0, min: 0, max: 50, step: 1 },
      { key: "border", label: "Border", type: "number", default: 0, min: 0, max: 500, step: 2, suffix: "px" },
      { key: "borderColor", label: "Border color", type: "color", default: "#ffffff", show: (o) => Number(o.border) > 0 },
      { key: "radius", label: "Round corners", type: "number", default: 0, min: 0, max: 50, step: 1, suffix: "%", help: "Saved as PNG (or WebP) so the corners can be transparent." },
    ],
    async runEach(f, ctx) {
      const o = ctx.opts;
      const p = await probe(f.path);
      const vf: string[] = [];
      if (o.look === "gray") vf.push("hue=s=0");
      if (o.look === "sepia") vf.push("colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131");
      if (o.look === "invert") vf.push("format=rgba", "lutrgb=r=negval:g=negval:b=negval");
      const br = Number(o.brightness), co = Number(o.contrast), sa = Number(o.saturation);
      if (br || co || sa !== 100) vf.push(`eq=brightness=${(br / 250).toFixed(3)}:contrast=${(1 + co / 100).toFixed(3)}:saturation=${(sa / 100).toFixed(3)}`);
      if (o.sharpen !== "off") vf.push(o.sharpen === "strong" ? "unsharp=5:5:1.6" : "unsharp=5:5:0.8");
      if (Number(o.blur) > 0) vf.push(`gblur=sigma=${(Number(o.blur) * Math.max(p.dispW, p.dispH)) / 1500}`);
      const b = Number(o.border);
      if (b > 0) vf.push("format=rgba", `pad=iw+${2 * b}:ih+${2 * b}:${b}:${b}:color=${hexColor(o.borderColor)}`);
      const rPct = Number(o.radius);
      let fmt = sameFmt(f);
      if (rPct > 0) {
        if (fmt !== "webp") fmt = "png";
        const R = `(min(W,H)*${(rPct / 100).toFixed(3)}/2)`;
        // alpha = 0 outside the rounded rectangle
        vf.push("format=rgba", `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*lte(hypot(max(0,abs(X-W/2+0.5)-(W/2-${R})),max(0,abs(Y-H/2+0.5)-(H/2-${R}))),${R})'`);
      }
      if (!vf.length) throw new Error("Nothing to change: pick a look or move a slider.");
      const enc = encodeImage(fmt, QUALITY.high);
      const out = await ctx.out(outName(f, "-adjusted", fmt));
      await ctx.ffmpeg(["-i", f.path, "-filter_complex", `[0:v:0]${[...vf, ...enc.pre].join(",")}`, ...enc.args, ...one, "-map_metadata", "-1", out]);
      ctx.addOutput(out);
    },
  },
  {
    id: "icon-maker",
    name: "Icon & Favicon Maker",
    desc: "Make a Windows .ico or a complete website favicon set from any picture",
    cat: "Images",
    icon: "Images",
    kind: "file",
    accept: [...STILL_EXT, "svg"],
    batch: "each",
    keywords: "icon ico favicon apple touch android manifest website app logo",
    options: [
      { key: "kind", label: "Make", type: "seg", default: "ico", choices: [{ value: "ico", label: "Windows icon (.ico)" }, { value: "favicon", label: "Favicon set for websites" }] },
      { key: "square", label: "Non-square pictures", type: "seg", default: "pad", choices: [{ value: "pad", label: "Fit (transparent edges)" }, { value: "crop", label: "Crop to square" }] },
      { key: "bg", label: "Apple icon background", type: "color", default: "#ffffff", show: (o) => o.kind === "favicon", help: "iPhones don't allow transparency in home-screen icons." },
    ],
    async runEach(f, ctx) {
      const square = (S: number) => ctx.opts.square === "crop"
        ? `scale=${S}:${S}:force_original_aspect_ratio=increase:flags=lanczos,crop=${S}:${S}`
        : `scale=${S}:${S}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${S}:${S}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`;
      let src = f.path;
      if (extOf(f.name) === "svg") src = await rasterizeSvg(f.path, ctx, 1024);
      const png = async (S: number, bg = "") => {
        const t = await ctx.tmp(`icon-${S}.png`);
        const graph = bg
          ? `color=c=${hexColor(bg)}:s=${S}x${S}[_bg];[0:v:0]format=rgba,${square(S)}[_fg];[_bg][_fg]overlay=format=auto,format=rgb24`
          : `[0:v:0]format=rgba,${square(S)}`;
        await ctx.ffmpeg(["-i", src, "-filter_complex", graph, ...one, "-c:v", "png", t]);
        return readFile(t);
      };
      if (ctx.opts.kind === "ico") {
        const entries = [];
        for (const S of [16, 24, 32, 48, 64, 128, 256]) entries.push({ size: S, png: await png(S) });
        const out = await ctx.out(`${stemOf(f.name)}.ico`);
        await writeFile(out, buildIco(entries));
        ctx.addOutput(out);
        ctx.note("Contains 16, 24, 32, 48, 64, 128 and 256 px.");
        return;
      }
      const dir = await outFolder(ctx, `${stemOf(f.name)}-favicon`);
      const ico = buildIco([{ size: 16, png: await png(16) }, { size: 32, png: await png(32) }, { size: 48, png: await png(48) }]);
      await writeFile(`${dir}\\favicon.ico`, ico);
      for (const [name, S] of [["favicon-16x16.png", 16], ["favicon-32x32.png", 32], ["android-chrome-192x192.png", 192], ["android-chrome-512x512.png", 512]] as const) {
        await writeFile(`${dir}\\${name}`, await png(S));
      }
      await writeFile(`${dir}\\apple-touch-icon.png`, await png(180, ctx.opts.bg));
      await writeText(`${dir}\\site.webmanifest`, JSON.stringify({
        name: "", short_name: "", icons: [
          { src: "/android-chrome-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "/android-chrome-512x512.png", sizes: "512x512", type: "image/png" }],
        theme_color: "#ffffff", background_color: "#ffffff", display: "standalone",
      }, null, 2));
      await writeText(`${dir}\\add-to-your-html.txt`, [
        "Copy the files to your website's root folder and put these lines in <head>:", "",
        '<link rel="icon" href="/favicon.ico" sizes="48x48">',
        '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">',
        '<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">',
        '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">',
        '<link rel="manifest" href="/site.webmanifest">', ""].join("\r\n"));
      ctx.addOutput(dir);
    },
  },
  {
    id: "svg-to-png",
    name: "SVG to PNG",
    desc: "Turn SVG graphics into PNG, JPG or WebP at any size",
    cat: "Images",
    icon: "convert",
    kind: "file",
    accept: ["svg"],
    batch: "each",
    keywords: "svg png rasterize vector export convert logo icon",
    options: [
      { key: "width", label: "Width", type: "number", default: 1024, min: 8, max: 8000, step: 8, suffix: "px", help: "Height follows the drawing's proportions." },
      { key: "format", label: "Save as", type: "seg", default: "png", choices: [{ value: "png", label: "PNG" }, { value: "jpg", label: "JPG" }, { value: "webp", label: "WebP" }] },
      { key: "bg", label: "Background", type: "seg", default: "none", choices: [{ value: "none", label: "Transparent" }, { value: "white", label: "White" }, { value: "black", label: "Black" }] },
    ],
    note: "Rendered by the built-in browser engine. Linked external images and fonts are not loaded.",
    async runEach(f, ctx) {
      const c = await svgCanvas(f.path, Number(ctx.opts.width));
      const fmt = ctx.opts.format as "png" | "jpg" | "webp";
      const bg = ctx.opts.bg !== "none" ? ctx.opts.bg : fmt === "jpg" ? "white" : "";
      if (bg) {
        const c2 = document.createElement("canvas");
        c2.width = c.width; c2.height = c.height;
        const g = c2.getContext("2d")!;
        g.fillStyle = bg; g.fillRect(0, 0, c2.width, c2.height); g.drawImage(c, 0, 0);
        await saveCanvasTo(c2, ctx, `${stemOf(f.name)}.${fmt}`, fmt);
      } else await saveCanvasTo(c, ctx, `${stemOf(f.name)}.${fmt}`, fmt);
    },
  },
  {
    id: "image-to-svg",
    name: "Image to SVG",
    desc: "Trace logos, icons and drawings into scalable vector graphics",
    cat: "Images",
    icon: "convert",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "vectorize trace svg vector logo potrace convert scalable",
    options: [
      { key: "colors", label: "Colors", type: "seg", default: "8", choices: [{ value: "2", label: "2 (black & white)" }, { value: "4", label: "4" }, { value: "8", label: "8" }, { value: "16", label: "16" }, { value: "32", label: "32" }] },
      { key: "detail", label: "Detail", type: "seg", default: "normal", choices: [{ value: "low", label: "Smooth" }, { value: "normal", label: "Normal" }, { value: "high", label: "Detailed" }] },
    ],
    note: "Works best with logos, icons and flat drawings; photos become posterized art.",
    async runEach(f, ctx) {
      const o = ctx.opts;
      const maxDim = o.detail === "high" ? 1600 : o.detail === "low" ? 700 : 1100;
      const img = await loadUpright(f, ctx, maxDim);
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const g = c.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(img, 0, 0);
      ctx.status(`Tracing ${f.name}…`);
      await new Promise((r) => setTimeout(r, 30)); // let the status paint before the CPU-heavy trace
      const data = g.getImageData(0, 0, c.width, c.height);
      const detail = { low: { ltres: 2, qtres: 2, pathomit: 16, blurradius: 2 }, normal: { ltres: 1, qtres: 1, pathomit: 8, blurradius: 0 }, high: { ltres: 0.5, qtres: 0.5, pathomit: 2, blurradius: 0 } }[o.detail as "low" | "normal" | "high"];
      const n = Number(o.colors);
      const svg: string = ImageTracer.imagedataToSVG(data, {
        ...detail, numberofcolors: n, colorquantcycles: 3, mincolorratio: 0, strokewidth: 0, linefilter: o.detail === "low",
        ...(n <= 4 ? { colorsampling: 0, colorquantcycles: 1 } : {}),
        viewbox: true, roundcoords: 1,
      });
      const out = await ctx.out(`${stemOf(f.name)}.svg`);
      await writeText(out, svg);
      ctx.note(`${f.name}: ${fmtBytes(svg.length)} SVG.`);
      ctx.addOutput(out);
    },
  },
];

/** Render an SVG file onto a canvas of the given width (height from the viewBox/size). */
async function svgCanvas(path: string, width: number): Promise<HTMLCanvasElement> {
  let svg = await readText(path);
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const el = doc.documentElement;
  if (el.nodeName.toLowerCase() !== "svg" || doc.querySelector("parsererror")) throw new Error("This is not a valid SVG file.");
  const vb = (el.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  const num = (v: string | null) => (v && !/%$/.test(v) ? parseFloat(v) : NaN);
  let w = num(el.getAttribute("width")), h = num(el.getAttribute("height"));
  if (!(w > 0 && h > 0)) {
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) [w, h] = [vb[2], vb[3]];
    else [w, h] = [300, 150];
  }
  const H = Math.max(1, Math.round((width * h) / w));
  el.setAttribute("width", String(width));
  el.setAttribute("height", String(H));
  if (!el.getAttribute("viewBox")) el.setAttribute("viewBox", `0 0 ${w} ${h}`);
  el.setAttribute("preserveAspectRatio", el.getAttribute("preserveAspectRatio") ?? "xMidYMid meet");
  svg = new XMLSerializer().serializeToString(doc);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("The SVG could not be rendered."));
      img.src = url;
    });
    const c = document.createElement("canvas");
    c.width = width; c.height = H;
    c.getContext("2d")!.drawImage(img, 0, 0, width, H);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function rasterizeSvg(path: string, ctx: RunCtx, width: number): Promise<string> {
  const c = await svgCanvas(path, width);
  const t = await ctx.tmp("svg.png");
  await writeFile(t, await canvasBytes(c, "png"));
  return t;
}

// =====================================================================================
// PDF
// =====================================================================================
async function qpdfRun(ctx: RunCtx, args: string[], what: string) {
  const r = await ctx.exec("qpdf", args);
  // 0 = ok, 3 = ok with warnings (e.g. repaired damage), 2 = error
  if (r.code !== 0 && r.code !== 3) {
    const err = lastLines(r.stderr);
    if (/password/i.test(err)) throw new Error("This PDF is password-protected. Remove the password first.");
    throw new Error(err || `${what} failed.`);
  }
  return r;
}

const pdfTools: ToolDef[] = [
  {
    id: "repair-pdf",
    name: "Repair PDF",
    desc: "Fix damaged PDFs that won't open or show errors",
    cat: "PDF",
    icon: "PDF",
    kind: "file",
    accept: ["pdf"],
    batch: "each",
    keywords: "repair fix broken damaged corrupt pdf recover xref",
    async runEach(f, ctx) {
      const out = await ctx.out(outName(f, "-repaired", "pdf"));
      const r = await qpdfRun(ctx, [f.path, out], "Repair");
      const warnings = r.stderr.split(/\r?\n/).filter((l) => /WARNING/i.test(l)).length;
      ctx.note(warnings ? `${f.name}: fixed ${warnings} problem${warnings === 1 ? "" : "s"}.` : `${f.name}: no damage found; saved a clean copy.`);
      ctx.addOutput(out);
    },
  },
  {
    id: "optimize-pdf-web",
    name: "Optimize PDF for Web",
    desc: "Make PDFs show the first page instantly when opened online",
    cat: "PDF",
    icon: "PDF",
    kind: "file",
    accept: ["pdf"],
    batch: "each",
    keywords: "linearize fast web view optimize streaming website",
    note: "Also packs the file's internal structure tighter. Images are not changed; use Compress PDF for that.",
    async runEach(f, ctx) {
      const out = await ctx.out(outName(f, "-web", "pdf"));
      await qpdfRun(ctx, ["--linearize", "--object-streams=generate", "--compress-streams=y", "--recompress-flate", "--compression-level=9", f.path, out], "Optimizing");
      const b = await fileSize(out);
      ctx.note(`${f.name}: ${fmtBytes(f.size)} → ${fmtBytes(b)}.`);
      ctx.addOutput(out);
    },
  },
  {
    id: "remove-pdf-metadata",
    name: "Remove PDF Metadata",
    desc: "Strip the author, software, dates and other hidden info from PDFs",
    cat: "PDF",
    icon: "shield",
    kind: "file",
    accept: ["pdf"],
    batch: "each",
    keywords: "pdf metadata author creator producer xmp privacy anonymize clean",
    async runEach(f, ctx) {
      const out = await ctx.out(outName(f, "-clean", "pdf"));
      await qpdfRun(ctx, ["--remove-info", "--remove-metadata", f.path, out], "Cleaning");
      ctx.addOutput(out);
    },
  },
  {
    id: "extract-pdf-images",
    name: "Extract Images from PDF",
    desc: "Save every picture inside a PDF in its original quality",
    cat: "PDF",
    icon: "Images",
    kind: "file",
    accept: ["pdf"],
    batch: "each",
    keywords: "extract images pictures photos pdf save export original",
    options: [{ key: "min", label: "Skip images smaller than", type: "number", default: 32, min: 1, max: 1000, step: 1, suffix: "px", help: "Leaves out tiny icons and bullets." }],
    note: "JPEG photos are saved exactly as stored (no quality loss).",
    async runEach(f, ctx) {
      const dir = await outFolder(ctx, `${stemOf(f.name)}-images`);
      const r = await extractPdfImages(f.path, dir, Number(ctx.opts.min));
      if (!r.saved.length) throw new Error(r.found ? `Found ${r.found} images, but all were too small or in a format that can't be saved.` : "This PDF contains no images.");
      ctx.note(`${f.name}: ${r.saved.length} images saved${r.skipped ? `, ${r.skipped} skipped (tiny or unusual format)` : ""}.`);
      ctx.addOutput(dir);
    },
  },
];

// =====================================================================================
// FILES
// =====================================================================================
const PART_SIZES = [
  { value: "10", label: "10 MB" }, { value: "25", label: "25 MB (email)" }, { value: "100", label: "100 MB" }, { value: "700", label: "700 MB (CD)" },
  { value: "4095", label: "4 GB (FAT32 USB)" }, { value: "custom", label: "Custom" },
];
const fileTools: ToolDef[] = [
  {
    id: "file-type",
    name: "File Type Detector",
    desc: "Find out what a file really is, whatever its extension says",
    cat: "Files",
    icon: "file",
    kind: "file",
    accept: ["*"],
    batch: "each",
    keywords: "file type detect identify magic mime extension wrong unknown format",
    options: [{ key: "fix", label: "Save copies with the correct extension", type: "switch", default: false }],
    async runEach(f, ctx) {
      const head = await readHead(f.path, 65536);
      const t = detectType(head, f.name);
      const ext = extOf(f.name);
      const lines = [
        `File       ${f.name}`, `Size       ${fmtBytes(f.size)}`,
        `Type       ${t ? t.name : "Unknown (no known signature)"}`,
        ...(t ? [`MIME       ${t.mime}`, `Extension  .${t.ext}${t.alt?.length ? ` (also .${t.alt.join(", .")})` : ""}`] : []),
      ];
      const mismatch = t && ext !== t.ext && !(t.alt ?? []).includes(ext);
      if (mismatch) lines.push("", `⚠ The extension ".${ext || "(none)"}" doesn't match. This is really a .${t!.ext} file.`);
      else if (t) lines.push("", "✓ The extension matches the content.");
      ctx.addText(f.name, lines.join("\n"));
      if (ctx.opts.fix && mismatch) {
        const out = await ctx.out(`${stemOf(f.name)}.${t!.ext}`);
        await joinFiles([f.path], out); // streaming copy
        ctx.addOutput(out);
      }
    },
  },
  {
    id: "split-file",
    name: "Split File",
    desc: "Cut a big file into parts for email, USB sticks or uploads",
    cat: "Files",
    icon: "trim",
    kind: "file",
    accept: ["*"],
    batch: "each",
    keywords: "split file parts chunks 001 hjsplit email attachment limit fat32 large",
    options: [
      { key: "size", label: "Part size", type: "select", default: "25", choices: PART_SIZES },
      { key: "custom", label: "Size", type: "number", default: 50, min: 1, max: 100000, step: 1, suffix: "MB", show: (o) => o.size === "custom" },
    ],
    note: "Parts are named file.001, .002, … Put them back together with Join Files (or open the .001 in 7-Zip).",
    async runEach(f, ctx) {
      const mb = ctx.opts.size === "custom" ? Number(ctx.opts.custom) : Number(ctx.opts.size);
      const bytes = Math.round(mb * 1024 * 1024);
      if (f.size <= bytes) throw new Error(`${f.name} is already smaller than ${mb} MB.`);
      const dir = await outFolder(ctx, `${f.name} parts`);
      ctx.status(`Splitting ${f.name}…`);
      const parts = await splitFile(f.path, dir, bytes);
      ctx.note(`${f.name}: ${parts.length} parts of up to ${mb} MB.`);
      ctx.addOutput(dir);
    },
  },
  {
    id: "join-files",
    name: "Join Files",
    desc: "Put split parts (.001, .002 …) back together into one file",
    cat: "Files",
    icon: "merge",
    kind: "file",
    accept: ["*"],
    batch: "all",
    minFiles: 1,
    ordered: true,
    keywords: "join merge combine parts 001 split hjsplit reassemble",
    note: "Drop just the .001 part and the others in the same folder are found automatically.",
    async runAll(files, ctx) {
      let parts = files.map((f) => f.path);
      // only the first part given: find its siblings (name.001 → name.002, …)
      if (parts.length === 1 && /\.0*1$/.test(parts[0])) {
        const stem = baseName(parts[0]).replace(/\.\d+$/, "");
        const siblings = (await listDir(dirName(parts[0]))).filter((e) => !e.is_dir && e.name.startsWith(stem + ".") && /^\d+$/.test(e.name.slice(stem.length + 1)));
        parts = siblings.sort((a, b) => Number(a.name.slice(stem.length + 1)) - Number(b.name.slice(stem.length + 1))).map((e) => e.path);
      } else if (parts.every((p) => /\.\d+$/.test(p))) {
        parts.sort((a, b) => Number(/\.(\d+)$/.exec(a)![1]) - Number(/\.(\d+)$/.exec(b)![1]));
      }
      if (parts.length < 2) throw new Error("Need at least two parts to join.");
      const nums = parts.map((p) => Number(/\.(\d+)$/.exec(p)?.[1] ?? NaN));
      if (nums.every((n) => !Number.isNaN(n)) && nums.some((n, i) => n !== nums[0] + i)) {
        const missing = nums.slice(1).find((n, i) => n !== nums[i] + 1);
        throw new Error(`Part ${String((missing ?? 0) - 1).padStart(3, "0")} seems to be missing.`);
      }
      const name = baseName(parts[0]).replace(/\.\d+$/, "") || "joined";
      const out = await ctx.out(name);
      ctx.status(`Joining ${parts.length} parts…`);
      await joinFiles(parts, out);
      ctx.note(`Joined ${parts.length} parts.`);
      ctx.addOutput(out);
    },
  },
  {
    id: "convert-archive",
    name: "Archive Converter",
    desc: "Change RAR, 7z, TAR or ISO archives into ZIP (or the other way round)",
    cat: "Files",
    icon: "convert",
    kind: "file",
    accept: ARCHIVES,
    batch: "each",
    keywords: "archive convert rar to zip 7z tar gz repack",
    options: [
      { key: "to", label: "Convert to", type: "seg", default: "zip", choices: [{ value: "zip", label: "ZIP" }, { value: "7z", label: "7z" }, { value: "tar", label: "TAR" }, { value: "tgz", label: "TAR.GZ" }] },
      { key: "password", label: "Password (if the archive has one)", type: "password", default: "", placeholder: "no password" },
    ],
    note: "The new archive has no password.",
    async runEach(f, ctx) {
      const to = ctx.opts.to as string;
      const tmp = await tmpDir(ctx, "unpacked");
      ctx.status(`Unpacking ${f.name}…`);
      const r = await ctx.exec("7z", ["x", f.path, `-o${tmp}`, `-p${ctx.opts.password ?? ""}`, "-aou", "-bsp1", "-bso0", "-y"], sevenProgress(ctx));
      if (r.code !== 0) {
        const err = `${r.stderr}\n${r.stdout}`;
        if (/Wrong password|encrypted/i.test(err)) throw new Error(ctx.opts.password ? "Wrong password." : "This archive is password-protected. Enter the password.");
        throw new Error(lastLines(err) || "Could not unpack this archive.");
      }
      let stem = stemOf(f.name).replace(/\.tar$/i, "");
      const ext = to === "tgz" ? "tar.gz" : to;
      const out = await ctx.out(`${stem}.${ext}`);
      ctx.status(`Packing ${baseName(out)}…`);
      if (to === "tgz") {
        const tar = await ctx.tmp(`${stem}.tar`);
        const a = await ctx.exec("7z", ["a", "-ttar", "-bsp1", "-bso0", "-y", tar, "*"], sevenProgress(ctx), tmp);
        if (a.code > 1) throw new Error(lastLines(a.stderr) || "Packing failed.");
        const b = await ctx.exec("7z", ["a", "-tgzip", "-mx=7", "-bsp1", "-bso0", "-y", out, tar], sevenProgress(ctx));
        if (b.code > 1) throw new Error(lastLines(b.stderr) || "Packing failed.");
      } else {
        const a = await ctx.exec("7z", ["a", `-t${to}`, "-mx=5", "-bsp1", "-bso0", "-scsUTF-8", "-y", out, "*"], sevenProgress(ctx), tmp);
        if (a.code > 1) throw new Error(lastLines(a.stderr) || "Packing failed.");
      }
      ctx.addOutput(out);
    },
  },
  {
    id: "encrypt-file",
    name: "Encrypt Files",
    desc: "Lock files with a password (AES-256), or unlock them again",
    cat: "Files",
    icon: "shield",
    kind: "file",
    accept: ["*"],
    batch: "each",
    keywords: "encrypt decrypt password protect lock aes secure private 7z",
    options: [
      { key: "mode", label: "Do", type: "seg", default: "encrypt", choices: [{ value: "encrypt", label: "Encrypt" }, { value: "decrypt", label: "Decrypt" }] },
      { key: "password", label: "Password", type: "password", default: "", placeholder: "at least 8 characters" },
      { key: "confirm", label: "Repeat password", type: "password", default: "", show: (o) => o.mode === "encrypt" },
    ],
    note: "Encrypted files are standard AES-256 .7z archives with hidden file names: they open in 7-Zip on any computer with the password. A lost password can't be recovered.",
    validate(files, o) {
      if (!o.password) return "Enter a password.";
      if (o.mode === "encrypt") {
        if (String(o.password).length < 8) return "Use at least 8 characters.";
        if (o.password !== o.confirm) return "The passwords don't match.";
      } else if (files.some((f) => !["7z", "zip"].includes(extOf(f.name)))) return "Decrypt works on .7z and .zip files.";
      return null;
    },
    async runEach(f, ctx) {
      if (ctx.opts.mode === "encrypt") {
        const out = await ctx.out(`${f.name}.7z`);
        const r = await ctx.exec("7z", ["a", "-t7z", "-mx=5", "-mhe=on", `-p${ctx.opts.password}`, "-bsp1", "-bso0", "-y", out, f.name], sevenProgress(ctx), dirName(f.path));
        if (r.code > 1) throw new Error(lastLines(r.stderr) || "Encryption failed.");
        ctx.addOutput(out);
      } else {
        const tmp = await tmpDir(ctx, "decrypted");
        const r = await ctx.exec("7z", ["x", f.path, `-o${tmp}`, `-p${ctx.opts.password}`, "-aou", "-bsp1", "-bso0", "-y"], sevenProgress(ctx));
        if (r.code !== 0) {
          if (/Wrong password|Data Error in encrypted|Can not open encrypted/i.test(`${r.stderr}${r.stdout}`)) throw new Error("Wrong password.");
          throw new Error(lastLines(r.stderr) || "Decryption failed.");
        }
        const items = await listDir(tmp);
        for (const it of items) {
          const dest = await ctx.out(it.name);
          await movePath(it.path, dest);
          ctx.addOutput(dest);
        }
      }
    },
  },
];

// =====================================================================================
// DOCUMENTS: spreadsheets
// =====================================================================================
const flatten = (o: any, p = "", acc: Record<string, unknown> = {}) => {
  for (const [k, v] of Object.entries(o ?? {})) {
    const key = p ? `${p}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, acc);
    else acc[key] = Array.isArray(v) ? JSON.stringify(v) : v;
  }
  return acc;
};

const docTools: ToolDef[] = [
  {
    id: "spreadsheet-convert",
    name: "Excel ⇄ CSV / JSON",
    desc: "Turn spreadsheets into CSV or JSON (every sheet), and CSV/JSON into Excel",
    cat: "Documents",
    icon: "table",
    kind: "file",
    accept: [...CALC, "json", "tsv"],
    batch: "each",
    keywords: "excel xlsx xls ods csv json convert spreadsheet sheets table export",
    options: [
      { key: "to", label: "Convert to", type: "seg", default: "csv", choices: [{ value: "csv", label: "CSV" }, { value: "csvde", label: "CSV (German Excel ;)" }, { value: "json", label: "JSON" }, { value: "xlsx", label: "Excel (.xlsx)" }] },
      { key: "sheets", label: "All sheets", type: "switch", default: true, help: "One CSV per sheet, or one JSON with every sheet. Off = first sheet only.", show: (o) => o.to !== "xlsx" },
    ],
    note: "Uses your installed LibreOffice. Formulas are exported as their results.",
    validate(files, o) {
      const bad = files.find((f) => o.to !== "xlsx" && extOf(f.name) === "json");
      return bad ? `${bad.name}: JSON files can be converted to Excel (.xlsx).` : null;
    },
    async runEach(f, ctx) {
      const to = ctx.opts.to as string;
      const ext = extOf(f.name);
      if (to === "xlsx") {
        let src = f;
        if (ext === "json") {
          let data = JSON.parse(await readText(f.path));
          if (!Array.isArray(data)) data = Object.values(data ?? {}).find(Array.isArray) ?? [data];
          const rows = (data as unknown[]).map((r) => (r && typeof r === "object" && !Array.isArray(r) ? flatten(r) : Array.isArray(r) ? r : { value: r }));
          const csv = await ctx.tmp(`${stemOf(f.name)}.csv`);
          await writeText(csv, Papa.unparse(rows as any, { header: true }));
          src = { ...f, path: csv, name: baseName(csv) };
        }
        if (ext === "xlsx") throw new Error(`${f.name} is already an Excel file.`);
        const out = await ctx.out(`${stemOf(f.name)}.xlsx`);
        const delim = ext === "tsv" ? "9" : "44";
        await soffice(src, ctx, "xlsx:Calc MS Excel 2007 XML", "xlsx", out, "en-US", ext === "json" || ext === "csv" || ext === "tsv" ? `CSV:${delim},34,76,1` : "");
        ctx.addOutput(out);
        return;
      }
      if (ext === "json") throw new Error("JSON files can be converted to Excel.");
      const all = !!ctx.opts.sheets;
      const sep = to === "csvde" ? 59 : 44;
      const locale = to === "csvde" ? "de-DE" : "en-US";
      // token 12 = sheet: -1 exports every sheet as name-SheetName.csv
      const filter = `csv:Text - txt - csv (StarCalc):${sep},34,76,1,,0,false,true,false,false,false,${all ? -1 : 1}`;
      const tmp = await tmpDir(ctx, "sheets");
      // "\\*" = move every CSV LibreOffice writes (one per sheet) into tmp
      await soffice(f, ctx, filter, "csv", `${tmp}\\*`, locale);
      const made = (await listDir(tmp)).filter((e) => !e.is_dir && extOf(e.name) === "csv");
      if (!made.length) throw new Error("LibreOffice could not read this spreadsheet.");
      if (to === "json") {
        const result: Record<string, unknown[]> = {};
        for (const m of made) {
          const sheet = m.name.replace(/\.csv$/i, "").replace(new RegExp(`^${stemOf(f.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-?`), "") || "Sheet1";
          result[sheet] = Papa.parse((await readText(m.path)).replace(/^\uFEFF/, ""), { header: true, dynamicTyping: true, skipEmptyLines: "greedy" }).data as unknown[];
        }
        const out = await ctx.out(`${stemOf(f.name)}.json`);
        const keys = Object.keys(result);
        await writeText(out, JSON.stringify(keys.length === 1 ? result[keys[0]] : result, null, 2));
        ctx.note(`${f.name}: ${keys.length} sheet${keys.length === 1 ? "" : "s"}.`);
        ctx.addOutput(out);
      } else {
        for (const m of made) {
          const out = await ctx.out(m.name);
          await joinFiles([m.path], out);
          ctx.addOutput(out);
        }
        if (made.length > 1) ctx.note(`${f.name}: ${made.length} sheets, one CSV each.`);
      }
    },
  },
];

export const p2bTools: ToolDef[] = [...videoTools, ...audioTools, ...imageTools, ...pdfTools, ...fileTools, ...docTools];
