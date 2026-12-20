// Unit tests for the Time & Date tool: DST gap/overlap handling, half-hour zones, natural input, calendar
// differences, business days with holidays, holiday rules (Easter, substitutes, observed days), ISO weeks.
// Run: node scripts/unit/timedate.test.ts
import * as T from "../../src/lib/timedate.ts";
import * as H from "../../src/lib/holidays.ts";
import { allCities, allRegions, ABBREVIATIONS } from "../../src/lib/tzcities.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";
const W = (y: number, m: number, d: number, h = 0, mi = 0) => ({ y, m, d, h, mi, s: 0 });
const D = (s: string) => T.dayNum(+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10));
const civ = (s: string) => T.civil(+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10), +(s.slice(11, 13) || 0), +(s.slice(14, 16) || 0));
const civIso = (c: number) => new Date(c).toISOString().slice(0, 16).replace("T", " ");

// ---------- table sanity: every zone in the tables is known to ICU ----------
for (const p of [...allCities(), ...allRegions()]) ok(T.isValidZone(p.zone), `city zone valid: ${p.name} ${p.zone}`);
for (const a of ABBREVIATIONS) ok(T.isValidZone(a.zone), `abbr zone valid: ${a.abbr}`);
ok(allCities().length >= 300, `city table has several hundred entries (${allCities().length})`);

// ---------- offsets ----------
eq(T.offsetAt("Asia/Kolkata", Date.UTC(2026, 0, 1)), 330, "Kolkata +5:30");
eq(T.offsetAt("Asia/Kolkata", Date.UTC(2026, 6, 1)), 330, "Kolkata no DST");
eq(T.offsetAt("Asia/Kathmandu", Date.UTC(2026, 6, 1)), 345, "Kathmandu +5:45");
eq(T.offsetAt("Europe/Berlin", Date.UTC(2026, 0, 15)), 60, "Berlin winter +1");
eq(T.offsetAt("Europe/Berlin", Date.UTC(2026, 6, 15)), 120, "Berlin summer +2");
eq(T.offsetAt("Australia/Sydney", Date.UTC(2026, 0, 15)), 660, "Sydney January (southern summer) +11");
eq(T.offsetAt("Australia/Sydney", Date.UTC(2026, 6, 15)), 600, "Sydney July +10");
eq(T.offsetAt("+05:30", 0), 330, "fixed offset zone");
eq(T.fmtOffset(330), "UTC+5:30", "fmtOffset half hour");
eq(T.fmtOffset(-480), "UTC−8", "fmtOffset negative");
eq(T.fmtOffset(0), "UTC", "fmtOffset zero");
ok(T.isDst("Europe/Berlin", Date.UTC(2026, 6, 1)) && !T.isDst("Europe/Berlin", Date.UTC(2026, 0, 1)), "isDst Berlin");
ok(T.isDst("Australia/Sydney", Date.UTC(2026, 0, 1)) && !T.isDst("Australia/Sydney", Date.UTC(2026, 6, 1)), "isDst Sydney (southern)");
ok(!T.isDst("Asia/Kolkata", Date.UTC(2026, 6, 1)), "no DST Kolkata");

