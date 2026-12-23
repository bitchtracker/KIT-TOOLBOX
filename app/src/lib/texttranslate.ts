// TXT and Markdown for translation: a skeleton of everything that must stay (code fences, front matter, tables'
// separators, heading marks, list markers, blank lines, line endings) plus the paragraphs that are translated.
// Inline code, link targets, URLs, HTML tags, emphasis marks and line breaks are protected as placeholders.
// Pure functions (no app imports) so they can be unit-tested with plain node.
import { SkeletonBuilder, type Skeleton } from "./translate-core.ts";

export const TXT_TOKEN = /https?:\/\/[^\s<>"')\]]+|[\w.+-]+@[\w-]+\.[\w.-]+|(?<![ \t])[ \t]*(?:\r\n|\n|\r)[ \t]*/;

export const MD_TOKEN = new RegExp(
  [
    "(`+)(?!`)[\\s\\S]*?[^`]\\1(?!`)", // inline code
    "\\]\\([^)\\n]{0,500}\\)", // link / image target
    "\\]\\[[^\\]\\n]{0,200}\\]", // reference link label
    "<\\/?[a-zA-Z][^<>\\n]{0,500}>", // HTML tag
    "<(?:https?|mailto):[^<>\\n]{1,500}>", // autolink
    "https?:\\/\\/[^\\s<>\"')\\]]+", // bare URL
    "\\[\\^[^\\]\\n]+\\]", // footnote reference
    "\\*{1,3}|~~", // emphasis marks
    "(?<![\\w])_{1,2}(?=\\S)|(?<=\\S)_{1,2}(?![\\w])", // underscore emphasis (not snake_case)
    "\\\\[\\\\`*_{}\\[\\]()#+\\-.!|>~]", // backslash escapes
    "\\\\(?=\\r?\\n)", // backslash line break
    ":[a-z_][a-z0-9_+-]*:", // :emoji:
    "&(?:[a-zA-Z]+|#\\d+|#x[0-9a-fA-F]+);", // entities
    "(?<![ \\t])[ \\t]*(?:\\r\\n|\\n|\\r)[ \\t]*", // line break inside a paragraph
  ].join("|"),
);

const EOL = /\r\n|\n|\r/;
function split(text: string): { lines: string[]; sep: (k: number) => string } {
  const seps = text.match(new RegExp(EOL.source, "g")) ?? [];
  return { lines: text.split(EOL), sep: (k) => (k < seps.length ? seps[k] : "") };
}

/** Plain text: each paragraph (lines up to a blank line) is one unit; line breaks inside it are kept. */
export function skeletonTxt(text: string): Skeleton {
  const { lines, sep } = split(text);
  const b = new SkeletonBuilder();
  let k = 0;
  while (k < lines.length) {
    if (lines[k].trim() === "") {
      b.lit(lines[k] + sep(k));
      k++;
      continue;
    }
    let j = k;
    let raw = lines[k];
    while (j + 1 < lines.length && lines[j + 1].trim() !== "") {
      raw += sep(j) + lines[j + 1];
      j++;
    }
    b.unit(raw);
    b.lit(sep(j));
    k = j + 1;
  }
  return b.build();
}

/** Split a table row at pipes that are neither escaped nor inside inline code. */
function splitCells(line: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let code = 0; // length of the open backtick run, 0 when outside code
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\" && i + 1 < line.length) {
      cur += c + line[++i];
    } else if (c === "`") {
      let j = i;
      while (line[j + 1] === "`") j++;
      const run = j - i + 1;
      if (code === 0) code = run;
      else if (code === run) code = 0;
      cur += line.slice(i, j + 1);
      i = j;
    } else if (c === "|" && code === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  return parts;
}

const FENCE = /^\s*(`{3,}|~{3,})/;
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const REFDEF = /^\s{0,3}\[[^\]\n]+\]:\s/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** ATX heading: [prefix incl. marks, text, closing marks] or null. Linear (a regex backtracks over blank runs). */
function parseHeading(line: string): [string, string, string] | null {
  let a = 0;
  while (a < 3 && a < line.length && /\s/.test(line[a])) a++;
  let n = a;
  while (n < line.length && line[n] === "#") n++;
  if (n - a < 1 || n - a > 6 || n >= line.length || !/\s/.test(line[n])) return null;
  let b = n;
  while (b < line.length && /\s/.test(line[b])) b++;
  let e = line.length;
  while (e > b && /\s/.test(line[e - 1])) e--;
  let t = e;
  while (t > b && line[t - 1] === "#") t--;
  let p = t;
  while (p > b && /\s/.test(line[p - 1])) p--;
  if (t < e && p < t && p > b) return [line.slice(0, b), line.slice(b, p), line.slice(p)];
  return [line.slice(0, b), line.slice(b), ""];
}
const PREFIX = /^(\s*(?:>\s?)*)(?:((?:[-*+]|\d{1,9}[.)])\s+)(\[[ xX]\]\s+)?)?/;

/** Markdown: keep code, front matter, tables' structure, heading and list marks; translate the prose. */
export function skeletonMd(text: string): Skeleton {
  const { lines, sep } = split(text);
  const b = new SkeletonBuilder();
  let pend: string | null = null;
  let pendEol = "";
  let fence: string | null = null;
  let inList = false;
  let prevBlank = true;
  const flush = () => {
    if (pend !== null) {
      b.unit(pend);
      b.lit(pendEol);
      pend = null;
    }
  };
  let start = 0;
  if (/^---\s*$/.test(lines[0] ?? "")) {
    const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) {
      for (; start <= end; start++) b.lit(lines[start] + sep(start));
    }
  }
  for (let k = start; k < lines.length; k++) {
    const line = lines[k];
    const eol = sep(k);
    if (fence) {
      b.lit(line + eol);
      const m = FENCE.exec(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
      continue;
    }
    if (line.trim() === "") {
      flush();
      b.lit(line + eol);
      prevBlank = true;
      continue;
    }
    const pre = PREFIX.exec(line)!;
    if (!pre[2] && prevBlank && !/^\s/.test(line)) inList = false;
    const f = FENCE.exec(line);
    if (f) {
      flush();
      fence = f[1];
      b.lit(line + eol);
      prevBlank = false;
      continue;
    }
    if (HR.test(line) || /^\s*=+\s*$/.test(line) || REFDEF.test(line)) {
      flush();
      b.lit(line + eol);
      prevBlank = false;
      continue;
    }
    const isPlain = pre[0].trim() === "" && pre[0] === (/^\s*/.exec(line)![0]);
    // lazy continuation of the open paragraph
    if (pend !== null && isPlain && !/^\s*\|/.test(line) && !parseHeading(line)) {
      pend += pendEol + line;
      pendEol = eol;
      prevBlank = false;
      continue;
    }
    flush();
    if (prevBlank && !inList && /^( {4}|\t)/.test(line)) {
      b.lit(line + eol);
      prevBlank = false;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      if (TABLE_SEP.test(line)) b.lit(line + eol);
      else {
        // cells are units, the pipes and the spaces around them stay
        const parts = splitCells(line);
        parts.forEach((p, i) => {
          if (i > 0) b.lit("|");
          const lead = /^\s*/.exec(p)![0];
          const trail = /\s*$/.exec(p.slice(lead.length))![0];
          const core = p.slice(lead.length, p.length - trail.length);
          if (core === "") b.lit(p);
          else {
            b.lit(lead);
            b.unit(core);
            b.lit(trail);
          }
        });
        b.lit(eol);
      }
      prevBlank = false;
      continue;
    }
    const h = parseHeading(line);
    if (h) {
      b.lit(h[0]);
      b.unit(h[1]);
      b.lit(h[2] + eol);
      prevBlank = false;
      continue;
    }
    if (pre[2]) inList = true;
    b.lit(pre[0]);
    const body = line.slice(pre[0].length);
    if (pre[0].includes(">")) {
      b.unit(body);
      b.lit(eol);
    } else {
      pend = body;
      pendEol = eol;
    }
    prevBlank = false;
  }
  flush();
  return b.build();
}

export type TextFormat = "txt" | "md";
export const textFormat = (name: string): TextFormat | null => {
  const e = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  return e === "txt" ? "txt" : e === "md" || e === "markdown" ? "md" : null;
};
export const skeletonText = (f: TextFormat, text: string) => (f === "md" ? skeletonMd(text) : skeletonTxt(text));
export const textToken = (f: TextFormat) => (f === "md" ? MD_TOKEN : TXT_TOKEN);
