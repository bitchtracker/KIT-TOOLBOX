// Text to Speech (Phase 4D, section 4.5): pure helpers. Sentence splitting, subtitle timing plan, DOCX text,
// WAV header reading and the ffmpeg argument builders. No app imports, so plain `node` can unit-test it.

import { parseCues, plainText, type Cue } from "./subtitles.ts";

// ------------------------------------------------------------------ text → chunks

export interface Chunk {
  text: string;
  /** last chunk of a paragraph (blank line or line break after it): a longer pause follows */
  paragraphEnd: boolean;
}

const ABBR = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "no", "fig", "approx", "inc", "ltd", "co", "mt"]);
const CLOSERS = `"'”’)]»`;

/** Markdown → speakable text (links keep their label, code fences and images are dropped, markers removed). */
export function stripMarkdown(md: string): string {
  return md
    .replace(/\r\n?/g, "\n")
    .replace(/^```[\s\S]*?^```/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/gm, "$1.")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/^[ \t]*([-*+]|\d+[.)])[ \t]+/gm, "")
    .replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\.\.\.\s*$/gm, "…");
}

/** Split one paragraph line into sentences; keeps the punctuation. */
export function sentences(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  const re = /[.!?…。！？]+/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    let end = m.index + m[0].length;
    while (end < line.length && CLOSERS.includes(line[end])) end++;
    const ideographic = /[。！？]/.test(m[0]);
    if (!ideographic && end < line.length && !/\s/.test(line[end])) continue; // 3.14, a.b, example.com
    if (m[0] === ".") {
      const word = /([\p{L}.]+)$/u.exec(line.slice(start, m.index))?.[1]?.toLowerCase() ?? "";
      if (ABBR.has(word) || /^\p{Lu}$/u.test(line.slice(Math.max(start, m.index - 1), m.index)) && /^\s+\p{Lu}\./u.test(line.slice(end))) continue;
      if (ABBR.has(word.replace(/\.$/, ""))) continue;
    }
    const s = line.slice(start, end).trim();
    if (s) out.push(s);
    start = end;
  }
  const rest = line.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** Break a sentence longer than `max` at clause marks, then at spaces. */
function breakLong(s: string, max: number): string[] {
  if (s.length <= max) return [s];
  const parts: string[] = [];
  let cur = "";
  for (const piece of s.split(/(?<=[,;:–—])\s+/)) {
    if (cur && cur.length + piece.length + 1 > max) {
      parts.push(cur);
      cur = "";
    }
    cur = cur ? `${cur} ${piece}` : piece;
  }
  if (cur) parts.push(cur);
  const out: string[] = [];
  for (const p of parts) {
    if (p.length <= max) {
      out.push(p);
      continue;
    }
    let line = "";
    for (const w of p.split(/\s+/)) {
      if (line && line.length + w.length + 1 > max) {
        out.push(line);
        line = "";
      }
      // a single "word" longer than max (URLs, no-space scripts): hard cut
      for (let w2 = w; ; ) {
        if (w2.length <= max) {
          line = line ? `${line} ${w2}` : w2;
          break;
        }
        if (line) out.push(line);
        line = "";
        out.push(w2.slice(0, max));
        w2 = w2.slice(max);
      }
    }
    if (line) out.push(line);
  }
  return out;
}

/**
 * Split text into pieces for synthesis: every line break ends a piece, sentences are packed together up to
 * `max` characters, and a sentence longer than that is broken at commas, then at spaces.
 */
export function splitText(text: string, max = 240): Chunk[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: Chunk[] = [];
  let blank = true;
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(line)) {
      if (!line && out.length) out[out.length - 1].paragraphEnd = true;
      blank = true;
      continue;
    }
    blank = false;
    let cur = "";
    for (const s of sentences(line).flatMap((x) => breakLong(x, max))) {
      if (cur && cur.length + s.length + 1 > max) {
        out.push({ text: cur, paragraphEnd: false });
        cur = "";
      }
      cur = cur ? `${cur} ${s}` : s;
    }
    if (cur) out.push({ text: cur, paragraphEnd: true });
  }
  void blank;
  return out;
}

/** Number of characters a job will synthesize. */
export const countSpeakable = (text: string) => text.replace(/\s+/g, " ").trim().length;

/** First sentences of a text (about `max` characters) for the preview button. */
export function previewSample(text: string, max = 220): string {
  const chunks = splitText(text, max);
  if (!chunks.length) return "";
  let out = chunks[0].text;
  for (const c of chunks.slice(1)) {
    if (out.length + c.text.length + 1 > max) break;
    out += ` ${c.text}`;
  }
  return out;
}