// ---------- wall time → instant across DST ----------
{
  // Berlin spring forward: 2026-03-29 02:00 → 03:00
  const g = T.zonedToUtc("Europe/Berlin", W(2026, 3, 29, 2, 30));
  eq(g.kind, "gap", "Berlin 02:30 on change day is a gap");
  eq(iso(g.ms), "2026-03-29T01:30Z", "Berlin gap shifted forward to 03:30 CEST");
  eq([g.wall.h, g.wall.mi, g.offset], [3, 30, 120], "Berlin gap wall/offset");
  // Berlin fall back: 2026-10-25 03:00 → 02:00; 02:30 happens twice → earlier (CEST)
  const o = T.zonedToUtc("Europe/Berlin", W(2026, 10, 25, 2, 30));
  eq(o.kind, "overlap", "Berlin 02:30 in October is an overlap");
  eq(iso(o.ms), "2026-10-25T00:30Z", "Berlin overlap uses earlier offset");
  eq([o.before, o.after], [120, 60], "Berlin overlap offsets");
  eq(T.zonedToUtc("Europe/Berlin", W(2026, 10, 25, 4, 0)).kind, "ok", "Berlin 04:00 normal");
  eq(iso(T.zonedToUtc("Europe/Berlin", W(2026, 7, 1, 12, 0)).ms), "2026-07-01T10:00Z", "Berlin summer noon");
  // New York: spring 2026-03-08 02:00 → 03:00, fall 2026-11-01 02:00 → 01:00
  const ng = T.zonedToUtc("America/New_York", W(2026, 3, 8, 2, 30));
  eq([ng.kind, iso(ng.ms)], ["gap", "2026-03-08T07:30Z"], "New York gap → 03:30 EDT");
  const no = T.zonedToUtc("America/New_York", W(2026, 11, 1, 1, 30));
  eq([no.kind, iso(no.ms)], ["overlap", "2026-11-01T05:30Z"], "New York overlap → 01:30 EDT");
  // Sydney (southern hemisphere): DST starts 2026-10-04 02:00 → 03:00, ends 2026-04-05 03:00 → 02:00
  const sg = T.zonedToUtc("Australia/Sydney", W(2026, 10, 4, 2, 30));
  eq([sg.kind, iso(sg.ms), sg.wall.h], ["gap", "2026-10-03T16:30Z", 3], "Sydney spring gap");
  const so = T.zonedToUtc("Australia/Sydney", W(2026, 4, 5, 2, 30));
  eq([so.kind, iso(so.ms)], ["overlap", "2026-04-04T15:30Z"], "Sydney autumn overlap → AEDT");
  // half/quarter-hour zones
  eq(iso(T.zonedToUtc("Asia/Kolkata", W(2026, 5, 1, 9, 0)).ms), "2026-05-01T03:30Z", "Kolkata 09:00 → 03:30Z");
  eq(iso(T.zonedToUtc("Asia/Kathmandu", W(2026, 5, 1, 9, 0)).ms), "2026-05-01T03:15Z", "Kathmandu 09:00 → 03:15Z");
  const tr = T.transitions("Europe/Berlin", Date.UTC(2026, 0, 1), Date.UTC(2027, 0, 1));
  eq(tr.map((t) => iso(t.ms)), ["2026-03-29T01:00Z", "2026-10-25T01:00Z"], "Berlin transitions 2026");
  // round trip
  const w = T.wallAt("America/New_York", Date.UTC(2026, 11, 20, 15, 0));
  eq([w.y, w.m, w.d, w.h, w.mi, w.wd], [2026, 12, 20, 10, 0, 0], "wallAt New York");
  const gapNote = T.conversionNotes({ zone: "Europe/Berlin", label: "Berlin" }, g);
  ok(gapNote.length === 1 && gapNote[0].includes("doesn't exist") && gapNote[0].includes("03:30"), `gap note: ${gapNote[0]}`);
}

