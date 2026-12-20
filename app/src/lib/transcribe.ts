// Transcribe: parsing whisper.cpp output and writing TXT / SRT / VTT / JSON. Pure functions (no Tauri imports), unit-tested.

export interface Word {
  start: number;
  end: number;
  text: string;
  /** probability of the word's first token (0..1), when the engine reports it */
  p?: number;
}
export interface Segment {
  start: number;
  end: number;
  text: string;
  words?: Word[];
}
export interface Transcript {
  /** ISO code reported (or chosen) for the spoken language, "" when unknown */
  language: string;
  segments: Segment[];
}

// ---------------------------------------------------------------- languages

export const LANGUAGES: [string, string][] = [
  ["en", "English"], ["de", "German"], ["fr", "French"], ["es", "Spanish"], ["it", "Italian"], ["pt", "Portuguese"], ["nl", "Dutch"], ["pl", "Polish"],
  ["ru", "Russian"], ["uk", "Ukrainian"], ["tr", "Turkish"], ["ar", "Arabic"], ["he", "Hebrew"], ["fa", "Persian"], ["hi", "Hindi"], ["bn", "Bengali"],
  ["ur", "Urdu"], ["zh", "Chinese"], ["ja", "Japanese"], ["ko", "Korean"], ["vi", "Vietnamese"], ["th", "Thai"], ["id", "Indonesian"], ["ms", "Malay"],
  ["sv", "Swedish"], ["no", "Norwegian"], ["da", "Danish"], ["fi", "Finnish"], ["cs", "Czech"], ["sk", "Slovak"], ["hu", "Hungarian"], ["ro", "Romanian"],
  ["bg", "Bulgarian"], ["el", "Greek"], ["hr", "Croatian"], ["sr", "Serbian"], ["sl", "Slovenian"], ["lt", "Lithuanian"], ["lv", "Latvian"], ["et", "Estonian"],
  ["ca", "Catalan"], ["gl", "Galician"], ["eu", "Basque"], ["is", "Icelandic"], ["ga", "Irish"], ["cy", "Welsh"], ["af", "Afrikaans"], ["sw", "Swahili"],
  ["ta", "Tamil"], ["te", "Telugu"], ["mr", "Marathi"], ["ml", "Malayalam"], ["kn", "Kannada"], ["gu", "Gujarati"], ["pa", "Punjabi"], ["ne", "Nepali"],
  ["kk", "Kazakh"], ["az", "Azerbaijani"], ["hy", "Armenian"], ["ka", "Georgian"], ["be", "Belarusian"], ["mk", "Macedonian"], ["sq", "Albanian"], ["bs", "Bosnian"],
  ["mt", "Maltese"], ["tl", "Tagalog"], ["lb", "Luxembourgish"], ["la", "Latin"],
];
export const languageName = (code: string) => LANGUAGES.find(([c]) => c === code)?.[1] ?? code;

// ---------------------------------------------------------------- timestamps

/** "00:01:02,500" / "00:01:02.500" / "01:02.500" → seconds. NaN when it is not a timestamp. */
export function parseStamp(s: string): number {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(s.trim());
  if (!m) return NaN;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, "0")) / 1000;
}

