// Cron expression parser + next-run calculator (Vixie semantics; no DOM; runnable under node).

export interface CronField {
  key: "second" | "minute" | "hour" | "dom" | "month" | "dow";
  name: string;
  raw: string;
  values: number[]; // sorted, unique
  star: boolean; // field starts with * or ? (unrestricted for the dom/dow OR rule)
  min: number;
  max: number;
}

export type CronParse =
  | { ok: true; reboot: true; macro: string }
  | { ok: true; reboot: false; macro: string; hasSeconds: boolean; fields: CronField[]; normalized: string }
  | { ok: false; error: string };

export const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

const DEFS: { key: CronField["key"]; name: string; min: number; max: number; names?: string[]; nameBase?: number }[] = [
  { key: "second", name: "Second", min: 0, max: 59 },
  { key: "minute", name: "Minute", min: 0, max: 59 },
  { key: "hour", name: "Hour", min: 0, max: 23 },
  { key: "dom", name: "Day of month", min: 1, max: 31 },
  { key: "month", name: "Month", min: 1, max: 12, names: MONTHS, nameBase: 1 },
  { key: "dow", name: "Day of week", min: 0, max: 7, names: DAYS, nameBase: 0 },
];

function parseField(raw: string, def: (typeof DEFS)[number]): CronField {
  const set = new Set<number>();
  const num = (t: string): number => {
    const u = t.toUpperCase();
    if (def.names) {
      const i = def.names.indexOf(u);
      if (i >= 0) return i + (def.nameBase ?? 0);
    }
    if (!/^\d+$/.test(t)) throw new Error(`${def.name}: “${t}” is not a number${def.names ? " or name" : ""}`);
    const n = Number(t);
    if (n < def.min || n > def.max) throw new Error(`${def.name}: ${n} is out of range ${def.min}–${def.max}`);
    return n;
  };
  if (raw === "") throw new Error(`${def.name}: empty field`);
  for (const part of raw.split(",")) {
    if (part === "") throw new Error(`${def.name}: empty list item`);
    const [range, stepStr, extra] = part.split("/");
    if (extra !== undefined) throw new Error(`${def.name}: too many “/” in “${part}”`);
    let step = 1;
    if (stepStr !== undefined) {
      if (!/^\d+$/.test(stepStr) || Number(stepStr) < 1) throw new Error(`${def.name}: step “${stepStr}” must be a positive number`);
      step = Number(stepStr);
    }
    let lo: number;
    let hi: number;
    if (range === "*" || range === "?") {
      if (range === "?" && def.key !== "dom" && def.key !== "dow") throw new Error(`${def.name}: “?” is only allowed for day fields`);
      lo = def.min;
      hi = def.key === "dow" ? 6 : def.max;
    } else if (range.includes("-")) {
      const [a, b, c] = range.split("-");
      if (c !== undefined || a === "" || b === "") throw new Error(`${def.name}: bad range “${range}”`);
      lo = num(a);
      hi = num(b);
      if (lo > hi) throw new Error(`${def.name}: range ${a}-${b} goes backwards`);
    } else {
      lo = num(range);
      // 7 is Sunday in day-of-week: a range starting at 7 with a step must not have its upper bound reduced to 6
      hi = stepStr !== undefined ? (def.key === "dow" ? (lo === 7 ? 7 : 6) : def.max) : lo;
    }
    for (let v = lo; v <= hi; v += step) set.add(def.key === "dow" && v === 7 ? 0 : v);
  }
  return {
    key: def.key,
    name: def.name,
    raw,
    values: [...set].sort((a, b) => a - b),
    star: raw.startsWith("*") || raw.startsWith("?"),
    min: def.min,
    max: def.key === "dow" ? 6 : def.max,
  };
}