// ---------- zone lookup ----------
const L = "Europe/Berlin";
eq(T.resolveZone("Tokyo", L)?.zone, "Asia/Tokyo", "resolve Tokyo");
eq(T.resolveZone("new york", L)?.zone, "America/New_York", "resolve new york");
eq(T.resolveZone("NYC", L)?.zone, "America/New_York", "resolve NYC");
eq(T.resolveZone("München", L)?.zone, "Europe/Berlin", "resolve München");
eq(T.resolveZone("Muenchen", L)?.zone, "Europe/Berlin", "resolve Muenchen");
eq(T.resolveZone("Sao Paulo", L)?.zone, "America/Sao_Paulo", "resolve without accents");
eq(T.resolveZone("Japan", L)?.zone, "Asia/Tokyo", "resolve country");
eq(T.resolveZone("USA", L)?.zone, "America/New_York", "resolve multi-zone country to capital");
ok(!!T.resolveZone("USA", L)?.note, "multi-zone country note");
eq(T.resolveZone("PST", L)?.zone, "America/Los_Angeles", "resolve PST");
eq(T.resolveZone("pst", L)?.abbrOffset, -480, "PST fixed offset kept");
eq(T.resolveZone("IST", L)?.zone, "Asia/Kolkata", "resolve IST (India)");
eq(T.resolveZone("UTC+5:30", L)?.zone, "+05:30", "resolve UTC+5:30");
eq(T.resolveZone("GMT-3", L)?.zone, "-03:00", "resolve GMT-3");
eq(T.resolveZone("utc", L)?.zone, "UTC", "resolve utc");
eq(T.resolveZone("Asia/Kathmandu", L)?.zone, "Asia/Kathmandu", "resolve IANA id");
eq(T.resolveZone("asia/kolkata", L)?.zone, "Asia/Kolkata", "resolve IANA id case-insensitive");
eq(T.resolveZone("Victoria, Canada", L)?.zone, "America/Vancouver", "resolve City, Country");
eq(T.resolveZone("San José, Costa Rica", L)?.zone, "America/Costa_Rica", "resolve duplicate city by country");
eq(T.resolveZone("here", L)?.zone, L, "resolve local");
eq(T.resolveZone("Atlantis", L), null, "unknown place");
eq(T.searchZones("lond")[0]?.zone, "Europe/London", "search prefix");
eq(T.zoneAbbr("Asia/Tokyo", Date.UTC(2026, 0, 1)), "JST", "abbr JST from own table");
eq(T.zoneAbbr("Europe/Berlin", Date.UTC(2026, 6, 1)), "CEST", "abbr CEST");
eq(T.zoneAbbr("America/New_York", Date.UTC(2026, 0, 1)), "EST", "abbr EST");

