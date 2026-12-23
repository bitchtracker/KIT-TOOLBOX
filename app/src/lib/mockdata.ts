// Mock Data Generator: pure logic. Seeded PRNG, column types, IBAN check digits, a safe regex
// generator, and streaming writers for CSV / JSON / JSON Lines / SQL. Nothing here touches the
// file system: `generate()` yields text chunks that the UI appends to the output file, so a
// million rows never sit in memory.
import { COUNTRIES, LOCALE_IDS, LOCALES, LOREM, type LocaleData, type LocaleId } from "./mockdata-locales.ts";

export { LOCALES, LOCALE_IDS, type LocaleId };

export const MAX_ROWS = 1_000_000;
/** Excel sheets hold 1,048,576 rows; one is the header. */
export const EXCEL_MAX_ROWS = 1_048_575;
export const PREVIEW_ROWS = 20;
export const DEFAULT_CHUNK = 5000;

// ---------------------------------------------------------------- PRNG

/** cyrb128: string → four 32-bit seed words. */
export function hashSeed(s: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < s.length; i++) {
    const k = s.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** sfc32 seeded from a string. Same seed → same sequence on every machine. */
export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;
  constructor(seed: string) {
    [this.a, this.b, this.c, this.d] = hashSeed(seed);
    for (let i = 0; i < 12; i++) this.u32(); // warm up
  }
  u32(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return t >>> 0;
  }
  /** [0, 1) */
  float(): number {
    return this.u32() / 4294967296;
  }
  /** Integer in [min, max] (inclusive); 53-bit precision for wide ranges. */
  int(min: number, max: number): number {
    const n = max - min + 1;
    if (n <= 4294967296) return min + Math.floor(this.float() * n);
    const r = (this.u32() * 2097152 + (this.u32() >>> 11)) / 9007199254740992;
    return min + Math.floor(r * n);
  }
  pick<T>(a: readonly T[]): T {
    return a[Math.floor(this.float() * a.length)];
  }
  /** true with probability pct/100 */
  chance(pct: number): boolean {
    return this.float() * 100 < pct;
  }
}

/** A short random seed for "no seed given" (the UI shows it so the run can be repeated). */
export function randomSeed(): string {
  const b = new Uint32Array(2);
  crypto.getRandomValues(b);
  return (b[0].toString(36) + b[1].toString(36)).slice(0, 10);
}

// ---------------------------------------------------------------- schema

export type ColType =
  | "firstName" | "lastName" | "fullName" | "email" | "username" | "phone"
  | "street" | "city" | "postalCode" | "country" | "company" | "jobTitle"
  | "iban" | "uuid" | "int" | "float" | "date" | "boolean" | "enum" | "lorem"
  | "url" | "ipv4" | "ipv6" | "color" | "regex" | "autoId";

export interface Column {
  id: string;
  name: string;
  type: ColType;
  /** 0-100 */
  nullPct: number;
  // per-type parameters (only the ones a type uses are read)
  min?: number;
  max?: number;
  decimals?: number;
  from?: string;
  to?: string;
  format?: string;
  truePct?: number;
  /** enum: one value per line, optional weight as "value|3" */
  values?: string;
  wordsMin?: number;
  wordsMax?: number;
  pattern?: string;
  start?: number;
  step?: number;
  ibanCountry?: string;
  grouped?: boolean;
  phoneFormat?: "national" | "intl";
  countryMode?: "locale" | "random";
  countryFormat?: "name" | "code";
  domain?: string;
  ipRange?: "public" | "private" | "doc";
  upper?: boolean;
}

export interface Schema {
  locale: LocaleId;
  columns: Column[];
}

export type Value = string | number | boolean | null;

export const DATE_FORMATS: { value: string; label: string }[] = [
  { value: "YYYY-MM-DD", label: "2024-03-15" },
  { value: "YYYY-MM-DD HH:mm:ss", label: "2024-03-15 14:30:00" },
  { value: "iso", label: "ISO 8601 (2024-03-15T14:30:00.000Z)" },
  { value: "DD.MM.YYYY", label: "15.03.2024" },
  { value: "DD/MM/YYYY", label: "15/03/2024" },
  { value: "MM/DD/YYYY", label: "03/15/2024" },
  { value: "unix", label: "Unix seconds" },
  { value: "unixms", label: "Unix milliseconds" },
];

export const IBAN_COUNTRIES: Record<string, { name: string; len: number }> = {
  DE: { name: "Germany", len: 22 },
  AT: { name: "Austria", len: 20 },
  CH: { name: "Switzerland", len: 21 },
  GB: { name: "United Kingdom", len: 22 },
  FR: { name: "France", len: 27 },
  ES: { name: "Spain", len: 24 },
  IT: { name: "Italy", len: 27 },
  NL: { name: "Netherlands", len: 18 },
  BE: { name: "Belgium", len: 16 },
};

export const TYPES: { type: ColType; label: string; group: string; defaults: Partial<Column> }[] = [
  { type: "autoId", label: "Auto-increment ID", group: "Basic", defaults: { start: 1, step: 1 } },
  { type: "uuid", label: "UUID (v4)", group: "Basic", defaults: { upper: false } },
  { type: "int", label: "Integer", group: "Basic", defaults: { min: 1, max: 1000 } },
  { type: "float", label: "Decimal number", group: "Basic", defaults: { min: 0, max: 100, decimals: 2 } },
  { type: "boolean", label: "Boolean", group: "Basic", defaults: { truePct: 50 } },
  { type: "date", label: "Date / time", group: "Basic", defaults: { from: "2020-01-01", to: "2025-12-31", format: "YYYY-MM-DD" } },
  { type: "enum", label: "Pick from list", group: "Basic", defaults: { values: "active|3\ninactive\npending" } },
  { type: "regex", label: "Regex pattern", group: "Basic", defaults: { pattern: "[A-Z]{3}-\\d{4}" } },
  { type: "lorem", label: "Lorem text", group: "Basic", defaults: { wordsMin: 3, wordsMax: 12 } },
  { type: "firstName", label: "First name", group: "Person", defaults: {} },
  { type: "lastName", label: "Last name", group: "Person", defaults: {} },
  { type: "fullName", label: "Full name", group: "Person", defaults: {} },
  { type: "email", label: "Email", group: "Person", defaults: { domain: "" } },
  { type: "username", label: "Username", group: "Person", defaults: {} },
  { type: "phone", label: "Phone", group: "Person", defaults: { phoneFormat: "national" } },
  { type: "jobTitle", label: "Job title", group: "Person", defaults: {} },
  { type: "company", label: "Company", group: "Person", defaults: {} },
  { type: "street", label: "Street address", group: "Address", defaults: {} },
  { type: "city", label: "City", group: "Address", defaults: {} },
  { type: "postalCode", label: "Postal code", group: "Address", defaults: {} },
  { type: "country", label: "Country", group: "Address", defaults: { countryMode: "locale", countryFormat: "name" } },
  { type: "iban", label: "IBAN (fake)", group: "Finance & web", defaults: { ibanCountry: "auto", grouped: false } },
  { type: "url", label: "URL", group: "Finance & web", defaults: {} },
  { type: "ipv4", label: "IPv4 address", group: "Finance & web", defaults: { ipRange: "public" } },
  { type: "ipv6", label: "IPv6 address", group: "Finance & web", defaults: { ipRange: "public" } },
  { type: "color", label: "Colour (hex)", group: "Finance & web", defaults: { upper: false } },
];
const TYPE_SET = new Set(TYPES.map((t) => t.type));
const TYPE_NAMES: Record<ColType, string> = {
  autoId: "id", uuid: "uuid", int: "number", float: "amount", boolean: "active", date: "date", enum: "status",
  regex: "code", lorem: "notes", firstName: "first_name", lastName: "last_name", fullName: "name", email: "email",
  username: "username", phone: "phone", jobTitle: "job_title", company: "company", street: "street", city: "city",
  postalCode: "postal_code", country: "country", iban: "iban", url: "website", ipv4: "ip", ipv6: "ipv6", color: "color",
};

