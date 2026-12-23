// Phase 2 media tools: Media Info, Replace Audio, Burn In Subtitles, Watermark Video, Watermark Image.
import { writeText, extOf, runCapture, readFile, writeFile } from "../backend";
import { outName } from "../jobs.svelte";
import { probe, fmtTime, fmtBytes, lastLines, VIDEO_EXT, AUDIO_EXT, IMAGE_EXT } from "../media";
import { encodeImage, sameFmt, QUALITY } from "./images";
import { canvasBytes, loadImagePath } from "../imaging";
import { placeWatermark, renderWatermarkLayer, type WatermarkOpts } from "../watermark";
import WatermarkPreview from "../../components/WatermarkPreview.svelte";
import { hexColor } from "../imageadjust";
import { encoderOption } from "../encoder.svelte";
import { qualityCodecArgs, runVideoEncode } from "../videoencode";
import type { InFile, Opt, RunCtx, ToolDef } from "../types";

const STILL_EXT = IMAGE_EXT.filter((e) => e !== "gif");
const SUB_EXT = ["srt", "ass", "ssa", "vtt"];
/** Escape a Windows path for use inside an ffmpeg filter option value. ffmpeg unescapes twice and a single quote
 *  can't be escaped inside a quoted string, so escape both levels and leave the value unquoted. */
const filterPath = (p: string) => {
  const l1 = p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  return l1.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\[/g, "\\[").replace(/\]/g, "\\]").replace(/,/g, "\\,").replace(/;/g, "\\;");
};
const FONT = filterPath("C:\\Windows\\Fonts\\arial.ttf");

// ---------- Media Info ----------
function describe(f: InFile, j: any): string {
  const fmt = j.format ?? {};
  const L: string[] = [];
  const tags = (t: any) => Object.entries(t ?? {}).filter(([k]) => !/^(handler_name|vendor_id|encoder|creation_time|major_brand|minor_version|compatible_brands|_STATISTICS)/i.test(k));
  L.push(`File        ${f.name}`, `Size        ${fmtBytes(Number(fmt.size ?? f.size))}`, `Container   ${fmt.format_long_name ?? fmt.format_name ?? "?"}`);
  if (Number(fmt.duration) > 0) L.push(`Duration    ${fmtTime(Number(fmt.duration))} (${Number(fmt.duration).toFixed(2)} s)`);
  if (Number(fmt.bit_rate) > 0) L.push(`Bitrate     ${Math.round(Number(fmt.bit_rate) / 1000)} kb/s`);
  for (const [k, v] of tags(fmt.tags)) L.push(`${k.padEnd(11)} ${v}`);
  for (const s of j.streams ?? []) {
    const lang = s.tags?.language && s.tags.language !== "und" ? ` [${s.tags.language}]` : "";
    const br = Number(s.bit_rate) > 0 ? `, ${Math.round(Number(s.bit_rate) / 1000)} kb/s` : "";
    L.push("");
    if (s.codec_type === "video" && s.disposition?.attached_pic) {
      L.push(`Cover art   ${s.codec_name} ${s.width}×${s.height}`);
    } else if (s.codec_type === "video") {
      const fr = String(s.avg_frame_rate || s.r_frame_rate || "0/1").split("/");
      const fps = Number(fr[1]) ? Number(fr[0]) / Number(fr[1]) : 0;
      let rot = 0;
      for (const sd of s.side_data_list ?? []) if (typeof sd.rotation === "number") rot = sd.rotation;
      L.push(`Video #${s.index}${lang}  ${s.codec_long_name ?? s.codec_name}${s.profile ? ` (${s.profile})` : ""}`);
      L.push(`  Size      ${s.width}×${s.height}${s.display_aspect_ratio && s.display_aspect_ratio !== "0:1" ? ` (${s.display_aspect_ratio})` : ""}${rot ? `, rotated ${-rot}°` : ""}`);
      if (fps) L.push(`  Frames    ${fps.toFixed(fps % 1 ? 3 : 0)} fps${s.nb_frames ? `, ${s.nb_frames} frames` : ""}`);
      L.push(`  Pixels    ${s.pix_fmt ?? "?"}${s.color_space ? `, ${s.color_space}` : ""}${s.color_transfer && /smpte2084|arib/.test(s.color_transfer) ? " (HDR)" : ""}${br}`);
    } else if (s.codec_type === "audio") {
      L.push(`Audio #${s.index}${lang}  ${s.codec_long_name ?? s.codec_name}${s.profile ? ` (${s.profile})` : ""}`);
      L.push(`  Sound     ${s.channel_layout ?? `${s.channels} ch`}, ${Number(s.sample_rate) / 1000} kHz${s.bits_per_raw_sample ? `, ${s.bits_per_raw_sample}-bit` : ""}${br}`);
    } else if (s.codec_type === "subtitle") {
      L.push(`Subtitles #${s.index}${lang}  ${s.codec_name}${s.tags?.title ? ` – ${s.tags.title}` : ""}`);
    } else {
      L.push(`${s.codec_type ?? "data"} #${s.index}  ${s.codec_name ?? s.codec_tag_string ?? ""}`);
    }
  }
  if (j.chapters?.length) {
    L.push("", `Chapters    ${j.chapters.length}`);
    for (const c of j.chapters.slice(0, 50)) L.push(`  ${fmtTime(Number(c.start_time))}  ${c.tags?.title ?? ""}`);
  }
  return L.join("\n");
}

