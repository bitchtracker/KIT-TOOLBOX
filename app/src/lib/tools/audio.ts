import { stemOf, extOf, engines } from "../backend";
import { outName } from "../jobs.svelte";
import { probe, parseTime, atempoChain, fmtTime, filterPath, AUDIO_EXT, VIDEO_EXT } from "../media";
import type { InFile, RunCtx, ToolDef } from "../types";

/** Encoder settings that keep a file's own format. Returns [ext, args]. */
export function keepFormat(f: InFile): [string, string[]] {
  const ext = extOf(f.name);
  switch (ext) {
    case "mp3": return ["mp3", ["-c:a", "libmp3lame", "-q:a", "2"]];
    case "m4a": case "aac": case "m4b": case "alac": return ["m4a", ["-c:a", "aac", "-b:a", "192k"]];
    case "wav": return ["wav", ["-c:a", "pcm_s16le"]];
    case "flac": return ["flac", ["-c:a", "flac"]];
    case "ogg": return ["ogg", ["-c:a", "libvorbis", "-q:a", "6"]];
    case "opus": return ["opus", ["-c:a", "libopus", "-b:a", "128k"]];
    case "aiff": case "aif": return ["aiff", ["-c:a", "pcm_s16be"]];
    case "wma": return ["wma", ["-c:a", "wmav2", "-b:a", "192k"]];
    case "ac3": return ["ac3", ["-c:a", "ac3", "-b:a", "384k"]];
    // video containers: keep the picture, re-encode only the sound
    case "mp4": case "mov": case "m4v": case "mkv": return [ext, ["-c:v", "copy", "-c:a", "aac", "-b:a", "192k"]];
    case "webm": return ["webm", ["-c:v", "copy", "-c:a", "libopus", "-b:a", "128k"]];
    case "avi": return ["avi", ["-c:v", "copy", "-c:a", "libmp3lame", "-q:a", "2"]];
    default: return ["m4a", ["-c:a", "aac", "-b:a", "192k"]];
  }
}
const isVideoFile = (f: InFile) => VIDEO_EXT.includes(extOf(f.name));
/** Map args: keep video (if any) + first audio track; keep cover art for audio files. */
const mapFor = (f: InFile) => (isVideoFile(f) ? ["-map", "0:v:0?", "-map", "0:a:0"] : ["-map", "0:a:0"]);
/** When keepFormat falls back to an audio container (m4a) the picture can't be copied into it. */
const mapForOutput = (f: InFile, enc: string[]) => (enc.includes("-c:v") ? mapFor(f) : ["-vn", "-map", "0:a:0"]);

export async function filterAudio(f: InFile, ctx: RunCtx, af: string, suffix: string) {
  const p = await probe(f.path);
  if (!p.hasAudio) throw new Error("No audio found in this file.");
  const [ext, enc] = keepFormat(f);
  const out = await ctx.out(outName(f, suffix, ext));
  await ctx.ffmpeg(["-i", f.path, ...mapForOutput(f, enc), "-af", af, ...enc, "-map_metadata", "0", ...(ext === "mp4" || ext === "mov" ? ["-movflags", "+faststart"] : []), out], p.duration);
  ctx.addOutput(out);
}

const FORMATS = [
  { value: "mp3", label: "MP3" }, { value: "m4a", label: "M4A" }, { value: "wav", label: "WAV" },
  { value: "flac", label: "FLAC" }, { value: "ogg", label: "OGG" }, { value: "opus", label: "Opus" },
];
const BITRATES = [
  { value: "128k", label: "128 kbps" }, { value: "192k", label: "192 kbps" }, { value: "256k", label: "256 kbps" }, { value: "320k", label: "320 kbps" },
];
function encodeArgs(fmt: string, bitrate: string): string[] {
  switch (fmt) {
    case "mp3": return ["-c:a", "libmp3lame", "-b:a", bitrate];
    case "m4a": return ["-c:a", "aac", "-b:a", bitrate];
    case "wav": return ["-c:a", "pcm_s16le"];
    case "flac": return ["-c:a", "flac"];
    case "ogg": return ["-c:a", "libvorbis", "-b:a", bitrate];
    case "opus": return ["-c:a", "libopus", "-b:a", bitrate === "320k" ? "256k" : bitrate];
    case "aiff": return ["-c:a", "pcm_s16be"];
  }
  throw new Error("Unknown format");
}
const lossy = (f: string) => ["mp3", "m4a", "ogg", "opus"].includes(f);
const coverOk = (f: string) => ["mp3", "m4a", "flac"].includes(f);

