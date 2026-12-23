// Time & Date tool: pure logic. Time zones come from the IANA tzdata inside ICU (Intl.DateTimeFormat with
// `timeZone`), the same data offline in WebView2 and in Node for the unit tests. Also: DST-aware wall-time →
// instant conversion, natural input ("15:00 Berlin in Tokyo", "today + 90 days"), calendar arithmetic, business
// days and ISO weeks. Erasable TS only (unit-tested directly with Node).
//
// Two kinds of numbers are used for time:
//  - instants: real epoch milliseconds (UTC);
//  - civil values: a wall-clock date/time encoded as if it were UTC (Date.UTC(y, m-1, d, h, mi, s)). Calendar
//    arithmetic (add months, days between, business days) works on civil values, so it never sees DST.
// Day numbers are civil days since 1970-01-01 (floor(civil / DAY)).
//
// DST rule for wall times that don't map to exactly one instant (documented in the UI):
//  - gap (spring forward, e.g. 02:30 on the change day in Berlin): shift forward by the gap length → 03:30;
//  - overlap (fall back, e.g. 02:30 happens twice): use the earlier instant, i.e. the offset before the change.
import { ABBREVIATIONS, allCities, allRegions } from "./tzcities.ts";

export type Zone = string; // IANA id ("Europe/Berlin") or a fixed offset "+05:30" / "-08:00"
export interface Wall { y: number; m: number; d: number; h: number; mi: number; s: number }
export interface WallW extends Wall { wd: number } // weekday 0 = Sunday

export const MIN = 60000;
export const HOUR = 3600000;
export const DAY = 86400000;

export const pad2 = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const MONTH_SHORT = MONTHS.map((m) => m.slice(0, 3));
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WD_SHORT = WEEKDAYS.map((d) => d.slice(0, 3));

// ---------------------------------------------------------------- civil calendar

export function civil(y: number, m = 1, d = 1, h = 0, mi = 0, s = 0): number {
  const t = Date.UTC(y, m - 1, d, h, mi, s);
  if (y >= 0 && y < 100) {
    const dt = new Date(t);
    dt.setUTCFullYear(dt.getUTCFullYear() - 1900);
    return dt.getTime();
  }
  return t;
}
export const civilOf = (w: Wall) => civil(w.y, w.m, w.d, w.h, w.mi, w.s);
export function civilParts(c: number): WallW {
  const d = new Date(c);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: d.getUTCDay() };
}
export const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const daysInMonth = (y: number, m: number) => (m === 2 ? (isLeap(y) ? 29 : 28) : [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]);
export const dayNum = (y: number, m: number, d: number) => Math.floor(civil(y, m, d) / DAY);
export const dayOf = (c: number) => Math.floor(c / DAY);
export const fromDayNum = (n: number) => civilParts(n * DAY);
/** 0 = Sunday … 6 = Saturday */
export const weekdayOfDay = (n: number) => (((n + 4) % 7) + 7) % 7;
export const validDate = (y: number, m: number, d: number) => Number.isInteger(y) && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);

/** Day of month of the n-th weekday (wd 0 = Sunday) of a month; n = -1 for the last one. */
export function nthWeekday(y: number, m: number, wd: number, n: number): number {
  if (n > 0) {
    const first = weekdayOfDay(dayNum(y, m, 1));
    return 1 + ((wd - first + 7) % 7) + (n - 1) * 7;
  }
  const last = daysInMonth(y, m);
  const lw = weekdayOfDay(dayNum(y, m, last));
  return last - ((lw - wd + 7) % 7);
}

/** ISO-8601 week date: week-numbering year, week 1–53, weekday 1 (Mon) – 7 (Sun). */
export function isoWeek(y: number, m: number, d: number): { year: number; week: number; day: number } {
  const n = dayNum(y, m, d);
  const day = weekdayOfDay(n) || 7;
  const thursday = n - day + 4;
  const year = fromDayNum(thursday).y;
  return { year, week: Math.floor((thursday - dayNum(year, 1, 1)) / 7) + 1, day };
}
export const isoWeeksInYear = (y: number) => isoWeek(y, 12, 28).week;
export const dayOfYear = (y: number, m: number, d: number) => dayNum(y, m, d) - dayNum(y, 1, 1) + 1;
export const quarter = (m: number) => Math.floor((m - 1) / 3) + 1;

/** Add calendar months to a civil value; the day is clamped to the target month (Jan 31 + 1 month = Feb 28/29). */
export function addMonths(c: number, n: number): number {
  const p = civilParts(c);
  const total = p.y * 12 + (p.m - 1) + n;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  return civil(y, m, Math.min(p.d, daysInMonth(y, m)), p.h, p.mi, p.s);
}

