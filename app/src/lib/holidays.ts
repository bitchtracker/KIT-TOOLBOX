// Time & Date: offline public-holiday generator (rules, not tables): fixed dates, Easter-relative days via the
// Gregorian computus, n-th weekday rules, substitute/observed days. Valid for any year (tested 1900–2100); rule
// changes with a known start year are applied (e.g. Juneteenth from 2021, Berlin Women's Day from 2019).
// Erasable TS only (unit-tested directly with Node).
import { dayNum, fromDayNum, isoDate, nthWeekday, weekdayOfDay, type HolidayLookup } from "./timedate.ts";

export interface Holiday {
  /** civil day number (see timedate.ts) */
  day: number;
  date: string;
  name: string;
  /** a substitute / observed day for a holiday that fell on a weekend */
  substitute?: boolean;
  /** "Most communities", "Day off every 5 years"… */
  note?: string;
}
export interface HolidayRegion {
  id: string;
  name: string;
  /** short note shown under the picker */
  note?: string;
}

export const HOLIDAY_REGIONS: HolidayRegion[] = [
  { id: "DE", name: "Germany (nationwide only)" },
  { id: "DE-BW", name: "Germany – Baden-Württemberg" },
  { id: "DE-BY", name: "Germany – Bavaria", note: "Assumption Day (15 Aug) only applies in communities with a Catholic majority" },
  { id: "DE-BE", name: "Germany – Berlin" },
  { id: "DE-BB", name: "Germany – Brandenburg" },
  { id: "DE-HB", name: "Germany – Bremen" },
  { id: "DE-HH", name: "Germany – Hamburg" },
  { id: "DE-HE", name: "Germany – Hesse" },
  { id: "DE-MV", name: "Germany – Mecklenburg-Vorpommern" },
  { id: "DE-NI", name: "Germany – Lower Saxony" },
  { id: "DE-NW", name: "Germany – North Rhine-Westphalia" },
  { id: "DE-RP", name: "Germany – Rhineland-Palatinate" },
  { id: "DE-SL", name: "Germany – Saarland" },
  { id: "DE-SN", name: "Germany – Saxony", note: "Corpus Christi only in some communities (not included)" },
  { id: "DE-ST", name: "Germany – Saxony-Anhalt" },
  { id: "DE-SH", name: "Germany – Schleswig-Holstein" },
  { id: "DE-TH", name: "Germany – Thuringia", note: "Corpus Christi only in some communities (not included)" },
  { id: "AT", name: "Austria" },
  { id: "CH", name: "Switzerland (common holidays)", note: "Holidays differ by canton; this is the set most cantons share" },
  { id: "CH-ZH", name: "Switzerland – Zurich" },
  { id: "CH-BE", name: "Switzerland – Bern" },
  { id: "CH-BS", name: "Switzerland – Basel-Stadt" },
  { id: "CH-GE", name: "Switzerland – Geneva" },
  { id: "CH-VD", name: "Switzerland – Vaud" },
  { id: "CH-TI", name: "Switzerland – Ticino" },
  { id: "GB-EAW", name: "UK – England & Wales" },
  { id: "GB-SCT", name: "UK – Scotland" },
  { id: "IE", name: "Ireland" },
  { id: "FR", name: "France" },
  { id: "NL", name: "Netherlands", note: "Liberation Day is only a general day off every 5 years" },
  { id: "BE", name: "Belgium" },
  { id: "ES", name: "Spain (national)", note: "Regions add their own days" },
  { id: "IT", name: "Italy" },
  { id: "PL", name: "Poland" },
  { id: "US", name: "USA (federal)", note: "Weekend holidays are observed on the Friday before or the Monday after" },
  { id: "CA", name: "Canada (federal)" },
  { id: "AU", name: "Australia (national)", note: "King's Birthday shown on the date most states use (not WA/QLD)" },
];

/** Easter Sunday (Gregorian, anonymous computus) as { m, d }. */
export function easter(y: number): { m: number; d: number } {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return { m: month, d: ((h + l - 7 * m + 114) % 31) + 1 };
}

interface Raw { day: number; name: string; note?: string; substitute?: boolean }

