// Currency Converter pure logic: ECB XML parsing, the rate-provider interface, cross rates via EUR,
// conversion and rounding, the currency expression calculator, on-date lookup, cache age and history
// sampling for the chart. Erasable TS only, so `node scripts/unit/currency.test.ts` runs it directly.

/** One day of reference rates: units of each currency per 1 EUR (EUR itself is implicit, = 1). */
export interface RateDay {
  date: string; // YYYY-MM-DD
  rates: Record<string, number>;
}

/** What the backend can download: latest day, last ~90 days, full history. */
export type FetchKind = "daily" | "hist90" | "hist";

/**
 * A keyless rate source. The backend only fetches the allow-listed files named in `files` (one Rust
 * `SOURCES` entry each); `parse` turns a file into EUR-based days (rebase in `parse` if a source quotes
 * against another currency). A second provider = one object here + its Rust `SOURCES` lines.
 */
export interface RateProvider {
  id: string;
  name: string;
  short: string;
  home: string;
  /** Backend cache/download id per kind; null = this provider has no such file. */
  files: Record<FetchKind, string | null>;
  parse(body: string): RateDay[];
}

export const ECB: RateProvider = {
  id: "ecb",
  name: "European Central Bank",
  short: "ECB",
  home: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
  files: { daily: "ecb-daily", hist90: "ecb-hist90", hist: "ecb-hist" },
  parse: parseEcbXml,
};

export const PROVIDERS: RateProvider[] = [ECB];

export const REFERENCE_NOTE =
  "These are the ECB's euro foreign exchange reference rates, published once per working day around 16:00 CET for information only. Banks, card issuers and exchange offices use their own rates plus fees.";

// ---------------------------------------------------------------- parsing

const ATTR_TIME = /\btime\s*=\s*["'](\d{4}-\d{2}-\d{2})["']/;
const ATTR_CUR = /\bcurrency\s*=\s*["']([A-Za-z]{3})["']/;
const ATTR_RATE = /\brate\s*=\s*["']([0-9.eE+-]+)["']/;

/** Parse an ECB eurofxref XML file (daily, 90-day or full history) into ascending days. */
export function parseEcbXml(xml: string): RateDay[] {
  const days: RateDay[] = [];
  let day: RateDay | null = null;
  const tag = /<Cube\b([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(xml))) {
    const a = m[1];
    const t = ATTR_TIME.exec(a);
    if (t) {
      day = { date: t[1], rates: {} };
      days.push(day);
      continue;
    }
    if (!day) continue;
    const c = ATTR_CUR.exec(a);
    const r = ATTR_RATE.exec(a);
    if (c && r) {
      const v = Number(r[1]);
      if (Number.isFinite(v) && v > 0) day.rates[c[1].toUpperCase()] = v;
    }
  }
  return mergeDays(days.filter((d) => Object.keys(d.rates).length > 0));
}

/** Union of several day lists, ascending by date; for the same date, later lists win. */
export function mergeDays(...lists: (RateDay[] | null | undefined)[]): RateDay[] {
  const by = new Map<string, RateDay>();
  for (const l of lists) for (const d of l ?? []) by.set(d.date, d);
  return [...by.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// ---------------------------------------------------------------- rates & conversion

export const BASE = "EUR";

/** Units of `cur` per 1 EUR on that day, or null if the day has no rate for it. */
export function rateOf(day: RateDay, cur: string): number | null {
  if (cur === BASE) return 1;
  return day.rates[cur] ?? null;
}

/** How many `to` one `from` buys, via EUR. */
export function crossRate(day: RateDay, from: string, to: string): number | null {
  const a = rateOf(day, from), b = rateOf(day, to);
  return a == null || b == null ? null : b / a;
}

export function convert(amount: number, day: RateDay, from: string, to: string): number | null {
  const r = crossRate(day, from, to);
  return r == null ? null : amount * r;
}

/** Currencies quoted on a day, EUR included, sorted. */
export function currenciesOf(day: RateDay | null | undefined): string[] {
  return day ? [BASE, ...Object.keys(day.rates)].sort() : [];
}

/** Round half away from zero to `digits`, robust against binary artefacts (1.005 → 1.01). */
export function roundTo(v: number, digits: number): number {
  if (!Number.isFinite(v)) return v;
  const f = 10 ** digits;
  const r = Math.round(Number((Math.abs(v) * f).toPrecision(15))) / f;
  return v < 0 ? -r : r;
}

const ZERO_DIGITS: Record<string, true> = { JPY: true, KRW: true, ISK: true, CLP: true, VND: true, PYG: true, UGX: true, XAF: true, XOF: true };
/** Minor-unit digits of a currency (ISO 4217 via Intl, with a fallback list). */
export function minorDigits(cur: string): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: cur }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return ZERO_DIGITS[cur] ? 0 : 2;
  }
}

/** Round an amount for display in `cur`: minor units, but 4 significant digits for tiny amounts. */
export function roundMoney(v: number, cur: string): number {
  const abs = Math.abs(v);
  if (abs > 0 && abs < 1) return Number(v.toPrecision(4));
  return roundTo(v, minorDigits(cur));
}

/** Locale-formatted amount without the currency (the UI shows the code next to it). */
export function formatAmount(v: number, cur: string, locale?: string): string {
  const abs = Math.abs(v);
  const opts: Intl.NumberFormatOptions =
    abs > 0 && abs < 1 ? { maximumSignificantDigits: 4 } : { minimumFractionDigits: minorDigits(cur), maximumFractionDigits: minorDigits(cur) };
  return new Intl.NumberFormat(locale, opts).format(roundMoney(v, cur));
}

/** Locale-formatted exchange rate (6 significant digits, enough for every ECB quote). */
export function formatRate(r: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 }).format(r);
}

