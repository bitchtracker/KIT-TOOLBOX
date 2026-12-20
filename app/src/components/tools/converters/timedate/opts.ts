import { allCities } from "../../../../lib/tzcities";
import { isValidZone, localZone, resolveZone, type ZoneRef } from "../../../../lib/timedate";
import { HOLIDAY_REGIONS } from "../../../../lib/holidays";

export type Tab = "convert" | "clock" | "planner" | "calc" | "info";

export interface Opts {
  tab: Tab;
  h12: boolean;
  pinned: ZoneRef[];
  convertText: string;
  convertTargets: ZoneRef[];
  plannerZones: ZoneRef[];
  workStart: number;
  workEnd: number;
  /** holiday region id ("" = weekends only) */
  holiday: string;
  calcFrom: string;
  calcTo: string;
  calcExpr: string;
  infoDate: string;
}

const named = (name: string): ZoneRef | null => {
  const r = resolveZone(name);
  return r ? { zone: r.zone, label: r.label, country: r.country ?? allCities().find((c) => c.name === r.label && c.zone === r.zone)?.country } : null;
};
const defaultCities = (...names: string[]) => names.map(named).filter((x): x is ZoneRef => !!x);

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : d);
const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
function zones(v: unknown, d: ZoneRef[]): ZoneRef[] {
  if (!Array.isArray(v)) return d;
  return v
    .filter((z) => z && typeof z.zone === "string" && typeof z.label === "string" && isValidZone(z.zone))
    .map((z) => ({ zone: z.zone as string, label: z.label as string, ...(typeof z.country === "string" ? { country: z.country as string } : {}) }));
}

export function loadOpts(saved: Record<string, any> | undefined): Opts {
  const s = saved ?? {};
  const local = localZone();
  const ws = num(s.workStart, 0, 23, 9);
  const we = num(s.workEnd, 1, 24, 17);
  const year = new Date().getFullYear() + 1;
  return {
    tab: ["convert", "clock", "planner", "calc", "info"].includes(s.tab) ? s.tab : "convert",
    h12: s.h12 === true,
    pinned: zones(s.pinned, defaultCities("New York", "London", "Tokyo", "Sydney")),
    convertText: str(s.convertText, "15:00 Berlin in Tokyo"),
    convertTargets: zones(s.convertTargets, defaultCities("New York", "London", "Tokyo")),
    plannerZones: zones(s.plannerZones, [{ zone: local, label: "Local time" }, ...defaultCities("New York", "Tokyo")]),
    workStart: ws,
    workEnd: we > ws ? we : Math.min(24, ws + 1),
    holiday: HOLIDAY_REGIONS.some((r) => r.id === s.holiday) ? s.holiday : "",
    calcFrom: str(s.calcFrom, "today"),
    calcTo: str(s.calcTo, `${year}-01-01`),
    calcExpr: str(s.calcExpr, "today + 90 days"),
    infoDate: str(s.infoDate, "today"),
  };
}