class Builder {
  list: Raw[] = [];
  readonly y: number;
  readonly e: number;
  constructor(y: number) {
    this.y = y;
    const es = easter(y);
    this.e = dayNum(y, es.m, es.d);
  }
  fixed(m: number, d: number, name: string, note?: string) {
    this.list.push({ day: dayNum(this.y, m, d), name, note });
  }
  easter(off: number, name: string, note?: string) {
    this.list.push({ day: this.e + off, name, note });
  }
  /** n-th weekday (0 = Sunday) of a month; n = -1 for the last */
  nth(m: number, wd: number, n: number, name: string) {
    this.list.push({ day: dayNum(this.y, m, nthWeekday(this.y, m, wd, n)), name });
  }
  at(day: number, name: string, note?: string) {
    this.list.push({ day, name, note });
  }
  drop(name: string) {
    this.list = this.list.filter((h) => h.name !== name);
  }
  /** UK/IE/CA/AU rule: a listed holiday on Sat/Sun gets the next weekday that isn't already a holiday. */
  substituteNextWeekday(names: string[]) {
    const taken = new Set(this.list.filter((h) => !isWeekend(h.day)).map((h) => h.day));
    const subs: Raw[] = [];
    for (const h of [...this.list].sort((a, b) => a.day - b.day)) {
      if (!names.includes(h.name) || !isWeekend(h.day)) continue;
      let d = h.day + 1;
      while (isWeekend(d) || taken.has(d)) d++;
      taken.add(d);
      subs.push({ day: d, name: `${h.name} (substitute day)`, substitute: true });
    }
    this.list.push(...subs);
  }
}
const isWeekend = (day: number) => weekdayOfDay(day) === 0 || weekdayOfDay(day) === 6;

/** Wednesday before 23 November (Repentance and Prayer Day). */
const bussUndBettag = (y: number) => {
  const d = dayNum(y, 11, 22);
  return d - ((weekdayOfDay(d) - 3 + 7) % 7);
};

function germany(b: Builder, st: string) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  if (["BW", "BY", "ST"].includes(st)) b.fixed(1, 6, "Epiphany");
  if (st === "BE" && y >= 2019) b.fixed(3, 8, "International Women's Day");
  if (st === "MV" && y >= 2023) b.fixed(3, 8, "International Women's Day");
  b.easter(-2, "Good Friday");
  if (st === "BB") b.easter(0, "Easter Sunday");
  b.easter(1, "Easter Monday");
  b.fixed(5, 1, "Labour Day");
  if (st === "BE" && (y === 2020 || y === 2025)) b.fixed(5, 8, "Liberation Day (one-off)");
  b.easter(39, "Ascension Day");
  if (st === "BB") b.easter(49, "Whit Sunday");
  b.easter(50, "Whit Monday");
  if (["BW", "BY", "HE", "NW", "RP", "SL"].includes(st)) b.easter(60, "Corpus Christi");
  if (st === "BY" || st === "SL") b.fixed(8, 15, "Assumption Day", st === "BY" ? "Communities with a Catholic majority" : undefined);
  if (st === "TH" && y >= 2019) b.fixed(9, 20, "World Children's Day");
  if (y >= 1990) b.fixed(10, 3, "Day of German Unity");
  else if (y >= 1954) b.fixed(6, 17, "Day of German Unity");
  const reformation = ["BB", "MV", "SN", "ST", "TH"].includes(st) || (["HB", "HH", "NI", "SH"].includes(st) && y >= 2018) || y === 2017;
  if (reformation) b.fixed(10, 31, "Reformation Day");
  if (["BW", "BY", "NW", "RP", "SL"].includes(st)) b.fixed(11, 1, "All Saints' Day");
  if (y <= 1994 || st === "SN") b.at(bussUndBettag(y), "Repentance and Prayer Day");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "St Stephen's Day");
}

function austria(b: Builder) {
  b.fixed(1, 1, "New Year's Day");
  b.fixed(1, 6, "Epiphany");
  b.easter(1, "Easter Monday");
  b.fixed(5, 1, "Labour Day");
  b.easter(39, "Ascension Day");
  b.easter(50, "Whit Monday");
  b.easter(60, "Corpus Christi");
  b.fixed(8, 15, "Assumption Day");
  if (b.y >= 1965) b.fixed(10, 26, "National Day");
  b.fixed(11, 1, "All Saints' Day");
  b.fixed(12, 8, "Immaculate Conception");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "St Stephen's Day");
}

