// Data Converter: JSON ⇄ YAML ⇄ XML ⇄ TOML (pure logic, importable by node).
import YAML from "yaml";
import { parse as tomlParse, stringify as tomlStringify } from "smol-toml";
import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";

export type DataFormat = "json" | "yaml" | "xml" | "toml";
export const FORMATS: DataFormat[] = ["json", "yaml", "xml", "toml"];
export const FORMAT_LABEL: Record<DataFormat, string> = { json: "JSON", yaml: "YAML", xml: "XML", toml: "TOML" };
export const FORMAT_EXT: Record<DataFormat, string> = { json: "json", yaml: "yaml", xml: "xml", toml: "toml" };

export interface ConvOptions {
  /** 0 = minified (JSON only; YAML/XML fall back to 2) */
  indent: 0 | 2 | 4;
  sortKeys: boolean;
  /** read XML attributes as "@_name" keys (and write "@_name" keys back as attributes) */
  xmlAttributes: boolean;
  /** root element used when the data needs wrapping for XML */
  rootName: string;
  xmlDeclaration: boolean;
}

export const DEFAULT_OPTIONS: ConvOptions = { indent: 2, sortKeys: false, xmlAttributes: true, rootName: "root", xmlDeclaration: true };

/** Error with an optional source position (1-based). */
export class DataError extends Error {
  line?: number;
  column?: number;
  constructor(message: string, line?: number, column?: number) {
    super(line ? `Line ${line}${column ? `, column ${column}` : ""}: ${message}` : message);
    this.name = "DataError";
    this.line = line;
    this.column = column;
  }
}

export function formatFromPath(path: string): DataFormat | null {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  const ext = m?.[1].toLowerCase();
  if (ext === "json" || ext === "geojson" || ext === "jsonc") return "json";
  if (ext === "yaml" || ext === "yml") return "yaml";
  if (ext === "xml" || ext === "svg" || ext === "plist") return "xml";
  if (ext === "toml") return "toml";
  return null;
}