// ---------------------------------------------------------------- locale → currency

const EURO = "AD AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MC ME MT NL PT SI SK SM VA XK GF GP MQ RE YT PM BL MF".split(" ");
const REGION_CURRENCY: Record<string, string> = {
  US: "USD", PR: "USD", EC: "USD", SV: "USD", PA: "USD", GU: "USD", VI: "USD", AS: "USD", TL: "USD",
  JP: "JPY", CZ: "CZK", DK: "DKK", GL: "DKK", FO: "DKK", GB: "GBP", IM: "GBP", JE: "GBP", GG: "GBP", GI: "GIP",
  HU: "HUF", PL: "PLN", RO: "RON", SE: "SEK", CH: "CHF", LI: "CHF", IS: "ISK", NO: "NOK", SJ: "NOK", TR: "TRY",
  AU: "AUD", NR: "AUD", KI: "AUD", BR: "BRL", CA: "CAD", CN: "CNY", HK: "HKD", ID: "IDR", IL: "ILS", PS: "ILS",
  IN: "INR", KR: "KRW", MX: "MXN", MY: "MYR", NZ: "NZD", CK: "NZD", PH: "PHP", SG: "SGD", TH: "THB", ZA: "ZAR",
  RU: "RUB", UA: "UAH", AR: "ARS", CL: "CLP", CO: "COP", PE: "PEN", EG: "EGP", SA: "SAR", AE: "AED", TW: "TWD",
  VN: "VND", PK: "PKR", NG: "NGN", KE: "KES", MA: "MAD", RS: "RSD", BA: "BAM", MK: "MKD", AL: "ALL", MD: "MDL",
  GE: "GEL", AM: "AMD", AZ: "AZN", KZ: "KZT", BY: "BYN", BD: "BDT", LK: "LKR", NP: "NPR", QA: "QAR", KW: "KWD",
};
for (const r of EURO) REGION_CURRENCY[r] = "EUR";