function clock(sec: number, sep: "," | "."): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(ms % 1000, 3)}`;
}
export const srtStamp = (sec: number) => clock(sec, ",");
export const vttStamp = (sec: number) => clock(sec, ".");

/** Short display time for the editor: 1:02.5 or 1:02:03.5 */
export function shortStamp(sec: number): string {
  const t = Math.max(0, sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const ss = s.toFixed(1).padStart(4, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// ---------------------------------------------------------------- whisper.cpp output lines

/** "whisper_print_progress_callback: progress =  42%" → 0.42 */
export function parseProgress(line: string): number | null {
  const m = /progress\s*=\s*(\d{1,3})\s*%/.exec(line);
  return m ? Math.min(1, Number(m[1]) / 100) : null;
}

/** "whisper_full_with_state: auto-detected language: de (p = 0.987200)" */
export function parseDetectedLanguage(line: string): { code: string; p: number } | null {
  const m = /auto-detected language:\s*([a-z]{2,3})\s*\(p\s*=\s*([\d.]+)\)/.exec(line);
  return m ? { code: m[1], p: Number(m[2]) } : null;
}

/** A live segment line: "[00:00:02.400 --> 00:00:06.000]   Text". */
export function parseSegmentLine(line: string): Segment | null {
  const m = /^\[(\S+)\s+-->\s+(\S+)\]\s*(.*)$/.exec(line.trim());
  if (!m) return null;
  const start = parseStamp(m[1]);
  const end = parseStamp(m[2]);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return { start, end, text: m[3].trim() };
}

// ---------------------------------------------------------------- whisper.cpp --output-json-full

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Join BPE tokens into words: a token that starts with a space starts a new word. Special tokens ("[_BEG_]", "[_TT_42]") are skipped. */
function wordsOf(tokens: unknown[]): Word[] {
  const out: Word[] = [];
  for (const t of tokens) {
    if (!isRec(t) || typeof t.text !== "string" || /^\[_[A-Z]+_?\d*\]$/.test(t.text) || /^<\|.*\|>$/.test(t.text)) continue;
    const off = isRec(t.offsets) ? t.offsets : {};
    const from = Number(off.from) / 1000;
    const to = Number(off.to) / 1000;
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const startsWord = /^\s/.test(t.text) || !out.length;
    const last = out[out.length - 1];
    if (startsWord || !last) out.push({ start: from, end: Math.max(from, to), text: t.text.trim(), p: typeof t.p === "number" ? t.p : undefined });
    else {
      last.text += t.text;
      last.end = Math.max(last.end, to);
    }
  }
  return out.filter((w) => w.text);
}

/** Parse the file written by `whisper-cli -ojf`. Throws when it is not a whisper.cpp JSON result. */
export function parseWhisperJson(raw: string): Transcript {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new Error("The transcript file could not be read.");
  }
  if (!isRec(j) || !Array.isArray(j.transcription)) throw new Error("The transcript file has an unexpected format.");
  const language = isRec(j.result) && typeof j.result.language === "string" ? j.result.language : "";
  const segments: Segment[] = [];
  for (const s of j.transcription) {
    if (!isRec(s) || typeof s.text !== "string") continue;
    const off = isRec(s.offsets) ? s.offsets : {};
    const start = Number(off.from) / 1000;
    const end = Number(off.to) / 1000;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const text = s.text.trim();
    if (!text) continue;
    let words = Array.isArray(s.tokens) ? wordsOf(s.tokens) : [];
    // a multi-byte character split across tokens can't be restored per word: keep the segment, drop its word times
    if (words.map((w) => w.text).join("").replace(/\s/g, "") !== text.replace(/\s/g, "") || words.some((w) => w.text.includes("\uFFFD"))) words = [];
    segments.push({ start, end: Math.max(start, end), text, words: words.length ? words : undefined });
  }
  return { language, segments };
}

/** OpenAI-compatible `verbose_json` answer of /audio/transcriptions (segments, optional words). */
export function parseCloudTranscription(raw: string): Transcript {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new Error("The provider's answer was not JSON.");
  }
  if (!isRec(j)) throw new Error("The provider's answer has an unexpected format.");
  const language = typeof j.language === "string" ? j.language : "";
  const allWords: Word[] = Array.isArray(j.words)
    ? j.words.flatMap((w): Word[] => (isRec(w) && typeof w.word === "string" && Number.isFinite(Number(w.start)) ? [{ start: Number(w.start), end: Number(w.end), text: w.word.trim() }] : []))
    : [];
  const segments: Segment[] = [];
  if (Array.isArray(j.segments)) {
    for (const s of j.segments) {
      if (!isRec(s) || typeof s.text !== "string" || !s.text.trim()) continue;
      const start = Number(s.start);
      const end = Number(s.end);
      const words = allWords.filter((w) => w.start >= start - 0.01 && w.end <= end + 0.05);
      segments.push({ start, end, text: s.text.trim(), words: words.length ? words : undefined });
    }
  } else if (typeof j.text === "string" && j.text.trim()) {
    segments.push({ start: 0, end: Number(j.duration) || 0, text: j.text.trim() });
  }
  return { language, segments };
}

// ---------------------------------------------------------------- writers

export const toTxt = (t: Transcript) => t.segments.map((s) => s.text).join("\n") + (t.segments.length ? "\n" : "");

/** Subtitle blocks never overlap, always last at least 100 ms and never end before they start. */
function cues(t: Transcript): Segment[] {
  const list = t.segments.filter((s) => s.text.trim());
  return list.map((s, i) => {
    const next = list[i + 1];
    let end = Math.max(s.end, s.start + 0.1);
    if (next && end > next.start && next.start > s.start) end = next.start;
    return { ...s, end };
  });
}

export const toSrt = (t: Transcript) =>
  cues(t).map((s, i) => `${i + 1}\r\n${srtStamp(s.start)} --> ${srtStamp(s.end)}\r\n${s.text.trim().replace(/\r?\n+/g, " ")}\r\n`).join("\r\n");

export const toVtt = (t: Transcript) =>
  "WEBVTT\r\n\r\n" + cues(t).map((s) => `${vttStamp(s.start)} --> ${vttStamp(s.end)}\r\n${s.text.trim().replace(/\r?\n+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;")}\r\n`).join("\r\n");

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** JSON with segment and word timestamps in seconds. */
export function toJson(t: Transcript, source = ""): string {
  return JSON.stringify(
    {
      source: source || undefined,
      language: t.language || undefined,
      text: t.segments.map((s) => s.text).join(" "),
      segments: t.segments.map((s, i) => ({
        id: i, start: r3(s.start), end: r3(s.end), text: s.text,
        words: s.words?.map((w) => ({ start: r3(w.start), end: r3(w.end), word: w.text, ...(w.p === undefined ? {} : { probability: Math.round(w.p * 1000) / 1000 }) })),
      })),
    },
    null,
    2,
  );
}

export type Format = "txt" | "srt" | "vtt" | "json";
export const FORMATS: { id: Format; label: string }[] = [{ id: "txt", label: "TXT" }, { id: "srt", label: "SRT" }, { id: "vtt", label: "VTT" }, { id: "json", label: "JSON" }];

export function render(f: Format, t: Transcript, source = ""): string {
  return f === "txt" ? toTxt(t) : f === "srt" ? toSrt(t) : f === "vtt" ? toVtt(t) : toJson(t, source);
}

/** Index of the segment being spoken at `time` (the last one that started), or -1 before the first. */
export function segmentAt(segments: Segment[], time: number): number {
  let lo = 0;
  let hi = segments.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].start <= time + 0.001) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