const TOML_LINE = /^\s*(\[\[?\s*[\w"'.\- ]+\s*\]\]?|[A-Za-z0-9_\-"'.]+\s*=\s*\S)/;

/** Guess the format of a text. */
export function detectFormat(text: string): DataFormat {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (!t) return "json";
  if (t[0] === "{" || t[0] === "[") {
    try {
      JSON.parse(t);
      return "json";
    } catch {
      /* may be a TOML table header or YAML flow */
    }
  }
  if (t[0] === "<") return "xml";
  const first = t.split(/\r?\n/).find((l) => l.trim() && !/^\s*#/.test(l)) ?? "";
  if (TOML_LINE.test(first)) {
    try {
      tomlParse(t);
      return "toml";
    } catch {
      /* fall through */
    }
  }
  if (t[0] === "{" || t[0] === "[") return /^\[[\w.\-" ]+\]\s*$/m.test(t) ? "toml" : "json";
  return "yaml";
}

/** Offset of the first JSON syntax error (fallback when the engine gives no position). */
export function jsonErrorOffset(s: string): number {
  let i = 0;
  const ws = () => {
    while (i < s.length && " \t\n\r".includes(s[i])) i++;
  };
  const fail = (): never => {
    throw i;
  };
  const lit = (w: string) => {
    if (s.startsWith(w, i)) i += w.length;
    else fail();
  };
  const str = () => {
    i++;
    while (i < s.length && s[i] !== '"') {
      if (s.charCodeAt(i) < 0x20) fail();
      if (s[i] === "\\") {
        i++;
        if (s[i] === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(s.slice(i + 1, i + 5))) fail();
          i += 4;
        } else if (!'"\\/bfnrt'.includes(s[i] ?? "")) fail();
      }
      i++;
    }
    if (i >= s.length) fail();
    i++;
  };
  const val = (): void => {
    ws();
    const c = s[i];
    if (c === "{") {
      i++;
      ws();
      if (s[i] === "}") return void i++;
      for (;;) {
        ws();
        if (s[i] !== '"') fail();
        str();
        ws();
        if (s[i] !== ":") fail();
        i++;
        val();
        ws();
        if (s[i] === ",") i++;
        else if (s[i] === "}") return void i++;
        else fail();
      }
    }
    if (c === "[") {
      i++;
      ws();
      if (s[i] === "]") return void i++;
      for (;;) {
        val();
        ws();
        if (s[i] === ",") i++;
        else if (s[i] === "]") return void i++;
        else fail();
      }
    }
    if (c === '"') return str();
    if (c === "t") return lit("true");
    if (c === "f") return lit("false");
    if (c === "n") return lit("null");
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(s.slice(i, i + 400));
    if (!m) fail();
    i += m![0].length;
  };
  try {
    val();
    ws();
    return i < s.length ? i : -1;
  } catch (pos) {
    return typeof pos === "number" ? pos : -1;
  }
}

function lineColFromPos(text: string, pos: number): [number, number] {
  const before = text.slice(0, pos);
  const line = before.split("\n").length;
  const column = pos - before.lastIndexOf("\n");
  return [line, column];
}

/** Assign an own property even for keys like "__proto__" (plain assignment would change the prototype). */
function setOwn(o: Record<string, unknown>, k: string, v: unknown): void {
  Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
}

/**
 * A number that a JS double can't hold exactly (integer above 2^53, 1e400, -0, long decimals).
 * It keeps the digits as written (in JSON number syntax) so conversions don't change them.
 */
export class NumLit {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

const DEC_NUM = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/;

/** Sign, significant digits and decimal exponent of a decimal literal; null when it isn't one. */
function canonNumber(src: string): string | null {
  const m = DEC_NUM.exec(src);
  if (!m || (!m[2] && !m[3])) return null;
  const frac = m[3] ?? "";
  let digits = (m[2] + frac).replace(/^0+/, "");
  let exp = Number(m[4] ?? 0) - frac.length;
  if (!digits) return m[1] === "-" ? "-0" : "0";
  const t = digits.length;
  digits = digits.replace(/0+$/, "");
  exp += t - digits.length;
  return `${m[1] === "-" ? "-" : ""}${digits}e${exp}`;
}

/** The same literal in JSON number syntax (no "+", no leading zeros, no bare "." parts). */
function jsonNumberText(src: string): string {
  const m = DEC_NUM.exec(src)!;
  const int = m[2].replace(/^0+(?=\d)/, "") || "0";
  return `${m[1] === "-" ? "-" : ""}${int}${m[3] ? "." + m[3] : ""}${m[4] ? "e" + m[4].replace(/^\+/, "") : ""}`;
}

/** NumLit when the decimal literal `src` would change if stored as a double; null when it's safe as a number. */
function lossyNumber(src: string, n: number): NumLit | null {
  const c = canonNumber(src);
  if (c === null) return null;
  return c === canonNumber(String(n)) ? null : new NumLit(jsonNumberText(src));
}

/** TOML dates → ISO strings, Date → ISO; leaves everything else intact. */
function normalize(v: unknown): unknown {
  if (v instanceof NumLit) return v;
  if (v instanceof Date) {
    const iso = (v as Date & { toISOString(): string }).toISOString();
    return iso;
  }
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) setOwn(o, k, normalize(x));
    return o;
  }
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : new NumLit(v.toString());
  return v;
}

export function sortKeysDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) setOwn(o, k, sortKeysDeep((v as Record<string, unknown>)[k]));
    return o;
  }
  return v;
}

const XML_LIT = "\u0001KITNUM";

/**
 * XML values are text. fast-xml-parser turns numeric-looking text into numbers, which rewrites "2.10" as 2.1 and
 * "+49151" as 49151. Numbers that don't print back exactly stay text; decimals a double would round become NumLit.
 * Both are parked behind markers while parsing and restored afterwards.
 */
function xmlParser(opts: ConvOptions, lits: unknown[]) {
  const park = (_n: string, v: string) => {
    const t = v.trim();
    const n = Number(t);
    if (!t || !DEC_NUM.test(t) || !Number.isFinite(n) || String(n) === t) return v;
    if (/^[-+]?\d+$/.test(t) && !Number.isSafeInteger(n)) return v; // unsafe integers are already kept as text by the parser
    return XML_LIT + (lits.push(lossyNumber(t, n) ?? t) - 1) + "\u0001";
  };
  return new XMLParser({
    tagValueProcessor: park,
    attributeValueProcessor: park,
    ignoreAttributes: !opts.xmlAttributes,
    attributeNamePrefix: "@_",
    textNodeName: "#text",
    parseTagValue: true,
    parseAttributeValue: true,
    trimValues: true,
    ignoreDeclaration: true,
    ignorePiTags: true,
    numberParseOptions: { hex: false, leadingZeros: false, eNotation: true },
  });
}

/** Parse text in the given format. Throws DataError with position when available. */
export function parseData(text: string, fmt: DataFormat, opts: ConvOptions = DEFAULT_OPTIONS): unknown {
  const src = text.replace(/^\uFEFF/, "");
  if (fmt === "json") {
    try {
      // the reviver sees each number's source text, so integers above 2^53, 1e400, -0 ... survive as NumLit
      return JSON.parse(src, function (_k, v, ctx?: { source?: string }) {
        return typeof v === "number" && ctx?.source ? (lossyNumber(ctx.source, v) ?? v) : v;
      });
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      const lc = /line (\d+) column (\d+)/.exec(msg);
      const pos = /position (\d+)/.exec(msg);
      const clean = msg.replace(/\s*\(line \d+ column \d+\)/, "").replace(/ in JSON at position \d+/, "").replace(/ at position \d+$/, "");
      if (lc) throw new DataError(clean, +lc[1], +lc[2]);
      if (pos) {
        const [l, c] = lineColFromPos(src, +pos[1]);
        throw new DataError(clean, l, c);
      }
      const off = jsonErrorOffset(src);
      if (off >= 0) {
        const [l, c] = lineColFromPos(src, off);
        throw new DataError(clean.replace(/, ".*" is not valid JSON$/s, ""), l, c);
      }
      throw new DataError(clean);
    }
  }
  if (fmt === "yaml") {
    try {
      const doc = YAML.parseDocument(src);
      if (doc.errors.length) throw doc.errors[0];
      YAML.visit(doc, {
        Scalar(_k, node) {
          const v = node.value;
          if (typeof v !== "number" || !node.source) return;
          const text = node.source.replace(/_/g, "");
          if (/^[-+]?0(x[\da-f]+|o[0-7]+)$/i.test(text)) {
            // hex / octal integers: exact through BigInt
            const neg = text[0] === "-" ? -1n : 1n;
            const big = neg * BigInt(text.replace(/^[-+]/, ""));
            if (!Number.isSafeInteger(Number(big))) node.value = new NumLit(big.toString()) as never;
            return;
          }
          const l = lossyNumber(node.source, v);
          if (l) node.value = l as never;
        },
      });
      return normalize(doc.toJS());
    } catch (e) {
      const err = e as { message?: string; linePos?: { line: number; col: number }[] };
      const msg = String(err.message ?? e).split("\n")[0].replace(/ at line \d+, column \d+:?$/, "");
      const p = err.linePos?.[0];
      throw new DataError(msg, p?.line, p?.col);
    }
  }
  if (fmt === "toml") {
    try {
      return normalize(tomlParse(src, { integersAsBigInt: "asNeeded" }));
    } catch (e) {
      const err = e as { message?: string; line?: number; column?: number };
      const msg = String(err.message ?? e).split("\n")[0].replace(/^Invalid TOML document:\s*/, "");
      throw new DataError(msg, err.line, err.column);
    }
  }
  // xml
  const v = XMLValidator.validate(src);
  if (v !== true) throw new DataError(v.err.msg, v.err.line, v.err.col);
  try {
    const lits: unknown[] = [];
    const parsed = xmlParser(opts, lits).parse(src);
    return lits.length ? resolveXmlLits(parsed, lits) : parsed;
  } catch (e) {
    throw new DataError(String((e as Error).message ?? e));
  }
}

const XML_MARK = /^\u0001KITNUM(\d+)\u0001$/;
function resolveXmlLits(v: unknown, lits: unknown[]): unknown {
  if (typeof v === "string") {
    const m = XML_MARK.exec(v);
    return m ? lits[+m[1]] : v;
  }
  if (Array.isArray(v)) return v.map((x) => resolveXmlLits(x, lits));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) setOwn(o, k, resolveXmlLits(x, lits));
    return o;
  }
  return v;
}