// ---------- natural input: convert ----------
const NOW = Date.UTC(2026, 11, 20, 12, 0); // Sun 20 Dec 2026, 13:00 in Berlin
{
  const p = T.parseConvert("15:00 Berlin in Tokyo", NOW, L);
  ok(p.ok, "parse 15:00 Berlin in Tokyo");
  if (p.ok) {
    eq([p.from.zone, p.targets?.map((t) => t.zone), p.wall], ["Europe/Berlin", ["Asia/Tokyo"], W(2026, 12, 20, 15, 0)], "15:00 Berlin in Tokyo fields");
    const z = T.zonedToUtc(p.from.zone, p.wall!);
    const t = T.wallAt("Asia/Tokyo", z.ms);
    eq([t.d, t.h, t.mi], [20, 23, 0], "15:00 Berlin = 23:00 Tokyo");
  }
  const q = T.parseConvert("3pm PST", NOW, L);
  ok(q.ok && q.from.zone === "America/Los_Angeles" && q.wall?.h === 15 && !q.targets, "3pm PST");
  const r = T.parseConvert("9:30 am New York to London, Sydney", NOW, L);
  ok(r.ok && r.from.zone === "America/New_York" && r.wall?.h === 9 && r.wall?.mi === 30, "9:30 am New York");
  eq(r.ok && r.targets?.map((t) => t.zone), ["Europe/London", "Australia/Sydney"], "to London, Sydney");
  const s = T.parseConvert("tomorrow 10:00 Paris", NOW, L);
  eq(s.ok && [s.from.zone, s.wall], ["Europe/Paris", W(2026, 12, 21, 10, 0)], "tomorrow 10:00 Paris");
  const u = T.parseConvert("2027-03-28 02:30 Berlin", NOW, L);
  eq(u.ok && u.wall, W(2027, 3, 28, 2, 30), "ISO date + time");
  ok(u.ok && T.zonedToUtc(u.from.zone, u.wall!).kind === "gap", "2027-03-28 02:30 Berlin is in the DST gap");
  const v = T.parseConvert("noon Tokyo → New York", NOW, L);
  ok(v.ok && v.from.zone === "Asia/Tokyo" && v.wall?.h === 12 && v.targets?.[0].zone === "America/New_York", "noon with arrow");
  const w = T.parseConvert("Tokyo", NOW, L);
  ok(w.ok && w.from.zone === "Asia/Tokyo" && w.wall === null, "place alone = now");
  const x = T.parseConvert("12am UTC+5:30 in New York", NOW, L);
  ok(x.ok && x.from.zone === "+05:30" && x.wall?.h === 0, "12am fixed offset");
  const y = T.parseConvert("15:00", NOW, L);
  ok(y.ok && y.from.zone === L && y.wall?.h === 15, "time alone = local");
  const z = T.parseConvert("10:00 Mordor", NOW, L);
  ok(!z.ok, "unknown place errors");
  const aa = T.parseConvert("25:00 Berlin", NOW, L);
  ok(!aa.ok, "invalid hour errors");
  const bb = T.parseConvert("3 March 2027 8:15 pm Chicago in Berlin and Tokyo", NOW, L);
  eq(bb.ok && [bb.wall, bb.targets?.length], [W(2027, 3, 3, 20, 15), 2], "month-name date + pm + 'and' list");
  const cc = T.parseConvert("Dec 31 23:30 Sydney to London", NOW, L);
  eq(cc.ok && cc.wall, W(2026, 12, 31, 23, 30), "Month day without year");
  const dd = T.parseConvert("28.03.2027 14:00 Wien", NOW, L);
  eq(dd.ok && [dd.from.zone, dd.wall], ["Europe/Vienna", W(2027, 3, 28, 14, 0)], "German dotted date");
  // "tomorrow" is relative to the source zone: Sun 20 Dec 23:30 in Tokyo (14:30Z) is already the 21st there
  const ee = T.parseConvert("tomorrow 9:00 Tokyo", Date.UTC(2026, 11, 20, 15, 30), L);
  eq(ee.ok && ee.wall, W(2026, 12, 22, 9, 0), "tomorrow in the source zone");
  const ff = T.parseConvert("next monday 9am London", NOW, L);
  eq(ff.ok && ff.wall, W(2026, 12, 21, 9, 0), "next monday");
}

// ---------- calendar helpers ----------
eq(T.isoWeek(2020, 12, 31), { year: 2020, week: 53, day: 4 }, "2020-12-31 → 2020-W53");
eq(T.isoWeek(2021, 1, 3), { year: 2020, week: 53, day: 7 }, "2021-01-03 → 2020-W53");
eq(T.isoWeek(2021, 1, 4), { year: 2021, week: 1, day: 1 }, "2021-01-04 → 2021-W01");
eq(T.isoWeek(2024, 12, 30), { year: 2025, week: 1, day: 1 }, "2024-12-30 → 2025-W01");
eq(T.isoWeek(2026, 12, 20).week, 51, "2026-12-20 → W51");
eq(T.isoWeeksInYear(2020), 53, "2020 has 53 ISO weeks");
eq(T.isoWeeksInYear(2021), 52, "2021 has 52 ISO weeks");
eq(T.dayOfYear(2024, 12, 31), 366, "day of year leap");
eq(T.dayOfYear(2026, 3, 1), 60, "day of year 1 Mar non-leap");
ok(T.isLeap(2000) && T.isLeap(2024) && !T.isLeap(1900) && !T.isLeap(2100), "leap years");
eq(T.quarter(11), 4, "quarter");
eq(T.nthWeekday(2026, 11, 4, 4), 26, "4th Thursday Nov 2026");
eq(T.nthWeekday(2026, 5, 1, -1), 25, "last Monday May 2026");
eq(civIso(T.addMonths(civ("2027-01-31"), 1)), "2027-02-28 00:00", "Jan 31 + 1 month clamps");
eq(civIso(T.addMonths(civ("2024-02-29"), 12)), "2025-02-28 00:00", "Feb 29 + 1 year clamps");
eq(civIso(T.addMonths(civ("2026-03-15"), -15)), "2024-12-15 00:00", "minus 15 months");

