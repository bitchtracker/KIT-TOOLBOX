// Subtitle helpers: parse/write SRT and WebVTT, retime ASS, shift/stretch, transcripts.
// Pure functions (no app imports) so they can be unit-tested with plain node.

export interface Cue {
  start: number; // seconds
  end: number;
  text: string; // may contain \n
}

/** Decode subtitle bytes: UTF-8 (with/without BOM), UTF-16 with BOM, else Windows-1252. */
export function decodeSubtitle(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** "01:02:03,456" / "02:03.456" / "1:02:03.45" → seconds */
export function parseStamp(s: string): number {
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?\s*$/.exec(s);
  if (!m) throw new Error(`Bad timestamp "${s}"`);
  const frac = m[4] ? Number(m[4].padEnd(3, "0")) / 1000 : 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
}

function stamp(sec: number, sep: "," | "."): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(ms % 1000, 3)}`;
}

/** ASS uses h:mm:ss.cc (centiseconds) */
function assStamp(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${h}:${p(m)}:${p(s)}.${p(cs % 100)}`;
}

const ARROW = /^\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)/;

/** Parse SRT or WebVTT (format is auto-detected from the cue lines). */
export function parseCues(text: string): Cue[] {
  // a blank separator line may contain spaces or tabs
  const blocks = text.replace(/\r\n?/g, "\n").split(/\n[ \t]*(?:\n[ \t]*)+/);
  const cues: Cue[] = [];
  for (const b of blocks) {
    const lines = b.split("\n");
    const i = lines.findIndex((l) => ARROW.test(l));
    if (i < 0) continue; // header, NOTE, STYLE, REGION blocks
    const m = ARROW.exec(lines[i])!;
    const body = lines.slice(i + 1).join("\n").trim();
    cues.push({ start: parseStamp(m[1]), end: parseStamp(m[2]), text: body });
  }
  return cues;
}

export function toSrt(cues: Cue[]): string {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${c.text}\n`).join("\n");
}

export function toVtt(cues: Cue[]): string {
  return "WEBVTT\n\n" + cues.map((c) => `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${c.text}\n`).join("\n");
}

/**
 * Retime: t' = (t - anchor) * factor + anchor + offset. Cues that end before 0 are dropped, cues
 * that start before 0 are clipped. `factor` converts frame rates, e.g. 23.976 → 25 = 23.976/25.
 */
export function retime(cues: Cue[], offset: number, factor = 1): Cue[] {
  const out: Cue[] = [];
  for (const c of cues) {
    const start = c.start * factor + offset;
    const end = c.end * factor + offset;
    if (end <= 0) continue;
    out.push({ ...c, start: Math.max(0, start), end });
  }
  return out;
}

/** Shift/stretch the Dialogue lines of an ASS/SSA file, leaving styles and everything else intact. */
export function retimeAss(text: string, offset: number, factor = 1): string {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let fmt: string[] = ["layer", "start", "end"];
  let inEvents = false;
  const out: string[] = [];
  for (const line of lines) {
    if (/^\[.*\]\s*$/.test(line)) inEvents = /^\[events\]/i.test(line.trim());
    if (inEvents && /^format\s*:/i.test(line)) fmt = line.slice(line.indexOf(":") + 1).split(",").map((s) => s.trim().toLowerCase());
    const m = inEvents ? /^(dialogue|comment)\s*:\s*(.*)$/i.exec(line) : null;
    if (!m) {
      out.push(line);
      continue;
    }
    const parts = m[2].split(",");
    const si = fmt.indexOf("start");
    const ei = fmt.indexOf("end");
    if (si < 0 || ei < 0 || parts.length < fmt.length) {
      out.push(line);
      continue;
    }
    const s = parseStamp(parts[si]) * factor + offset;
    const e = parseStamp(parts[ei]) * factor + offset;
    if (e <= 0) continue;
    parts[si] = assStamp(Math.max(0, s));
    parts[ei] = assStamp(e);
    out.push(`${line.slice(0, line.indexOf(":") + 1)} ${parts.join(",")}`);
  }
  return out.join(nl);
}

/** Strip tags (<i>, {\an8}, <c.colorE5E5E5>, <00:00:01.000>) from cue text. */
export const plainText = (t: string) =>
  // &amp; is decoded last so a literal "&amp;lt;" doesn't turn into "<"
  t.replace(/<[^>]*>/g, "").replace(/\{\\[^}]*\}/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/**
 * WebVTT → readable transcript. YouTube auto-captions repeat each line 2-3 times as they scroll;
 * consecutive duplicates and lines already contained in the previous cue are removed.
 */
export function vttToTranscript(vtt: string): string {
  const lines: string[] = [];
  for (const c of parseCues(vtt)) {
    for (const raw of plainText(c.text).split("\n")) {
      const l = raw.replace(/\s+/g, " ").trim();
      if (!l) continue;
      if (lines.length && (lines[lines.length - 1] === l || lines[lines.length - 1].endsWith(l))) continue;
      lines.push(l);
    }
  }
  // join into paragraphs: break after sentence ends, roughly every ~6 lines
  const paras: string[] = [];
  let cur: string[] = [];
  for (const l of lines) {
    cur.push(l);
    if (cur.length >= 6 && /[.!?…"]$/.test(l)) {
      paras.push(cur.join(" "));
      cur = [];
    }
  }
  if (cur.length) paras.push(cur.join(" "));
  return paras.join("\n\n") + "\n";
}

/** Frame-rate presets for "speed fix" (from → to). */
export const FPS = [23.976, 24, 25, 29.97, 30];