const SPEEDS = [
  { value: "0.5", label: "0.5×" }, { value: "0.75", label: "0.75×" }, { value: "0.9", label: "0.9×" },
  { value: "1.1", label: "1.1×" }, { value: "1.25", label: "1.25×" }, { value: "1.5", label: "1.5×" }, { value: "2", label: "2×" },
];

export const audioTools: ToolDef[] = [
  {
    id: "convert-audio",
    name: "Convert Audio",
    desc: "Change audio files to MP3, M4A, WAV, FLAC, OGG or Opus",
    cat: "Audio",
    icon: "convert",
    kind: "file",
    accept: [...AUDIO_EXT, ...VIDEO_EXT],
    batch: "each",
    keywords: "mp3 wav flac m4a format",
    options: [
      { key: "format", label: "Format", type: "seg", default: "mp3", choices: FORMATS },
      { key: "bitrate", label: "Bitrate", type: "select", default: "192k", choices: BITRATES, show: (o) => lossy(o.format) },
      { key: "rate", label: "Sample rate", type: "select", default: "orig", choices: [
        { value: "orig", label: "Keep original" }, { value: "44100", label: "44.1 kHz" }, { value: "48000", label: "48 kHz" }] },
      { key: "channels", label: "Channels", type: "seg", default: "orig", choices: [
        { value: "orig", label: "Original" }, { value: "2", label: "Stereo" }, { value: "1", label: "Mono" }] },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasAudio) throw new Error("No audio found in this file.");
      const fmt = ctx.opts.format as string;
      const keepCover = coverOk(fmt) && !isVideoFile(f);
      const out = await ctx.out(outName(f, extOf(f.name) === fmt ? "-converted" : "", fmt));
      await ctx.ffmpeg([
        "-i", f.path, "-map", "0:a:0", ...(keepCover ? ["-map", "0:v?", "-c:v", "copy", "-disposition:v", "attached_pic"] : ["-vn"]),
        ...encodeArgs(fmt, ctx.opts.bitrate),
        ...(ctx.opts.rate !== "orig" ? ["-ar", ctx.opts.rate] : []),
        ...(ctx.opts.channels !== "orig" ? ["-ac", ctx.opts.channels] : []),
        ...(fmt === "mp3" ? ["-id3v2_version", "3"] : []),
        "-map_metadata", "0", out,
      ], p.duration);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "trim-audio",
    name: "Trim Audio",
    desc: "Cut a song or recording down to the part you want",
    cat: "Audio",
    icon: "trim",
    kind: "file",
    accept: AUDIO_EXT,
    batch: "each",
    keywords: "cut shorten clip ringtone",
    options: [
      { key: "start", label: "Start", type: "time", default: "0:00", placeholder: "0:00", help: "Formats: 90, 1:30 or 1:02:30.5" },
      { key: "end", label: "End", type: "time", default: "", placeholder: "end of file" },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const start = parseTime(ctx.opts.start) ?? 0;
      const endRaw = parseTime(ctx.opts.end);
      const end = endRaw === null ? p.duration : Math.min(endRaw, p.duration || endRaw);
      if (p.duration && start >= p.duration) throw new Error(`Start ${fmtTime(start)} is past the end (${fmtTime(p.duration)}).`);
      if (end <= start) throw new Error("End must be after start.");
      const ext = extOf(f.name) || "mp3";
      const out = await ctx.out(outName(f, "-trimmed", ext));
      await ctx.ffmpeg(["-ss", String(start), "-to", String(end), "-i", f.path, "-map", "0:a:0", "-map", "0:v?", "-c", "copy", "-map_metadata", "0", out], end - start);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "merge-audio",
    name: "Merge Audio",
    desc: "Join tracks end to end, in your order",
    cat: "Audio",
    icon: "merge",
    kind: "file",
    accept: AUDIO_EXT,
    batch: "all",
    minFiles: 2,
    ordered: true,
    keywords: "join combine concat",
    options: [
      { key: "format", label: "Format", type: "seg", default: "mp3", choices: FORMATS.slice(0, 4) },
      { key: "bitrate", label: "Bitrate", type: "select", default: "192k", choices: BITRATES, show: (o) => lossy(o.format) },
      { key: "gap", label: "Silence between tracks", type: "number", default: 0, min: 0, max: 30, step: 0.5, suffix: "sec" },
    ],
    async runAll(files, ctx) {
      const ps = await Promise.all(files.map((f) => probe(f.path)));
      ps.forEach((p, i) => { if (!p.hasAudio) throw new Error(`${files[i].name} has no audio.`); });
      const gap = Number(ctx.opts.gap) || 0;
      const total = ps.reduce((a, p) => a + p.duration, 0) + gap * (files.length - 1);
      const args: string[] = [];
      files.forEach((f) => args.push("-i", f.path));
      const parts = files.map((_, i) =>
        `[${i}:a:0]aformat=sample_rates=48000:channel_layouts=stereo${gap && i < files.length - 1 ? `,apad=pad_dur=${gap}` : ""}[a${i}]`);
      parts.push(`${files.map((_, i) => `[a${i}]`).join("")}concat=n=${files.length}:v=0:a=1[a]`);
      const fmt = ctx.opts.format as string;
      const out = await ctx.out(`${stemOf(files[0].name)}-merged.${fmt}`);
      await ctx.ffmpeg([...args, "-filter_complex", parts.join(";"), "-map", "[a]", ...encodeArgs(fmt, ctx.opts.bitrate), out], total);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "clean-up-audio",
    name: "Clean Up Audio",
    desc: "Reduce background noise, rumble and hum in recordings",
    cat: "Audio",
    icon: "wave",
    kind: "file",
    accept: [...AUDIO_EXT, ...VIDEO_EXT],
    batch: "each",
    keywords: "noise reduction denoise hiss hum voice podcast",
    options: [
      { key: "method", label: "Method", type: "seg", default: "smart", choices: [
        { value: "smart", label: "Smart (best for speech)" }, { value: "classic", label: "Classic (music, any sound)" }],
        help: "Smart uses RNNoise, a small built-in noise model that works offline. Classic is a spectral filter." },
      { key: "strength", label: "Noise reduction", type: "seg", default: "medium", choices: [
        { value: "light", label: "Light" }, { value: "medium", label: "Medium" }, { value: "strong", label: "Strong" }] },
      { key: "voice", label: "Voice recording", type: "switch", default: true, help: "Removes low rumble and high hiss outside the voice range." },
      { key: "hum", label: "Remove mains hum", type: "seg", default: "off", choices: [
        { value: "off", label: "Off" }, { value: "50", label: "50 Hz (EU)" }, { value: "60", label: "60 Hz (US)" }] },
    ],
    async runEach(f, ctx) {
      const nr = { light: 8, medium: 14, strong: 22 }[ctx.opts.strength as string] ?? 14;
      const chain: string[] = [];
      if (ctx.opts.voice) chain.push("highpass=f=80", "lowpass=f=14000");
      if (ctx.opts.hum !== "off") {
        const b = Number(ctx.opts.hum);
        for (const k of [1, 2, 3, 4]) chain.push(`bandreject=f=${b * k}:width_type=q:w=30`);
      }
      if (ctx.opts.method === "smart") {
        const model = `${(await engines()).bin_dir}\\rnnoise-speech.rnnn`;
        const mix = ({ light: 0.65, medium: 0.85, strong: 1 } as Record<string, number>)[ctx.opts.strength as string] ?? 0.85;
        chain.push(`arnndn=m=${filterPath(model)}:mix=${mix}`);
      } else chain.push(`afftdn=nr=${nr}:nf=-40:tn=1`);
      await filterAudio(f, ctx, chain.join(","), "-cleaned");
    },
    network: "none",
    aliases: [],
  },
  {
    id: "normalize-volume",
    name: "Normalize Volume",
    desc: "Make tracks equally loud (EBU R128 loudness)",
    cat: "Audio",
    icon: "volume",
    kind: "file",
    accept: [...AUDIO_EXT, ...VIDEO_EXT],
    batch: "each",
    keywords: "loudness lufs level even quiet loud",
    options: [
      { key: "target", label: "Target", type: "seg", default: "-14", choices: [
        { value: "-14", label: "Music / streaming" }, { value: "-16", label: "Podcast / voice" }, { value: "-23", label: "Broadcast" }],
        help: "-14, -16 or -23 LUFS integrated loudness." },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      if (!p.hasAudio) throw new Error("No audio found in this file.");
      const I = Number(ctx.opts.target);
      const TP = I <= -20 ? -2 : -1;
      // pass 1: measure
      ctx.status(`Measuring loudness: ${f.name}`);
      const measureArgs = ["-hide_banner", "-nostdin", "-i", f.path, "-map", "0:a:0", "-af", `loudnorm=I=${I}:TP=${TP}:LRA=11:print_format=json`, "-f", "null", "-"];
      const r = await ctx.exec("ffmpeg", measureArgs);
      const m = /\{[\s\S]*?"input_i"[\s\S]*?\}/.exec(r.stderr);
      if (!m) throw new Error("Could not measure the loudness.");
      const j = JSON.parse(m[0]);
      ctx.progress(0.5);
      const af = `loudnorm=I=${I}:TP=${TP}:LRA=11:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true,aresample=${p.audioRate || 48000}`;
      const [ext, enc] = keepFormat(f);
      const out = await ctx.out(outName(f, "-normalized", ext));
      ctx.status(f.name);
      await ctx.ffmpeg(["-i", f.path, ...mapForOutput(f, enc), "-af", af, ...enc, "-map_metadata", "0", out], p.duration, [0.5, 1]);
      ctx.addOutput(out);
      ctx.note(`${f.name}: ${Number(j.input_i).toFixed(1)} → ${I} LUFS`);
    },
    network: "none",
    aliases: [],
  },
  {
    id: "change-volume",
    name: "Change Volume",
    desc: "Make audio or a video's sound louder or quieter",
    cat: "Audio",
    icon: "volume",
    kind: "file",
    accept: [...AUDIO_EXT, ...VIDEO_EXT],
    batch: "each",
    keywords: "louder quieter boost gain amplify",
    options: [
      { key: "unit", label: "Change by", type: "seg", default: "pct", choices: [{ value: "pct", label: "Percent" }, { value: "db", label: "Decibels" }] },
      { key: "pct", label: "New volume", type: "number", default: 150, min: 1, max: 1000, step: 5, suffix: "%", show: (o) => o.unit === "pct" },
      { key: "db", label: "Gain", type: "number", default: 6, min: -60, max: 40, step: 1, suffix: "dB", show: (o) => o.unit === "db" },
      { key: "limit", label: "Prevent clipping", type: "switch", default: true, help: "A limiter keeps peaks from distorting." },
    ],
    async runEach(f, ctx) {
      const v = ctx.opts.unit === "db" ? `${Number(ctx.opts.db)}dB` : String(Number(ctx.opts.pct) / 100);
      await filterAudio(f, ctx, `volume=${v}${ctx.opts.limit ? ",alimiter=limit=0.97:level=false" : ""}`, "-volume");
    },
    network: "none",
    aliases: [],
  },
  {
    id: "change-audio-speed",
    name: "Change Audio Speed",
    desc: "Play audio faster or slower, with or without pitch change",
    cat: "Audio",
    icon: "speed",
    kind: "file",
    accept: AUDIO_EXT,
    batch: "each",
    keywords: "tempo faster slower podcast audiobook",
    options: [
      { key: "speed", label: "Speed", type: "select", default: "1.25", choices: [...SPEEDS, { value: "custom", label: "Custom" }] },
      { key: "custom", label: "Custom speed", type: "number", default: 1.5, min: 0.25, max: 8, step: 0.05, suffix: "×", show: (o) => o.speed === "custom" },
      { key: "pitch", label: "Keep pitch", type: "switch", default: true, help: "Off gives the classic tape effect (higher when faster)." },
    ],
    async runEach(f, ctx) {
      const p = await probe(f.path);
      const s = ctx.opts.speed === "custom" ? Number(ctx.opts.custom) : Number(ctx.opts.speed);
      if (!(s > 0)) throw new Error("Speed must be greater than 0.");
      const rate = p.audioRate || 44100;
      const af = ctx.opts.pitch ? atempoChain(s) : `asetrate=${Math.round(rate * s)},aresample=${rate}`;
      const [ext, enc] = keepFormat(f);
      const out = await ctx.out(outName(f, `-${s}x`, ext));
      await ctx.ffmpeg(["-i", f.path, ...mapForOutput(f, enc), "-af", af, ...enc, "-map_metadata", "0", out], p.duration / s);
      ctx.addOutput(out);
    },
    network: "none",
    aliases: [],
  },
];