let colSeq = 0;
export function newColumn(type: ColType, name = TYPE_NAMES[type]): Column {
  const def = TYPES.find((t) => t.type === type)!;
  return { id: `c${Date.now().toString(36)}${(colSeq++).toString(36)}`, name, type, nullPct: 0, ...def.defaults };
}

export function defaultSchema(): Schema {
  return {
    locale: "en_US",
    columns: [
      newColumn("autoId"),
      newColumn("firstName"),
      newColumn("lastName"),
      newColumn("email"),
      newColumn("city"),
      { ...newColumn("date", "signup_date") },
      newColumn("boolean"),
    ],
  };
}

const STRING_KEYS = ["from", "to", "format", "values", "pattern", "ibanCountry", "domain"] as const;
const NUMBER_KEYS = ["min", "max", "decimals", "truePct", "wordsMin", "wordsMax", "start", "step"] as const;

/** Validate untrusted JSON (imported file / stored settings) into a Schema. Throws a readable error. */
export function sanitizeSchema(raw: unknown): Schema {
  if (!raw || typeof raw !== "object") throw new Error("Not a schema file.");
  const r = raw as Record<string, unknown>;
  const locale = (LOCALE_IDS as string[]).includes(String(r.locale)) ? (r.locale as LocaleId) : "en_US";
  if (!Array.isArray(r.columns) || !r.columns.length) throw new Error("The schema has no columns.");
  if (r.columns.length > MAX_SCHEMA_COLUMNS) throw new Error(`The schema has more than ${MAX_SCHEMA_COLUMNS} columns.`);
  const columns = r.columns.map((c, i): Column => {
    if (!c || typeof c !== "object") throw new Error(`Column ${i + 1} is not valid.`);
    const o = c as Record<string, unknown>;
    if (!TYPE_SET.has(o.type as ColType)) throw new Error(`Column ${i + 1} has an unknown type "${String(o.type)}".`);
    const col = newColumn(o.type as ColType, typeof o.name === "string" ? o.name : TYPE_NAMES[o.type as ColType]);
    col.nullPct = clamp(Number(o.nullPct) || 0, 0, 100);
    for (const k of STRING_KEYS) if (typeof o[k] === "string") col[k] = o[k] as string;
    for (const k of NUMBER_KEYS) if (typeof o[k] === "number" && Number.isFinite(o[k])) col[k] = o[k] as number;
    if (typeof o.grouped === "boolean") col.grouped = o.grouped;
    if (typeof o.upper === "boolean") col.upper = o.upper;
    if (o.phoneFormat === "national" || o.phoneFormat === "intl") col.phoneFormat = o.phoneFormat;
    if (o.countryMode === "locale" || o.countryMode === "random") col.countryMode = o.countryMode;
    if (o.countryFormat === "name" || o.countryFormat === "code") col.countryFormat = o.countryFormat;
    if (o.ipRange === "public" || o.ipRange === "private" || o.ipRange === "doc") col.ipRange = o.ipRange;
    return col;
  });
  return { locale, columns };
}

/** Schema as stored/exported (column ids are session-only). */
export function exportSchema(s: Schema, name: string): string {
  return JSON.stringify({ kit: "mock-data-schema", version: 1, name, locale: s.locale, columns: s.columns.map(({ id: _id, ...c }) => c) }, null, 2);
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// ---------------------------------------------------------------- helpers

/** Fill the "#", "N", "A", "L" placeholders of a postal-code template. */
function fillPattern(p: string, rng: Rng): string {
  let out = "";
  for (const ch of p) {
    if (ch === "#") out += rng.int(0, 9);
    else if (ch === "N") out += rng.int(2, 9);
    else if (ch === "A") out += String.fromCharCode(65 + rng.int(0, 25));
    else if (ch === "L") out += rng.pick(UK_INWARD);
    else out += ch;
  }
  return out;
}
const UK_INWARD = [..."ABDEFGHJLNPQRSTUWXYZ"];

/** Fill the same placeholder sequence into two patterns (phone national/international). */
function fillPair(a: string, b: string, rng: Rng): [string, string] {
  const vals: string[] = [];
  const first = a.replace(/[#N]/g, (ch) => {
    const d = String(ch === "N" ? rng.int(2, 9) : rng.int(0, 9));
    vals.push(d);
    return d;
  });
  let i = 0;
  return [first, b.replace(/[#N]/g, () => vals[i++] ?? "0")];
}

const TRANSLIT: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss", æ: "ae", ø: "o", œ: "oe", å: "a" };
/** "Jürgen O'Brien" → "juergenobrien" (ASCII for emails/usernames). */
export function asciiSlug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[äöüßæøœå]/g, (c) => TRANSLIT[c])
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

// ---------------------------------------------------------------- IBAN

/** ISO 7064 mod 97-10 over an alphanumeric string (letters A=10 … Z=35). */
export function mod97(s: string): number {
  let r = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    const v = c >= 65 ? c - 55 : c - 48;
    r = v >= 10 ? (r * 100 + v) % 97 : (r * 10 + v) % 97;
  }
  return r;
}

export function ibanValid(iban: string): boolean {
  const s = iban.replace(/\s+/g, "").toUpperCase();
  const spec = IBAN_COUNTRIES[s.slice(0, 2)];
  if (!spec || s.length !== spec.len || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(s)) return false;
  return mod97(s.slice(4) + s.slice(0, 4)) === 1;
}

const digits = (rng: Rng, n: number) => {
  let s = "";
  for (let i = 0; i < n; i++) s += rng.int(0, 9);
  return s;
};

const ES_W = [1, 2, 4, 8, 5, 10, 9, 7, 3, 6];
function esCheck(d: string): number {
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(d[i]) * ES_W[i];
  const v = 11 - (sum % 11);
  return v === 11 ? 0 : v === 10 ? 1 : v;
}
const IT_ODD = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23];
function itCin(s: string): string {
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c >= 65 ? c - 65 : c - 48;
    sum += i % 2 === 0 ? IT_ODD[v] : v;
  }
  return String.fromCharCode(65 + (sum % 26));
}