function switzerland(b: Builder, canton: string) {
  const tessin = canton === "TI";
  b.fixed(1, 1, "New Year's Day");
  if (["ZH", "BE", "VD"].includes(canton)) b.fixed(1, 2, "Berchtold's Day");
  if (tessin) {
    b.fixed(1, 6, "Epiphany");
    b.fixed(3, 19, "St Joseph's Day");
  } else b.easter(-2, "Good Friday");
  b.easter(1, "Easter Monday");
  if (["ZH", "BS", "TI"].includes(canton)) b.fixed(5, 1, "Labour Day");
  b.easter(39, "Ascension Day");
  b.easter(50, "Whit Monday");
  if (tessin) {
    b.easter(60, "Corpus Christi");
    b.fixed(6, 29, "St Peter and St Paul");
  }
  b.fixed(8, 1, "Swiss National Day");
  if (tessin) b.fixed(8, 15, "Assumption Day");
  if (canton === "GE") b.at(dayNum(b.y, 9, nthWeekday(b.y, 9, 0, 1)) + 4, "Jeûne genevois");
  if (canton === "VD") b.at(dayNum(b.y, 9, nthWeekday(b.y, 9, 0, 3)) + 1, "Federal Fast Monday");
  if (tessin) {
    b.fixed(11, 1, "All Saints' Day");
    b.fixed(12, 8, "Immaculate Conception");
  }
  b.fixed(12, 25, "Christmas Day");
  if (canton !== "GE" && canton !== "VD") b.fixed(12, 26, "St Stephen's Day");
  if (canton === "GE") b.fixed(12, 31, "Restoration of the Republic");
}

const UK_ONE_OFF: [string, string][] = [
  ["1973-11-14", "Royal Wedding"],
  ["1977-06-07", "Silver Jubilee"],
  ["1981-07-29", "Royal Wedding"],
  ["1999-12-31", "Millennium Celebrations"],
  ["2002-06-03", "Golden Jubilee"],
  ["2011-04-29", "Royal Wedding"],
  ["2012-06-05", "Diamond Jubilee"],
  ["2022-06-03", "Platinum Jubilee"],
  ["2022-09-19", "State Funeral of Queen Elizabeth II"],
  ["2023-05-08", "Coronation of King Charles III"],
];

function uk(b: Builder, scotland: boolean) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  if (scotland) b.fixed(1, 2, "2nd January");
  b.easter(-2, "Good Friday");
  if (!scotland) b.easter(1, "Easter Monday");
  if (y >= 1978) {
    if (y === 1995 || y === 2020) b.fixed(5, 8, "Early May bank holiday (VE Day)");
    else b.nth(5, 1, 1, "Early May bank holiday");
  }
  if (y >= 1971) {
    const moved: Record<number, [number, number]> = { 1977: [6, 6], 2002: [6, 4], 2012: [6, 4], 2022: [6, 2] };
    if (moved[y]) b.fixed(moved[y][0], moved[y][1], "Spring bank holiday");
    else b.nth(5, 1, -1, "Spring bank holiday");
  } else b.easter(50, "Whit Monday");
  if (scotland) b.nth(8, 1, 1, "Summer bank holiday");
  else if (y >= 1971) b.nth(8, 1, -1, "Summer bank holiday");
  else b.nth(8, 1, 1, "Summer bank holiday");
  if (scotland && y >= 2007) b.fixed(11, 30, "St Andrew's Day");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "Boxing Day");
  for (const [date, name] of UK_ONE_OFF) if (Number(date.slice(0, 4)) === y) b.fixed(Number(date.slice(5, 7)), Number(date.slice(8)), name);
  b.substituteNextWeekday(["New Year's Day", "2nd January", "St Andrew's Day", "Christmas Day", "Boxing Day"]);
}

function ireland(b: Builder) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  if (y >= 2023) {
    // first Monday in February, or 1 February when that is a Friday
    if (weekdayOfDay(dayNum(y, 2, 1)) === 5) b.fixed(2, 1, "St Brigid's Day");
    else b.nth(2, 1, 1, "St Brigid's Day");
  }
  b.fixed(3, 17, "St Patrick's Day");
  if (y === 2022) b.fixed(3, 18, "Day of Remembrance and Recognition");
  b.easter(1, "Easter Monday");
  if (y >= 1994) b.nth(5, 1, 1, "May Day");
  b.nth(6, 1, 1, "June bank holiday");
  b.nth(8, 1, 1, "August bank holiday");
  if (y >= 1977) b.nth(10, 1, -1, "October bank holiday");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "St Stephen's Day");
  b.substituteNextWeekday(["New Year's Day", "St Patrick's Day", "Christmas Day", "St Stephen's Day"]);
}

