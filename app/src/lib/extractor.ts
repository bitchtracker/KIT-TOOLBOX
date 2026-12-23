// Pure extraction logic for the Extractor tool (no DOM, no Svelte; runnable under node).

export type Kind = "email" | "url" | "ipv4" | "ipv6" | "phone" | "hashtag" | "mention" | "number" | "date" | "color" | "mac" | "card";

export const KINDS: { id: Kind; label: string }[] = [
  { id: "email", label: "Emails" },
  { id: "url", label: "URLs" },
  { id: "ipv4", label: "IPv4" },
  { id: "ipv6", label: "IPv6" },
  { id: "phone", label: "Phone numbers" },
  { id: "hashtag", label: "Hashtags" },
  { id: "mention", label: "@mentions" },
  { id: "number", label: "Numbers" },
  { id: "date", label: "Dates" },
  { id: "color", label: "Hex colors" },
  { id: "mac", label: "MAC addresses" },
  { id: "card", label: "Card numbers" },
];

export interface ExtractOptions {
  unique: boolean;
  sort: boolean;
  maskCards: boolean;
}

export interface Group {
  kind: Kind;
  label: string;
  values: string[];
}

const OCT = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_RE = new RegExp(`(?<![\\d.])(?:${OCT}\\.){3}${OCT}(?![\\d]|\\.\\d)`, "g");
const IPV4_FULL = new RegExp(`^(?:${OCT}\\.){3}${OCT}$`);

export function isIPv4(s: string): boolean {
  return IPV4_FULL.test(s);
}

export function isIPv6(s: string): boolean {
  if (!s.includes(":") || !/[0-9a-f]/i.test(s)) return false;
  let str = s;
  let tailGroups = 0;
  const lastColon = str.lastIndexOf(":");
  const tail = str.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (!isIPv4(tail)) return false;
    str = str.slice(0, lastColon + 1) + "0:0";
    tailGroups = 0;
  }
  const parts = str.split("::");
  if (parts.length > 2) return false;
  const grp = (p: string) => (p === "" ? [] : p.split(":"));
  const head = grp(parts[0]);
  const rest = parts.length === 2 ? grp(parts[1]) : [];
  const all = [...head, ...rest];
  if (!all.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return false;
  const n = all.length + tailGroups;
  return parts.length === 2 ? n <= 7 : n === 8;
}

export function luhn(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

export function maskCard(digits: string): string {
  const d = digits.replace(/\D/g, "");
  if (d.length <= 4) return d;
  const hidden = "•".repeat(d.length - 4);
  const parts: string[] = [];
  for (let i = 0; i < hidden.length; i += 4) parts.push(hidden.slice(i, i + 4));
  parts.push(d.slice(-4));
  return parts.join(" ");
}

function validDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= days;
}

const URL_TAIL = ".,;:!?'\"]}>";
/** Drop trailing punctuation, then unbalanced ")" (one pass: the parentheses are counted once). */
const trimUrl = (u: string) => {
  const stripTail = (e: number) => {
    while (e > 0 && URL_TAIL.includes(u[e - 1])) e--;
    return e;
  };
  let end = stripTail(u.length);
  let open = 0, close = 0;
  for (let i = 0; i < end; i++) {
    if (u[i] === "(") open++;
    else if (u[i] === ")") close++;
  }
  while (end > 0 && u[end - 1] === ")" && open < close) {
    close--;
    end = stripTail(end - 1);
  }
  return u.slice(0, end);
};

const all = (re: RegExp, text: string) => Array.from(text.matchAll(re), (m) => m);
const isHexColorBody = (s: string) => /^[0-9a-f]+$/i.test(s) && [3, 4, 6, 8].includes(s.length);

const DATE_ISO = /(?<![\d])(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\d])/g;
const DATE_DE = /(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})(?![\d])/g;
const DATE_US = /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d])/g;

function findDates(text: string): string[] {
  const hits: { i: number; v: string }[] = [];
  for (const m of all(DATE_ISO, text)) if (validDate(+m[1], +m[2], +m[3])) hits.push({ i: m.index ?? 0, v: m[0] });
  for (const m of all(DATE_DE, text)) if (validDate(+m[3], +m[2], +m[1])) hits.push({ i: m.index ?? 0, v: m[0] });
  for (const m of all(DATE_US, text)) if (validDate(+m[3], +m[1], +m[2])) hits.push({ i: m.index ?? 0, v: m[0] });
  return hits.sort((a, b) => a.i - b.i).map((h) => h.v);
}

function findCards(text: string): string[] {
  const out: string[] = [];
  for (const m of all(/(?<![\d])(?:\d[ -]?){12,18}\d(?![\d])/g, text)) {
    const d = m[0].replace(/\D/g, "");
    if (d.length >= 13 && d.length <= 19 && luhn(d) && !/^(\d)\1+$/.test(d)) out.push(d);
  }
  return out;
}

const PHONE_RUN_MAX = 60;