// ---------- watermark (shared by video + image) ----------
const POS: Opt = {
  key: "pos", label: "Position", type: "select", default: "br", choices: [
    { value: "br", label: "Bottom right" }, { value: "bl", label: "Bottom left" }, { value: "tr", label: "Top right" },
    { value: "tl", label: "Top left" }, { value: "c", label: "Center" }, { value: "bc", label: "Bottom center" }],
};
const watermarkOptions: Opt[] = [
  { key: "kind", label: "Watermark", type: "seg", default: "text", choices: [{ value: "text", label: "Text" }, { value: "image", label: "Image / logo" }] },
  { key: "text", label: "Text", type: "text", default: "© ", placeholder: "© Your name", show: (o) => o.kind === "text" },
  { key: "color", label: "Text color", type: "color", default: "#ffffff", show: (o) => o.kind === "text" },
  { key: "image", label: "Logo image", type: "file", default: "", accept: ["png", "jpg", "jpeg", "webp", "bmp"], help: "PNG with transparency works best.", show: (o) => o.kind === "image" },
  POS,
  { key: "size", label: "Size", type: "seg", default: "m", choices: [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }] },
  { key: "opacity", label: "Opacity", type: "number", default: 70, min: 5, max: 100, step: 5, suffix: "%" },
];
/** Watermark Images: same options, but the position is set by dragging in the live preview (fx/fy, see watermark.ts). */
const imageWatermarkOptions: Opt[] = [
  ...watermarkOptions.filter((o) => o.key !== "pos"),
  { key: "fx", label: "Horizontal position", type: "number", default: 1, show: () => false },
  { key: "fy", label: "Vertical position", type: "number", default: 1, show: () => false },
];
const validateWatermark = (_f: InFile[], o: Record<string, any>) =>
  o.kind === "image" ? (o.image ? null : "Choose a logo image.") : String(o.text ?? "").trim() ? null : "Enter the watermark text.";

/**
 * Filter graph that puts the watermark on [0:v:0] and ends in label [wm_out].
 * Image watermarks are input #1.
 */
async function watermarkGraph(ctx: RunCtx, w: number, h: number): Promise<string> {
  const o = ctx.opts;
  const m = Math.max(4, Math.round(Math.min(w, h) * 0.03));
  const alpha = Math.min(1, Math.max(0.05, Number(o.opacity) / 100));
  const xy = (W: string, H: string, ow: string, oh: string) =>
    ({ br: [`${W}-${ow}-${m}`, `${H}-${oh}-${m}`], bl: [`${m}`, `${H}-${oh}-${m}`], tr: [`${W}-${ow}-${m}`, `${m}`], tl: [`${m}`, `${m}`],
      c: [`(${W}-${ow})/2`, `(${H}-${oh})/2`], bc: [`(${W}-${ow})/2`, `${H}-${oh}-${m}`] } as Record<string, string[]>)[o.pos as string] ?? [`${m}`, `${m}`];
  if (o.kind === "image") {
    const pct = ({ s: 0.12, m: 0.2, l: 0.32 } as Record<string, number>)[o.size as string] ?? 0.2;
    const lw = Math.max(16, Math.round((w * pct) / 2) * 2);
    const [x, y] = xy("main_w", "main_h", "overlay_w", "overlay_h");
    return `[1:v]format=rgba,scale=${lw}:-1,colorchannelmixer=aa=${alpha.toFixed(2)}[_logo];[0:v:0][_logo]overlay=x=${x}:y=${y}:format=auto[wm_out]`;
  }
  const textFile = await ctx.tmp("watermark.txt");
  await writeText(textFile, String(o.text));
  const pct = ({ s: 0.035, m: 0.055, l: 0.09 } as Record<string, number>)[o.size as string] ?? 0.055;
  const fs = Math.max(10, Math.round(h * pct));
  const color = hexColor(o.color);
  const [x, y] = xy("w", "h", "tw", "th");
  return `[0:v:0]drawtext=fontfile=${FONT}:textfile=${filterPath(textFile)}:expansion=none:fontsize=${fs}:fontcolor=${color}@${alpha.toFixed(2)}:shadowcolor=black@${(alpha * 0.6).toFixed(2)}:shadowx=${Math.max(1, Math.round(fs / 18))}:shadowy=${Math.max(1, Math.round(fs / 18))}:x=${x}:y=${y}[wm_out]`;
}