/**
 * Country-specific BBAN with deliberately fake bank codes (zero-led bank numbers / "TEST" bank
 * identifiers that no real bank uses), plus the national check digits where the format has them.
 */
function bban(country: string, rng: Rng): string {
  switch (country) {
    case "DE": return "000" + digits(rng, 5) + digits(rng, 10);
    case "AT": return "00" + digits(rng, 3) + digits(rng, 11);
    case "CH": return "00" + digits(rng, 3) + digits(rng, 12);
    case "GB": return "TEST" + "00" + digits(rng, 4) + digits(rng, 8);
    case "NL": return "TEST" + digits(rng, 10);
    case "BE": {
      const d = "000" + digits(rng, 7);
      const k = Number(d) % 97 || 97;
      return d + String(k).padStart(2, "0");
    }
    case "FR": {
      const bank = "00" + digits(rng, 3), branch = digits(rng, 5), acct = digits(rng, 11);
      const key = 97 - ((89 * (Number(bank) % 97) + 15 * (Number(branch) % 97) + 3 * (Number(acct) % 97)) % 97);
      return bank + branch + acct + String(key).padStart(2, "0");
    }
    case "ES": {
      const bank = "00" + digits(rng, 2), branch = digits(rng, 4), acct = digits(rng, 10);
      return bank + branch + esCheck("00" + bank + branch) + esCheck(acct) + acct;
    }
    case "IT": {
      const rest = "00" + digits(rng, 3) + digits(rng, 5) + digits(rng, 12);
      return itCin(rest) + rest;
    }
  }
  throw new Error(`No IBAN format for ${country}`);
}

export function fakeIban(country: string, rng: Rng, grouped = false): string {
  const b = bban(country, rng);
  const check = String(98 - mod97(b + country + "00")).padStart(2, "0");
  const s = country + check + b;
  return grouped ? s.replace(/(.{4})(?=.)/g, "$1 ") : s;
}

/** IBAN country for "auto": the locale's own country (the US has no IBANs, so Germany). */
export const ibanCountryFor = (c: Column, loc: LocaleData) =>
  c.ibanCountry && c.ibanCountry !== "auto" ? c.ibanCountry : IBAN_COUNTRIES[loc.country] ? loc.country : "DE";

// ---------------------------------------------------------------- dates

/** "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm[:ss]" (UTC) → ms, NaN if invalid. */
export function parseDate(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s.trim());
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  const d = new Date(t);
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t : NaN;
}

const p2 = (n: number) => String(n).padStart(2, "0");
export function formatDate(ms: number, fmt: string): string | number {
  if (fmt === "unix") return Math.floor(ms / 1000);
  if (fmt === "unixms") return ms;
  const d = new Date(ms);
  if (fmt === "iso") return d.toISOString();
  return fmt.replace(/YYYY|YY|MM|M|DD|D|HH|H|mm|ss/g, (t) => {
    switch (t) {
      case "YYYY": return String(d.getUTCFullYear()).padStart(4, "0");
      case "YY": return p2(d.getUTCFullYear() % 100);
      case "MM": return p2(d.getUTCMonth() + 1);
      case "M": return String(d.getUTCMonth() + 1);
      case "DD": return p2(d.getUTCDate());
      case "D": return String(d.getUTCDate());
      case "HH": return p2(d.getUTCHours());
      case "H": return String(d.getUTCHours());
      case "mm": return p2(d.getUTCMinutes());
      default: return p2(d.getUTCSeconds());
    }
  });
}
const hasTime = (fmt: string) => fmt === "iso" || fmt === "unix" || fmt === "unixms" || /HH|H|mm|ss/.test(fmt);

// ---------------------------------------------------------------- regex generator

type Ranges = [number, number][];
type RNode =
  | { t: "lit"; cp: number }
  | { t: "set"; r: Ranges; n: number }
  | { t: "seq"; items: RNode[] }
  | { t: "alt"; opts: RNode[] }
  | { t: "rep"; node: RNode; min: number; max: number };

/** How many extra repeats `*`, `+` and `{n,}` may add. */
export const REGEX_OPEN_EXTRA = 8;
const REGEX_MAX_REPEAT = 1000;
const REGEX_MAX_LEN = 10000;
/** Limits for patterns from imported files: input length (also bounds the number of alternatives) and group nesting. */
export const REGEX_MAX_PATTERN = 2000;
const REGEX_MAX_DEPTH = 50;
/** Most columns an imported schema may have. */
export const MAX_SCHEMA_COLUMNS = 200;
const PRINTABLE: Ranges = [[0x20, 0x7e]];
const DIGIT: Ranges = [[0x30, 0x39]];
const WORD: Ranges = [[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]];
const SPACE: Ranges = [[0x20, 0x20]];

/** Sorted, non-overlapping copy of `r`. */
function mergeRanges(r: Ranges): Ranges {
  const sorted = r.map(([a, b]): [number, number] => [a, b]).sort((a, b) => a[0] - b[0]);
  const merged: Ranges = [];
  for (const [a, b] of sorted) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}
function mkSet(r: Ranges): RNode {
  const merged = mergeRanges(r);
  return { t: "set", r: merged, n: merged.reduce((s, [a, b]) => s + b - a + 1, 0) };
}
/** Printable ASCII minus `r`. */
function complement(r: Ranges): Ranges {
  const out: Ranges = [];
  let lo = 0x20;
  for (const [a, b] of mergeRanges(r)) {
    if (b < 0x20 || a > 0x7e) continue;
    if (a > lo) out.push([lo, Math.min(a - 1, 0x7e)]);
    lo = Math.max(lo, b + 1);
  }
  if (lo <= 0x7e) out.push([lo, 0x7e]);
  return out;
}

export class RegexError extends Error {}