// ------------------------------------------------------------------ DOCX

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });

/** Text of a Word document from its `word/document.xml`: one line per paragraph. */
export function docxXmlToText(xml: string): string {
  const lines: string[] = [];
  for (const p of xml.split(/<\/w:p>/)) {
    let line = "";
    for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g)) {
      line += m[1] !== undefined ? unescapeXml(m[1]) : m[0].startsWith("<w:tab") ? " " : "\n";
    }
    if (/<w:p[\s>]/.test(p) || line) lines.push(line.replace(/[ \t]+/g, " ").trim());
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ------------------------------------------------------------------ subtitles

export interface SpeechCue {
  /** position in the subtitle file (1-based) for messages */
  n: number;
  start: number;
  end: number;
  text: string;
}

/** Cues with their tags stripped and line breaks joined; empty cues are dropped. */
export function speechCues(srtOrVtt: string): SpeechCue[] {
  const out: SpeechCue[] = [];
  parseCues(srtOrVtt).forEach((c: Cue, i) => {
    const text = plainText(c.text).replace(/\s+/g, " ").trim();
    if (/[\p{L}\p{N}]/u.test(text)) out.push({ n: i + 1, start: c.start, end: Math.max(c.end, c.start), text });
  });
  return out;
}

export const MAX_SPEEDUPS = [1.25, 1.5, 2];

const clock = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
};

/**
 * Speed each cue up just enough to fit its time slot, never above `maxSpeedup` and never slowing it down.
 * `natural[i]` is the length in seconds of cue i spoken at the chosen voice speed.
 */
export function planTempo(cues: { n: number; start: number; end: number }[], natural: number[], maxSpeedup: number): { tempo: number[]; warnings: string[] } {
  const tempo: number[] = [];
  const warnings: string[] = [];
  cues.forEach((c, i) => {
    const win = Math.max(0.2, c.end - c.start);
    const nat = natural[i];
    let t = 1;
    if (nat > win * 1.02) t = Math.min(nat / win, maxSpeedup);
    tempo.push(Math.round(t * 1000) / 1000);
    if (nat / t > win + 0.25) {
      warnings.push(`Cue ${c.n} (${clock(c.start)}): speech takes ${nat.toFixed(1)} s but the slot is ${win.toFixed(1)} s${t > 1 ? `; sped up ${t.toFixed(2)}× (the limit) and still ${(nat / t - win).toFixed(1)} s too long` : ""}. It will run into the next cue.`);
    }
  });
  return { tempo, warnings };
}

export interface Placement {
  /** where the spoken cue starts in the output */
  start: number;
  /** silence before it, after the previous cue */
  gapBefore: number;
  /** seconds it starts later than the subtitle (previous cue still speaking) */
  late: number;
}

/** Place each spoken cue at its subtitle start; a cue that follows an overlong one starts right after it. */
export function placeCues(cues: { start: number; end: number }[], durations: number[]): { places: Placement[]; total: number } {
  const places: Placement[] = [];
  let cursor = 0;
  cues.forEach((c, i) => {
    const start = Math.max(c.start, cursor);
    places.push({ start, gapBefore: start - cursor, late: start - c.start });
    cursor = start + durations[i];
  });
  const lastEnd = cues.length ? cues[cues.length - 1].end : 0;
  return { places, total: Math.max(cursor, lastEnd) };
}

// ------------------------------------------------------------------ WAV

export interface WavInfo {
  rate: number;
  channels: number;
  bits: number;
  seconds: number;
}