// ---------- differences ----------
{
  const d1 = T.diffCivil(civ("2024-01-31"), civ("2024-03-01"));
  eq([d1.years, d1.months, d1.days, d1.totalDays], [0, 1, 1, 30], "Jan 31 → Mar 1 (leap year)");
  const d2 = T.diffCivil(civ("2023-02-28"), civ("2024-02-29"));
  eq([d2.years, d2.months, d2.days, d2.totalDays], [1, 0, 1, 366], "across leap day");
  const d3 = T.diffCivil(civ("2026-12-20 18:30"), civ("2026-12-18 08:00"));
  eq([d3.sign, d3.days, d3.hours, d3.minutes], [-1, 2, 10, 30], "negative difference with time");
  const d4 = T.diffCivil(civ("2000-02-29"), civ("2026-12-20"));
  eq([d4.years, d4.months, d4.days], [26, 9, 21], "long difference");
  eq(T.fmtDiffParts(T.diffCivil(civ("2026-01-01"), civ("2027-03-04 05:06"))), "1 year, 2 months, 3 days, 5 hours, 6 minutes", "fmtDiffParts");
  eq(T.diffCivil(civ("2026-04-30"), civ("2026-05-31")).months, 1, "month end to month end");
  eq(T.fmtDiffParts(T.diffCivil(civ("2026-05-01"), civ("2026-05-01"))), "0 minutes", "zero diff");
}

