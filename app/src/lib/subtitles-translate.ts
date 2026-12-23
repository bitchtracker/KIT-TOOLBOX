// Subtitle files for translation: SRT / WebVTT / ASS are cut into a skeleton (numbers, timings, styles, headers,
// blank lines, line endings: never sent, never changed) and the text units that are translated. Style tags
// (<i>, {\an8}, {\i1}, <c.yellow>, <00:00:01.000>), ASS \N breaks and line breaks inside a cue become placeholders.
// Pure functions (no app imports) so they can be unit-tested with plain node.
import { SkeletonBuilder, type Skeleton } from "./translate-core.ts";

export type SubFormat = "srt" | "vtt" | "ass";

const EOL = /\r\n|\n|\r/;
const ARROW = /^\s*(?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?\s*-->\s*(?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?/;

/** Placeholder rule for SRT/VTT cue text: tags, ASS-style overrides some SRT files carry, entities, and the line breaks. */
export const CUE_TOKEN = /<\/?[a-zA-Z][^<>\n]*>|<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>|\{\\[^{}\n]*\}|&(?:amp|lt|gt|nbsp|lrm|rlm);|(?<![ \t])[ \t]*(?:\r\n|\n|\r)[ \t]*/;
/** Placeholder rule for ASS text: override blocks `{...}` and \N \n \h. */
export const ASS_TOKEN = /\{[^{}]*\}|\\[Nnh]/;

export function subFormat(name: string, text?: string): SubFormat | null {
  const e = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  if (e === "srt") return "srt";
  if (e === "vtt") return "vtt";
  if (e === "ass" || e === "ssa") return "ass";
  if (text && /^\uFEFF?WEBVTT/.test(text)) return "vtt";
  return null;
}

export const tokenFor = (f: SubFormat) => (f === "ass" ? ASS_TOKEN : CUE_TOKEN);

function split(text: string): { lines: string[]; sep: (k: number) => string } {
  const seps = text.match(new RegExp(EOL.source, "g")) ?? [];
  return { lines: text.split(EOL), sep: (k) => (k < seps.length ? seps[k] : "") };
}

/** SRT and WebVTT: the text lines under each timing line are one unit (inner line breaks are kept by the placeholders). */
export function skeletonCues(text: string): Skeleton {
  const { lines, sep } = split(text);
  const b = new SkeletonBuilder();
  let i = 0;
  while (i < lines.length) {
    b.lit(lines[i] + sep(i));
    const timing = ARROW.test(lines[i]);
    i++;
    if (!timing) continue;
    let j = i;
    while (j < lines.length && lines[j].trim() !== "") j++;
    if (j === i) continue;
    let raw = lines[i];
    for (let k = i + 1; k < j; k++) raw += sep(k - 1) + lines[k];
    b.unit(raw);
    b.lit(sep(j - 1));
    i = j;
  }
  return b.build();
}

/** ASS/SSA: only the Text field of `Dialogue:` lines (not Comment, not drawing commands). */
export function skeletonAss(text: string): Skeleton {
  const { lines, sep } = split(text);
  const b = new SkeletonBuilder();
  let inEvents = false;
  let fmt: string[] = ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"];
  lines.forEach((line, k) => {
    if (/^\s*\[.*\]\s*$/.test(line)) inEvents = /^\s*\[events\]/i.test(line);
    else if (inEvents && /^\s*format\s*:/i.test(line)) fmt = line.slice(line.indexOf(":") + 1).split(",").map((s) => s.trim().toLowerCase());
    const m = inEvents ? /^(\s*dialogue\s*:\s*)(.*)$/i.exec(line) : null;
    const ti = fmt.indexOf("text");
    if (m && ti >= 0) {
      let pos = 0;
      let ok = true;
      for (let n = 0; n < ti; n++) {
        const c = m[2].indexOf(",", pos);
        if (c < 0) {
          ok = false;
          break;
        }
        pos = c + 1;
      }
      const body = m[2].slice(pos);
      if (ok && !/\{[^}]*\\p[1-9]/.test(body)) {
        b.lit(m[1] + m[2].slice(0, pos));
        b.unit(body);
        b.lit(sep(k));
        return;
      }
    }
    b.lit(line + sep(k));
  });
  return b.build();
}

export function skeletonFor(f: SubFormat, text: string): Skeleton {
  return f === "ass" ? skeletonAss(text) : skeletonCues(text);
}

/** Output file name: `movie.srt` → `movie.de.srt`. */
export function withLang(name: string, lang: string): string {
  const m = /^(.*?)(\.[^./\\]+)?$/.exec(name)!;
  return `${m[1]}.${lang.toLowerCase()}${m[2] ?? ""}`;
}