export const mediaTools2: ToolDef[] = [
  {
    id: "media-info",
    name: "Media Info",
    desc: "See codecs, resolution, bitrate, tracks and tags of any media file",
    cat: "Video",
    icon: "info",
    kind: "file",
    accept: [...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT],
    batch: "each",
    keywords: "mediainfo ffprobe codec details metadata streams tracks resolution bitrate",
    options: [{ key: "json", label: "Also save full details as .json", type: "switch", default: false }],
    async runEach(f, ctx) {
      const r = await runCapture("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", f.path]);
      if (r.code !== 0) throw new Error(lastLines(r.stderr) || "Could not read this file.");
      const j = JSON.parse(r.stdout || "{}");
      ctx.addText(f.name, describe(f, j));
      if (ctx.opts.json) {
        const out = await ctx.out(`${f.name}.info.json`);
        await writeText(out, JSON.stringify(j, null, 2));
        ctx.addOutput(out);
      }
    },
    network: "none",
    aliases: [],
  },
  {
    id: "replace-audio",
    name: "Replace Audio",
    desc: "Swap a video's sound for music or a voice-over, or mix them",
    cat: "Video",
    icon: "music",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "music soundtrack voiceover dub add audio background mix",
    options: [
      { key: "audio", label: "New audio", type: "file", default: "", accept: [...AUDIO_EXT, ...VIDEO_EXT] },
      { key: "mode", label: "Mode", type: "seg", default: "replace", choices: [{ value: "replace", label: "Replace" }, { value: "mix", label: "Mix with original" }] },
      { key: "origVol", label: "Original volume", type: "number", default: 100, min: 0, max: 200, step: 10, suffix: "%", show: (o) => o.mode === "mix" },
      { key: "newVol", label: "New audio volume", type: "number", default: 100, min: 0, max: 200, step: 10, suffix: "%" },
      { key: "loop", label: "Loop the new audio if it's shorter", type: "switch", default: false },
    ],
    note: "The video is copied without re-encoding; the result is as long as the video.",
    validate: (_f, o) => (o.audio ? null : "Choose the new audio file."),
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo) throw new Error("No video stream found.");
      const a = await probe(ctx.opts.audio);
      if (!a.hasAudio) throw new Error("The chosen audio file has no sound track.");
      const nv = (Number(ctx.opts.newVol) / 100).toFixed(2);
      const mix = ctx.opts.mode === "mix" && p.hasAudio;
      const graph = mix
        ? `[1:a]volume=${nv},apad[_n];[0:a:0]volume=${(Number(ctx.opts.origVol) / 100).toFixed(2)}[_o];[_o][_n]amix=inputs=2:duration=first:normalize=0[a]`
        : `[1:a]volume=${nv},apad[a]`;
      const ext = ["mp4", "mov", "mkv", "m4v"].includes(extOf(f.name)) ? extOf(f.name) : "mp4";
      const out = await ctx.out(outName(f, "-new-audio", ext));
      await ctx.ffmpeg([
        "-i", f.path, ...(ctx.opts.loop ? ["-stream_loop", "-1"] : []), "-i", ctx.opts.audio,
        "-filter_complex", graph, "-map", "0:v:0", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        "-t", p.duration.toFixed(3), ...(ext === "mkv" ? [] : ["-movflags", "+faststart"]), out,
      ], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "burn-subtitles",
    name: "Burn In Subtitles",
    desc: "Add an SRT/ASS subtitle file to a video, permanently or as a track",
    cat: "Video",
    icon: "text",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "srt ass vtt captions hardsub softsub embed",
    options: [
      { key: "subs", label: "Subtitle file", type: "file", default: "", accept: SUB_EXT },
      { key: "mode", label: "Type", type: "seg", default: "burn", choices: [{ value: "burn", label: "Burned in (always visible)" }, { value: "soft", label: "Track (can be turned off)" }] },
      { key: "size", label: "Text size", type: "seg", default: "m", choices: [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }], show: (o) => o.mode === "burn" },
      { key: "style", label: "Style", type: "seg", default: "outline", choices: [{ value: "outline", label: "Outline" }, { value: "box", label: "Dark box" }], show: (o) => o.mode === "burn" },
      encoderOption(),
    ],
    validate: (_f, o) => (o.subs ? null : "Choose a subtitle file."),
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo) throw new Error("No video stream found.");
      const subExt = extOf(ctx.opts.subs);
      if (ctx.opts.mode === "soft") {
        const out = await ctx.out(outName(f, "-subtitled", "mkv"));
        await ctx.ffmpeg(["-i", f.path, "-i", ctx.opts.subs, "-map", "0:v", "-map", "0:a?", "-map", "1:0", "-c", "copy", "-c:s", subExt === "vtt" ? "webvtt" : subExt === "srt" ? "srt" : "ass", out], p.duration);
        ctx.addOutput(out);
        ctx.note("Saved as MKV so the subtitle track keeps its formatting. Turn it on/off in your player.");
        return;
      }
      // copy to a temp file with a simple path so the filter escaping stays predictable
      const tmp = await ctx.tmp(`subs.${subExt}`);
      await writeFile(tmp, await readFile(ctx.opts.subs)); // bytes, so non-UTF-8 subtitle files survive
      const fsz = ({ s: 18, m: 24, l: 32 } as Record<string, number>)[ctx.opts.size as string] ?? 24;
      const style = ctx.opts.style === "box"
        ? `FontName=Arial,FontSize=${fsz},BorderStyle=3,Outline=1,Shadow=0,BackColour=&H80000000,MarginV=24`
        : `FontName=Arial,FontSize=${fsz},BorderStyle=1,Outline=2,Shadow=1,MarginV=24`;
      const filter = subExt === "ass" || subExt === "ssa" ? `subtitles=${filterPath(tmp)}` : `subtitles=${filterPath(tmp)}:force_style='${style}'`;
      const out = await ctx.out(outName(f, "-subtitled", "mp4"));
      await runVideoEncode(ctx, ctx.opts, "h264", (e) => ["-i", f.path, "-map", "0:v:0", "-map", "0:a:0?", "-vf", filter, ...qualityCodecArgs(e, 20), "-c:a", "copy", "-movflags", "+faststart", out], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "watermark-video",
    name: "Watermark Video",
    desc: "Put your name or logo on videos",
    cat: "Video",
    icon: "stamp",
    kind: "file",
    accept: VIDEO_EXT,
    batch: "each",
    keywords: "logo brand copyright text overlay",
    options: [...watermarkOptions, encoderOption()],
    validate: validateWatermark,
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasVideo) throw new Error("No video stream found.");
      const graph = await watermarkGraph(ctx, p.dispW, p.dispH);
      const out = await ctx.out(outName(f, "-watermarked", "mp4"));
      await runVideoEncode(ctx, ctx.opts, "h264", (e) => [
        "-i", f.path, ...(ctx.opts.kind === "image" ? ["-i", ctx.opts.image] : []),
        "-filter_complex", graph, "-map", "[wm_out]", "-map", "0:a:0?",
        ...qualityCodecArgs(e, 20), "-c:a", "copy", "-movflags", "+faststart", out,
      ], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "watermark-image",
    name: "Watermark Images",
    desc: "Put your name or logo on photos, in bulk",
    cat: "Images",
    icon: "stamp",
    kind: "file",
    accept: STILL_EXT,
    batch: "each",
    keywords: "logo brand copyright text overlay photo",
    options: imageWatermarkOptions,
    preview: WatermarkPreview,
    note: "Drag the watermark in the preview to place it. Other images get it at the same relative spot.",
    validate: validateWatermark,
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.dispW || !p.dispH) throw new Error("Could not read the image size.");
      // The watermark is drawn by the same canvas code as the live preview (at this image's resolution),
      // then composited by ffmpeg at a numeric position, so the export matches the preview exactly.
      const o = ctx.opts as WatermarkOpts;
      const logo = o.kind === "image" ? await loadImagePath(ctx.opts.image) : undefined;
      const layer = renderWatermarkLayer(o, p.dispW, p.dispH, logo);
      const { x, y } = placeWatermark(p.dispW, p.dispH, layer.width, layer.height, Number(o.fx), Number(o.fy));
      const wm = await ctx.tmp("watermark.png");
      await writeFile(wm, await canvasBytes(layer, "png"));
      const fmt = sameFmt(f);
      const enc = encodeImage(fmt, QUALITY.high);
      const graph = `[1:v]format=rgba[_wm];[0:v:0][_wm]overlay=x=${x}:y=${y}:format=auto[wm_out]`;
      const full = enc.pre.length ? `${graph};[wm_out]${enc.pre.join(",")}[img]` : graph;
      const out = await ctx.out(outName(f, "-watermarked", fmt));
      await ctx.ffmpeg([
        "-i", f.path, "-i", wm,
        "-filter_complex", full, "-map", enc.pre.length ? "[img]" : "[wm_out]", ...enc.args, "-frames:v", "1", "-update", "1", out,
      ]);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
];