// ---------- holidays ----------
for (const [y, m, d] of [[2024, 3, 31], [2025, 4, 20], [2026, 4, 5], [2027, 3, 28], [2000, 4, 23], [1900, 4, 15], [2100, 3, 28], [2038, 4, 25], [2019, 4, 21]]) eq(H.easter(y), { m, d }, `Easter ${y}`);
const names = (r: string, y: number) => H.holidays(r, y).map((h) => `${h.date} ${h.name}`);
ok(names("DE-BY", 2027).includes("2027-01-06 Epiphany") && !names("DE-BE", 2027).some((s) => s.includes("Epiphany")), "Epiphany in BY, not in BE");
ok(names("DE-BE", 2027).includes("2027-03-08 International Women's Day"), "Berlin Women's Day");
ok(names("DE-SN", 2026).includes("2026-11-18 Repentance and Prayer Day"), "Saxony Buß- und Bettag 2026");
eq(H.holidays("DE", 2026).length, 9, "Germany nationwide 9 days");
ok(names("DE", 2017).includes("2017-10-31 Reformation Day"), "Reformation Day 2017 nationwide");
ok(names("US", 2026).includes("2026-11-26 Thanksgiving Day"), "US Thanksgiving 2026");
ok(names("US", 2026).includes("2026-07-03 Independence Day (observed)"), "US July 4 2026 (Sat) observed Fri");
ok(names("US", 2027).includes("2027-12-31 New Year's Day (observed)"), "US New Year 2028 (Sat) observed 2027-12-31");
ok(!names("US", 2020).some((s) => s.includes("Juneteenth")) && names("US", 2021).some((s) => s.includes("Juneteenth")), "Juneteenth from 2021");
eq(names("GB-EAW", 2027).filter((s) => s.startsWith("2027-12")), ["2027-12-25 Christmas Day", "2027-12-26 Boxing Day", "2027-12-27 Christmas Day (substitute day)", "2027-12-28 Boxing Day (substitute day)"], "UK 2027 Christmas Sat/Sun substitutes");
eq(names("GB-EAW", 2022).filter((s) => s.startsWith("2022-12")), ["2022-12-25 Christmas Day", "2022-12-26 Boxing Day", "2022-12-27 Christmas Day (substitute day)"], "UK 2022 Christmas on Sunday → Tue 27");
eq(names("GB-SCT", 2022).filter((s) => s.startsWith("2022-01")), ["2022-01-01 New Year's Day", "2022-01-02 2nd January", "2022-01-03 New Year's Day (substitute day)", "2022-01-04 2nd January (substitute day)"], "Scotland Jan 2022 substitutes");
ok(names("GB-EAW", 2020).includes("2020-05-08 Early May bank holiday (VE Day)"), "UK 2020 early May moved");
ok(names("GB-EAW", 2026).includes("2026-05-25 Spring bank holiday") && names("GB-EAW", 2026).includes("2026-08-31 Summer bank holiday"), "UK 2026 bank holidays");
ok(names("GB-SCT", 2026).includes("2026-08-03 Summer bank holiday") && names("GB-SCT", 2026).includes("2026-11-30 St Andrew's Day"), "Scotland summer + St Andrew");
ok(names("IE", 2026).includes("2026-02-02 St Brigid's Day") && names("IE", 2026).includes("2026-10-26 October bank holiday"), "Ireland 2026");
ok(names("IE", 2024).includes("2024-03-18 St Patrick's Day (substitute day)"), "Ireland St Patrick's 2024 substitute");
ok(names("NL", 2025).includes("2025-04-26 King's Day"), "NL King's Day on Sunday → Saturday");
ok(names("NL", 2025).includes("2025-05-05 Liberation Day") && !names("NL", 2026).some((s) => s.includes("Liberation")), "NL Liberation Day lustrum");
ok(names("CA", 2026).includes("2026-05-18 Victoria Day"), "Canada Victoria Day 2026");
ok(names("CA", 2027).includes("2027-05-24 Victoria Day"), "Canada Victoria Day 2027");
ok(names("AU", 2026).includes("2026-01-26 Australia Day") && names("AU", 2026).includes("2026-06-08 King's Birthday"), "Australia 2026");
ok(names("AU", 2027).includes("2027-12-27 Christmas Day (substitute day)"), "Australia Christmas substitute");
ok(names("PL", 2025).includes("2025-12-24 Christmas Eve") && !names("PL", 2024).includes("2024-12-24 Christmas Eve"), "Poland Christmas Eve from 2025");
ok(names("IT", 2026).includes("2026-10-04 St Francis of Assisi"), "Italy Oct 4 from 2026");
ok(names("CH-GE", 2026).includes("2026-09-10 Jeûne genevois"), "Geneva fast Thursday 2026");
ok(names("AT", 2026).includes("2026-06-04 Corpus Christi"), "Austria Corpus Christi");
ok(names("FR", 2026).includes("2026-07-14 Bastille Day"), "France Bastille Day");
ok(names("ES", 2026).includes("2026-04-03 Good Friday"), "Spain Good Friday");
for (const r of H.HOLIDAY_REGIONS) for (const y of [1900, 1950, 2000, 2026, 2100]) {
  const hs = H.holidays(r.id, y);
  ok(hs.length >= 5 || (r.id === "DE" && hs.length >= 4) || y < 1950, `${r.id} ${y} has holidays (${hs.length})`);
  ok(hs.every((h) => h.date.startsWith(String(y))), `${r.id} ${y} all dates inside the year`);
}