export function parseCron(expr: string): CronParse {
  const t = expr.trim().replace(/\s+/g, " ");
  if (!t) return { ok: false, error: "Enter a cron expression" };
  let macro = "";
  let body = t;
  if (t.startsWith("@")) {
    const m = t.toLowerCase();
    if (m === "@reboot") return { ok: true, reboot: true, macro: m };
    if (!(m in MACROS)) return { ok: false, error: `Unknown macro ${t}. Use @hourly, @daily, @weekly, @monthly, @yearly or @reboot` };
    macro = m;
    body = MACROS[m];
  }
  const parts = body.split(" ");
  if (parts.length !== 5 && parts.length !== 6) return { ok: false, error: `Expected 5 fields (or 6 with seconds), got ${parts.length}` };
  const hasSeconds = parts.length === 6;
  const all = hasSeconds ? parts : ["0", ...parts];
  try {
    const fields = all.map((p, i) => parseField(p, DEFS[i]));
    return { ok: true, reboot: false, macro, hasSeconds, fields, normalized: body };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function dayMatches(fields: CronField[], d: Date): boolean {
  const dom = fields[3];
  const dow = fields[5];
  const okDom = dom.values.includes(d.getDate());
  const okDow = dow.values.includes(d.getDay());
  if (!dom.star && !dow.star) return okDom || okDow; // Vixie: both restricted → either matches
  return okDom && okDow;
}

/** Next `count` run times strictly after `from`, in local time. Empty if never (searches ~8 years). */
export function nextRuns(p: CronParse, from: Date, count = 10): Date[] {
  if (!p.ok || p.reboot) return [];
  const f = p.fields;
  const [sec, min, hour, , month] = f;
  const out: Date[] = [];
  const limit = from.getTime() + 8 * 366 * 86400000;
  let d = new Date(from.getTime() + 1000);
  d.setMilliseconds(0);
  const next = (vals: number[], cur: number) => vals.find((v) => v >= cur);
  for (let guard = 0; guard < 200000 && out.length < count; guard++) {
    if (d.getTime() > limit) break;
    const y = d.getFullYear(), mo = d.getMonth(), da = d.getDate(), h = d.getHours(), mi = d.getMinutes(), s = d.getSeconds();
    let cand: Date | null = null;
    if (!month.values.includes(mo + 1)) {
      const nm = next(month.values, mo + 2);
      cand = nm === undefined ? new Date(y + 1, month.values[0] - 1, 1) : new Date(y, nm - 1, 1);
    } else if (!dayMatches(f, d)) {
      cand = new Date(y, mo, da + 1);
    } else if (!hour.values.includes(h)) {
      const nh = next(hour.values, h + 1);
      cand = nh === undefined ? new Date(y, mo, da + 1) : new Date(y, mo, da, nh);
    } else if (!min.values.includes(mi)) {
      const nmi = next(min.values, mi + 1);
      cand = nmi === undefined ? new Date(y, mo, da, h + 1) : new Date(y, mo, da, h, nmi);
    } else if (!sec.values.includes(s)) {
      const ns = next(sec.values, s + 1);
      cand = ns === undefined ? new Date(y, mo, da, h, mi + 1) : new Date(y, mo, da, h, mi, ns);
    } else {
      out.push(new Date(d.getTime()));
      cand = new Date(d.getTime() + 1000);
    }
    // DST can map a wall-clock time backwards; always move forward
    if (cand.getTime() <= d.getTime()) cand = new Date(d.getTime() + 60000 - (d.getTime() % 60000));
    d = cand;
  }
  return out;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Human summary of the values a field allows, e.g. "every", "0, 15, 30, 45", "Mon–Fri". */
export function describeValues(fl: CronField): string {
  const full = fl.max - fl.min + 1;
  if (fl.values.length === full) return fl.star ? "every" : "every (all values)";
  const label = (v: number) => (fl.key === "month" ? MONTH_NAMES[v - 1] : fl.key === "dow" ? DAY_NAMES[v] : String(v));
  // compress consecutive runs of 3+ into ranges
  const parts: string[] = [];
  const vs = fl.values;
  for (let i = 0; i < vs.length; ) {
    let j = i;
    while (j + 1 < vs.length && vs[j + 1] === vs[j] + 1) j++;
    if (j - i >= 2) parts.push(`${label(vs[i])}–${label(vs[j])}`);
    else for (let k = i; k <= j; k++) parts.push(label(vs[k]));
    i = j + 1;
  }
  return parts.join(", ");
}

export const PRESETS: { label: string; expr: string }[] = [
  { label: "Every minute", expr: "* * * * *" },
  { label: "Every 5 min", expr: "*/5 * * * *" },
  { label: "Hourly", expr: "0 * * * *" },
  { label: "Daily 03:00", expr: "0 3 * * *" },
  { label: "Mon 09:00", expr: "0 9 * * 1" },
  { label: "Monthly 1st", expr: "0 0 1 * *" },
  { label: "Weekdays 08:30", expr: "30 8 * * 1-5" },
];