function findNull(v: unknown, path: string): string | null {
  if (v === null || v === undefined) return path || "(top level)";
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const r = findNull(v[i], `${path}[${i}]`);
      if (r) return r;
    }
  } else if (typeof v === "object") {
    for (const [k, x] of Object.entries(v as object)) {
      const r = findNull(x, path ? `${path}.${k}` : k);
      if (r) return r;
    }
  }
  return null;
}

const XML_NAME = /^[A-Za-z_][\w.\-]*$/;
function xmlSafeKeys(v: unknown): unknown {
  if (v === null || v === undefined) return ""; // empty element
  if (Array.isArray(v)) return v.map(xmlSafeKeys);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      let key = k;
      if (!k.startsWith("@_") && k !== "#text" && !XML_NAME.test(k)) {
        key = k.replace(/[^\w.\-]/g, "_");
        if (!/^[A-Za-z_]/.test(key)) key = "_" + key;
      }
      o[key] = xmlSafeKeys(x);
    }
    return o;
  }
  return v;
}

function collectLits(v: unknown, out: NumLit[] = []): NumLit[] {
  if (v instanceof NumLit) out.push(v);
  else if (Array.isArray(v)) for (const x of v) collectLits(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) collectLits(x, out);
  return out;
}

function hasNonFinite(v: unknown): boolean {
  if (typeof v === "number") return !Number.isFinite(v);
  if (Array.isArray(v)) return v.some(hasNonFinite);
  if (v && typeof v === "object" && !(v instanceof NumLit)) return Object.values(v).some(hasNonFinite);
  return false;
}

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/** Replace every NumLit by a unique marker string (so sorting and the serializers treat it as a plain scalar). */
function parkLits(v: unknown, mark: (l: NumLit) => string): unknown {
  if (v instanceof NumLit) return mark(v);
  if (Array.isArray(v)) return v.map((x) => parkLits(x, mark));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) setOwn(o, k, parkLits(x, mark));
    return o;
  }
  return v;
}