// ---------- business days ----------
{
  const by = H.holidayLookup("DE-BY"), be = H.holidayLookup("DE-BE");
  const a = D("2027-01-04"), b = D("2027-01-08"); // Mon–Fri, Wed 6 Jan = Epiphany in Bavaria
  eq(T.businessDays(a, b).days, 5, "Mon–Fri without holidays = 5");
  eq(T.businessDays(a, b, by).days, 4, "Mon–Fri in Bavaria (Epiphany) = 4");
  eq(T.businessDays(a, b, be).days, 5, "Mon–Fri in Berlin = 5");
  eq(T.businessDays(b, a, by).holidays.map((h) => h.name), ["Epiphany"], "reversed order, holiday reported");
  const us = H.holidayLookup("US");
  eq(T.businessDays(D("2026-11-23"), D("2026-11-29"), us).days, 4, "Thanksgiving week US = 4");
  eq(T.businessDays(D("2026-12-01"), D("2026-12-31")).days, 23, "Dec 2026 weekdays");
  eq(T.businessDays(D("2026-12-01"), D("2026-12-31"), H.holidayLookup("DE")).days, 22, "Dec 2026 Germany (25th Fri; 26th is a Saturday)");
  eq(T.businessDays(D("2027-12-20"), D("2027-12-31"), H.holidayLookup("GB-EAW")).days, 8, "UK Christmas 2027 substitutes");
  eq(T.businessDays(D("2026-12-19"), D("2026-12-20")).days, 0, "weekend only = 0");
  eq(civIso(T.addBusinessDays(D("2026-12-18"), 1) * T.DAY), "2026-12-21 00:00", "Fri + 1 business day = Mon");
  eq(civIso(T.addBusinessDays(D("2026-12-23"), 2, H.holidayLookup("DE")) * T.DAY), "2026-12-28 00:00", "skip Christmas Day (Fri) in DE");
  eq(civIso(T.addBusinessDays(D("2026-12-21"), -1) * T.DAY), "2026-12-18 00:00", "Mon − 1 business day = Fri");
  eq(T.addBusinessDays(D("2026-12-21"), 0), D("2026-12-21"), "0 business days = same day");
}

// ---------- natural input: add / subtract ----------
{
  const now = civ("2026-12-20 13:45"); // Sunday
  const c = (s: string, hol?: T.HolidayLookup) => { const r = T.parseCalc(s, now, hol); return r.ok ? civIso(r.value) : "ERR " + r.error; };
  eq(c("today + 90 days"), "2027-03-20 00:00", "today + 90 days");
  eq(c("2027-03-01 − 6 weeks"), "2027-01-18 00:00", "2027-03-01 − 6 weeks (minus sign)");
  eq(c("2027-03-01 - 6 weeks"), "2027-01-18 00:00", "2027-03-01 - 6 weeks");
  eq(c("+ 2 business days"), "2026-12-22 00:00", "+ 2 business days from Sunday");
  eq(c("2026-12-23 + 2 business days", H.holidayLookup("DE")), "2026-12-28 00:00", "business days skip holidays");
  eq(c("2024-01-31 + 1 month"), "2024-02-29 00:00", "month add clamps to leap day");
  eq(c("today + 1 year 2 months 3 days"), "2028-02-23 00:00", "several terms");
  eq(c("today - 1 week 2 days"), "2026-12-11 00:00", "sign carries to later terms");
  eq(c("now + 90 minutes"), "2026-12-20 15:15", "now + minutes");
  eq(c("+ 3 hours"), "2026-12-20 16:45", "clock units default to now");
  eq(c("in 3 weeks"), "2027-01-10 00:00", "in 3 weeks");
  eq(c("10 days ago"), "2026-12-10 00:00", "10 days ago");
  eq(c("6 weeks before 1 May 2027"), "2027-03-20 00:00", "weeks before date");
  eq(c("90 days from 2027-01-01"), "2027-04-01 00:00", "days from date");
  eq(c("tomorrow + 1d"), "2026-12-22 00:00", "tomorrow + 1d");
  eq(c("2027-03-01 14:00 + 2.5 hours"), "2027-03-01 16:30", "date-time + fractional hours");
  eq(c("31.12.2026 + 1 day"), "2027-01-01 00:00", "dotted date");
  ok(c("banana + 3 days").startsWith("ERR"), "garbage errors");
  ok(c("today + 1.5 months").startsWith("ERR"), "fractional months error");
  eq(c("2027-03-01"), "2027-03-01 00:00", "bare date");
}

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