function france(b: Builder) {
  b.fixed(1, 1, "New Year's Day");
  b.easter(1, "Easter Monday");
  b.fixed(5, 1, "Labour Day");
  if (b.y >= 1982) b.fixed(5, 8, "Victory in Europe Day");
  b.easter(39, "Ascension Day");
  b.easter(50, "Whit Monday", "Also the \"solidarity day\"; many employers work it");
  b.fixed(7, 14, "Bastille Day");
  b.fixed(8, 15, "Assumption Day");
  b.fixed(11, 1, "All Saints' Day");
  b.fixed(11, 11, "Armistice Day");
  b.fixed(12, 25, "Christmas Day");
}

function netherlands(b: Builder) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  b.easter(0, "Easter Sunday");
  b.easter(1, "Easter Monday");
  if (y >= 2014) {
    const kd = dayNum(y, 4, 27);
    b.at(weekdayOfDay(kd) === 0 ? kd - 1 : kd, "King's Day");
  } else if (y >= 1949) {
    const qd = dayNum(y, 4, 30);
    b.at(weekdayOfDay(qd) === 0 ? qd + 1 : qd, "Queen's Day");
  }
  if (y >= 1990 && y % 5 === 0) b.fixed(5, 5, "Liberation Day", "General day off every 5 years");
  b.easter(39, "Ascension Day");
  b.easter(49, "Whit Sunday");
  b.easter(50, "Whit Monday");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "Second Day of Christmas");
}

function belgium(b: Builder) {
  b.fixed(1, 1, "New Year's Day");
  b.easter(1, "Easter Monday");
  b.fixed(5, 1, "Labour Day");
  b.easter(39, "Ascension Day");
  b.easter(50, "Whit Monday");
  b.fixed(7, 21, "Belgian National Day");
  b.fixed(8, 15, "Assumption Day");
  b.fixed(11, 1, "All Saints' Day");
  b.fixed(11, 11, "Armistice Day");
  b.fixed(12, 25, "Christmas Day");
}

function spain(b: Builder) {
  b.fixed(1, 1, "New Year's Day");
  b.fixed(1, 6, "Epiphany");
  b.easter(-2, "Good Friday");
  b.fixed(5, 1, "Labour Day");
  b.fixed(8, 15, "Assumption Day");
  b.fixed(10, 12, "National Day of Spain");
  b.fixed(11, 1, "All Saints' Day");
  b.fixed(12, 6, "Constitution Day");
  b.fixed(12, 8, "Immaculate Conception");
  b.fixed(12, 25, "Christmas Day");
}

function italy(b: Builder) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  b.fixed(1, 6, "Epiphany");
  b.easter(1, "Easter Monday");
  if (y >= 1946) b.fixed(4, 25, "Liberation Day");
  b.fixed(5, 1, "Labour Day");
  if (y >= 1946) b.fixed(6, 2, "Republic Day");
  b.fixed(8, 15, "Assumption Day");
  if (y >= 2026) b.fixed(10, 4, "St Francis of Assisi");
  b.fixed(11, 1, "All Saints' Day");
  b.fixed(12, 8, "Immaculate Conception");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "St Stephen's Day");
}

function poland(b: Builder) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  if (y >= 2011) b.fixed(1, 6, "Epiphany");
  b.easter(0, "Easter Sunday");
  b.easter(1, "Easter Monday");
  b.fixed(5, 1, "Labour Day");
  b.fixed(5, 3, "Constitution Day");
  b.easter(49, "Whit Sunday");
  b.easter(60, "Corpus Christi");
  b.fixed(8, 15, "Assumption Day");
  b.fixed(11, 1, "All Saints' Day");
  b.fixed(11, 11, "Independence Day");
  if (y >= 2025) b.fixed(12, 24, "Christmas Eve");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "Second Day of Christmas");
}