function findPhones(text: string): string[] {
  const out: string[] = [];
  // The run is capped: with an open-ended {5,} the look-ahead rescans the whole run for every backtrack step.
  const re = new RegExp(`(?<![\\w+.\\/:-])(?:\\+|00)?\\(?\\d[\\d \\t().\\/-]{5,${PHONE_RUN_MAX}}\\d(?![\\w.\\/:-]*\\w)`, "g");
  let deadUntil = 0; // a run longer than any phone number: nothing inside it counts
  for (const m of all(re, text)) {
    const at = m.index ?? 0;
    if (at < deadUntil) continue;
    if (m[0].length > PHONE_RUN_MAX) {
      let e = at + m[0].length;
      while (e < text.length && /[\d \t().\/-]/.test(text[e])) e++;
      deadUntil = e;
      continue;
    }
    const raw = m[0].trim();
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) continue;
    const intl = /^(\+|00)/.test(raw);
    const hasSep = /[ \t().\/-]/.test(raw);
    if (!intl && !hasSep && !raw.startsWith("0")) continue; // plain long numbers are numbers, not phones
    if (isIPv4(raw) || /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(raw) || /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(raw) || /^\d{4}-\d{2}-\d{2}/.test(raw)) continue;
    if (/^\d+\.\d+$/.test(raw)) continue; // decimal number
    if (!intl && digits.length >= 13 && luhn(digits)) continue; // card-like
    if ((raw.match(/\(/g)?.length ?? 0) !== (raw.match(/\)/g)?.length ?? 0)) continue;
    out.push(raw);
  }
  return out;
}

function findKind(kind: Kind, text: string, colorSelected = true): string[] {
  switch (kind) {
    case "email":
      return all(/(?<![\w.%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}(?![\w-])/g, text).map((m) => m[0]);
    case "url":
      return all(/\b(?:(?:https?|ftp):\/\/|www\.)[^\s<>"'`]+/gi, text)
        .map((m) => trimUrl(m[0]))
        .filter((u) => !/^(?:(?:https?|ftp):\/\/|www\.)$/i.test(u));
    case "ipv4":
      return all(IPV4_RE, text).map((m) => m[0]);
    case "ipv6":
      return all(/(?<![0-9A-Za-z:.])(?:[0-9A-Fa-f]{0,4}:){2,7}(?:[0-9A-Fa-f]{0,4}|(?:\d{1,3}\.){3}\d{1,3})(?![0-9A-Za-z:])/g, text)
        .map((m) => m[0])
        .filter(isIPv6);
    case "phone":
      return findPhones(text);
    case "hashtag":
      return all(/(?<![\p{L}\p{N}_&#\/])#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu, text)
        .filter((m) => !colorSelected || !isHexColorBody(m[1])) // #cafe only yields to the colour kind when that kind is wanted
        .map((m) => m[0]);
    case "mention":
      return all(/(?<![\w.@])@([A-Za-z0-9_](?:[A-Za-z0-9_.]*[A-Za-z0-9_])?)(?![\w@])/g, text).map((m) => m[0]);
    case "number":
      return all(/(?<![\p{L}\p{N}_.,])-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][-+]?\d+)?(?![\p{L}\p{N}_]|[.,]\d)/gu, text).map((m) => m[0]);
    case "date":
      return findDates(text);
    case "color":
      return all(/(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w])/g, text).map((m) => m[0]);
    case "mac":
      return all(/(?<![0-9A-Fa-f:.-])(?:[0-9A-Fa-f]{2}([:-])(?:[0-9A-Fa-f]{2}\1){4}[0-9A-Fa-f]{2}|[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4}\.[0-9A-Fa-f]{4})(?![0-9A-Fa-f:.-])/g, text).map((m) => m[0]);
    case "card":
      return findCards(text);
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function extract(text: string, kinds: Kind[], o: ExtractOptions): Group[] {
  if (!text) return [];
  const groups: Group[] = [];
  for (const k of KINDS) {
    if (!kinds.includes(k.id)) continue;
    let values: string[];
    try {
      values = findKind(k.id, text, kinds.includes("color"));
    } catch {
      values = [];
    }
    if (o.unique) {
      const seen = new Set<string>();
      values = values.filter((v) => {
        const key = k.id === "email" || k.id === "url" || k.id === "ipv6" || k.id === "mac" || k.id === "color" ? v.toLowerCase() : v;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    if (o.sort) values = [...values].sort((a, b) => collator.compare(a, b));
    if (k.id === "card" && o.maskCards) values = values.map(maskCard);
    groups.push({ kind: k.id, label: k.label, values });
  }
  return groups;
}

export function groupsToText(groups: Group[]): string {
  return groups
    .filter((g) => g.values.length)
    .map((g) => `# ${g.label} (${g.values.length})\n${g.values.join("\n")}`)
    .join("\n\n");
}

const csvCell = (s: string) => {
  // quoting alone doesn't stop spreadsheets from evaluating a cell: prefix formulas with an apostrophe
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",\r\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function groupsToCsv(groups: Group[]): string {
  const rows = ["kind,value"];
  for (const g of groups) for (const v of g.values) rows.push(`${g.kind},${csvCell(v)}`);
  return rows.join("\r\n");
}