export interface CivilDiff {
  /** 1 when b is after a, -1 when before, 0 when equal */
  sign: number;
  years: number;
  months: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  /** absolute totals (calendar/wall-clock based) */
  totalDays: number;
  totalWeeks: number;
  totalHours: number;
  totalMinutes: number;
}
/** Calendar difference between two civil values: whole months (clamped like addMonths), then days and time. */
export function diffCivil(a: number, b: number): CivilDiff {
  let sign = b > a ? 1 : b < a ? -1 : 0;
  if (sign < 0) [a, b] = [b, a];
  const pa = civilParts(a), pb = civilParts(b);
  let months = (pb.y - pa.y) * 12 + (pb.m - pa.m);
  while (months > 0 && addMonths(a, months) > b) months--;
  let rest = b - addMonths(a, months);
  const days = Math.floor(rest / DAY);
  rest -= days * DAY;
  const hours = Math.floor(rest / HOUR);
  rest -= hours * HOUR;
  const minutes = Math.floor(rest / MIN);
  const seconds = Math.floor((rest - minutes * MIN) / 1000);
  const total = b - a;
  return { sign, years: Math.floor(months / 12), months: months % 12, days, hours, minutes, seconds, totalDays: total / DAY, totalWeeks: total / (7 * DAY), totalHours: total / HOUR, totalMinutes: total / MIN };
}

// ---------------------------------------------------------------- business days

/** Holiday lookup by day number → holiday name (undefined = normal day). */
export type HolidayLookup = (day: number) => string | undefined;
export const DEFAULT_WEEKEND = [0, 6];

export interface BizCount {
  /** business days, start and end date both included */
  days: number;
  calendarDays: number;
  weekendDays: number;
  /** holidays that fell on a working weekday inside the range */
  holidays: { day: number; name: string }[];
}
/** Count business days from day a to day b, both included (like NETWORKDAYS). Order doesn't matter. */
export function businessDays(a: number, b: number, isHoliday?: HolidayLookup, weekend: number[] = DEFAULT_WEEKEND): BizCount {
  if (b < a) [a, b] = [b, a];
  let days = 0, weekendDays = 0;
  const holidays: { day: number; name: string }[] = [];
  for (let n = a; n <= b; n++) {
    if (weekend.includes(weekdayOfDay(n))) { weekendDays++; continue; }
    const h = isHoliday?.(n);
    if (h) { holidays.push({ day: n, name: h }); continue; }
    days++;
  }
  return { days, calendarDays: b - a + 1, weekendDays, holidays };
}
export const isBusinessDay = (n: number, isHoliday?: HolidayLookup, weekend: number[] = DEFAULT_WEEKEND) => !weekend.includes(weekdayOfDay(n)) && !isHoliday?.(n);
/** Move n business days from a day (the start day itself is not counted; n may be negative; 0 = same day). */
export const MAX_BUSINESS_DAYS = 3_650_000;
/** A finite instant whose calendar year is 1..9999. */
export const inCalcRange = (ms: number) => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 && new Date(ms).getUTCFullYear() >= 1 && new Date(ms).getUTCFullYear() <= 9999;
export function addBusinessDays(day: number, n: number, isHoliday?: HolidayLookup, weekend: number[] = DEFAULT_WEEKEND): number {
  if (weekend.length >= 7) return day;
  const step = n < 0 ? -1 : 1;
  let left = Math.abs(n);
  while (left > 0) {
    day += step;
    if (isBusinessDay(day, isHoliday, weekend)) left--;
  }
  return day;
}

// ---------------------------------------------------------------- time zones