/** The currency of a BCP 47 locale's region ("de-CH" → CHF, "en" → USD via likely subtags), or null. */
export function currencyForLocale(lang: string | undefined): string | null {
  if (!lang) return null;
  try {
    const region = new Intl.Locale(lang).maximize().region;
    return (region && REGION_CURRENCY[region]) || null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- dates, on-date lookup, cache age

export const HOUR = 3_600_000;
export const MAX_AGE_MS = 12 * HOUR;

/** True when cached rates should be refreshed: none, older than `maxAge`, or fetched "in the future". */
export function isStale(fetchedMs: number | null | undefined, nowMs: number, maxAgeMs = MAX_AGE_MS): boolean {
  if (!fetchedMs) return true;
  const age = nowMs - fetchedMs;
  return age >= maxAgeMs || age < -5 * 60_000;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
export const isoOf = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const utc = (iso: string) => new Date(iso + "T00:00:00Z");
const isoUtc = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(iso: string, n: number): string {
  const d = utc(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return isoUtc(d);
}

/** Calendar months back (clamped to month end: 31 Mar − 1 M = 28/29 Feb). */
export function addMonths(iso: string, n: number): string {
  const d = utc(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return isoUtc(d);
}

export const isIsoDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && isoUtc(utc(s)) === s;

/** Index of the last day on or before `iso` (ECB has no rates on weekends and TARGET holidays), or -1. */
export function indexOnOrBefore(days: RateDay[], iso: string): number {
  let lo = 0, hi = days.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid].date <= iso) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

export function dayOnOrBefore(days: RateDay[], iso: string): RateDay | null {
  const i = indexOnOrBefore(days, iso);
  return i < 0 ? null : days[i];
}

/** Which history file covers a date, given the newest known reference date: ~90 days → hist90, else full. */
export function kindForDate(iso: string, latest: string): "hist90" | "hist" {
  return iso >= addDays(latest, -85) ? "hist90" : "hist";
}

/**
 * Whether the full history file must be (re)downloaded: none yet, or it ends too close to (or before) the
 * start of the 90-day file, so merging both would leave a gap. The full file is large, so this keeps it
 * from being fetched more than every ~11 weeks while the 90-day file covers recent days.
 */
export function needsFullHistory(histLast: string | null | undefined, recentFirst: string | null | undefined): boolean {
  if (!histLast) return true;
  if (!recentFirst) return false;
  return histLast < addDays(recentFirst, 7);
}

export function formatDate(iso: string, locale?: string, weekday = false): string {
  return new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric", month: "short", year: "numeric", ...(weekday ? { weekday: "short" } : {}) }).format(utc(iso));
}

/** Explain which reference date was used for a requested date. */
export function onDateNote(requested: string, used: RateDay | null, firstDate: string | null, locale?: string): string {
  if (!used) {
    return firstDate ? `No ECB rates before ${formatDate(firstDate, locale)}.` : "No history available.";
  }
  if (used.date === requested) return `Using ECB rates of ${formatDate(used.date, locale, true)}.`;
  return `No ECB rates on ${formatDate(requested, locale, true)} (weekend, holiday or not yet published); using ${formatDate(used.date, locale, true)}.`;
}

// ---------------------------------------------------------------- history series & chart

export type Range = "1M" | "1Y" | "5Y";
export const RANGES: Range[] = ["1M", "1Y", "5Y"];

export function rangeStart(end: string, range: Range): string {
  return addMonths(end, range === "1M" ? -1 : range === "1Y" ? -12 : -60);
}

export interface Point {
  date: string;
  v: number;
}

/** Cross rate from→to for each day in [start, end] that quotes both currencies. */
export function pairSeries(days: RateDay[], from: string, to: string, start: string, end: string): Point[] {
  const out: Point[] = [];
  for (let i = Math.max(0, indexOnOrBefore(days, start)); i < days.length; i++) {
    const d = days[i];
    if (d.date < start) continue;
    if (d.date > end) break;
    const r = crossRate(d, from, to);
    if (r != null) out.push({ date: d.date, v: r });
  }
  return out;
}

/** Downsample to at most 2×buckets points, keeping each bucket's min and max (in date order). */
export function samplePoints(points: Point[], buckets: number): Point[] {
  if (points.length <= buckets * 2) return points;
  const out: Point[] = [];
  const size = points.length / buckets;
  for (let b = 0; b < buckets; b++) {
    const s = Math.floor(b * size), e = Math.min(points.length, Math.floor((b + 1) * size));
    let lo = s, hi = s;
    for (let i = s; i < e; i++) {
      if (points[i].v < points[lo].v) lo = i;
      if (points[i].v > points[hi].v) hi = i;
    }
    if (lo === hi) out.push(points[lo]);
    else for (const i of lo < hi ? [lo, hi] : [hi, lo]) out.push(points[i]);
  }
  const last = points[points.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  if (out[0] !== points[0]) out.unshift(points[0]);
  return out;
}

export interface SeriesStats {
  first: Point;
  last: Point;
  min: Point;
  max: Point;
  change: number;
  changePct: number;
}

export function seriesStats(points: Point[]): SeriesStats | null {
  if (!points.length) return null;
  let min = points[0], max = points[0];
  for (const p of points) {
    if (p.v < min.v) min = p;
    if (p.v > max.v) max = p;
  }
  const first = points[0], last = points[points.length - 1];
  return { first, last, min, max, change: last.v - first.v, changePct: ((last.v - first.v) / first.v) * 100 };
}

/** "Nice" axis ticks (1/2/5 × 10^n steps) covering [min, max]. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) {
    const d = Math.abs(min) * 0.01 || 1;
    min -= d;
    max += d;
  }
  const raw = (max - min) / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  if (out[out.length - 1] < max) out.push(Number((out[out.length - 1] + step).toPrecision(12)));
  return out;
}

export interface ChartBox {
  w: number;
  h: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Chart {
  line: string;
  area: string;
  yTicks: { v: number; y: number }[];
  xTicks: { date: string; x: number }[];
  /** Screen x of each point (same order as the input). */
  xs: number[];
  ys: number[];
}

const dayNum = (iso: string) => utc(iso).getTime() / 86_400_000;

/** SVG geometry for a time series: line + area paths, y ticks and ~`xCount` date ticks. */
export function buildChart(points: Point[], box: ChartBox, xCount = 5): Chart | null {
  if (points.length < 2) return null;
  let lo = Infinity, hi = -Infinity;
  for (const p of points) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
  const ticks = niceTicks(lo, hi, 5);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const t0 = dayNum(points[0].date), t1 = dayNum(points[points.length - 1].date);
  const iw = box.w - box.left - box.right, ih = box.h - box.top - box.bottom;
  const X = (iso: string) => box.left + ((dayNum(iso) - t0) / (t1 - t0 || 1)) * iw;
  const Y = (v: number) => box.top + (1 - (v - y0) / (y1 - y0 || 1)) * ih;
  const xs = points.map((p) => X(p.date));
  const ys = points.map((p) => Y(p.v));
  const f = (n: number) => n.toFixed(1);
  const line = xs.map((x, i) => `${i ? "L" : "M"}${f(x)},${f(ys[i])}`).join("");
  const base = box.top + ih;
  const area = `${line}L${f(xs[xs.length - 1])},${f(base)}L${f(xs[0])},${f(base)}Z`;
  const xTicks: { date: string; x: number }[] = [];
  for (let k = 0; k < xCount; k++) {
    const p = points[Math.round((k / (xCount - 1)) * (points.length - 1))];
    if (!xTicks.some((t) => t.date === p.date)) xTicks.push({ date: p.date, x: X(p.date) });
  }
  return { line, area, yTicks: ticks.map((v) => ({ v, y: Y(v) })), xTicks, xs, ys };
}

// ---------------------------------------------------------------- number parsing

/**
 * Read a number typed by a person: "1234.5", "1,234.56", "1.234,56", "19,99" (decimal comma), "1'234.50".
 * With both separators the last one is the decimal point; repeated separators group thousands. A single
 * separator is decimal unless exactly three digits follow it, where the locale decides: "1,234" = 1234 and
 * "1.234" = 1.234 normally, the other way round with `decimalComma` (German "1.234" = 1234).
 */
export function parseNumber(text: string, decimalComma = false): number | null {
  // Spaces and Swiss apostrophes only ever group thousands: "1 234,50", "1'234.50".
  const s = text.trim().replace(/[\s\u00a0\u202f]/g, "").replace(/(\d)['’](?=\d{3}(\D|$))/g, "$1");
  if (!/^[0-9.,]*[0-9][0-9.,]*$/.test(s)) return null;
  const lastDot = s.lastIndexOf("."), lastComma = s.lastIndexOf(",");
  let dec: "." | "," | null = null;
  if (lastDot >= 0 && lastComma >= 0) dec = lastDot > lastComma ? "." : ",";
  else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? "." : ",";
    const count = s.split(sep).length - 1;
    const after = s.length - s.lastIndexOf(sep) - 1;
    const intPart = s.slice(0, s.indexOf(sep));
    if (count > 1) dec = null; // 1,234,567 / 1.234.567
    else if (after !== 3 || intPart === "" || intPart === "0") dec = sep;
    else dec = (sep === ",") === decimalComma ? sep : null;
  }
  const group = dec === "." ? "," : dec === "," ? "." : s.includes(".") ? "." : ",";
  const [intRaw, frac = ""] = dec ? [s.slice(0, s.lastIndexOf(dec)), s.slice(s.lastIndexOf(dec) + 1)] : [s, ""];
  if (frac.includes(".") || frac.includes(",")) return null;
  const groups = intRaw.split(group);
  if (groups.length > 1 && (groups[0].length === 0 || groups[0].length > 3 || groups.slice(1).some((g) => g.length !== 3))) return null;
  if (intRaw.includes(group === "." ? "," : ".")) return null;
  const v = Number(`${groups.join("") || "0"}.${frac || "0"}`);
  return Number.isFinite(v) ? v : null;
}

// ---------------------------------------------------------------- expression calculator

/**
 * Currency symbols the calculator understands. "$" is the US dollar and "¥" the Japanese yen; prefixed
 * dollars name the others. "kr" and "Fr." are ambiguous and not mapped: type the code instead.
 */
export const SYMBOLS: [string, string][] = [
  ["US$", "USD"], ["CA$", "CAD"], ["AU$", "AUD"], ["NZ$", "NZD"], ["HK$", "HKD"], ["SG$", "SGD"], ["MX$", "MXN"],
  ["C$", "CAD"], ["A$", "AUD"], ["S$", "SGD"], ["R$", "BRL"],
  ["$", "USD"], ["€", "EUR"], ["£", "GBP"], ["¥", "JPY"], ["₹", "INR"], ["₩", "KRW"], ["₺", "TRY"], ["₪", "ILS"],
  ["₱", "PHP"], ["฿", "THB"], ["zł", "PLN"], ["Kč", "CZK"], ["₽", "RUB"],
];

/** Currency names accepted as words (singular and plural). */
export const NAMES: Record<string, string> = {
  euro: "EUR", euros: "EUR", dollar: "USD", dollars: "USD", pound: "GBP", pounds: "GBP", yen: "JPY",
  franc: "CHF", francs: "CHF", yuan: "CNY", rupee: "INR", rupees: "INR",
};

type Tok =
  | { t: "num"; v: number; s: string }
  | { t: "cur"; c: string; s: string }
  | { t: "op"; o: "+" | "-" | "*" | "/" | "(" | ")" | "%"; s: string }
  | { t: "in"; s: string }
  | { t: "word"; w: string; s: string };

export class CalcError extends Error {}

const OPS: Record<string, "+" | "-" | "*" | "/" | "(" | ")" | "%"> = {
  "+": "+", "-": "-", "−": "-", "–": "-", "*": "*", "×": "*", "·": "*", "⋅": "*", "/": "/", "÷": "/", "(": "(", ")": ")", "%": "%",
};

function tokenize(src: string, known: Set<string>, decimalComma: boolean): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (src.startsWith("->", i) || ch === "→" || ch === "=") {
      const s = ch === "-" ? "->" : ch;
      out.push({ t: "in", s });
      i += s.length;
      continue;
    }
    const sym = SYMBOLS.find(([s]) => src.startsWith(s, i));
    if (sym) {
      out.push({ t: "cur", c: sym[1], s: sym[0] });
      i += sym[0].length;
      continue;
    }
    if (/[0-9]/.test(ch) || (/[.,]/.test(ch) && /[0-9]/.test(src[i + 1] ?? ""))) {
      let j = i;
      while (j < src.length && (/[0-9]/.test(src[j]) || (/[.,'’]/.test(src[j]) && /[0-9]/.test(src[j + 1] ?? "")))) j++;
      const s = src.slice(i, j);
      const v = parseNumber(s, decimalComma);
      if (v == null) throw new CalcError(`Can't read the number "${s}".`);
      out.push({ t: "num", v, s });
      i = j;
      continue;
    }
    if (OPS[ch]) {
      out.push({ t: "op", o: OPS[ch], s: ch });
      i++;
      continue;
    }
    const w = /^[\p{L}]+\.?/u.exec(src.slice(i));
    if (w) {
      const word = w[0].replace(/\.$/, "");
      const lw = word.toLowerCase();
      const up = word.toUpperCase();
      if (lw === "x") out.push({ t: "op", o: "*", s: word });
      else if (["in", "to", "as", "into"].includes(lw)) out.push({ t: "in", s: word });
      else if (word.length === 3 && known.has(up)) out.push({ t: "cur", c: up, s: word });
      else if (NAMES[lw]) out.push({ t: "cur", c: NAMES[lw], s: word });
      else out.push({ t: "word", w: word, s: word });
      i += word.length;
      continue;
    }
    throw new CalcError(`Unexpected "${ch}".`);
  }
  return out;
}

interface Val {
  n: number;
  cur: string | null;
  pct?: boolean;
}

export interface CalcResult {
  value: number;
  /** Currency of `value`; null when the expression has no currency and no target (a plain number). */
  currency: string | null;
  /** Currencies that appeared in the expression, in order. */
  used: string[];
}

export interface CalcOptions {
  /** Rates to evaluate with. */
  day: RateDay;
  /** Currency for plain numbers when only a target is given ("100 in USD"). */
  defaultCurrency: string;
  decimalComma?: boolean;
}

/**
 * Evaluate a currency expression: "120 USD + 45 EUR in GBP", "19.99 × 3 USD to EUR", "€100 + 19 % VAT",
 * "(2 × 4,50 €) - 10%". Amounts in different currencies are converted to the left operand's currency;
 * "+ p %" / "- p %" add or remove a percentage of the left side; words after a "%" are labels.
 */
export function evaluate(src: string, opts: CalcOptions): CalcResult {
  const known = new Set(currenciesOf(opts.day));
  const toks = tokenize(src, known, opts.decimalComma ?? false);
  if (!toks.length) throw new CalcError("Type an amount, e.g. 120 USD + 45 EUR in GBP.");
  const used: string[] = [];
  let p = 0;
  const peek = () => toks[p];
  const isOp = (o: string) => { const t = toks[p]; return t?.t === "op" && t.o === o; };
  /** Consume the operator just checked with `isOp`. */
  const takeOp = () => { const t = toks[p++]; return t.t === "op" ? t.o : ""; };
  const describe = (t: Tok | undefined) => (t ? `"${t.s}"` : "the end");

  const useCur = (c: string) => {
    if (!known.has(c)) throw new CalcError(`There's no ${c} rate in the ECB data.`);
    if (!used.includes(c)) used.push(c);
    return c;
  };
  const conv = (n: number, from: string, to: string) => {
    const v = convert(n, opts.day, from, to);
    if (v == null) throw new CalcError(`There's no ${from}/${to} rate in the ECB data.`);
    return v;
  };
  const plain = (v: Val): Val => (v.pct ? { n: v.n / 100, cur: null } : v);
  const unknownWord = (t: Tok) => {
    const w = t.t === "word" ? t.w : t.s;
    return new CalcError(/^[A-Za-z]{3}$/.test(w) ? `Unknown currency "${w.toUpperCase()}" (not in the ECB rates).` : `Didn't understand "${w}".`);
  };
  /** Attach a currency to an amount (prefix or suffix). */
  const tag = (v: Val, c: string): Val => {
    if (v.pct) throw new CalcError("A percentage can't have a currency.");
    if (v.cur && v.cur !== c) throw new CalcError(`Two currencies (${v.cur}, ${c}) for one amount.`);
    return { n: v.n, cur: c };
  };

  function primary(): Val {
    const t = peek();
    if (!t) throw new CalcError("The expression ends too early.");
    if (t.t === "cur") {
      p++;
      const c = useCur(t.c);
      return tag(primary(), c);
    }
    let v: Val;
    if (t.t === "num") {
      p++;
      v = { n: t.v, cur: null };
    } else if (t.t === "op" && t.o === "(") {
      p++;
      v = expr();
      if (!isOp(")")) throw new CalcError(`Missing ")" before ${describe(peek())}.`);
      p++;
    } else if (t.t === "word") throw unknownWord(t);
    else throw new CalcError(`Expected a number before ${describe(t)}.`);
    for (let n = peek(); n?.t === "cur"; n = peek()) {
      p++;
      v = tag(v, useCur(n.c));
    }
    const n = peek();
    if (n?.t === "word") throw unknownWord(n);
    return v;
  }

  function postfix(): Val {
    let v = primary();
    if (isOp("%")) {
      p++;
      if (v.cur) throw new CalcError("A percentage can't have a currency.");
      v = { n: v.n, cur: null, pct: true };
      while (peek()?.t === "word") p++; // labels: "+ 19 % VAT"
    }
    return v;
  }

  function unary(): Val {
    if (isOp("-")) { p++; const v = unary(); return { ...v, n: -v.n }; }
    if (isOp("+")) { p++; return unary(); }
    return postfix();
  }

  function term(): Val {
    let a = unary();
    while (isOp("*") || isOp("/")) {
      const o = takeOp();
      const b = unary();
      if (o === "*") {
        if (b.pct) a = { n: plain(a).n * (b.n / 100), cur: a.cur };
        else {
          const x = plain(a);
          if (x.cur && b.cur) throw new CalcError("Can't multiply two amounts of money.");
          a = { n: x.n * b.n, cur: x.cur ?? b.cur };
        }
      } else {
        const x = plain(a), y = plain(b);
        if (y.n === 0) throw new CalcError("Division by zero.");
        if (x.cur && y.cur) a = { n: x.n / conv(y.n, y.cur, x.cur), cur: null };
        else if (y.cur) throw new CalcError("Can't divide a number by an amount of money.");
        else a = { n: x.n / y.n, cur: x.cur };
      }
    }
    return a;
  }

  function expr(): Val {
    let a = term();
    while (isOp("+") || isOp("-")) {
      const sign = takeOp() === "+" ? 1 : -1;
      const b = term();
      if (b.pct) {
        const x = plain(a);
        a = { n: x.n * (1 + (sign * b.n) / 100), cur: x.cur };
        continue;
      }
      const x = plain(a);
      const cur = x.cur ?? b.cur;
      const bn = x.cur && b.cur && b.cur !== x.cur ? conv(b.n, b.cur, x.cur) : b.n;
      a = { n: x.n + sign * bn, cur };
    }
    return a;
  }

  let v = plain(expr());
  let target: string | null = null;
  if (peek()?.t === "in") {
    p++;
    const t = peek();
    if (t?.t === "cur") { target = useCur(t.c); p++; }
    else if (t?.t === "word") throw unknownWord(t);
    else throw new CalcError(`Which currency? Add one after "${toks[p - 1].s}", e.g. "in EUR".`);
  }
  if (p < toks.length) {
    const t = toks[p];
    if (t.t === "op" && t.o === ")") throw new CalcError(`Unmatched ")".`);
    if (t.t === "word") throw unknownWord(t);
    throw new CalcError(`Unexpected ${describe(t)}.`);
  }
  if (!Number.isFinite(v.n)) throw new CalcError("The result is too large.");
  if (target) {
    if (!v.cur) v = { n: v.n, cur: useCur(opts.defaultCurrency) };
    return { value: conv(v.n, v.cur!, target), currency: target, used };
  }
  return { value: v.n, currency: v.cur, used };
}