function usBase(b: Builder) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  if (y >= 1986) b.nth(1, 1, 3, "Martin Luther King Jr. Day");
  if (y >= 1971) b.nth(2, 1, 3, "Washington's Birthday");
  else b.fixed(2, 22, "Washington's Birthday");
  if (y >= 1971) b.nth(5, 1, -1, "Memorial Day");
  else b.fixed(5, 30, "Memorial Day");
  if (y >= 2021) b.fixed(6, 19, "Juneteenth");
  b.fixed(7, 4, "Independence Day");
  b.nth(9, 1, 1, "Labor Day");
  if (y >= 1971) b.nth(10, 1, 2, "Columbus Day");
  else if (y >= 1937) b.fixed(10, 12, "Columbus Day");
  if (y >= 1971 && y <= 1977) b.nth(10, 1, 4, "Veterans Day");
  else if (y >= 1938) b.fixed(11, 11, "Veterans Day");
  if (y >= 1942) b.nth(11, 4, 4, "Thanksgiving Day");
  else b.nth(11, 4, -1, "Thanksgiving Day");
  b.fixed(12, 25, "Christmas Day");
}
/** US federal: Saturday holidays are observed on Friday, Sunday holidays on Monday (may cross the year end). */
function usa(y: number): Raw[] {
  const out: Raw[] = [];
  for (const yy of [y, y + 1]) {
    const b = new Builder(yy);
    usBase(b);
    for (const h of b.list) {
      out.push(h);
      const wd = weekdayOfDay(h.day);
      if (wd === 6) out.push({ day: h.day - 1, name: `${h.name} (observed)`, substitute: true });
      if (wd === 0) out.push({ day: h.day + 1, name: `${h.name} (observed)`, substitute: true });
    }
  }
  return out.filter((h) => fromDayNum(h.day).y === y);
}

function canada(b: Builder) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  b.easter(-2, "Good Friday");
  // Victoria Day: the Monday before 25 May
  const may25 = dayNum(y, 5, 25);
  b.at(may25 - (((weekdayOfDay(may25) - 1 + 7) % 7) || 7), "Victoria Day");
  b.fixed(7, 1, "Canada Day");
  b.nth(9, 1, 1, "Labour Day");
  if (y >= 2021) b.fixed(9, 30, "National Day for Truth and Reconciliation");
  b.nth(10, 1, 2, "Thanksgiving");
  b.fixed(11, 11, "Remembrance Day");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "Boxing Day");
  b.substituteNextWeekday(["New Year's Day", "Canada Day", "National Day for Truth and Reconciliation", "Remembrance Day", "Christmas Day", "Boxing Day"]);
}

function australia(b: Builder) {
  const y = b.y;
  b.fixed(1, 1, "New Year's Day");
  b.fixed(1, 26, "Australia Day");
  b.easter(-2, "Good Friday");
  b.easter(1, "Easter Monday");
  b.fixed(4, 25, "Anzac Day");
  b.nth(6, 1, 2, y >= 2023 ? "King's Birthday" : "Queen's Birthday");
  b.fixed(12, 25, "Christmas Day");
  b.fixed(12, 26, "Boxing Day");
  b.substituteNextWeekday(["New Year's Day", "Australia Day", "Christmas Day", "Boxing Day"]);
}

const cache = new Map<string, Holiday[]>();

/** Public holidays of a region in a year, sorted by date. Unknown region → []. */
export function holidays(region: string, year: number): Holiday[] {
  const key = `${region}:${year}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const [country, sub = ""] = region.split("-");
  let raw: Raw[];
  if (country === "US") raw = usa(year);
  else {
    const b = new Builder(year);
    switch (country) {
      case "DE": germany(b, sub); break;
      case "AT": austria(b); break;
      case "CH": switzerland(b, sub); break;
      case "GB": uk(b, sub === "SCT"); break;
      case "IE": ireland(b); break;
      case "FR": france(b); break;
      case "NL": netherlands(b); break;
      case "BE": belgium(b); break;
      case "ES": spain(b); break;
      case "IT": italy(b); break;
      case "PL": poland(b); break;
      case "CA": canada(b); break;
      case "AU": australia(b); break;
      default: return [];
    }
    raw = b.list;
  }
  const out = raw
    .sort((a, b) => a.day - b.day)
    .map((h) => ({ day: h.day, date: isoDate(fromDayNum(h.day)), name: h.name, ...(h.substitute ? { substitute: true } : {}), ...(h.note ? { note: h.note } : {}) }));
  cache.set(key, out);
  return out;
}

/** Lookup function for business-day counting (several holidays on one day are joined). */
export function holidayLookup(region: string): HolidayLookup {
  const years = new Map<number, Map<number, string>>();
  return (day: number) => {
    const y = fromDayNum(day).y;
    let m = years.get(y);
    if (!m) {
      m = new Map();
      for (const h of holidays(region, y)) m.set(h.day, m.has(h.day) ? `${m.get(h.day)} / ${h.name}` : h.name);
      years.set(y, m);
    }
    return m.get(day);
  };
}