const FIXED = /^([+-])(\d{2}):(\d{2})$/;
export function fixedZone(minutes: number): Zone {
  const a = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${pad2(Math.floor(a / 60))}:${pad2(a % 60)}`;
}
function fixedOffset(z: Zone): number | null {
  const m = FIXED.exec(z);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
}
export const isFixedZone = (z: Zone) => FIXED.test(z);

const fmts = new Map<string, Intl.DateTimeFormat>();
function fmt(zone: string): Intl.DateTimeFormat {
  let f = fmts.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short" });
    fmts.set(zone, f);
  }
  return f;
}
const WDX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function isValidZone(z: string): boolean {
  if (FIXED.test(z)) return fixedOffset(z)! <= 18 * 60;
  try {
    fmt(z);
    return true;
  } catch {
    return false;
  }
}
export function localZone(): Zone {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** Wall-clock date/time in a zone at an instant. */
export function wallAt(zone: Zone, ms: number): WallW {
  const fo = fixedOffset(zone);
  if (fo !== null) return civilParts(Math.floor(ms / 1000) * 1000 + fo * MIN);
  const p: Record<string, string> = {};
  for (const x of fmt(zone).formatToParts(ms)) p[x.type] = x.value;
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second), wd: WDX[p.weekday] };
}
/** UTC offset of a zone at an instant, in minutes (east positive). */
export function offsetAt(zone: Zone, ms: number): number {
  const fo = fixedOffset(zone);
  if (fo !== null) return fo;
  const t = Math.floor(ms / 1000) * 1000;
  return Math.round((civilOf(wallAt(zone, t)) - t) / MIN);
}
/** Current civil value ("wall clock as UTC") in a zone. */
export const civilNow = (zone: Zone, ms = Date.now()) => civilOf(wallAt(zone, ms));

export interface Zoned {
  /** the instant */
  ms: number;
  kind: "ok" | "gap" | "overlap";
  /** offset in effect at `ms` */
  offset: number;
  /** wall time the instant really shows (differs from the request only in a gap) */
  wall: Wall;
  /** gap/overlap: offsets before and after the change */
  before?: number;
  after?: number;
}
/** Wall time in a zone → instant. Gap → shifted forward by the gap; overlap → the earlier instant. */
export function zonedToUtc(zone: Zone, w: Wall): Zoned {
  const g = civilOf(w);
  const fo = fixedOffset(zone);
  if (fo !== null) return { ms: g - fo * MIN, kind: "ok", offset: fo, wall: w };
  const oBefore = offsetAt(zone, g - DAY), oAfter = offsetAt(zone, g + DAY);
  const cands = [...new Set([oBefore, offsetAt(zone, g), oAfter])];
  const valid = cands.map((o) => g - o * MIN).filter((t) => offsetAt(zone, t) * MIN === g - t).sort((a, b) => a - b);
  if (!valid.length) {
    const ms = g - oBefore * MIN;
    return { ms, kind: "gap", offset: offsetAt(zone, ms), wall: wallAt(zone, ms), before: oBefore, after: oAfter };
  }
  const ms = valid[0];
  if (valid.length > 1) return { ms, kind: "overlap", offset: offsetAt(zone, ms), wall: w, before: offsetAt(zone, ms), after: offsetAt(zone, valid[valid.length - 1]) };
  return { ms, kind: "ok", offset: offsetAt(zone, ms), wall: w };
}

/** Instants where the zone's offset changes in [from, to) (to the minute), with the offsets around them. */
export function transitions(zone: Zone, from: number, to: number): { ms: number; before: number; after: number }[] {
  const out: { ms: number; before: number; after: number }[] = [];
  if (isFixedZone(zone)) return out;
  const STEP = 6 * HOUR;
  let a = from, oa = offsetAt(zone, a);
  while (a < to) {
    const b = Math.min(a + STEP, to);
    const ob = offsetAt(zone, b);
    if (ob !== oa) {
      let lo = a, hi = b; // offset(lo) = oa, offset(hi) = ob
      while (hi - lo > MIN) {
        const mid = Math.floor((lo + hi) / 2 / MIN) * MIN;
        if (mid <= lo) break;
        if (offsetAt(zone, mid) === oa) lo = mid;
        else hi = mid;
      }
      if (hi < to) out.push({ ms: hi, before: oa, after: ob });
    }
    a = b;
    oa = ob;
  }
  return out;
}

/** Whether the zone is on daylight-saving (offset above the smaller of its January and July offsets). */
export function isDst(zone: Zone, ms: number): boolean {
  if (isFixedZone(zone)) return false;
  const y = wallAt(zone, ms).y;
  const std = Math.min(offsetAt(zone, Date.UTC(y, 0, 1)), offsetAt(zone, Date.UTC(y, 6, 1)));
  return offsetAt(zone, ms) > std;
}

/** "UTC+5:30", "UTC−8", "UTC" */
export function fmtOffset(min: number): string {
  if (min === 0) return "UTC";
  const a = Math.abs(min);
  return `UTC${min < 0 ? "−" : "+"}${Math.floor(a / 60)}${a % 60 ? ":" + pad2(a % 60) : ""}`;
}
/** Difference between two offsets as hours: "+5:30 h", "−8 h", "same time" */
export function fmtHourDiff(min: number): string {
  if (min === 0) return "same time";
  const a = Math.abs(min);
  return `${min < 0 ? "−" : "+"}${Math.floor(a / 60)}${a % 60 ? ":" + pad2(a % 60) : ""} h`;
}
export function fmtTime(w: { h: number; mi: number; s?: number }, h12 = false, seconds = false): string {
  const sec = seconds ? ":" + pad2(w.s ?? 0) : "";
  if (!h12) return `${pad2(w.h)}:${pad2(w.mi)}${sec}`;
  const h = w.h % 12 || 12;
  return `${h}:${pad2(w.mi)}${sec} ${w.h < 12 ? "AM" : "PM"}`;
}
export const isoDate = (w: { y: number; m: number; d: number }) => `${String(w.y).padStart(4, "0")}-${pad2(w.m)}-${pad2(w.d)}`;
/** "Sun 28 Mar 2027" */
export function fmtDate(w: { y: number; m: number; d: number }, year = true): string {
  const wd = weekdayOfDay(dayNum(w.y, w.m, w.d));
  return `${WD_SHORT[wd]} ${w.d} ${MONTH_SHORT[w.m - 1]}${year ? " " + w.y : ""}`;
}
export const fmtDateLong = (w: { y: number; m: number; d: number }) => `${WEEKDAYS[weekdayOfDay(dayNum(w.y, w.m, w.d))]}, ${w.d} ${MONTHS[w.m - 1]} ${w.y}`;

const abbrFmts = new Map<string, Intl.DateTimeFormat>();
/** Short zone name (CET, EDT, JST…) or "" when only a GMT±x form is known. */
export function zoneAbbr(zone: Zone, ms: number): string {
  if (isFixedZone(zone)) return "";
  if (zone === "UTC" || zone === "Etc/UTC") return "UTC";
  const off = offsetAt(zone, ms);
  // own table first (JST, IST, AEST… which Intl's English locales only show as GMT+x), skipping generic/German forms
  const known = ABBREVIATIONS.find((a) => a.zone === zone && a.offset === off && !["UTC", "GMT", "UT", "Z", "ZULU", "MET", "MEZ", "MESZ", "PT", "MT", "CT", "ET"].includes(a.abbr));
  if (known) return known.abbr;
  for (const loc of ["en-US", "en-GB", "en-AU", "en-IN"]) {
    const key = loc + zone;
    let f = abbrFmts.get(key);
    if (!f) {
      f = new Intl.DateTimeFormat(loc, { timeZone: zone, timeZoneName: "short" });
      abbrFmts.set(key, f);
    }
    const name = f.formatToParts(ms).find((p) => p.type === "timeZoneName")?.value ?? "";
    if (name && !/^(GMT|UTC)[+−-]/.test(name)) return name;
  }
  return "";
}
/** Readable city for an IANA id: "America/Argentina/Buenos_Aires" → "Buenos Aires". */
export function zoneCity(zone: Zone): string {
  if (isFixedZone(zone)) return fmtOffset(fixedOffset(zone)!);
  if (zone === "UTC" || zone === "Etc/UTC") return "UTC";
  const p = zone.split("/");
  return p[p.length - 1].replace(/_/g, " ");
}

// ---------------------------------------------------------------- zone lookup

export interface ZoneRef {
  zone: Zone;
  label: string;
  country?: string;
  /** set when the user typed an abbreviation (PST…): its fixed offset, to warn when the date is on the other offset */
  abbr?: string;
  abbrOffset?: number;
  /** a reading note ("IST read as India Standard Time") */
  note?: string;
}

/** lower-case, no accents, no punctuation except commas, single spaces */
export function normKey(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[.'’ʻ]/g, "")
    .replace(/[-_/]+/g, " ")
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
}

let placeIndex: Map<string, ZoneRef> | null = null;
let ianaIndex: Map<string, string> | null = null;
let ianaList: string[] | null = null;

export function allIanaZones(): string[] {
  if (!ianaList) {
    const set = new Set<string>();
    try {
      for (const z of Intl.supportedValuesOf("timeZone")) set.add(z);
    } catch { /* older runtimes: the table zones below still work */ }
    for (const p of allCities()) set.add(p.zone);
    set.add("UTC");
    ianaList = [...set].sort();
  }
  return ianaList;
}

function buildIndex(): Map<string, ZoneRef> {
  const idx = new Map<string, ZoneRef>();
  const put = (k: string, r: ZoneRef) => {
    const key = normKey(k);
    if (key && !idx.has(key)) idx.set(key, r);
  };
  const places = [...allRegions(), ...allCities()];
  for (const p of places) {
    const ref: ZoneRef = { zone: p.zone, label: p.name, country: p.country };
    for (const a of p.aliases) put(a, ref);
  }
  for (const p of places) {
    const ref: ZoneRef = { zone: p.zone, label: p.name, country: p.country };
    for (const a of p.aliases) for (const c of p.countryAliases) put(`${a}, ${c}`, ref);
    for (const a of p.aliases) put(`${a}, ${p.country}`, ref);
  }
  // countries → capital
  for (const p of allCities()) {
    if (!p.capital) continue;
    const multi = new Set(allCities().filter((c) => c.country === p.country).map((c) => c.zone)).size > 1;
    const ref: ZoneRef = { zone: p.zone, label: multi ? `${p.country} (${p.name})` : p.country, country: p.country, note: multi ? `${p.country} has several time zones; using ${p.name}` : undefined };
    for (const c of p.countryAliases) put(c, ref);
  }
  return idx;
}
function buildIana(): Map<string, string> {
  const m = new Map<string, string>();
  for (const z of allIanaZones()) {
    m.set(z.toLowerCase(), z);
    const city = normKey(zoneCity(z));
    if (!m.has(city)) m.set(city, z);
  }
  return m;
}

const LOCAL_WORDS: Record<string, true> = { local: true, "local time": true, here: true, "my time": true, me: true, mine: true, "my zone": true, home: true };
const OFFSET_RE = /^(?:utc|gmt|z)?\s*([+\-−])\s*(\d{1,2})(?::?(\d{2}))?$/i;

/** Resolve a typed place / abbreviation / IANA id / "UTC+5:30" to a zone. `local` is used for "local"/"here". */
export function resolveZone(text: string, local: Zone = localZone()): ZoneRef | null {
  const raw = text.trim().replace(/\s+/g, " ");
  if (!raw) return null;
  const key = normKey(raw);
  if (LOCAL_WORDS[key]) return { zone: local, label: "Local time" };
  const om = OFFSET_RE.exec(raw.replace(/\s+/g, ""));
  if (om) {
    const h = Number(om[2]), mi = Number(om[3] ?? 0);
    if (h > 18 || mi > 59) return null;
    const off = (om[1] === "+" ? 1 : -1) * (h * 60 + mi);
    return { zone: off === 0 ? "UTC" : fixedZone(off), label: fmtOffset(off) };
  }
  const up = raw.toUpperCase();
  const ab = ABBREVIATIONS.find((a) => a.abbr === up);
  if (ab) return { zone: ab.zone, label: ab.abbr, abbr: ab.abbr, abbrOffset: ab.offset, note: ab.note };
  placeIndex ??= buildIndex();
  const hit = placeIndex.get(key);
  if (hit) return { ...hit };
  ianaIndex ??= buildIana();
  const iz = ianaIndex.get(raw.toLowerCase().replace(/ /g, "_")) ?? ianaIndex.get(key);
  if (iz) return { zone: iz, label: zoneCity(iz) };
  const comma = raw.indexOf(",");
  if (comma > 0) return resolveZone(raw.slice(0, comma), local);
  return null;
}

/** Suggestions for a picker (datalist): "City, Country" for every place, then IANA ids. */
export function zoneSuggestions(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of allCities()) {
    const s = `${p.name}, ${p.country}`;
    if (!seen.has(s)) { seen.add(s); out.push(s); }
  }
  for (const a of ABBREVIATIONS) out.push(a.abbr);
  for (const z of allIanaZones()) out.push(z);
  return out;
}

/** Search places for a picker: prefix matches first, then substring matches. */
export function searchZones(q: string, limit = 12): ZoneRef[] {
  const key = normKey(q);
  if (!key) return [];
  const pre: ZoneRef[] = [], sub: ZoneRef[] = [];
  const seen = new Set<string>();
  const consider = (name: string, ref: ZoneRef) => {
    const k = normKey(name);
    const id = ref.label + "|" + ref.zone;
    if (seen.has(id)) return;
    if (k.startsWith(key)) { seen.add(id); pre.push(ref); }
    else if (k.includes(key)) { seen.add(id); sub.push(ref); }
  };
  const exact = resolveZone(q);
  if (exact) { seen.add(exact.label + "|" + exact.zone); pre.push(exact); }
  for (const p of [...allCities(), ...allRegions()]) for (const a of p.aliases) consider(a, { zone: p.zone, label: p.name, country: p.country });
  for (const z of allIanaZones()) consider(z, { zone: z, label: zoneCity(z) });
  return [...pre, ...sub].slice(0, limit);
}

// ---------------------------------------------------------------- natural input: dates and times

const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const monthIdx = (s: string) => ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(s.slice(0, 3)) + 1;
const WD_RE = "(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thur?s?|fri|sat|sun)";
const wdIdx = (s: string) => ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(s.slice(0, 3));
const NOT_TIME = "(?![:.]?\\d|\\s*(?:am|pm|a\\.m|p\\.m|h\\b|uhr))";

export interface DateTimeBits {
  date?: { y: number; m: number; d: number };
  time?: { h: number; mi: number; s: number };
  now?: boolean;
  /** text left over after the date/time words were removed */
  rest: string;
  error?: string;
}

/** Pull date and time words out of lower-cased text. `today` is the civil date to resolve "tomorrow"/weekdays. */
export function extractDateTime(input: string, today: { y: number; m: number; d: number }): DateTimeBits {
  let s = ` ${input} `;
  const out: DateTimeBits = { rest: "" };
  let error: string | undefined;
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(s);
    if (!m) return false;
    fn(m);
    s = s.slice(0, m.index) + " " + s.slice(m.index + m[0].length);
    return true;
  };
  const setDate = (y: number, m: number, d: number) => {
    if (out.date) error ??= "Two dates in one input.";
    if (!validDate(y, m, d)) error ??= `There is no ${isoDate({ y, m, d })}.`;
    out.date = { y, m, d };
  };
  const todayN = dayNum(today.y, today.m, today.d);
  const setRel = (n: number) => { const p = fromDayNum(n); setDate(p.y, p.m, p.d); };

  // dates
  take(/(?<=[\s,])(\d{4})-(\d{1,2})-(\d{1,2})(?:t(?=\d))?/, (m) => setDate(+m[1], +m[2], +m[3]))
    || take(/(?<=[\s,])(\d{4})\/(\d{1,2})\/(\d{1,2})(?=[\s,])/, (m) => setDate(+m[1], +m[2], +m[3]))
    || take(/(?<=[\s,])(\d{1,2})\.(\d{1,2})\.(\d{4})(?=[\s,])/, (m) => setDate(+m[3], +m[2], +m[1]))
    || take(new RegExp(`(?<=[\\s,])(\\d{1,2})(?:st|nd|rd|th)?\\.?\\s+(?:of\\s+)?${MONTH_RE}\\.?(?:,?\\s+(\\d{4}))?(?=[\\s,])`), (m) => setDate(m[3] ? +m[3] : today.y, monthIdx(m[2]), +m[1]))
    || take(new RegExp(`(?<=[\\s,])${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?${NOT_TIME}(?:,?\\s+(\\d{4}))?(?=[\\s,])`), (m) => setDate(m[3] ? +m[3] : today.y, monthIdx(m[1]), +m[2]));
  if (!out.date) {
    take(/(?<=\s)(day after tomorrow|tomorrow|tmrw|tmr|today|tonight|yesterday)(?=[\s,])/, (m) => {
      const k = m[1];
      setRel(todayN + (k === "day after tomorrow" ? 2 : k.startsWith("tom") || k.startsWith("tm") ? 1 : k === "yesterday" ? -1 : 0));
    })
      || take(new RegExp(`(?<=\\s)(next\\s+|this\\s+|last\\s+)?${WD_RE}(?=[\\s,])`), (m) => {
        const target = wdIdx(m[2]);
        const cur = weekdayOfDay(todayN);
        const mod = (m[1] ?? "").trim();
        let delta = (target - cur + 7) % 7;
        if (mod === "next" && delta === 0) delta = 7;
        if (mod === "last") delta = delta === 0 ? -7 : delta - 7;
        setRel(todayN + delta);
      });
  }

  // times
  const setTime = (h: number, mi: number, sec = 0) => {
    if (out.time) error ??= "Two times in one input.";
    if (h > 23 || mi > 59 || sec > 59) error ??= "That time doesn't exist.";
    out.time = { h, mi, s: sec };
  };
  const ampm = (h: number, ap: string) => {
    if (h < 1 || h > 12) error ??= "Use 1–12 with am/pm.";
    const pm = ap.startsWith("p");
    return (h % 12) + (pm ? 12 : 0);
  };
  take(/(?<=\s)(noon|midday)(?=[\s,])/, () => setTime(12, 0))
    || take(/(?<=\s)midnight(?=[\s,])/, () => setTime(0, 0))
    || take(/(?<=\s)now(?=[\s,])/, () => (out.now = true));
  if (!out.time && !out.now) {
    take(/(?<=[\s,@])(\d{1,2})(?:[:.](\d{2}))?(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?=[\s,]|$)/, (m) => setTime(ampm(+m[1], m[4]), +(m[2] ?? 0), +(m[3] ?? 0)))
      || take(/(?<=[\s,@])(\d{1,2}):(\d{2})(?::(\d{2}))?(?=[\s,]|$)/, (m) => setTime(+m[1], +m[2], +(m[3] ?? 0)))
      || take(/(?<=[\s,@])(\d{1,2})h(\d{2})?(?=[\s,]|$)/, (m) => setTime(+m[1], +(m[2] ?? 0)))
      || take(/(?<=[\s,@])(\d{1,2})\s*(?:uhr|o['’]?clock)(?=[\s,]|$)/, (m) => setTime(+m[1], 0));
  }
  out.rest = s
    .replace(/(?<=\s|^)(at|on|the|of|from|time|in the|morning|evening|afternoon)(?=\s|$)/g, " ")
    .replace(/^[\s,@]+|[\s,@]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (error) out.error = error;
  return out;
}

// ---------------------------------------------------------------- natural input: convert

export interface ConvertQuery {
  from: ZoneRef;
  /** undefined when the input names no targets */
  targets?: ZoneRef[];
  /** wall time in the source zone, or null for "now" */
  wall: Wall | null;
  dateGiven: boolean;
  timeGiven: boolean;
}
export type ConvertParse = ({ ok: true } & ConvertQuery) | { ok: false; error: string };

function resolveList(s: string, local: Zone): ZoneRef[] | null {
  const parts = s.split(/\s*(?:,|;|&|\band\b|\+)\s*/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  const out: ZoneRef[] = [];
  for (const p of parts) {
    const r = resolveZone(p, local);
    if (!r) return null;
    out.push(r);
  }
  return out;
}

/** "15:00 Berlin in Tokyo", "3pm PST", "9:30 am New York to London, Sydney", "tomorrow 10:00 Paris". */
export function parseConvert(text: string, nowMs: number, local: Zone = localZone()): ConvertParse {
  const s = ` ${text.toLowerCase().replace(/[→⇒]|->|=>/g, " to ").replace(/\s+/g, " ").trim()} `;
  if (!s.trim()) return { ok: false, error: "Type a time and a place, e.g. 15:00 Berlin in Tokyo." };
  let left = s, targets: ZoneRef[] | undefined;
  const splitRe = /\s(?:in|to|into)\s/g;
  for (let m = splitRe.exec(s); m; m = splitRe.exec(s)) {
    const list = resolveList(s.slice(m.index + m[0].length), local);
    if (list) {
      left = s.slice(0, m.index);
      targets = list;
      break;
    }
  }
  // just a place ("Tokyo", "Berlin in Tokyo"): the current time there
  const whole = resolveZone(left.trim(), local);
  if (whole) return { ok: true, from: whole, targets, wall: null, dateGiven: false, timeGiven: false };
  let bits = extractDateTime(left, civilParts(civilNow(local, nowMs)));
  if (bits.error) return { ok: false, error: bits.error };
  const from = bits.rest ? resolveZone(bits.rest, local) : { zone: local, label: "Local time" };
  if (!from) return { ok: false, error: `I don't know the place "${bits.rest}". Try a city, country, abbreviation (PST) or UTC+2.` };
  // the source zone decides what "today" / "tomorrow" mean
  if (from.zone !== local && (bits.date || bits.time)) {
    const re = extractDateTime(left, civilParts(civilNow(from.zone, nowMs)));
    if (re.error) return { ok: false, error: re.error };
    bits = re;
  }
  if (!bits.time && !bits.date) return { ok: true, from, targets, wall: null, dateGiven: false, timeGiven: false };
  const today = civilParts(civilNow(from.zone, nowMs));
  const d = bits.date ?? today;
  const t = bits.time ?? (bits.now ? { h: today.h, mi: today.mi, s: today.s } : { h: 0, mi: 0, s: 0 });
  return { ok: true, from, targets, wall: { y: d.y, m: d.m, d: d.d, h: t.h, mi: t.mi, s: t.s }, dateGiven: !!bits.date, timeGiven: !!bits.time };
}

/** Explain a gap/overlap/abbreviation mismatch for the source time (empty when nothing to say). */
export function conversionNotes(from: ZoneRef, z: Zoned, h12 = false): string[] {
  const notes: string[] = [];
  const place = from.label;
  if (z.kind === "gap") {
    const gap = (z.after ?? 0) - (z.before ?? 0);
    notes.push(`That time doesn't exist in ${place} on ${fmtDate(z.wall)}: clocks jump forward ${fmtHourDiff(gap).replace("+", "")} for daylight saving. Shifted forward to ${fmtTime(z.wall, h12)} (${fmtOffset(z.offset)}).`);
  } else if (z.kind === "overlap") {
    notes.push(`That time happens twice in ${place} on ${fmtDate(z.wall)} because clocks go back. Using the first one (${fmtOffset(z.before ?? z.offset)}); the second is ${fmtOffset(z.after ?? z.offset)}, one hour later.`);
  }
  if (from.abbr !== undefined && from.abbrOffset !== undefined && from.abbrOffset !== z.offset && !isFixedZone(from.zone)) {
    notes.push(`${from.abbr} means ${fmtOffset(from.abbrOffset)}, but on that date ${zoneCity(from.zone)} is on ${fmtOffset(z.offset)}${zoneAbbr(from.zone, z.ms) ? " (" + zoneAbbr(from.zone, z.ms) + ")" : ""}. Using the local time there.`);
  }
  if (from.note) notes.push(from.note + ".");
  return notes;
}

// ---------------------------------------------------------------- natural input: date arithmetic

export interface CalcOk {
  ok: true;
  /** civil result */
  value: number;
  base: number;
  hasTime: boolean;
  steps: string[];
}
export type CalcParse = CalcOk | { ok: false; error: string };

const UNIT_RE = "(business\\s+days?|working\\s+days?|work\\s*days?|weekdays?|bdays?|years?|yrs?|y|months?|mos?|mo|weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)";
const TERM_RE = new RegExp(`^\\s*(?:(\\+|-|plus|minus|and)\\s*)?(\\d+(?:\\.\\d+)?)\\s*${UNIT_RE}(?=\\s|$|[+\\-,])\\s*,?`);
type Unit = "y" | "mo" | "w" | "d" | "bd" | "h" | "mi" | "s";
function unitOf(u: string): Unit {
  u = u.replace(/\s+/g, "");
  if (/^(business|working|work|week)days?$|^weekday$|^bdays?$/.test(u)) return "bd";
  if (/^(y|yrs?|years?)$/.test(u)) return "y";
  if (/^(mo|mos|months?)$/.test(u)) return "mo";
  if (/^(w|wks?|weeks?)$/.test(u)) return "w";
  if (/^(d|days?)$/.test(u)) return "d";
  if (/^(h|hrs?|hours?)$/.test(u)) return "h";
  if (/^(m|mins?|minutes?)$/.test(u)) return "mi";
  return "s";
}
const UNIT_NAME: Record<Unit, [string, string]> = { y: ["year", "years"], mo: ["month", "months"], w: ["week", "weeks"], d: ["day", "days"], bd: ["business day", "business days"], h: ["hour", "hours"], mi: ["minute", "minutes"], s: ["second", "seconds"] };
interface Term { sign: number; n: number; unit: Unit }

function parseTerms(s: string, sign0: number): Term[] | null {
  const out: Term[] = [];
  let sign = 1; // an explicit +/- carries over to the following unsigned terms
  s = s.trim();
  while (s) {
    const m = TERM_RE.exec(s);
    if (!m) return null;
    if (m[1] === "+" || m[1] === "plus") sign = 1;
    else if (m[1] === "-" || m[1] === "minus") sign = -1;
    out.push({ sign: sign0 * sign, n: Number(m[2]), unit: unitOf(m[3]) });
    s = s.slice(m[0].length).trim();
  }
  return out.length ? out : null;
}

function parseBase(s: string, now: number): { value: number; hasTime: boolean } | null {
  const t = s.trim();
  const p = civilParts(now);
  if (!t) return null;
  const bits = extractDateTime(t, p);
  if (bits.error || bits.rest) return null;
  if (bits.now && !bits.date) return { value: now, hasTime: true };
  const d = bits.date ?? p;
  const tm = bits.time ?? (bits.now ? p : null);
  return { value: civil(d.y, d.m, d.d, tm?.h ?? 0, tm?.mi ?? 0, tm?.s ?? 0), hasTime: !!tm };
}

/** "today + 90 days", "2027-03-01 − 6 weeks", "+ 2 business days", "in 3 weeks", "10 days ago", "6 weeks before 1 May 2027". */
export function parseCalc(text: string, now: number, isHoliday?: HolidayLookup, weekend: number[] = DEFAULT_WEEKEND): CalcParse {
  let s = text.toLowerCase().replace(/[−–—]/g, "-").replace(/\s+/g, " ").trim();
  if (!s) return { ok: false, error: "Type something like: today + 90 days" };
  let base: { value: number; hasTime: boolean } | null = null;
  let terms: Term[] | null = null;
  let m: RegExpExecArray | null;
  if ((m = /^in (.+)$/.exec(s)) && (terms = parseTerms(m[1], 1))) base = null;
  else if ((m = /^(.+?) ago$/.exec(s)) && (terms = parseTerms(m[1], -1))) base = null;
  else if ((m = /^(.+?) (from|after|before|since|until) (.+)$/.exec(s)) && (terms = parseTerms(m[1], m[2] === "before" || m[2] === "until" ? -1 : 1))) {
    base = parseBase(m[3], now);
    if (!base) return { ok: false, error: `I can't read the date "${m[3]}".` };
  } else {
    // base = everything before the first position where the rest is a list of terms
    terms = null;
    for (let i = 0; i <= s.length; i++) {
      if (i > 0 && !/[\s+\-]/.test(s[i - 1]) && !/[+\-]/.test(s[i] ?? "")) continue;
      const tail = s.slice(i);
      if (!/^\s*(?:[+-]|plus|minus|\d)/.test(tail)) continue;
      const tt = parseTerms(tail, 1);
      if (!tt) continue;
      const head = s.slice(0, i).trim();
      if (!head) { terms = tt; base = null; break; }
      const b = parseBase(head, now);
      if (b) { terms = tt; base = b; break; }
    }
    if (!terms) {
      const b = parseBase(s, now);
      if (b) return { ok: true, value: b.value, base: b.value, hasTime: b.hasTime, steps: [] };
      return { ok: false, error: "I can't read that. Try: today + 90 days, 2027-03-01 - 6 weeks, + 2 business days." };
    }
  }
  const timeUnits = terms.some((t) => t.unit === "h" || t.unit === "mi" || t.unit === "s");
  // no base: "now" for clock units, otherwise today's date
  base ??= timeUnits ? { value: now, hasTime: true } : { value: dayOf(now) * DAY, hasTime: false };
  let v = base.value;
  const steps: string[] = [];
  for (const t of terms) {
    const n = t.sign * t.n;
    const whole = Number.isInteger(t.n);
    if (t.unit === "bd" && Math.abs(n) > MAX_BUSINESS_DAYS) return { ok: false, error: `Business days can be counted up to ${MAX_BUSINESS_DAYS.toLocaleString("en-US")} at a time.` };
    if ((t.unit === "y" || t.unit === "mo" || t.unit === "bd") && !whole) return { ok: false, error: `Use whole numbers for ${UNIT_NAME[t.unit][1]}.` };
    switch (t.unit) {
      case "y": v = addMonths(v, n * 12); break;
      case "mo": v = addMonths(v, n); break;
      case "w": v += Math.round(n * 7 * DAY); break;
      case "d": v += Math.round(n * DAY); break;
      case "bd": {
        const tod = v - dayOf(v) * DAY;
        v = addBusinessDays(dayOf(v), n, isHoliday, weekend) * DAY + tod;
        break;
      }
      case "h": v += Math.round(n * HOUR); break;
      case "mi": v += Math.round(n * MIN); break;
      case "s": v += Math.round(n * 1000); break;
    }
    if (!inCalcRange(v)) return { ok: false, error: "That date is outside the years 1 to 9999." };
    steps.push(`${n < 0 ? "−" : "+"} ${t.n} ${UNIT_NAME[t.unit][t.n === 1 ? 0 : 1]}`);
  }
  const hasTime = base.hasTime || timeUnits || v % DAY !== 0;
  return { ok: true, value: v, base: base.value, hasTime, steps };
}

/** "2 years, 3 months, 4 days" (empty parts dropped; "0 days" when all zero) */
export function fmtDiffParts(d: CivilDiff, withTime = true): string {
  const parts: string[] = [];
  const add = (n: number, one: string, many: string) => n && parts.push(`${n} ${n === 1 ? one : many}`);
  add(d.years, "year", "years");
  add(d.months, "month", "months");
  add(d.days, "day", "days");
  if (withTime) {
    add(d.hours, "hour", "hours");
    add(d.minutes, "minute", "minutes");
    add(d.seconds, "second", "seconds");
  }
  return parts.length ? parts.join(", ") : withTime ? "0 minutes" : "0 days";
}