/** Parse a regex (JavaScript syntax, supported subset) into a generator tree. Throws RegexError. */
export function parseRegex(pattern: string): RNode {
  if (!pattern) throw new RegexError("Enter a pattern.");
  if (pattern.length > REGEX_MAX_PATTERN) throw new RegexError(`Patterns longer than ${REGEX_MAX_PATTERN} characters aren't supported.`);
  try {
    new RegExp(pattern);
  } catch (e) {
    throw new RegexError(`Invalid pattern: ${(e as Error).message.replace(/^Invalid regular expression: /, "")}`);
  }
  const s = Array.from(pattern);
  let i = 0;
  const fail = (m: string): never => {
    throw new RegexError(m);
  };
  const peek = () => s[i];

  const escapeClass = (c: string): Ranges | null => {
    switch (c) {
      case "d": return DIGIT;
      case "D": return complement(DIGIT);
      case "w": return WORD;
      case "W": return complement(WORD);
      case "s": return SPACE;
      case "S": return complement(SPACE);
    }
    return null;
  };
  /** Single-character escape after "\" (i already past c). Returns a code point. */
  const escapeChar = (c: string, inClass: boolean): number => {
    switch (c) {
      case "n": return 10;
      case "r": return 13;
      case "t": return 9;
      case "f": return 12;
      case "v": return 11;
      case "0": return 0;
      case "x": {
        const h = s.slice(i, i + 2).join("");
        if (!/^[0-9a-fA-F]{2}$/.test(h)) fail("\\x needs two hex digits.");
        i += 2;
        return parseInt(h, 16);
      }
      case "u": {
        const h = s.slice(i, i + 4).join("");
        if (!/^[0-9a-fA-F]{4}$/.test(h)) fail("\\u needs four hex digits.");
        i += 4;
        return parseInt(h, 16);
      }
      case "b":
      case "B":
        return fail(inClass ? "\\b inside [ ] isn't supported." : "Word boundaries (\\b, \\B) aren't supported.");
      case "p":
      case "P":
        return fail("Unicode property escapes (\\p{…}) aren't supported.");
      case "k":
        return fail("Back-references aren't supported.");
      case "c":
        return fail("Control escapes (\\cX) aren't supported.");
    }
    if (/[1-9]/.test(c)) fail("Back-references (\\1) aren't supported.");
    if (/[A-Za-z]/.test(c)) fail(`Unknown escape \\${c}.`);
    return c.codePointAt(0)!;
  };

  const parseClass = (): RNode => {
    // i is past "["
    let neg = false;
    if (peek() === "^") {
      neg = true;
      i++;
    }
    const ranges: Ranges = [];
    let first = true;
    while (i < s.length && s[i] !== "]") {
      first = false;
      let lo: number | null = null;
      let c = s[i++];
      if (c === "\\") {
        const e = s[i++];
        if (e === undefined) fail("Pattern ends with a backslash.");
        const cls = escapeClass(e);
        if (cls) {
          ranges.push(...cls);
          continue;
        }
        lo = escapeChar(e, true);
      } else lo = c.codePointAt(0)!;
      if (s[i] === "-" && s[i + 1] !== undefined && s[i + 1] !== "]") {
        i++;
        c = s[i++];
        let hi: number;
        if (c === "\\") {
          const e = s[i++];
          if (escapeClass(e)) {
            // "a-\d": JS treats "-" literally here
            ranges.push([lo, lo], [45, 45], ...escapeClass(e)!);
            continue;
          }
          hi = escapeChar(e, true);
        } else hi = c.codePointAt(0)!;
        if (hi < lo) fail("A character range in [ ] is out of order.");
        ranges.push([lo, hi]);
      } else ranges.push([lo, lo]);
    }
    if (i >= s.length) fail("Missing ] at the end of a character class.");
    i++; // "]"
    if (first && !neg) fail("Empty character class [] never matches.");
    const r = neg ? complement(ranges) : ranges;
    if (!r.length) fail("This character class excludes every printable character.");
    return mkSet(r);
  };

  /** `{n}`, `{n,}` or `{n,m}` starting at index `at` (a "{"): digit strings and the index after "}", or null (literal "{"). */
  const braceQuant = (at: number): { lo: string; comma: boolean; hi: string; end: number } | null => {
    const digits = (from: number) => {
      let k = from;
      while (k < s.length && s[k] >= "0" && s[k] <= "9" && s[k].length === 1) k++;
      return k;
    };
    const a = digits(at + 1);
    if (a === at + 1) return null;
    const lo = s.slice(at + 1, a).join("");
    if (s[a] === "}") return { lo, comma: false, hi: "", end: a + 1 };
    if (s[a] !== ",") return null;
    const b = digits(a + 1);
    if (s[b] !== "}") return null;
    return { lo, comma: true, hi: s.slice(a + 1, b).join(""), end: b + 1 };
  };

  const parseQuant = (node: RNode): RNode => {
    const c = peek();
    let min: number, max: number;
    if (c === "?") [min, max] = [0, 1];
    else if (c === "*") [min, max] = [0, REGEX_OPEN_EXTRA];
    else if (c === "+") [min, max] = [1, 1 + REGEX_OPEN_EXTRA];
    else if (c === "{") {
      const m = braceQuant(i);
      if (!m) return node; // literal "{"
      min = Number(m.lo);
      max = !m.comma ? min : m.hi === "" ? min + REGEX_OPEN_EXTRA : Number(m.hi);
      if (max < min) fail(`{${m.lo},${m.hi}} is out of order.`);
      if (max > REGEX_MAX_REPEAT) fail(`Repeat counts above ${REGEX_MAX_REPEAT} aren't supported.`);
      i = m.end - 1;
    } else return node;
    i++;
    if (peek() === "?") i++; // lazy: same output
    return { t: "rep", node, min, max };
  };

  const parseAlt = (depth: number): RNode => {
    if (depth > REGEX_MAX_DEPTH) fail(`Groups nested more than ${REGEX_MAX_DEPTH} levels deep aren't supported.`);
    const opts: RNode[] = [parseSeq(depth)];
    while (peek() === "|") {
      i++;
      opts.push(parseSeq(depth));
    }
    return opts.length === 1 ? opts[0] : { t: "alt", opts };
  };

  const parseSeq = (depth: number): RNode => {
    const items: RNode[] = [];
    while (i < s.length && peek() !== "|" && peek() !== ")") {
      const c = s[i++];
      let atom: RNode;
      if (c === "(") {
        if (peek() === "?") {
          const look = s.slice(i, i + 3).join("");
          if (look.startsWith("?:")) i += 2;
          else if (look.startsWith("?=") || look.startsWith("?!") || look.startsWith("?<=") || look.startsWith("?<!")) fail("Lookahead and lookbehind aren't supported.");
          else if (look.startsWith("?<")) {
            const m = /^\?<[A-Za-z_$][\w$]*>/.exec(s.slice(i).join(""));
            if (!m) fail("Invalid group name.");
            i += m![0].length;
          } else fail("Inline flags and special groups (?…) aren't supported.");
        }
        atom = parseAlt(depth + 1);
        if (peek() !== ")") fail("Missing ) to close a group.");
        i++;
      } else if (c === ")") {
        return fail("Unmatched ).");
      } else if (c === "[") atom = parseClass();
      else if (c === ".") atom = mkSet(PRINTABLE);
      else if (c === "\\") {
        const e = s[i++];
        if (e === undefined) fail("Pattern ends with a backslash.");
        const cls = escapeClass(e);
        atom = cls ? mkSet(cls) : { t: "lit", cp: escapeChar(e, false) };
      } else if (c === "^") {
        if (i - 1 !== 0) fail("^ is only supported at the start of the pattern.");
        continue;
      } else if (c === "$") {
        if (i !== s.length) fail("$ is only supported at the end of the pattern.");
        continue;
      } else if (c === "*" || c === "+" || c === "?") {
        return fail(`Nothing to repeat before ${c}.`);
      } else atom = { t: "lit", cp: c.codePointAt(0)! };
      items.push(parseQuant(atom));
      if (/[*+?]/.test(peek() ?? "") || (peek() === "{" && braceQuant(i) !== null)) fail("Stacked quantifiers (like a** or a{2}{3}) aren't supported.");
    }
    return items.length === 1 ? items[0] : { t: "seq", items };
  };

  const root = parseAlt(0);
  if (i < s.length) fail(peek() === ")" ? "Unmatched )." : "Unexpected character in pattern.");
  if (maxLen(root) > REGEX_MAX_LEN) throw new RegexError(`This pattern can produce values longer than ${REGEX_MAX_LEN} characters.`);
  return root;
}

