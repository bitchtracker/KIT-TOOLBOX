import { imageSeqPattern, reverseProblem } from "../toolsafety";
import { baseName, stemOf, extOf, writeText, makeDir, fileSize } from "../backend";
import { outName } from "../jobs.svelte";
import { probe, parseTime, atempoChain, fmtTime, fmtBytes, VIDEO_EXT } from "../media";
import { encoderOption, chooseEncoder } from "../encoder.svelte";
import { bitrateCodecArgs, qualityCodecArgs, runVideoEncode } from "../videoencode";
import { compressCrf, maxResFilter, targetSizePlan } from "../videoplan";
import CompressVideoPreview from "../../components/CompressVideoPreview.svelte";
import type { InFile, RunCtx, ToolDef } from "../types";

export const x264 = (crf: number, preset = "medium") => [
  "-c:v", "libx264", "-preset", preset, "-crf", String(crf), "-pix_fmt", "yuv420p",
];
export const aac = (b = "160k") => ["-c:a", "aac", "-b:a", b];
export const faststart = ["-movflags", "+faststart"];
/** Containers we keep when re-encoding to H.264/AAC; everything else becomes MP4. */
const keepExt = (f: InFile) => (["mp4", "mov", "mkv", "m4v"].includes(extOf(f.name)) ? extOf(f.name) : "mp4");

const SPEEDS = [
  { value: "0.25", label: "0.25×" }, { value: "0.5", label: "0.5×" }, { value: "0.75", label: "0.75×" },
  { value: "1.25", label: "1.25×" }, { value: "1.5", label: "1.5×" }, { value: "2", label: "2×" },
  { value: "3", label: "3×" }, { value: "4", label: "4×" },
];

function trimRange(ctx: RunCtx, duration: number) {
  const start = parseTime(ctx.opts.start) ?? 0;
  const endRaw = parseTime(ctx.opts.end);
  const end = endRaw === null ? duration : Math.min(endRaw, duration || endRaw);
  if (duration && start >= duration) throw new Error(`Start ${fmtTime(start)} is past the end (${fmtTime(duration)}).`);
  if (end <= start) throw new Error("End must be after start.");
  return { start, end };
}

