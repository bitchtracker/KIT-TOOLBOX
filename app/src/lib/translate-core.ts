// Shared machinery for translating structured text (subtitles, Markdown, TXT) with DeepL: everything that must not
// change (timings, style tags, line breaks, code, URLs) stays in a "skeleton"; only the text units are sent, with
// the in-line things that must survive protected as self-closing placeholders `<x i="N"/>` (DeepL tag handling "xml").
// Pure functions (no app imports) so they can be unit-tested with plain node.

/** A file split into fixed pieces and translatable units: output = lit[0] + unit[0] + lit[1] + … + lit[n]. */
export interface Skeleton {
  lit: string[];
  units: string[];
}

export function assemble(sk: Skeleton, units: string[]): string {
  let out = sk.lit[0];
  for (let i = 0; i < sk.units.length; i++) out += units[i] + sk.lit[i + 1];
  return out;
}

/** Incrementally build a skeleton: `lit()` adds fixed text, `unit()` adds a translatable unit. */
export class SkeletonBuilder {
  lits: string[] = [""];
  units: string[] = [];
  lit(s: string) {
    this.lits[this.lits.length - 1] += s;
  }
  unit(s: string) {
    this.units.push(s);
    this.lits.push("");
  }
  build(): Skeleton {
    return { lit: this.lits, units: this.units };
  }
}

export const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e: string) => {
    const l = e.toLowerCase();
    if (l === "lt") return "<";
    if (l === "gt") return ">";
    if (l === "amp") return "&";
    if (l === "quot") return '"';
    if (l === "apos") return "'";
    const cp = l[1] === "x" ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });
}

export interface Prot {
  /** fixed text before / after the translated part (leading and trailing tokens and white space) */
  lead: string;
  trail: string;
  /** XML-safe text with `<x i="n"/>` placeholders: what is sent to DeepL */
  xml: string;
  tokens: string[];
  /** false when there is no letter to translate (music notes, numbers, only tags) */
  translatable: boolean;
}

/** Replace every match of `re` (global) by a placeholder; leading/trailing tokens and spaces never leave the PC. */
export function protect(raw: string, re: RegExp): Prot {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  const parts: { tok: boolean; s: string }[] = [];
  let last = 0;
  for (const m of raw.matchAll(g)) {
    if (m[0] === "") continue;
    if (m.index > last) parts.push({ tok: false, s: raw.slice(last, m.index) });
    const prev = parts[parts.length - 1];
    if (prev?.tok && last === m.index) prev.s += m[0]; // adjacent tokens become one placeholder
    else parts.push({ tok: true, s: m[0] });
    last = m.index + m[0].length;
  }
  if (last < raw.length) parts.push({ tok: false, s: raw.slice(last) });
  // peel leading/trailing tokens and white space
  let lead = "";
  let trail = "";
  while (parts.length) {
    const p = parts[0];
    if (p.tok) {
      lead += p.s;
      parts.shift();
    } else {
      const t = /^\s+/.exec(p.s)?.[0] ?? "";
      lead += t;
      p.s = p.s.slice(t.length);
      if (p.s === "") parts.shift();
      else break;
    }
  }
  while (parts.length) {
    const p = parts[parts.length - 1];
    if (p.tok) {
      trail = p.s + trail;
      parts.pop();
    } else {
      const t = /\s+$/.exec(p.s)?.[0] ?? "";
      trail = t + trail;
      p.s = p.s.slice(0, p.s.length - t.length);
      if (p.s === "") parts.pop();
      else break;
    }
  }
  const tokens: string[] = [];
  let xml = "";
  let letters = false;
  for (const p of parts) {
    if (p.tok) {
      xml += `<x i="${tokens.length}"/>`;
      tokens.push(p.s);
    } else {
      xml += escapeXml(p.s);
      if (/\p{L}/u.test(p.s)) letters = true;
    }
  }
  return { lead, trail, xml, tokens, translatable: letters };
}

/** Put the tokens back into DeepL's answer. Lost placeholders are re-added at the end, duplicates dropped; `repaired` says so. */
export function restore(p: Prot, answer: string): { text: string; repaired: boolean } {
  const seen = new Set<number>();
  let repaired = false;
  let body = answer.replace(/<x\s+i="(\d+)"\s*(?:\/>|>\s*<\/x>)/g, (_m, n: string) => {
    const i = Number(n);
    if (i >= p.tokens.length || seen.has(i)) {
      repaired = true;
      return "";
    }
    seen.add(i);
    return `\u0000${i}\u0000`;
  });
  body = body.replace(/<\/?x[^>]*>/g, "");
  body = unescapeXml(body).replace(/\u0000(\d+)\u0000/g, (_m, n: string) => p.tokens[Number(n)]);
  for (let i = 0; i < p.tokens.length; i++) {
    if (!seen.has(i)) {
      repaired = true;
      body += p.tokens[i];
    }
  }
  return { text: p.lead + body + p.trail, repaired };
}

/** Characters DeepL bills for an XML text: tags are free, entities count as one character. */
export const billable = (xml: string) => [...unescapeXml(xml.replace(/<x\s+i="\d+"\s*\/>/g, ""))].length;

export interface Plan {
  items: Prot[];
  /** distinct XML texts to send (identical lines are sent once) */
  unique: string[];
  /** item index → index in `unique`, or -1 when nothing needs translating */
  map: number[];
  chars: number;
}

export function plan(units: string[], re: RegExp): Plan {
  const items = units.map((u) => protect(u, re));
  const unique: string[] = [];
  const index = new Map<string, number>();
  const map = items.map((it) => {
    if (!it.translatable) return -1;
    let i = index.get(it.xml);
    if (i === undefined) {
      i = unique.length;
      unique.push(it.xml);
      index.set(it.xml, i);
    }
    return i;
  });
  return { items, unique, map, chars: unique.reduce((a, x) => a + billable(x), 0) };
}

export function applyPlan(pl: Plan, answers: string[]): { units: string[]; repaired: number } {
  let repaired = 0;
  const units = pl.items.map((it, k) => {
    const j = pl.map[k];
    if (j < 0) return originalOf(it);
    const r = restore(it, answers[j] ?? it.xml);
    if (r.repaired) repaired++;
    return r.text;
  });
  return { units, repaired };
}

/** The untouched text of a unit that is not translated. */
function originalOf(it: Prot): string {
  let body = it.xml.replace(/<x\s+i="(\d+)"\s*\/>/g, (_m, n: string) => `\u0000${n}\u0000`);
  body = unescapeXml(body).replace(/\u0000(\d+)\u0000/g, (_m, n: string) => it.tokens[Number(n)]);
  return it.lead + body + it.trail;
}

/** Split into request batches: at most `maxTexts` texts and `maxBytes` of JSON per request (DeepL: 50 texts, 128 KiB). */
export function batchTexts(texts: string[], maxTexts = 50, maxBytes = 120_000): number[][] {
  const enc = new TextEncoder();
  const batches: number[][] = [];
  let cur: number[] = [];
  let size = 0;
  texts.forEach((t, i) => {
    const n = enc.encode(JSON.stringify(t)).length + 1;
    if (n > maxBytes) throw new RangeError(`A single piece of text is ${n.toLocaleString("en-US")} bytes, more than DeepL accepts in one request (128 KiB).`);
    if (cur.length && (cur.length >= maxTexts || size + n > maxBytes)) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(i);
    size += n;
  });
  if (cur.length) batches.push(cur);
  return batches;
}