function maxLen(n: RNode): number {
  switch (n.t) {
    case "lit":
    case "set": return 1;
    case "seq": return n.items.reduce((a, x) => a + maxLen(x), 0);
    case "alt": return Math.max(...n.opts.map(maxLen));
    case "rep": return n.max * maxLen(n.node);
  }
}

function genNode(n: RNode, rng: Rng, out: string[]): void {
  switch (n.t) {
    case "lit":
      out.push(String.fromCodePoint(n.cp));
      return;
    case "set": {
      let k = rng.int(0, n.n - 1);
      for (const [a, b] of n.r) {
        const size = b - a + 1;
        if (k < size) {
          out.push(String.fromCodePoint(a + k));
          return;
        }
        k -= size;
      }
      return;
    }
    case "seq":
      for (const x of n.items) genNode(x, rng, out);
      return;
    case "alt":
      genNode(rng.pick(n.opts), rng, out);
      return;
    case "rep": {
      const count = rng.int(n.min, n.max);
      for (let k = 0; k < count; k++) genNode(n.node, rng, out);
    }
  }
}

export function regexGenerator(pattern: string): (rng: Rng) => string {
  const root = parseRegex(pattern);
  return (rng) => {
    const out: string[] = [];
    genNode(root, rng, out);
    return out.join("");
  };
}

// ---------------------------------------------------------------- row generation

interface Person { first: string; last: string }
interface Address { street: string; city: string; postal: string }
interface RowCtx { rng: Rng; i: number; loc: LocaleData; person?: Person; addr?: Address; company?: string }

function person(c: RowCtx): Person {
  if (!c.person) {
    const female = c.rng.chance(50);
    c.person = { first: c.rng.pick(female ? c.loc.female : c.loc.male), last: c.rng.pick(c.loc.last) };
  }
  return c.person;
}
function address(c: RowCtx): Address {
  if (!c.addr) {
    const [city, prefix] = c.rng.pick(c.loc.cities);
    const no = c.rng.int(1, c.rng.chance(80) ? 120 : 999);
    // fill the placeholders first: a prefix like "LS" must not be read as placeholders
    const postal = c.loc.postal.split("{p}").map((part) => fillPattern(part, c.rng)).join(prefix);
    c.addr = { street: c.loc.streetLine(c.rng.pick(c.loc.streets), no), city, postal };
  }
  return c.addr;
}
function company(c: RowCtx): string {
  if (c.company === undefined) {
    const { rng, loc } = c;
    const style = rng.int(0, 2);
    const base = style === 0 ? rng.pick(loc.last) : style === 1 ? `${rng.pick(loc.last)} & ${rng.pick(loc.last)}` : rng.pick(loc.companyWords);
    c.company = `${base} ${rng.pick(loc.companySuffixes)}`;
  }
  return c.company;
}

const EMAIL_DOMAINS = ["example.com", "example.org", "example.net"];

type Gen = (c: RowCtx) => Value;