/** Serialize data into the given format. Throws DataError on unrepresentable data. Notes about values that can't be kept as written are appended to `warnings`. */
export function serializeData(data: unknown, fmt: DataFormat, opts: ConvOptions = DEFAULT_OPTIONS, warnings: string[] = []): string {
  if (!collectLits(data).length) {
    if (fmt === "json" && hasNonFinite(data)) warnings.push("JSON has no Infinity or NaN; those values were written as null.");
    return serializePlain(data, fmt, opts);
  }
  // NumLit values are written through unique markers and swapped for their digits in the output
  let prefix = "KITLIT";
  const probe = JSON.stringify(data, (_k, v) => (v instanceof NumLit ? v.text : v));
  while (probe.includes(prefix)) prefix += "Z";
  const raw = new Map<string, string>();
  const quoted = fmt === "json" || fmt === "toml";
  let text = 0;
  const parked = parkLits(data, (l) => {
    if (fmt === "toml" && /^-?\d+$/.test(l.text)) {
      const b = BigInt(l.text);
      if (b < INT64_MIN || b > INT64_MAX) {
        text++;
        return l.text; // TOML integers are 64-bit: kept as a string
      }
    }
    const tok = `${prefix}${raw.size}X`;
    raw.set(tok, l.text);
    return tok;
  });
  if (text) warnings.push(`TOML integers are limited to 64 bits; ${text} larger number${text > 1 ? "s were" : " was"} written as text in quotes.`);
  let out = serializePlain(parked, fmt, opts);
  for (const [tok, t] of raw) out = out.split(quoted ? `"${tok}"` : tok).join(t);
  if (fmt === "json" && hasNonFinite(parked)) warnings.push("JSON has no Infinity or NaN; those values were written as null.");
  return out;
}

