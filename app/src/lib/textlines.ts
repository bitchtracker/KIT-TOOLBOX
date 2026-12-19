// Pure line operations for the Text Lines tool (no DOM, no Svelte; runnable under node).

export type SortMode = "none" | "az" | "za" | "natural" | "length" | "length-desc";

export interface LineOptions {
  /** "split" turns `splitSep` into new lines before anything else */
  split: boolean;
  splitSep: string;
  trim: boolean;
  removeEmpty: boolean;
  filterMode: "none" | "keep" | "remove";
  filterText: string;
  filterCase: boolean; // true = case-sensitive
  find: string;
  replace: string;
  regex: boolean;
  findCase: boolean;
  dedupe: boolean;
  dedupeIgnoreCase: boolean;
  sort: SortMode;
  reverse: boolean;
  shuffle: boolean;
  prefix: string;
  suffix: string;
  number: boolean;
  join: boolean;
  joinSep: string;
}

export const defaultOptions = (): LineOptions => ({
  split: false,
  splitSep: ",",
  trim: false,
  removeEmpty: false,
  filterMode: "none",
  filterText: "",
  filterCase: false,
  find: "",
  replace: "",
  regex: false,
  findCase: true,
  dedupe: false,
  dedupeIgnoreCase: false,
  sort: "none",
  reverse: false,
  shuffle: false,
  prefix: "",
  suffix: "",
  number: false,
  join: false,
  joinSep: ", ",
});

export interface LineResult {
  output: string;
  linesIn: number;
  linesOut: number;
  duplicates: number;
  error: string;
}

/** Interpret \n, \t and \\ in separators typed by the user. */
export function unescapeSep(s: string): string {
  return s.replace(/\\(n|t|r|\\)/g, (_m, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : "\\"));
}

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  // a final newline terminates the last line, it doesn't start an empty one
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

const collatorNatural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const collatorPlain = new Intl.Collator(undefined, { sensitivity: "variant" });

export function sortLines(lines: string[], mode: SortMode): string[] {
  const a = [...lines];
  switch (mode) {
    case "az":
      return a.sort((x, y) => collatorPlain.compare(x, y));
    case "za":
      return a.sort((x, y) => collatorPlain.compare(y, x));
    case "natural":
      return a.sort((x, y) => collatorNatural.compare(x, y) || collatorPlain.compare(x, y));
    case "length":
      return a.sort((x, y) => [...x].length - [...y].length);
    case "length-desc":
      return a.sort((x, y) => [...y].length - [...x].length);
    default:
      return a;
  }
}

/** Remove duplicates keeping the first occurrence. Returns [lines, removedCount]. */
export function dedupeLines(lines: string[], ignoreCase: boolean): [string[], number] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lines) {
    const k = ignoreCase ? l.toLocaleLowerCase() : l;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return [out, lines.length - out.length];
}

/** Fisher–Yates shuffle with an injected rng(n) → integer in [0, n). */
export function shuffleLines(lines: string[], rng: (n: number) => number): string[] {
  const a = [...lines];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Fixed order: split → trim → find/replace → filter → remove empty → dedupe → sort →
 * shuffle → reverse → prefix/suffix → number → join.
 */
export function processLines(text: string, o: LineOptions, rng: (n: number) => number = (n) => Math.floor(Math.random() * n)): LineResult {
  const res: LineResult = { output: "", linesIn: 0, linesOut: 0, duplicates: 0, error: "" };
  let lines = splitLines(text);
  res.linesIn = lines.length;
  if (!lines.length) return res;

  if (o.split && o.splitSep) {
    const sep = unescapeSep(o.splitSep);
    lines = lines.flatMap((l) => l.split(sep));
  }
  if (o.trim) lines = lines.map((l) => l.trim());

  if (o.find) {
    let re: RegExp;
    try {
      const src = o.regex ? o.find : escapeRe(o.find);
      const flags = o.findCase ? "g" : "gi";
      try {
        re = new RegExp(src, flags + "u");
      } catch (e) {
        // patterns like \- or \# are fine without the unicode flag
        if (!o.regex) throw e;
        re = new RegExp(src, flags);
      }
    } catch (e) {
      res.error = "Invalid regular expression: " + (e instanceof Error ? e.message.replace(/^Invalid regular expression: /, "") : String(e));
      re = /(?!)/g;
    }
    const rep = o.regex ? o.replace : o.replace.replace(/\$/g, "$$$$");
    lines = lines.map((l) => l.replace(re, rep));
  }

  if (o.filterMode !== "none" && o.filterText) {
    const needle = o.filterCase ? o.filterText : o.filterText.toLocaleLowerCase();
    const has = (l: string) => (o.filterCase ? l : l.toLocaleLowerCase()).includes(needle);
    lines = lines.filter((l) => (o.filterMode === "keep" ? has(l) : !has(l)));
  }

  if (o.removeEmpty) lines = lines.filter((l) => l.trim() !== "");

  if (o.dedupe) {
    const [d, n] = dedupeLines(lines, o.dedupeIgnoreCase);
    lines = d;
    res.duplicates = n;
  }

  if (o.sort !== "none") lines = sortLines(lines, o.sort);
  if (o.shuffle) lines = shuffleLines(lines, rng);
  if (o.reverse) lines = lines.reverse();
  if (o.prefix || o.suffix) lines = lines.map((l) => o.prefix + l + o.suffix);
  if (o.number) {
    lines = lines.map((l, i) => `${i + 1}. ${l}`);
  }

  res.linesOut = lines.length;
  res.output = o.join ? lines.join(unescapeSep(o.joinSep)) : lines.join("\n");
  if (o.join) res.linesOut = res.output === "" && lines.length === 0 ? 0 : 1;
  return res;
}
