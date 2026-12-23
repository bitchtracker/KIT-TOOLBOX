// Subtitle helpers: parse/write SRT and WebVTT, retime ASS, shift/stretch, transcripts.
// Pure functions (no app imports) so they can be unit-tested with plain node.

export interface Cue {
  start: number; // seconds
  end: number;
  text: string; // may contain \n
}

export interface SubtitleDecoding {
  text: string;
  encoding: string;
  /** true when the encoding was guessed (no BOM, not valid UTF-8): the text may contain wrong characters */
  assumed: boolean;
}

// Most frequent letters per script, to tell the 8-bit code pages apart (compared case-insensitively after decoding).
const FREQ: { enc: string; letters: string }[] = [
  { enc: "windows-1251", letters: "оеаинтсрвлкмдпуяыьгзбчхжшюцщэф" },
  { enc: "windows-1253", letters: "οατιενσρκπυμλδηχθγφβζξψω" },
  { enc: "windows-1255", letters: "יוהלראתמבשנעכדקםחפצסזגטךץ" },
  { enc: "windows-1256", letters: "اليمنوهبرتكدسعفقحجصخضطشزثذغظ" },
];

const isHigh = (c: number) => c >= 0x80;
const isAsciiLetter = (c: number) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);

/** True when most letters of most words with 8-bit bytes are 8-bit bytes: that is not Western text (accents sit among ASCII letters). */
function looksNonLatin(b: Uint8Array): boolean {
  let words = 0, heavy = 0, hi = 0, len = 0;
  const end = () => {
    if (hi > 0 && len >= 2) {
      words++;
      if (hi / len >= 0.8) heavy++;
    }
    hi = len = 0;
  };
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (isHigh(c) && c !== 0xa0 && c !== 0xd7 && c !== 0xf7) {
      hi++;
      len++;
    } else if (isAsciiLetter(c)) len++;
    else end();
  }
  end();
  return words > 0 && heavy / words >= 0.5;
}

function guessLegacy(b: Uint8Array): string {
  if (!looksNonLatin(b)) return "windows-1252";
  let best = "windows-1252", bestScore = 0;
  for (const { enc, letters } of FREQ) {
    const text = new TextDecoder(enc).decode(b).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    let score = 0, total = 0;
    for (const ch of text) {
      if (ch.charCodeAt(0) < 0x80) continue;
      total++;
      const k = letters.indexOf(ch);
      if (k >= 0) score += 1 + (letters.length - k) / letters.length;
    }
    const s = total ? score / total : 0;
    if (s > bestScore) { bestScore = s; best = enc; }
  }
  if (bestScore >= 0.6) return best;
  // East Asian double-byte code pages: accept one that decodes cleanly into its own script
  const cjk: { enc: string; re: RegExp }[] = [
    { enc: "shift_jis", re: /[\u3040-\u30ff]/g },
    { enc: "euc-kr", re: /[\uac00-\ud7af]/g },
    { enc: "gbk", re: /[\u4e00-\u9fff]/g },
    { enc: "big5", re: /[\u4e00-\u9fff]/g },
  ];
  for (const { enc, re } of cjk) {
    try {
      const text = new TextDecoder(enc, { fatal: true }).decode(b);
      let hiChars = 0;
      for (const ch of text) if (ch.charCodeAt(0) >= 0x80) hiChars++;
      if (hiChars > 0 && (text.match(re)?.length ?? 0) / hiChars >= 0.8) return enc;
    } catch {
      /* not this one */
    }
  }
  return "windows-1252";
}

/** UTF-16 without a BOM: ASCII text has a NUL in every second byte. */
function bomlessUtf16(b: Uint8Array): "utf-16le" | "utf-16be" | null {
  const n = Math.min(b.length, 4096) & ~1;
  if (n < 4) return null;
  let even = 0, odd = 0;
  for (let i = 0; i < n; i += 2) {
    if (b[i] === 0) even++;
    if (b[i + 1] === 0) odd++;
  }
  const pairs = n / 2;
  if (odd / pairs > 0.3 && even / pairs < 0.05) return "utf-16le";
  if (even / pairs > 0.3 && odd / pairs < 0.05) return "utf-16be";
  return null;
}

/** Decode subtitle bytes and report how: BOMs, strict UTF-8, UTF-16 without BOM, else a guessed legacy code page. */
export function decodeSubtitleWithInfo(bytes: Uint8Array): SubtitleDecoding {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le", assumed: false };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be", assumed: false };
  const u16 = bomlessUtf16(bytes);
  if (u16) return { text: new TextDecoder(u16).decode(bytes), encoding: u16, assumed: true };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, ""), encoding: "utf-8", assumed: false };
  } catch {
    const encoding = guessLegacy(bytes);
    return { text: new TextDecoder(encoding).decode(bytes), encoding, assumed: true };
  }
}

/** Warning for the user when the encoding was guessed; "" when it is certain. */
export const subtitleDecodeNotice = (d: SubtitleDecoding) =>
  d.assumed ? `The file isn't UTF-8; it was read as ${d.encoding}. If the letters look wrong, re-save the subtitles as UTF-8 first.` : "";

/** Decode subtitle bytes to text (see decodeSubtitleWithInfo for the encoding that was used). */
export const decodeSubtitle = (bytes: Uint8Array): string => decodeSubtitleWithInfo(bytes).text;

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

/** Remove `<...>` spans in one linear pass (a regex rescans the tail from every unclosed "<"). */
function stripAngleTags(t: string): string {
  let out = "", i = 0;
  for (;;) {
    const lt = t.indexOf("<", i);
    if (lt < 0) break;
    const gt = t.indexOf(">", lt + 1);
    if (gt < 0) break;
    out += t.slice(i, lt);
    i = gt + 1;
  }
  return out + t.slice(i);
}

/** Strip tags (<i>, {\an8}, <c.colorE5E5E5>, <00:00:01.000>) from cue text. */
export const plainText = (t: string) =>
  // &amp; is decoded last so a literal "&amp;lt;" doesn't turn into "<"
  stripAngleTags(t).replace(/\{\\[^}]*\}/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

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