export const videoTools: ToolDef[] = [
  {
    id: "compress-video",
    name: "Compress Video",
    desc: "Shrink video files while keeping them looking good",
    cat: "Video",
    icon: "compress",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "smaller size reduce shrink email discord",
    options: [
      { key: "mode", label: "Mode", type: "seg", default: "quality", choices: [
        { value: "quality", label: "Quality" }, { value: "size", label: "Target size" }] },
      { key: "quality", label: "Quality", type: "seg", default: "balanced", show: (o) => (o.mode ?? "quality") === "quality", choices: [
        { value: "small", label: "Small" }, { value: "balanced", label: "Balanced" }, { value: "high", label: "High" }],
        help: "For the smallest file, use CPU." },
      { key: "codec", label: "Codec", type: "select", default: "h264", show: (o) => (o.mode ?? "quality") === "quality", choices: [
        { value: "h264", label: "H.264 – plays everywhere" }, { value: "h265", label: "H.265 – smaller, newer devices" }] },
      { key: "maxres", label: "Max resolution", type: "select", default: "orig", show: (o) => (o.mode ?? "quality") === "quality", choices: [
        { value: "orig", label: "Keep original" }, { value: "2160", label: "4K (2160p)" }, { value: "1440", label: "1440p" },
        { value: "1080", label: "1080p" }, { value: "720", label: "720p" }, { value: "480", label: "480p" }] },
      { key: "noaudio", label: "Remove audio", type: "switch", default: false, show: (o) => (o.mode ?? "quality") === "quality" },
      { key: "target", label: "Target size", type: "seg", default: "10", show: (o) => o.mode === "size", choices: [
        { value: "10", label: "10 MB (Discord)" }, { value: "25", label: "25 MB (email)" }, { value: "50", label: "50 MB" }, { value: "100", label: "100 MB" }, { value: "custom", label: "Custom" }] },
      { key: "custom", label: "Size", type: "number", default: 16, min: 1, max: 4000, step: 1, suffix: "MB", show: (o) => o.mode === "size" && o.target === "custom" },
      { key: "audio", label: "Audio", type: "seg", default: "96k", show: (o) => o.mode === "size", choices: [
        { value: "64k", label: "Low" }, { value: "96k", label: "Normal" }, { value: "160k", label: "High" }, { value: "none", label: "Remove" }] },
      encoderOption(),
    ],
    note: "Quality keeps a constant quality. Target size uses two passes so the result lands just under the limit; the resolution is lowered automatically when needed.",
    preview: CompressVideoPreview,
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (ctx.opts.mode === "size") {
        if (!p.hasVideo || !(p.duration > 0)) throw new Error("No video stream with a known length found.");
        const mb = ctx.opts.target === "custom" ? Number(ctx.opts.custom) : Number(ctx.opts.target);
        if (!(mb > 0)) throw new Error("Enter a target size in MB.");
        if (f.size && f.size <= mb * 1e6 * 0.98) ctx.note(`${f.name} was already under ${mb} MB; it was re-encoded anyway.`);
        const audioK = ctx.opts.audio === "none" || !p.hasAudio ? 0 : parseInt(ctx.opts.audio);
        const plan = targetSizePlan(mb, p.duration, audioK, p.dispW, p.dispH);
        const vf = plan.vf;
        const cap = plan.cap;
        const out = await ctx.out(outName(f, `-${mb}MB`, "mp4"));
        const targetBytes = mb * 1e6;
        const gpu = await chooseEncoder(ctx.opts.encoder, "h264");
        if (gpu.gpu) {
          if (!ctx.opts.__encoderNoted) {
            ctx.opts.__encoderNoted = true;
            ctx.note(`Encoder: ${gpu.label}`);
          }
          try {
            let currentK = plan.videoK;
            let retried = false;
            let finalSize = 0;
            for (let attempt = 0; attempt < 2; attempt++) {
              ctx.status(attempt === 0 ? "Encoding for the target size…" : "Adjusting the bitrate and retrying…");
              const encArgs = bitrateCodecArgs(gpu, currentK, "medium");
              await ctx.ffmpeg([
                "-hwaccel", "auto", "-i", f.path, "-map", "0:v:0", ...(vf.length ? ["-vf", vf.join(",")] : []), ...encArgs,
                ...(audioK ? ["-map", "0:a:0", ...aac(`${audioK}k`)] : ["-an"]), ...faststart, out,
              ], p.duration);
              finalSize = await fileSize(out);
              if (!retried && Math.abs(finalSize - targetBytes) / targetBytes > 0.05) {
                const adjusted = Math.max(60, Math.round(currentK * ((targetBytes * 0.96) / Math.max(1, finalSize))));
                if (Math.abs(adjusted - currentK) >= 10) {
                  currentK = adjusted;
                  retried = true;
                  continue;
                }
              }
              break;
            }
            if (Math.abs(finalSize - targetBytes) / targetBytes > 0.05) {
              ctx.note("The GPU encoder couldn't match the target size closely enough; retrying on CPU.");
            } else {
              if (finalSize > mb * 1e6) ctx.note(`${baseName(out)} came out at ${fmtBytes(finalSize)}, slightly over ${mb} MB. Try a smaller target.`);
              if (vf.length) ctx.note(`Resolution lowered to ${cap}p to keep it sharp at this size.`);
              ctx.addOutput(out);
              return;
            }
          } catch (e) {
            if (ctx.isCancelled()) throw e;
            ctx.note(`GPU encoding failed (${gpu.label}); retried on CPU.`);
          }
        }
        const videoK = plan.videoK;
        const dir = await ctx.tmp("pass");
        await makeDir(dir);
        const log = `${dir}\\x264`;
        const common = ["-map", "0:v:0", ...(vf.length ? ["-vf", vf.join(",")] : []), "-c:v", "libx264", "-preset", "medium", "-b:v", `${videoK}k`, "-maxrate", `${Math.round(videoK * 1.5)}k`, "-bufsize", `${videoK * 2}k`, "-pix_fmt", "yuv420p", "-passlogfile", log];
        ctx.status("Pass 1 of 2…");
        await ctx.ffmpeg(["-i", f.path, ...common, "-pass", "1", "-an", "-f", "null", "NUL"], p.duration, [0, 0.45]);
        ctx.status("Pass 2 of 2…");
        await ctx.ffmpeg(["-i", f.path, ...common, "-pass", "2", ...(audioK ? ["-map", "0:a:0", ...aac(`${audioK}k`)] : ["-an"]), ...faststart, out], p.duration, [0.45, 1]);
        const size = await fileSize(out);
        if (size > mb * 1e6) ctx.note(`${baseName(out)} came out at ${fmtBytes(size)}, slightly over ${mb} MB. Try a smaller target.`);
        if (vf.length) ctx.note(`Resolution lowered to ${cap}p to keep it sharp at this size.`);
        ctx.addOutput(out);
        return;
      }
      if (!p.hasVideo) throw new Error("No video stream found.");
      const h265 = ctx.opts.codec === "h265";
      const crf = compressCrf(ctx.opts.quality as string, h265);
      const vf: string[] = [];
      const scale = maxResFilter(p.dispW, p.dispH, Number(ctx.opts.maxres));
      if (scale) vf.push(scale);
      const out = await ctx.out(outName(f, "-compressed", "mp4"));
      await runVideoEncode(ctx, ctx.opts, h265 ? "hevc" : "h264", (enc) => [
        "-i", f.path, "-map", "0:v:0", ...(ctx.opts.noaudio ? [] : ["-map", "0:a:0?"]),
        ...(vf.length ? ["-vf", vf.join(",")] : []),
        ...qualityCodecArgs(enc, crf),
        ...(ctx.opts.noaudio ? ["-an"] : aac(ctx.opts.quality === "small" ? "96k" : "128k")),
        "-map_metadata", "0", ...faststart, out,
      ], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: ["shrink", "compress to size", "target size"],
  },
  {
    id: "convert-video",
    name: "Convert Video",
    desc: "Change videos to MP4, MOV, MKV, WebM or AVI",
    cat: "Video",
    icon: "convert",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "format mp4 mov mkv webm avi m4v",
    options: [
      { key: "format", label: "Format", type: "seg", default: "mp4", choices: [
        { value: "mp4", label: "MP4" }, { value: "mov", label: "MOV" }, { value: "mkv", label: "MKV" },
        { value: "webm", label: "WebM" }, { value: "avi", label: "AVI" }] },
      { key: "fast", label: "Keep original quality when possible", type: "switch", default: true,
        help: "Copies the streams without re-encoding if the new format supports them." },
      encoderOption(),
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const fmt = ctx.opts.format as string;
      const ok: Record<string, { v: string[]; a: string[] }> = {
        mp4: { v: ["h264", "hevc", "av1", "mpeg4"], a: ["aac", "mp3", "ac3", "eac3", "opus", "alac", "flac"] },
        mov: { v: ["h264", "hevc", "mpeg4", "prores", "mjpeg"], a: ["aac", "mp3", "alac", "pcm_s16le", "pcm_s24le", "ac3"] },
        mkv: { v: ["*"], a: ["*"] },
        webm: { v: ["vp8", "vp9", "av1"], a: ["opus", "vorbis"] },
        avi: { v: ["mpeg4", "h264", "mjpeg", "msmpeg4v3"], a: ["mp3", "ac3", "pcm_s16le"] },
      };
      const fits = (list: string[], c: string) => !c || list.includes("*") || list.includes(c);
      const copyV = ctx.opts.fast && fits(ok[fmt].v, p.vcodec);
      const copyA = ctx.opts.fast && fits(ok[fmt].a, p.acodec);
      const enc: Record<string, { v: string[]; a: string[] }> = {
        mp4: { v: x264(20), a: aac("192k") },
        mov: { v: x264(20), a: aac("192k") },
        mkv: { v: x264(20), a: aac("192k") },
        webm: { v: ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "4"], a: ["-c:a", "libopus", "-b:a", "128k"] },
        avi: { v: ["-c:v", "mpeg4", "-q:v", "3", "-vtag", "xvid"], a: ["-c:a", "libmp3lame", "-q:a", "2"] },
      };
      const out = await ctx.out(outName(f, "", fmt));
      if (!copyV && ["mp4", "mov", "mkv"].includes(fmt)) {
        await runVideoEncode(ctx, ctx.opts, "h264", (e) => [
          "-i", f.path, "-map", "0:v:0?", "-map", "0:a?", ...(fmt === "mkv" ? ["-map", "0:s?"] : []),
          ...qualityCodecArgs(e, 20),
          ...(copyA ? ["-c:a", "copy"] : enc[fmt].a),
          ...(fmt === "mkv" ? ["-c:s", "copy"] : []),
          ...(fmt === "mp4" || fmt === "mov" ? faststart : []),
          "-map_metadata", "0", out,
        ], p.duration);
      } else {
        await ctx.ffmpeg([
          "-i", f.path, "-map", "0:v:0?", "-map", "0:a?", ...(fmt === "mkv" ? ["-map", "0:s?"] : []),
          ...(copyV ? ["-c:v", "copy"] : enc[fmt].v),
          ...(copyA ? ["-c:a", "copy"] : enc[fmt].a),
          ...(fmt === "mkv" ? ["-c:s", "copy"] : []),
          ...(fmt === "mp4" || fmt === "mov" ? faststart : []),
          "-map_metadata", "0", out,
        ], p.duration);
      }
      ctx.addOutput(out);
      if (copyV && copyA) ctx.note(`${f.name}: streams copied without re-encoding.`);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "trim-video",
    name: "Trim Video",
    desc: "Cut the start and end of a clip",
    cat: "Video",
    icon: "trim",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "cut clip shorten",
    options: [
      { key: "start", label: "Start", type: "time", default: "0:00", placeholder: "0:00", help: "Formats: 90, 1:30 or 1:02:30.5" },
      { key: "end", label: "End", type: "time", default: "", placeholder: "end of video" },
      { key: "mode", label: "Mode", type: "seg", default: "fast", choices: [
        { value: "fast", label: "Fast (no re-encode)" }, { value: "exact", label: "Frame-exact" }],
        help: "Fast cuts on the nearest keyframe, so it can start up to a few seconds early." },
      encoderOption(),
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const { start, end } = trimRange(ctx, p.duration);
      const ext = ctx.opts.mode === "fast" ? extOf(f.name) || "mp4" : keepExt(f);
      const out = await ctx.out(outName(f, "-trimmed", ext));
      const common = ["-ss", String(start), "-to", String(end), "-i", f.path];
      if (ctx.opts.mode === "fast") {
        await ctx.ffmpeg([...common, "-map", "0", "-c", "copy", "-avoid_negative_ts", "make_zero", ...faststart, out], end - start);
      } else {
        await runVideoEncode(ctx, ctx.opts, "h264", (enc) => [...common, "-map", "0:v:0", "-map", "0:a?", ...qualityCodecArgs(enc, 18), ...aac("192k"), ...faststart, out], end - start);
      }
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "resize-video",
    name: "Resize Video",
    desc: "Change the dimensions of videos",
    cat: "Video",
    icon: "resize",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "scale dimensions resolution 1080 720",
    options: [
      { key: "size", label: "Size", type: "select", default: "720", choices: [
        { value: "2160", label: "2160p (4K)" }, { value: "1440", label: "1440p" }, { value: "1080", label: "1080p" },
        { value: "720", label: "720p" }, { value: "480", label: "480p" }, { value: "360", label: "360p" },
        { value: "50%", label: "50 %" }, { value: "custom", label: "Exact width × height" }] },
      { key: "w", label: "Width", type: "number", default: 1280, min: 16, max: 8192, suffix: "px", show: (o) => o.size === "custom" },
      { key: "h", label: "Height", type: "number", default: 720, min: 16, max: 8192, suffix: "px", show: (o) => o.size === "custom" },
      { key: "fit", label: "If the aspect ratio differs", type: "seg", default: "pad", show: (o) => o.size === "custom", choices: [
        { value: "pad", label: "Add bars" }, { value: "crop", label: "Crop" }, { value: "stretch", label: "Stretch" }] },
      encoderOption(),
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const s = ctx.opts.size as string;
      let vf: string;
      if (s === "custom") {
        const w = Math.round(Number(ctx.opts.w) / 2) * 2, h = Math.round(Number(ctx.opts.h) / 2) * 2;
        vf = ctx.opts.fit === "stretch" ? `scale=${w}:${h},setsar=1`
          : ctx.opts.fit === "crop" ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`
          : `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
      } else if (s === "50%") {
        vf = "scale=trunc(iw/4)*2:trunc(ih/4)*2";
      } else {
        const t = Number(s);
        vf = p.dispW >= p.dispH ? `scale=-2:${t}` : `scale=${t}:-2`;
      }
      const out = await ctx.out(outName(f, "-resized", keepExt(f)));
      await runVideoEncode(ctx, ctx.opts, "h264", (enc) => ["-i", f.path, "-map", "0:v:0", "-map", "0:a?", "-vf", vf, ...qualityCodecArgs(enc, 20), "-c:a", "copy", ...faststart, out], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "crop-video",
    name: "Crop Video",
    desc: "Crop to 16:9, 9:16, 1:1, 4:5 or an exact area",
    cat: "Video",
    icon: "crop",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "aspect ratio vertical square reels shorts tiktok",
    options: [
      { key: "aspect", label: "Aspect ratio", type: "select", default: "9:16", choices: [
        { value: "16:9", label: "16:9 – landscape" }, { value: "9:16", label: "9:16 – vertical (Shorts, Reels)" },
        { value: "1:1", label: "1:1 – square" }, { value: "4:5", label: "4:5 – portrait post" }, { value: "4:3", label: "4:3" },
        { value: "21:9", label: "21:9 – cinema" }, { value: "custom", label: "Exact area (pixels)" }] },
      { key: "pos", label: "Keep", type: "seg", default: "center", show: (o) => o.aspect !== "custom", choices: [
        { value: "start", label: "Left / top" }, { value: "center", label: "Center" }, { value: "end", label: "Right / bottom" }] },
      { key: "cw", label: "Width", type: "number", default: 1080, min: 16, suffix: "px", show: (o) => o.aspect === "custom" },
      { key: "ch", label: "Height", type: "number", default: 1080, min: 16, suffix: "px", show: (o) => o.aspect === "custom" },
      { key: "cx", label: "From left", type: "number", default: 0, min: 0, suffix: "px", show: (o) => o.aspect === "custom" },
      { key: "cy", label: "From top", type: "number", default: 0, min: 0, suffix: "px", show: (o) => o.aspect === "custom" },
      encoderOption(),
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const W = p.dispW, H = p.dispH;
      let w: number, h: number, x: number, y: number;
      if (ctx.opts.aspect === "custom") {
        w = Number(ctx.opts.cw); h = Number(ctx.opts.ch); x = Number(ctx.opts.cx); y = Number(ctx.opts.cy);
        if (x + w > W || y + h > H) throw new Error(`The area doesn't fit inside the ${W}×${H} video.`);
      } else {
        const [a, b] = String(ctx.opts.aspect).split(":").map(Number);
        if (W / H > a / b) { h = H; w = Math.floor((H * a) / b); } else { w = W; h = Math.floor((W * b) / a); }
        const k = ctx.opts.pos === "start" ? 0 : ctx.opts.pos === "end" ? 1 : 0.5;
        x = Math.floor((W - w) * k); y = Math.floor((H - h) * k);
      }
      w -= w % 2; h -= h % 2;
      const out = await ctx.out(outName(f, "-cropped", keepExt(f)));
      await runVideoEncode(ctx, ctx.opts, "h264", (enc) => ["-i", f.path, "-map", "0:v:0", "-map", "0:a?", "-vf", `crop=${w}:${h}:${x}:${y}`, ...qualityCodecArgs(enc, 19), "-c:a", "copy", ...faststart, out], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "rotate-video",
    name: "Rotate Video",
    desc: "Rotate or flip a video",
    cat: "Video",
    icon: "rotate",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "turn flip mirror sideways orientation",
    options: [
      { key: "rot", label: "Rotation", type: "seg", default: "cw", choices: [
        { value: "cw", label: "90° right" }, { value: "ccw", label: "90° left" }, { value: "180", label: "180°" },
        { value: "hflip", label: "Mirror" }, { value: "vflip", label: "Flip" }] },
      { key: "mode", label: "Method", type: "seg", default: "quick", show: (o) => !["hflip", "vflip"].includes(o.rot), choices: [
        { value: "quick", label: "Instant (lossless)" }, { value: "encode", label: "Re-encode" }],
        help: "Instant only changes the orientation flag. Re-encode if a player or website ignores it." },
      encoderOption(),
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const rot = ctx.opts.rot as string;
      const ext = extOf(f.name) || "mp4";
      const isFlip = rot === "hflip" || rot === "vflip";
      if (!isFlip && ctx.opts.mode === "quick" && ["mp4", "mov", "m4v", "mkv"].includes(ext)) {
        // display_rotation is counter-clockwise; compose with the existing rotation.
        const delta = rot === "cw" ? -90 : rot === "ccw" ? 90 : 180;
        const total = (((p.rotation + delta) % 360) + 360) % 360;
        const out = await ctx.out(outName(f, "-rotated", ext));
        await ctx.ffmpeg(["-display_rotation:v:0", String(total), "-i", f.path, "-map", "0", "-c", "copy", ...faststart, out], p.duration);
        ctx.addOutput(out);
        return;
      }
      const vf = { cw: "transpose=1", ccw: "transpose=2", "180": "hflip,vflip", hflip: "hflip", vflip: "vflip" }[rot]!;
      const out = await ctx.out(outName(f, isFlip ? "-flipped" : "-rotated", keepExt(f)));
      await runVideoEncode(ctx, ctx.opts, "h264", (enc) => ["-i", f.path, "-map", "0:v:0", "-map", "0:a?", "-vf", vf, "-metadata:s:v:0", "rotate=0", ...qualityCodecArgs(enc, 19), "-c:a", "copy", ...faststart, out], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "merge-videos",
    name: "Merge Videos",
    desc: "Join several clips into one video, in your order",
    cat: "Video",
    icon: "merge",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "all",
    minFiles: 2,
    ordered: true,
    keywords: "join combine concat append",
    options: [
      { key: "mode", label: "Method", type: "seg", default: "auto", choices: [
        { value: "auto", label: "Automatic" }, { value: "encode", label: "Always re-encode" }],
        help: "Automatic joins without re-encoding when all clips have the same format, size and frame rate." },
      encoderOption(),
    ],
    async runAll(files, ctx) {
      const ps = await Promise.all(files.map((f) => probe(f.path)));
      ps.forEach((p, i) => { if (!p.hasVideo) throw new Error(`${files[i].name} has no video.`); });
      const total = ps.reduce((a, p) => a + p.duration, 0);
      const same = ps.every((p) =>
        p.vcodec === ps[0].vcodec && p.width === ps[0].width && p.height === ps[0].height &&
        Math.abs(p.fps - ps[0].fps) < 0.01 && p.acodec === ps[0].acodec && p.audioRate === ps[0].audioRate &&
        p.audioChannels === ps[0].audioChannels && p.rotation === ps[0].rotation);
      if (ctx.opts.mode === "auto" && same) {
        const list = await ctx.tmp("concat.txt");
        await writeText(list, files.map((f) => `file '${f.path.replace(/'/g, "'\\''")}'`).join("\n"));
        const ext = extOf(files[0].name) || "mp4";
        const out = await ctx.out(`${stemOf(files[0].name)}-merged.${ext}`);
        await ctx.ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-map", "0", "-c", "copy", ...faststart, out], total);
        ctx.addOutput(out);
        ctx.note("Joined without re-encoding.");
        return;
      }
      const W = ps[0].dispW - (ps[0].dispW % 2), H = ps[0].dispH - (ps[0].dispH % 2);
      const fps = ps[0].fps > 0 && ps[0].fps <= 120 ? Math.round(ps[0].fps * 1000) / 1000 : 30;
      const args: string[] = [];
      files.forEach((f) => args.push("-i", f.path));
      // silent audio for clips without sound
      ps.forEach((p) => { if (!p.hasAudio) args.push("-f", "lavfi", "-t", String(p.duration || 1), "-i", "anullsrc=r=48000:cl=stereo"); });
      let extra = files.length;
      const parts: string[] = [];
      const labels: string[] = [];
      ps.forEach((p, i) => {
        parts.push(`[${i}:v:0]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`);
        const ain = p.hasAudio ? `${i}:a:0` : `${extra++}:a:0`;
        parts.push(`[${ain}]aformat=sample_rates=48000:channel_layouts=stereo[a${i}]`);
        labels.push(`[v${i}][a${i}]`);
      });
      parts.push(`${labels.join("")}concat=n=${files.length}:v=1:a=1[v][a]`);
      const out = await ctx.out(`${stemOf(files[0].name)}-merged.mp4`);
      await runVideoEncode(ctx, ctx.opts, "h264", (enc) => [...args, "-filter_complex", parts.join(";"), "-map", "[v]", "-map", "[a]", ...qualityCodecArgs(enc, 20), ...aac("192k"), ...faststart, out], total);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "mute-video",
    name: "Mute Video",
    desc: "Remove the soundtrack without re-encoding",
    cat: "Video",
    icon: "mute",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "remove audio silent no sound",
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const out = await ctx.out(outName(f, "-muted", extOf(f.name) || "mp4"));
      await ctx.ffmpeg(["-i", f.path, "-map", "0", "-map", "-0:a", "-c", "copy", ...faststart, out], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "reverse-video",
    name: "Reverse Video",
    desc: "Play a clip backwards",
    cat: "Video",
    icon: "reverse",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "backwards rewind",
    note: "Reversing keeps the whole clip in memory as raw frames. Clips that would need more than about 2 GB are refused; cut them shorter first.",
    options: [{ key: "audio", label: "Reverse the sound too", type: "switch", default: true }, encoderOption()],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const tooBig = reverseProblem(p);
      if (tooBig) throw new Error(tooBig);
      const withAudio = ctx.opts.audio && p.hasAudio;
      const out = await ctx.out(outName(f, "-reversed", keepExt(f)));
      await runVideoEncode(ctx, ctx.opts, "h264", (enc) => ["-i", f.path, "-map", "0:v:0", ...(withAudio ? ["-map", "0:a:0", "-af", "areverse", ...aac("192k")] : ["-an"]),
        "-vf", "reverse", ...qualityCodecArgs(enc, 20), ...faststart, out], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "change-speed",
    name: "Change Speed",
    desc: "Speed up or slow down videos without chipmunk voices",
    cat: "Video",
    icon: "speed",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "fast slow motion timelapse",
    options: [
      { key: "speed", label: "Speed", type: "select", default: "2", choices: [...SPEEDS, { value: "custom", label: "Custom" }] },
      { key: "custom", label: "Custom speed", type: "number", default: 1.5, min: 0.1, max: 16, step: 0.05, suffix: "×", show: (o) => o.speed === "custom" },
      { key: "audio", label: "Keep audio", type: "switch", default: true, help: "Pitch stays natural." },
      encoderOption(),
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const s = ctx.opts.speed === "custom" ? Number(ctx.opts.custom) : Number(ctx.opts.speed);
      if (!(s > 0)) throw new Error("Speed must be greater than 0.");
      const withAudio = ctx.opts.audio && p.hasAudio;
      const out = await ctx.out(outName(f, `-${s}x`, keepExt(f)));
      await runVideoEncode(ctx, ctx.opts, "h264", (enc) => ["-i", f.path, "-map", "0:v:0", "-vf", `setpts=PTS/${s}`,
        ...(withAudio ? ["-map", "0:a:0", "-af", atempoChain(s), ...aac("192k")] : ["-an"]),
        ...qualityCodecArgs(enc, 20), ...faststart, out], p.duration / s);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "video-to-gif",
    name: "Video to GIF",
    desc: "Turn clips into high-quality animated GIFs",
    cat: "Video",
    icon: "gif",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "animated gif meme",
    options: [
      { key: "start", label: "Start", type: "time", default: "0:00", placeholder: "0:00" },
      { key: "length", label: "Length", type: "number", default: 5, min: 0.5, max: 120, step: 0.5, suffix: "sec" },
      { key: "width", label: "Width", type: "select", default: "480", choices: [
        { value: "320", label: "320 px" }, { value: "480", label: "480 px" }, { value: "640", label: "640 px" },
        { value: "800", label: "800 px" }, { value: "orig", label: "Original" }] },
      { key: "fps", label: "Frame rate", type: "seg", default: "15", choices: [
        { value: "10", label: "10" }, { value: "15", label: "15" }, { value: "20", label: "20" }, { value: "25", label: "25" }] },
      { key: "quality", label: "Quality", type: "seg", default: "balanced", choices: [
        { value: "small", label: "Small" }, { value: "balanced", label: "Balanced" }, { value: "high", label: "High" }] },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const start = parseTime(ctx.opts.start) ?? 0;
      const len = Math.min(Number(ctx.opts.length) || 5, Math.max(0.1, p.duration - start));
      const scale = ctx.opts.width === "orig" ? "" : `,scale=${ctx.opts.width}:-1:flags=lanczos`;
      const q = ctx.opts.quality as string;
      const pal = q === "small" ? "palettegen=max_colors=96:stats_mode=diff" : "palettegen=stats_mode=diff";
      const use = q === "high" ? "paletteuse=dither=sierra2_4a" : q === "small" ? "paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle" : "paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle";
      const out = await ctx.out(outName(f, "", "gif"));
      await ctx.ffmpeg(["-ss", String(start), "-t", String(len), "-i", f.path,
        "-filter_complex", `[0:v:0]fps=${ctx.opts.fps}${scale},split[a][b];[a]${pal}[p];[b][p]${use}`,
        "-loop", "0", out], len);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "extract-audio",
    name: "Extract Audio",
    desc: "Save the soundtrack of a video as an audio file",
    cat: "Video",
    icon: "music",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "mp3 soundtrack rip music",
    options: [
      { key: "format", label: "Format", type: "seg", default: "mp3", choices: [
        { value: "orig", label: "Original" }, { value: "mp3", label: "MP3" }, { value: "m4a", label: "M4A" },
        { value: "wav", label: "WAV" }, { value: "flac", label: "FLAC" }],
        help: "Original copies the audio as-is (fastest, no quality loss)." },
      { key: "bitrate", label: "Bitrate", type: "select", default: "192k", show: (o) => o.format === "mp3" || o.format === "m4a", choices: [
        { value: "128k", label: "128 kbps" }, { value: "192k", label: "192 kbps" }, { value: "256k", label: "256 kbps" }, { value: "320k", label: "320 kbps" }] },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasAudio) throw new Error("This video has no sound.");
      let ext = ctx.opts.format as string;
      let codec: string[];
      if (ext === "orig") {
        const map: Record<string, string> = { aac: "m4a", mp3: "mp3", opus: "opus", vorbis: "ogg", flac: "flac", ac3: "ac3", eac3: "eac3", alac: "m4a" };
        ext = map[p.acodec] ?? (p.acodec.startsWith("pcm") ? "wav" : "mka");
        codec = ["-c:a", "copy"];
      } else {
        codec = { mp3: ["-c:a", "libmp3lame", "-b:a", ctx.opts.bitrate], m4a: ["-c:a", "aac", "-b:a", ctx.opts.bitrate], wav: ["-c:a", "pcm_s16le"], flac: ["-c:a", "flac"] }[ext]!;
      }
      const out = await ctx.out(outName(f, "", ext));
      await ctx.ffmpeg(["-i", f.path, "-map", "0:a:0", "-vn", ...codec, "-map_metadata", "0", out], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "extract-frames",
    name: "Extract Frames",
    desc: "Save stills from a video as PNG or JPEG images",
    cat: "Video",
    icon: "frames",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "screenshot still thumbnail images",
    options: [
      { key: "mode", label: "Which frames", type: "seg", default: "interval", choices: [
        { value: "interval", label: "Every N seconds" }, { value: "count", label: "Fixed number" }, { value: "all", label: "All" }] },
      { key: "interval", label: "Every", type: "number", default: 1, min: 0.04, step: 0.5, suffix: "sec", show: (o) => o.mode === "interval" },
      { key: "count", label: "Number of frames", type: "number", default: 10, min: 1, max: 1000, show: (o) => o.mode === "count" },
      { key: "format", label: "Format", type: "seg", default: "png", choices: [{ value: "png", label: "PNG" }, { value: "jpg", label: "JPEG" }] },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const dir = await ctx.out(`${stemOf(f.name)}-frames`);
      await makeDir(dir);
      const vf = ctx.opts.mode === "interval" ? [`fps=1/${Number(ctx.opts.interval) || 1}`]
        : ctx.opts.mode === "count" ? [`fps=${Number(ctx.opts.count) / Math.max(p.duration, 0.1)}`] : [];
      const q = ctx.opts.format === "jpg" ? ["-q:v", "2"] : [];
      await ctx.ffmpeg(["-i", f.path, "-map", "0:v:0", ...(vf.length ? ["-vf", vf.join(",")] : []), "-fps_mode", "vfr", ...q,
        imageSeqPattern(dir, `frame-%05d.${ctx.opts.format}`)], p.duration);
      ctx.addOutput(dir);
    },
    network: "none",
    aliases: [],
  },
];