/** Build the value generator for one column. Throws a readable Error for bad parameters. */
function columnGen(col: Column, loc: LocaleData): Gen {
  switch (col.type) {
    case "firstName": return (c) => person(c).first;
    case "lastName": return (c) => person(c).last;
    case "fullName": return (c) => `${person(c).first} ${person(c).last}`;
    case "email": {
      const domain = (col.domain ?? "").trim().replace(/^@/, "");
      if (domain && !/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(domain)) throw new Error("Enter a domain like example.com (or leave it empty).");
      return (c) => {
        const p = person(c);
        const f = asciiSlug(p.first) || "user", l = asciiSlug(p.last) || "mail";
        const style = c.rng.int(0, 3);
        const local = style === 0 ? `${f}.${l}` : style === 1 ? `${f[0]}${l}` : style === 2 ? `${f}_${l}` : `${f}${l}${c.rng.int(1, 99)}`;
        return `${local}@${domain || c.rng.pick(EMAIL_DOMAINS)}`;
      };
    }
    case "username": return (c) => {
      const p = person(c);
      const f = asciiSlug(p.first) || "user", l = asciiSlug(p.last) || "name";
      const style = c.rng.int(0, 3);
      return style === 0 ? `${f}.${l}` : style === 1 ? `${f[0]}${l}${c.rng.int(1, 999)}` : style === 2 ? `${f}_${l[0]}` : `${f}${c.rng.int(10, 9999)}`;
    };
    case "phone": {
      const intl = col.phoneFormat === "intl";
      return (c) => {
        const [a, b] = c.rng.pick(loc.phones);
        return fillPair(a, b, c.rng)[intl ? 1 : 0];
      };
    }
    case "street": return (c) => address(c).street;
    case "city": return (c) => address(c).city;
    case "postalCode": return (c) => address(c).postal;
    case "country": {
      const code = col.countryFormat === "code";
      if (col.countryMode === "random") return (c) => c.rng.pick(COUNTRIES)[code ? 0 : 1];
      const own = COUNTRIES.find((x) => x[0] === loc.country)!;
      return () => own[code ? 0 : 1];
    }
    case "company": return company;
    case "jobTitle": return (c) => c.rng.pick(loc.jobs);
    case "iban": {
      const country = ibanCountryFor(col, loc);
      if (!IBAN_COUNTRIES[country]) throw new Error(`IBANs for ${country} aren't supported.`);
      const grouped = !!col.grouped;
      return (c) => fakeIban(country, c.rng, grouped);
    }
    case "uuid": {
      const upper = !!col.upper;
      return (c) => {
        const r = c.rng;
        const w = [r.u32(), r.u32(), r.u32(), r.u32()];
        w[1] = (w[1] & 0xffff0fff) | 0x4000; // version 4
        w[2] = ((w[2] & 0x3fffffff) | 0x80000000) >>> 0; // variant 10
        const h = w.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
        const u = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
        return upper ? u.toUpperCase() : u;
      };
    }
    case "int": {
      const min = Math.ceil(col.min ?? 0), max = Math.floor(col.max ?? 0);
      if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) throw new Error("Enter whole numbers for min and max.");
      if (min > max) throw new Error("Min is larger than max.");
      return (c) => c.rng.int(min, max);
    }
    case "float": {
      const min = col.min ?? 0, max = col.max ?? 0, dec = clamp(Math.round(col.decimals ?? 2), 0, 10);
      if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error("Enter numbers for min and max.");
      if (min > max) throw new Error("Min is larger than max.");
      const f = 10 ** dec;
      return (c) => {
        const v = Math.round((min + c.rng.float() * (max - min)) * f) / f;
        return Math.min(max, Math.max(min, v));
      };
    }
    case "date": {
      const fmt = col.format || "YYYY-MM-DD";
      const from = parseDate(col.from ?? ""), toRaw = parseDate(col.to ?? "");
      if (Number.isNaN(from)) throw new Error("Enter the start date as YYYY-MM-DD.");
      if (Number.isNaN(toRaw)) throw new Error("Enter the end date as YYYY-MM-DD.");
      // a date-only end means "through the end of that day"
      const to = /\d{2}:\d{2}/.test(col.to ?? "") ? toRaw : toRaw + 86399999;
      if (from > to) throw new Error("The start date is after the end date.");
      if (hasTime(fmt)) {
        const whole = fmt === "unixms" || fmt === "iso" ? 1 : 1000;
        return (c) => formatDate(Math.floor(c.rng.int(from, to) / whole) * whole, fmt);
      }
      const d0 = Math.floor(from / 86400000), d1 = Math.floor(to / 86400000);
      return (c) => formatDate(c.rng.int(d0, d1) * 86400000, fmt);
    }
    case "boolean": {
      const pct = clamp(col.truePct ?? 50, 0, 100);
      return (c) => c.rng.chance(pct);
    }
    case "enum": {
      const items = parseEnum(col.values ?? "");
      if (!items.length) throw new Error("Add at least one value (one per line).");
      const total = items.reduce((a, x) => a + x.weight, 0);
      if (!(total > 0)) throw new Error("At least one weight must be above 0.");
      return (c) => {
        let k = c.rng.float() * total;
        for (const it of items) {
          if (k < it.weight) return it.value;
          k -= it.weight;
        }
        return items[items.length - 1].value;
      };
    }
    case "lorem": {
      const a = Math.max(1, Math.round(col.wordsMin ?? 3)), b = Math.round(col.wordsMax ?? 12);
      if (a > b) throw new Error("Min words is larger than max words.");
      if (b > 1000) throw new Error("Up to 1000 words.");
      return (c) => {
        const n = c.rng.int(a, b);
        const w: string[] = [];
        for (let k = 0; k < n; k++) w.push(c.rng.pick(LOREM));
        const t = w.join(" ");
        return t[0].toUpperCase() + t.slice(1) + ".";
      };
    }
    case "url": return (c) => {
      const host = c.rng.chance(50) ? asciiSlug(c.rng.pick(loc.companyWords)) : asciiSlug(c.rng.pick(loc.last));
      const path = c.rng.chance(40) ? "" : `/${c.rng.pick(LOREM)}${c.rng.chance(50) ? `/${c.rng.pick(LOREM)}` : ""}`;
      return `https://${host || "www"}.example.com${path}`;
    };
    case "ipv4": {
      const range = col.ipRange ?? "public";
      return (c) => {
        const r = c.rng;
        if (range === "doc") return `${r.pick(["192.0.2", "198.51.100", "203.0.113"])}.${r.int(1, 254)}`;
        if (range === "private") {
          const k = r.int(0, 2);
          return k === 0 ? `10.${r.int(0, 255)}.${r.int(0, 255)}.${r.int(1, 254)}` : k === 1 ? `172.${r.int(16, 31)}.${r.int(0, 255)}.${r.int(1, 254)}` : `192.168.${r.int(0, 255)}.${r.int(1, 254)}`;
        }
        for (;;) {
          const a = r.int(1, 223);
          const b = r.int(0, 255);
          if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) continue;
          return `${a}.${b}.${r.int(0, 255)}.${r.int(1, 254)}`;
        }
      };
    }
    case "ipv6": {
      const range = col.ipRange ?? "public";
      return (c) => {
        const r = c.rng;
        const g = Array.from({ length: 8 }, () => r.int(0, 0xffff).toString(16));
        if (range === "doc") [g[0], g[1]] = ["2001", "db8"];
        else if (range === "private") g[0] = (0xfd00 | r.int(0, 0xff)).toString(16);
        else g[0] = (0x2000 | r.int(0, 0xfff)).toString(16);
        return g.join(":");
      };
    }
    case "color": {
      const upper = !!col.upper;
      return (c) => {
        const h = "#" + c.rng.int(0, 0xffffff).toString(16).padStart(6, "0");
        return upper ? h.toUpperCase() : h;
      };
    }
    case "regex": {
      const g = regexGenerator(col.pattern ?? "");
      return (c) => g(c.rng);
    }
    case "autoId": {
      const start = col.start ?? 1, step = col.step ?? 1;
      if (!Number.isFinite(start) || !Number.isFinite(step)) throw new Error("Enter numbers for start and step.");
      return (c) => start + c.i * step;
    }
  }
}

export function parseEnum(text: string): { value: string; weight: number }[] {
  const out: { value: string; weight: number }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^(.*)\|\s*(\d+(?:\.\d+)?)\s*$/.exec(line);
    out.push(m ? { value: m[1], weight: Number(m[2]) } : { value: line, weight: 1 });
  }
  return out;
}