function serializePlain(data: unknown, fmt: DataFormat, opts: ConvOptions): string {
  let d = opts.sortKeys ? sortKeysDeep(data) : data;
  const ind = opts.indent || 2;
  if (fmt === "json") return JSON.stringify(d, null, opts.indent || undefined) ?? "null";
  if (fmt === "yaml") return YAML.stringify(d, { indent: ind, lineWidth: 0 });
  if (fmt === "toml") {
    if (d === null || typeof d !== "object") throw new DataError("TOML needs a table (key = value pairs) at the top level. Wrap the value in a key, e.g. { \"value\": … }.");
    if (Array.isArray(d)) throw new DataError("TOML can't have an array at the top level. Wrap it in a key, e.g. { \"items\": [ … ] }.");
    const n = findNull(d, "");
    if (n) throw new DataError(`TOML has no null value (at "${n}"). Remove the key or use an empty string instead.`);
    try {
      return tomlStringify(d);
    } catch (e) {
      throw new DataError(String((e as Error).message ?? e));
    }
  }
  // xml
  d = xmlSafeKeys(d);
  const root = XML_NAME.test(opts.rootName.trim()) ? opts.rootName.trim() : "root";
  let doc: Record<string, unknown>;
  if (d && typeof d === "object" && !Array.isArray(d)) {
    const keys = Object.keys(d).filter((k) => !k.startsWith("@_"));
    const only = keys.length === 1 ? (d as Record<string, unknown>)[keys[0]] : undefined;
    if (keys.length === 1 && Object.keys(d).length === 1 && !Array.isArray(only)) doc = d as Record<string, unknown>;
    else doc = { [root]: d };
  } else if (Array.isArray(d)) doc = { [root]: { item: d } };
  else doc = { [root]: d };
  const builder = new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    textNodeName: "#text",
    format: true,
    indentBy: " ".repeat(ind),
    suppressEmptyNode: true,
    suppressBooleanAttributes: false,
  });
  const body = String(builder.build(doc)).replace(/\n$/, "");
  return (opts.xmlDeclaration ? '<?xml version="1.0" encoding="UTF-8"?>\n' : "") + body + "\n";
}

export interface ConvResult {
  out: string;
  error: string;
  detected: DataFormat | null;
  /** Values that the conversion could not keep exactly as written (shown next to the result). */
  warnings: string[];
  line?: number;
  column?: number;
}

/** Full conversion; never throws. */
export function convertData(text: string, from: DataFormat | "auto", to: DataFormat, opts: ConvOptions = DEFAULT_OPTIONS): ConvResult {
  if (!text.trim()) return { out: "", error: "", detected: null, warnings: [] };
  const src = from === "auto" ? detectFormat(text) : from;
  try {
    const data = parseData(text, src, opts);
    const warnings: string[] = [];
    const lits = collectLits(data);
    if (lits.length) {
      const n = lits.length;
      warnings.push(`${n} number${n > 1 ? "s" : ""} can't be held exactly by a 64-bit float (for example ${lits[0].text.length > 30 ? lits[0].text.slice(0, 30) + "…" : lits[0].text}). Kit kept the digits as written, but programs that read them as doubles will round them.`);
    }
    const out = serializeData(data, to, opts, warnings);
    return { out, error: "", detected: src, warnings };
  } catch (e) {
    const err = e as DataError;
    return { out: "", error: String(err?.message ?? e), detected: src, warnings: [], line: err?.line, column: err?.column };
  }
}