/** Read the sample rate, channels and length of a PCM WAV from its bytes (tolerates a streaming header with a bogus size). */
export function wavInfo(b: Uint8Array): WavInfo {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file.");
  let rate = 0, channels = 0, bits = 0;
  for (let o = 12; o + 8 <= b.length; ) {
    const id = tag(o);
    let size = dv.getUint32(o + 4, true);
    if (id === "fmt ") {
      channels = dv.getUint16(o + 10, true);
      rate = dv.getUint32(o + 12, true);
      bits = dv.getUint16(o + 22, true);
    } else if (id === "data") {
      if (!rate || !channels || !bits) throw new Error("WAV data before its format.");
      if (size === 0 || size > b.length - o - 8) size = b.length - o - 8;
      return { rate, channels, bits, seconds: size / (rate * channels * (bits / 8)) };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error("WAV has no audio data.");
}

// ------------------------------------------------------------------ ffmpeg

export type TtsFormat = "mp3" | "m4a" | "wav";
export const TTS_FORMATS: { value: TtsFormat; label: string }[] = [
  { value: "mp3", label: "MP3" },
  { value: "m4a", label: "M4A" },
  { value: "wav", label: "WAV" },
];
export const TTS_BITRATES = ["64k", "96k", "128k", "192k"];

/** The same encoder settings as Convert Audio (src/lib/tools/audio.ts). */
export function encodeArgs(fmt: TtsFormat, bitrate: string): string[] {
  switch (fmt) {
    case "mp3": return ["-c:a", "libmp3lame", "-b:a", bitrate];
    case "m4a": return ["-c:a", "aac", "-b:a", bitrate];
    case "wav": return ["-c:a", "pcm_s16le"];
  }
}

export const MAX_SEMITONES = 8;

/** Pitch shift by semitones without changing the length: resample up/down, then restore the tempo. */
export function pitchFilter(semitones: number, rate: number): string {
  if (!semitones) return "";
  const f = 2 ** (Math.max(-MAX_SEMITONES, Math.min(MAX_SEMITONES, semitones)) / 12);
  return `asetrate=${Math.round(rate * f)},aresample=${rate},atempo=${(1 / f).toFixed(6)}`;
}

/** Filter chain for one piece: optional speed-up (SRT fitting) and optional pitch. Empty = nothing to do. */
export function pieceFilter(o: { semitones: number; rate: number; tempo?: number }): string {
  const parts: string[] = [];
  if (o.tempo && Math.abs(o.tempo - 1) > 0.005) parts.push(`atempo=${o.tempo.toFixed(4)}`);
  const p = pitchFilter(o.semitones, o.rate);
  if (p) parts.push(p);
  return parts.join(",");
}

/** Re-render one WAV piece through a filter (always PCM WAV, same rate and channels). */
export const filterArgs = (input: string, output: string, af: string): string[] =>
  ["-hide_banner", "-v", "error", "-y", "-i", input, "-af", af, "-c:a", "pcm_s16le", output];

/** A silence WAV that matches the voice's format. */
export const silenceArgs = (rate: number, channels: number, seconds: number, output: string): string[] =>
  ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", `anullsrc=r=${rate}:cl=${channels === 1 ? "mono" : "stereo"}`, "-t", seconds.toFixed(3), "-c:a", "pcm_s16le", output];

const q = (p: string) => `'${p.replace(/\\/g, "/").replace(/'/g, `'\\''`)}'`;

export type ConcatItem = { file: string } | { silence: string; seconds: number };

/** ffmpeg concat-demuxer list: pieces and pieces of one long silence file (inpoint/outpoint). */
export function concatList(items: ConcatItem[]): string {
  const lines = ["ffconcat version 1.0"];
  for (const it of items) {
    if ("file" in it) lines.push(`file ${q(it.file)}`);
    else if (it.seconds > 0.0005) lines.push(`file ${q(it.silence)}`, "inpoint 0", `outpoint ${it.seconds.toFixed(4)}`);
  }
  return lines.join("\n") + "\n";
}

/** Join the list into the final file: optional filter (pitch), optional padding to a minimum length, then encode. */
export function exportArgs(o: { list: string; output: string; format: TtsFormat; bitrate: string; filter?: string; padTo?: number }): string[] {
  const af = [o.filter, o.padTo ? `apad=whole_dur=${o.padTo.toFixed(3)}` : ""].filter(Boolean).join(",");
  return ["-hide_banner", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", o.list, ...(af ? ["-af", af] : []), "-vn", ...encodeArgs(o.format, o.bitrate), ...(o.format === "m4a" ? ["-movflags", "+faststart"] : []), o.output];
}

/** Piper's `--length_scale` for a speed factor (2× faster = 0.5). */
export const lengthScale = (speed: number) => Math.round((1 / Math.max(0.25, Math.min(4, speed))) * 1000) / 1000;

/** One JSON line per piece for `piper --json-input`: text plus the WAV it should write. */
export const piperInput = (pieces: { text: string; out: string }[]) =>
  pieces.map((p) => JSON.stringify({ text: p.text.replace(/\s+/g, " "), output_file: p.out })).join("\n") + "\n";

/** Pause (seconds) after a piece in plain-text mode. */
export const pauseAfter = (c: Chunk) => (c.paragraphEnd ? 0.45 : 0.05);

/** File name stem for the result. */
export const resultStem = (source: string) => (source ? source.replace(/\.[^.\\/]*$/, "") + " (speech)" : "speech");