export interface Compiled {
  /** per-column error (empty string = fine) */
  errors: string[];
  ok: boolean;
  gens: Gen[];
  loc: LocaleData;
  columns: Column[];
}

export function compile(schema: Schema): Compiled {
  const loc = LOCALES[schema.locale] ?? LOCALES.en_US;
  const seen = new Set<string>();
  const gens: Gen[] = [];
  const errors = schema.columns.map((col, k) => {
    gens[k] = () => null;
    const name = col.name.trim();
    if (!name) return "Give the column a name.";
    if (seen.has(name.toLowerCase())) return `Another column is already called "${name}".`;
    seen.add(name.toLowerCase());
    if (!(col.nullPct >= 0 && col.nullPct <= 100)) return "Null % must be between 0 and 100.";
    try {
      gens[k] = columnGen(col, loc);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  });
  return { errors, ok: schema.columns.length > 0 && errors.every((e) => !e), gens, loc, columns: schema.columns };
}

/** Rows in chunks of `chunk`. One RNG stream, so the chunk size never changes the data. */
export function* rowChunks(c: Compiled, seed: string, total: number, chunk = DEFAULT_CHUNK): Generator<Value[][]> {
  if (!c.ok) throw new Error("Fix the column errors first.");
  const rng = new Rng(seed);
  const n = c.gens.length;
  const nulls = c.columns.map((col) => col.nullPct);
  for (let i0 = 0; i0 < total; i0 += chunk) {
    const end = Math.min(total, i0 + chunk);
    const rows: Value[][] = [];
    for (let i = i0; i < end; i++) {
      const ctx: RowCtx = { rng, i, loc: c.loc };
      const row: Value[] = new Array(n);
      for (let k = 0; k < n; k++) {
        // the value is generated even when it's replaced by NULL, so names/emails/addresses in the
        // same row stay consistent no matter which of their columns is null
        const isNull = nulls[k] > 0 && rng.chance(nulls[k]);
        const v = c.gens[k](ctx);
        row[k] = isNull ? null : v;
      }
      rows.push(row);
    }
    yield rows;
  }
}

export function previewRows(c: Compiled, seed: string, n = PREVIEW_ROWS): Value[][] {
  const it = rowChunks(c, seed, n, n).next();
  return it.done ? [] : it.value;
}

// ---------------------------------------------------------------- writers

export type Format = "csv" | "json" | "jsonl" | "sql" | "xlsx";
export type Dialect = "mysql" | "postgres" | "sqlite" | "mssql";
export const DIALECTS: { value: Dialect; label: string }[] = [
  { value: "mysql", label: "MySQL / MariaDB" },
  { value: "postgres", label: "PostgreSQL" },
  { value: "sqlite", label: "SQLite" },
  { value: "mssql", label: "SQL Server" },
];
export const FORMAT_EXT: Record<Format, string> = { csv: "csv", json: "json", jsonl: "jsonl", sql: "sql", xlsx: "xlsx" };

export interface OutputOptions {
  format: Format;
  delimiter: string;
  header: boolean;
  quoteAll: boolean;
  neutralize: boolean;
  bom: boolean;
  dialect: Dialect;
  table: string;
  batch: number;
  createTable: boolean;
}

export const DEFAULT_OUTPUT: OutputOptions = {
  format: "csv",
  delimiter: ",",
  header: true,
  quoteAll: false,
  neutralize: true,
  bom: false,
  dialect: "postgres",
  table: "mock_data",
  batch: 100,
  createTable: false,
};

/** Validate stored output options (unknown keys/types fall back to the defaults). */
export function sanitizeOutput(raw: unknown): OutputOptions {
  const o: OutputOptions = { ...DEFAULT_OUTPUT };
  if (!raw || typeof raw !== "object") return o;
  const r = raw as Record<string, unknown>;
  if (typeof r.format === "string" && Object.hasOwn(FORMAT_EXT, r.format)) o.format = r.format as Format;
  if (DIALECTS.some((d) => d.value === r.dialect)) o.dialect = r.dialect as Dialect;
  if (typeof r.delimiter === "string" && [",", ";", "\t", "|"].includes(r.delimiter)) o.delimiter = r.delimiter;
  if (typeof r.table === "string") o.table = r.table;
  if (typeof r.batch === "number" && Number.isFinite(r.batch)) o.batch = clamp(Math.floor(r.batch), 1, 1000);
  for (const k of ["header", "quoteAll", "neutralize", "bom", "createTable"] as const) if (typeof r[k] === "boolean") o[k] = r[k] as boolean;
  return o;
}

export interface Writer {
  begin(): string;
  rows(rows: Value[][], start: number): string;
  end(): string;
}

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(v: Value, delim: string, quoteAll: boolean, neutralize: boolean): string {
  if (v === null) return "";
  if (typeof v !== "string") return quoteAll ? `"${v}"` : String(v);
  let s = v;
  if (neutralize && FORMULA_START.test(s)) s = "'" + s;
  return quoteAll || s.includes(delim) || s.includes('"') || s.includes("\n") || s.includes("\r") ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvWriter(cols: Column[], o: OutputOptions): Writer {
  const d = o.delimiter || ",";
  const line = (vals: Value[]) => vals.map((v) => csvCell(v, d, o.quoteAll, o.neutralize)).join(d) + "\r\n";
  return {
    begin: () => (o.bom ? "\uFEFF" : "") + (o.header ? line(cols.map((c) => c.name)) : ""),
    rows: (rows) => {
      let s = "";
      for (const r of rows) s += line(r);
      return s;
    },
    end: () => "",
  };
}

function jsonValue(v: Value): string {
  if (typeof v === "number" && !Number.isFinite(v)) return "null";
  return JSON.stringify(v);
}

function jsonWriter(cols: Column[], lines: boolean): Writer {
  const keys = cols.map((c) => JSON.stringify(c.name) + ":");
  const obj = (r: Value[]) => {
    let s = "{";
    for (let k = 0; k < r.length; k++) s += (k ? "," : "") + keys[k] + jsonValue(r[k]);
    return s + "}";
  };
  if (lines) {
    return {
      begin: () => "",
      rows: (rows) => {
        let s = "";
        for (const r of rows) s += obj(r) + "\n";
        return s;
      },
      end: () => "",
    };
  }
  let any = false;
  return {
    begin: () => "[",
    rows: (rows, start) => {
      let s = "";
      for (let k = 0; k < rows.length; k++) s += (start + k === 0 ? "\n  " : ",\n  ") + obj(rows[k]);
      if (rows.length) any = true;
      return s;
    },
    end: () => (any ? "\n]\n" : "]\n"),
  };
}

export function sqlIdent(name: string, d: Dialect): string {
  switch (d) {
    case "mysql": return "`" + name.replace(/`/g, "``") + "`";
    case "mssql": return "[" + name.replace(/]/g, "]]") + "]";
    default: return '"' + name.replace(/"/g, '""') + '"';
  }
}
/** Table name; "schema.table" is quoted part by part. */
export const sqlTableName = (name: string, d: Dialect) => name.split(".").map((p) => sqlIdent(p, d)).join(".");

export function sqlLiteral(v: Value, d: Dialect): string {
  if (v === null) return "NULL";
  if (typeof v === "boolean") return d === "mysql" || d === "postgres" ? (v ? "TRUE" : "FALSE") : v ? "1" : "0";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  let s = v.replace(/'/g, "''");
  // MySQL treats backslash as an escape character inside string literals (unless NO_BACKSLASH_ESCAPES)
  if (d === "mysql") s = s.replace(/\\/g, "\\\\").replace(/\0/g, "\\0").replace(/\x1a/g, "\\Z");
  return d === "mssql" ? `N'${s}'` : `'${s}'`;
}

function sqlType(col: Column, d: Dialect): string {
  const pick = (my: string, pg: string, lite: string, ms: string) => ({ mysql: my, postgres: pg, sqlite: lite, mssql: ms })[d];
  switch (col.type) {
    case "autoId":
    case "int":
      return pick("BIGINT", "BIGINT", "INTEGER", "BIGINT");
    case "float":
      return pick("DOUBLE", "DOUBLE PRECISION", "REAL", "FLOAT");
    case "boolean":
      return pick("BOOLEAN", "BOOLEAN", "INTEGER", "BIT");
    case "uuid":
      return pick("CHAR(36)", "UUID", "TEXT", "UNIQUEIDENTIFIER");
    case "date":
      if (col.format === "unix" || col.format === "unixms") return pick("BIGINT", "BIGINT", "INTEGER", "BIGINT");
      if (col.format === "YYYY-MM-DD") return pick("DATE", "DATE", "TEXT", "DATE");
      if (col.format === "YYYY-MM-DD HH:mm:ss") return pick("DATETIME", "TIMESTAMP", "TEXT", "DATETIME2");
      return pick("VARCHAR(40)", "TEXT", "TEXT", "NVARCHAR(40)");
    case "lorem":
    case "regex":
      return pick("TEXT", "TEXT", "TEXT", "NVARCHAR(MAX)");
    case "enum": {
      const long = parseEnum(col.values ?? "").some((x) => x.value.length > 255);
      return long ? pick("TEXT", "TEXT", "TEXT", "NVARCHAR(MAX)") : pick("VARCHAR(255)", "TEXT", "TEXT", "NVARCHAR(255)");
    }
    default:
      return pick("VARCHAR(255)", "TEXT", "TEXT", "NVARCHAR(255)");
  }
}

function sqlWriter(cols: Column[], o: OutputOptions, total: number): Writer {
  const d = o.dialect;
  const table = sqlTableName(o.table.trim() || "mock_data", d);
  // SQL Server allows at most 1000 rows per VALUES list
  const batch = clamp(Math.floor(o.batch) || 1, 1, 1000);
  const head = `INSERT INTO ${table} (${cols.map((c) => sqlIdent(c.name, d)).join(", ")}) VALUES\n`;
  return {
    begin: () =>
      o.createTable ? `CREATE TABLE ${table} (\n${cols.map((c) => `  ${sqlIdent(c.name, d)} ${sqlType(c, d)}`).join(",\n")}\n);\n\n` : "",
    rows: (rows, start) => {
      let s = "";
      for (let k = 0; k < rows.length; k++) {
        const i = start + k;
        s += (i % batch === 0 ? head : ",\n") + "(" + rows[k].map((v) => sqlLiteral(v, d)).join(", ") + ")";
        if ((i + 1) % batch === 0 || i === total - 1) s += ";\n";
      }
      return s;
    },
    end: () => "",
  };
}

export function makeWriter(cols: Column[], o: OutputOptions, total: number): Writer {
  switch (o.format) {
    case "json": return jsonWriter(cols, false);
    case "jsonl": return jsonWriter(cols, true);
    case "sql": return sqlWriter(cols, o, total);
    // Excel is written as a plain CSV first, then converted by LibreOffice
    case "xlsx": return csvWriter(cols, { ...o, delimiter: ",", header: true, quoteAll: false, neutralize: false, bom: false });
    default: return csvWriter(cols, o);
  }
}

/**
 * Text of the whole output, streamed: one string per chunk of rows (the first includes the
 * header, the last the footer). `rows` is how many rows are done after that chunk.
 */
export function* generate(c: Compiled, o: OutputOptions, seed: string, total: number, chunk = DEFAULT_CHUNK): Generator<{ text: string; rows: number }> {
  const w = makeWriter(c.columns, o, total);
  let pending = w.begin();
  let done = 0;
  for (const rows of rowChunks(c, seed, total, chunk)) {
    pending += w.rows(rows, done);
    done += rows.length;
    if (done === total) pending += w.end();
    yield { text: pending, rows: done };
    pending = "";
  }
  if (total === 0) yield { text: pending + w.end(), rows: 0 };
}

/** The whole output as one string (tests / small outputs). */
export function generateAll(c: Compiled, o: OutputOptions, seed: string, total: number, chunk = DEFAULT_CHUNK): string {
  let s = "";
  for (const part of generate(c, o, seed, total, chunk)) s += part.text;
  return s;
}

/**
 * LibreOffice CSV import column types ("col/fmt" pairs, 1 = standard, 2 = text) for the Excel
 * output: text columns stay text (leading zeros in postal codes, "+49…" phones, "=…" never
 * becomes a formula); numbers, booleans and ISO dates are parsed.
 */
export function excelColumnFormats(cols: Column[]): string {
  return cols
    .map((c, k) => {
      const numeric = c.type === "int" || c.type === "float" || c.type === "autoId" || c.type === "boolean" ||
        (c.type === "date" && ["unix", "unixms", "YYYY-MM-DD", "YYYY-MM-DD HH:mm:ss"].includes(c.format ?? ""));
      return `${k + 1}/${numeric ? 1 : 2}`;
    })
    .join("/");
}

/** File name for the output: the table name for SQL, else "mock-data". */
export function outputName(o: OutputOptions): string {
  const stem = (o.format === "sql" ? o.table.trim() : "") || "mock-data";
  return `${stem.replace(/[\\/:*?"<>|]/g, "_")}.${FORMAT_EXT[o.format]}`;
}

/** Display text for a preview cell. */
export const cellText = (v: Value) => (v === null ? "NULL" : String(v));
