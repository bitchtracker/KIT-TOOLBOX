// Headless entries (Phase 6E): the text, developer and converter tools an agent can call without a person.
// They use the same library functions as the tool screens (unit tables, data converter, cron/CIDR parsers, line
// processing, code formatter, base converter). A few tools whose logic is a single web-API call in their screen
// (Base64, URL encoding, UUIDs, passwords, JWT, timestamps, case, word count) have the same call here.
// Nothing here touches files or the network. Pure logic, runnable under node.
import { formatCode, LANGS, type CodeLang } from "../codefmt.ts";
import { FORMATS, convertData, type DataFormat } from "../dataconv.ts";
import { parseCidr, netInfo } from "../cidr.ts";
import { nextRuns, parseCron } from "../cron.ts";
import { parseBig, toBase } from "../numbase.ts";
import { defaultOptions, processLines, type SortMode } from "../textlines.ts";
import { UNIT_CATS, convert as convertUnits, formatNum } from "../units.ts";

export const MCP_TOOL_HINT = "Text and developer tools answer directly; file tools return the paths of the files they created.";

export interface HeadlessResult {
  text: string;
  data?: Record<string, unknown>;
}

export interface Headless {
  id: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<HeadlessResult> | HeadlessResult;
}

export class HeadlessError extends Error {}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string, extra: Record<string, unknown> = {}) => ({ type: "string", description, ...extra });

function need(a: Record<string, unknown>, key: string, max = 2_000_000): string {
  const v = a[key];
  if (typeof v !== "string") throw new HeadlessError(`"${key}" must be text.`);
  if (v.length > max) throw new HeadlessError(`"${key}" is too long (at most ${max} characters).`);
  return v;
}
function pick<T extends string>(a: Record<string, unknown>, key: string, allowed: readonly T[], d: T): T {
  const v = a[key];
  if (v === undefined) return d;
  if (typeof v !== "string" || !allowed.includes(v as T)) throw new HeadlessError(`"${key}" must be one of: ${allowed.join(", ")}.`);
  return v as T;
}
function int(a: Record<string, unknown>, key: string, d: number, lo: number, hi: number): number {
  const v = a[key];
  if (v === undefined) return d;
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw new HeadlessError(`"${key}" must be a whole number from ${lo} to ${hi}.`);
  return v;
}
function bool(a: Record<string, unknown>, key: string, d: boolean): boolean {
  const v = a[key];
  if (v === undefined) return d;
  if (typeof v !== "boolean") throw new HeadlessError(`"${key}" must be true or false.`);
  return v;
}

const utf8 = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));

const words = (s: string) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const CASES = ["upper", "lower", "title", "sentence", "camel", "pascal", "snake", "kebab", "constant"] as const;
function convertCase(s: string, mode: (typeof CASES)[number]): string {
  const w = () => words(s).map((x) => x.toLowerCase());
  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  switch (mode) {
    case "upper": return s.toUpperCase();
    case "lower": return s.toLowerCase();
    case "title": return s.toLowerCase().replace(/(^|[\s\-_(])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase());
    case "sentence": return s.toLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase());
    case "camel": return w().map((x, i) => (i ? cap(x) : x)).join("");
    case "pascal": return w().map(cap).join("");
    case "snake": return w().join("_");
    case "kebab": return w().join("-");
    case "constant": return w().join("_").toUpperCase();
  }
}

const SORTS: SortMode[] = ["none", "az", "za", "natural", "length", "length-desc"];
const CODE_LANGS = LANGS.map((l) => l.id);

function iso(ms: number) {
  return new Date(ms).toISOString();
}

export const HEADLESS: Headless[] = [
  {
    id: "unit-converter",
    description: "Convert a value between units (length, mass, temperature, volume, speed, data size, time, energy, …). Use the unit ids: for example category \"length\", from \"km\", to \"mi\".",
    inputSchema: obj({
      value: { type: "number", description: "The number to convert" },
      category: str("Category id", { enum: UNIT_CATS.map((c) => c.id) }),
      from: str("Unit id in that category (for example m, km, ft, kg, lb, c, f, gb, gib, mph)"),
      to: str("Unit id to convert to"),
    }, ["value", "category", "from", "to"]),
    run(a) {
      const cat = UNIT_CATS.find((c) => c.id === a.category);
      if (!cat) throw new HeadlessError(`Unknown category. Use one of: ${UNIT_CATS.map((c) => c.id).join(", ")}.`);
      const ids = cat.units.map((u) => u.id);
      for (const k of ["from", "to"] as const) if (typeof a[k] !== "string" || !ids.includes(a[k] as string)) throw new HeadlessError(`"${k}" must be one of: ${ids.join(", ")}.`);
      if (typeof a.value !== "number" || !Number.isFinite(a.value)) throw new HeadlessError("\"value\" must be a number.");
      const r = convertUnits(a.value, cat.id, a.from as string, a.to as string);
      return { text: `${formatNum(a.value)} ${a.from} = ${formatNum(r)} ${a.to}`, data: { value: r, from: a.from, to: a.to, category: cat.id } };
    },
  },
  {
    id: "data-converter",
    description: "Convert structured data between JSON, YAML, XML and TOML.",
    inputSchema: obj({
      text: str("The data to convert"),
      from: str("Source format", { enum: ["auto", ...FORMATS], default: "auto" }),
      to: str("Target format", { enum: [...FORMATS] }),
      indent: { type: "integer", enum: [2, 4], default: 2 },
      sort_keys: { type: "boolean", default: false },
    }, ["text", "to"]),
    run(a) {
      const r = convertData(need(a, "text"), pick(a, "from", ["auto", ...FORMATS] as const, "auto"), pick(a, "to", FORMATS, "json") as DataFormat, {
        indent: int(a, "indent", 2, 2, 4) as 2 | 4, sortKeys: bool(a, "sort_keys", false), xmlAttributes: true, rootName: "root", xmlDeclaration: true,
      });
      if (r.error) throw new HeadlessError(r.error);
      return { text: r.out, data: { detected: r.detected } };
    },
  },
  {
    id: "code-formatter",
    description: "Format source code or data (JavaScript, TypeScript, JSON, HTML, CSS, SCSS, Less, XML, YAML, Markdown, SQL).",
    inputSchema: obj({
      code: str("The code to format"),
      language: str("Language", { enum: CODE_LANGS }),
      indent: { description: "Indent width, or \"tab\"", enum: [2, 4, "tab"], default: 2 },
    }, ["code", "language"]),
    async run(a) {
      const lang = pick(a, "language", CODE_LANGS as CodeLang[], "json");
      const ind = a.indent === undefined ? 2 : a.indent;
      if (ind !== 2 && ind !== 4 && ind !== "tab") throw new HeadlessError("\"indent\" must be 2, 4 or \"tab\".");
      try {
        return { text: await formatCode(need(a, "code"), lang, { indent: ind, width: 80, singleQuote: false, dialect: "sql" }) };
      } catch (e) {
        throw new HeadlessError(e instanceof Error ? e.message : String(e));
      }
    },
  },
  {
    id: "text-lines",
    description: "Process the lines of a text: trim, remove empty lines, remove duplicates, sort, reverse, number, join.",
    inputSchema: obj({
      text: str("The text"),
      trim: { type: "boolean", default: false },
      remove_empty: { type: "boolean", default: false },
      dedupe: { type: "boolean", default: false },
      sort: str("Sort order", { enum: SORTS, default: "none" }),
      reverse: { type: "boolean", default: false },
      number: { type: "boolean", default: false },
      join_with: str("Join all lines with this separator (leave out to keep the lines)"),
    }, ["text"]),
    run(a) {
      const o = { ...defaultOptions(), trim: bool(a, "trim", false), removeEmpty: bool(a, "remove_empty", false), dedupe: bool(a, "dedupe", false), sort: pick(a, "sort", SORTS, "none"), reverse: bool(a, "reverse", false), number: bool(a, "number", false) };
      if (a.join_with !== undefined) Object.assign(o, { join: true, joinSep: need(a, "join_with", 100) });
      const r = processLines(need(a, "text"), o);
      if (r.error) throw new HeadlessError(r.error);
      return { text: r.output, data: { lines_in: r.linesIn, lines_out: r.linesOut, duplicates_removed: r.duplicates } };
    },
  },
  {
    id: "number-base",
    description: "Convert an integer between number bases (2–36), for example hex to decimal. Handles very large numbers.",
    inputSchema: obj({ value: str("The number as text, for example ff, 0xff, 1010 or -42"), from_base: { type: "integer", minimum: 2, maximum: 36, default: 10 } }, ["value"]),
    run(a) {
      const p = parseBig(need(a, "value", 10_000), int(a, "from_base", 10, 2, 36));
      if (!p.ok) throw new HeadlessError(p.error);
      const out = { binary: toBase(p.value, 2), octal: toBase(p.value, 8), decimal: toBase(p.value, 10), hex: toBase(p.value, 16) };
      return { text: `bin ${out.binary}\noct ${out.octal}\ndec ${out.decimal}\nhex ${out.hex}`, data: out };
    },
  },
  {
    id: "cron-explainer",
    description: "Check a cron expression (5 or 6 fields, or @daily and friends) and list its next run times.",
    inputSchema: obj({ expression: str("The cron expression"), count: { type: "integer", minimum: 1, maximum: 20, default: 5 }, from: str("ISO date-time to count from (default: now)") }, ["expression"]),
    run(a) {
      const p = parseCron(need(a, "expression", 200));
      if (!p.ok) throw new HeadlessError(p.error);
      if (p.reboot) return { text: "Runs once when the system starts (@reboot).", data: { reboot: true } };
      const from = a.from === undefined ? new Date() : new Date(need(a, "from", 40));
      if (Number.isNaN(from.getTime())) throw new HeadlessError("\"from\" is not a date.");
      const runs = nextRuns(p, from, int(a, "count", 5, 1, 20)).map((d) => d.toISOString());
      return { text: `${p.normalized}\nNext runs (UTC):\n${runs.join("\n")}`, data: { normalized: p.normalized, next_runs: runs } };
    },
  },
  {
    id: "cidr-calculator",
    description: "Calculate an IPv4 or IPv6 network from an address with a prefix or netmask: network, broadcast, first/last host, host count.",
    inputSchema: obj({ network: str("For example 192.168.1.10/24, 10.0.0.0 255.255.0.0 or 2001:db8::/48") }, ["network"]),
    run(a) {
      const p = parseCidr(need(a, "network", 200));
      if (!p.ok) throw new HeadlessError(p.error);
      const i = netInfo(p.value);
      const data = { cidr: i.cidr, network: i.network, broadcast: i.broadcast, netmask: i.netmask, wildcard: i.wildcard, first_host: i.firstHost, last_host: i.lastHost, total_addresses: i.total.toString(), usable_hosts: i.usable.toString(), type: i.type };
      return { text: Object.entries(data).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join("\n"), data };
    },
  },
  {
    id: "base64",
    description: "Encode text to Base64 (or Base64URL), or decode it.",
    inputSchema: obj({ text: str("Text to encode, or the Base64 to decode"), action: str("encode or decode", { enum: ["encode", "decode"] }), url_safe: { type: "boolean", default: false } }, ["text", "action"]),
    run(a) {
      const t = need(a, "text");
      if (pick(a, "action", ["encode", "decode"] as const, "encode") === "encode") {
        let r = b64(utf8.encode(t));
        if (bool(a, "url_safe", false)) r = r.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        return { text: r };
      }
      try {
        return { text: new TextDecoder("utf-8", { fatal: true }).decode(fromB64(t.trim())) };
      } catch {
        throw new HeadlessError("That is not valid Base64 (or it does not contain UTF-8 text).");
      }
    },
  },
  {
    id: "url-encode",
    description: "Percent-encode or decode text for use in a URL.",
    inputSchema: obj({ text: str("The text"), action: str("encode or decode", { enum: ["encode", "decode"] }) }, ["text", "action"]),
    run(a) {
      const t = need(a, "text");
      try {
        return { text: pick(a, "action", ["encode", "decode"] as const, "encode") === "encode" ? encodeURIComponent(t) : decodeURIComponent(t) };
      } catch {
        throw new HeadlessError("That is not valid percent-encoding.");
      }
    },
  },
  {
    id: "uuid-generator",
    description: "Generate random version 4 UUIDs.",
    inputSchema: obj({ count: { type: "integer", minimum: 1, maximum: 100, default: 1 }, uppercase: { type: "boolean", default: false } }),
    run(a) {
      const ids = Array.from({ length: int(a, "count", 1, 1, 100) }, () => crypto.randomUUID()).map((u) => (bool(a, "uppercase", false) ? u.toUpperCase() : u));
      return { text: ids.join("\n"), data: { uuids: ids } };
    },
  },
  {
    id: "password-generator",
    description: "Generate random passwords with the system's secure random generator. The passwords are not logged by Kit.",
    inputSchema: obj({
      length: { type: "integer", minimum: 8, maximum: 128, default: 20 },
      count: { type: "integer", minimum: 1, maximum: 20, default: 1 },
      symbols: { type: "boolean", default: true },
      digits: { type: "boolean", default: true },
      uppercase: { type: "boolean", default: true },
    }),
    run(a) {
      const sets = ["abcdefghijkmnopqrstuvwxyz", ...(bool(a, "uppercase", true) ? ["ABCDEFGHJKLMNPQRSTUVWXYZ"] : []), ...(bool(a, "digits", true) ? ["23456789"] : []), ...(bool(a, "symbols", true) ? ["!@#$%^&*-_=+?"] : [])];
      const all = sets.join("");
      const len = int(a, "length", 20, 8, 128);
      const rnd = (n: number) => {
        const lim = Math.floor(0x100000000 / n) * n;
        for (;;) {
          const x = crypto.getRandomValues(new Uint32Array(1))[0];
          if (x < lim) return x % n;
        }
      };
      const make = () => {
        const chars = sets.map((s) => s[rnd(s.length)]);
        while (chars.length < len) chars.push(all[rnd(all.length)]);
        for (let i = chars.length - 1; i > 0; i--) {
          const j = rnd(i + 1);
          [chars[i], chars[j]] = [chars[j], chars[i]];
        }
        return chars.join("");
      };
      const out = Array.from({ length: int(a, "count", 1, 1, 20) }, make);
      return { text: out.join("\n") };
    },
  },
  {
    id: "json-formatter",
    description: "Validate, pretty-print or minify JSON.",
    inputSchema: obj({ json: str("The JSON text"), action: str("format or minify", { enum: ["format", "minify"], default: "format" }), indent: { type: "integer", enum: [2, 4], default: 2 }, sort_keys: { type: "boolean", default: false } }, ["json"]),
    run(a) {
      let v: unknown;
      try {
        v = JSON.parse(need(a, "json"));
      } catch (e) {
        throw new HeadlessError(`Not valid JSON: ${e instanceof Error ? e.message : e}`);
      }
      if (bool(a, "sort_keys", false)) {
        const sort = (x: unknown): unknown => (Array.isArray(x) ? x.map(sort) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x as object).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0)).map(([k, y]) => [k, sort(y)])) : x);
        v = sort(v);
      }
      return { text: JSON.stringify(v, null, pick(a, "action", ["format", "minify"] as const, "format") === "format" ? int(a, "indent", 2, 2, 4) : undefined) };
    },
  },
  {
    id: "jwt-decoder",
    description: "Decode the header and payload of a JSON Web Token. The signature is NOT verified.",
    inputSchema: obj({ token: str("The JWT (three dot-separated parts)") }, ["token"]),
    run(a) {
      const parts = need(a, "token", 100_000).trim().split(".");
      if (parts.length !== 3) throw new HeadlessError("A JWT has three parts separated by dots.");
      try {
        const dec = (s: string) => JSON.parse(new TextDecoder().decode(fromB64(s)));
        const header = dec(parts[0]);
        const payload = dec(parts[1]);
        const exp = typeof payload.exp === "number" ? iso(payload.exp * 1000) : undefined;
        return { text: `header: ${JSON.stringify(header)}\npayload: ${JSON.stringify(payload)}${exp ? `\nexpires: ${exp}${payload.exp * 1000 < Date.now() ? " (expired)" : ""}` : ""}\nThe signature was not verified.`, data: { header, payload, signature_verified: false } };
      } catch {
        throw new HeadlessError("The header or payload is not Base64URL-encoded JSON.");
      }
    },
  },
  {
    id: "timestamp",
    description: "Convert between Unix timestamps (seconds or milliseconds) and ISO 8601 date-times, or get the current time.",
    inputSchema: obj({ value: str("A Unix timestamp (10 digits = seconds, 13 = milliseconds) or an ISO date-time; leave out for now") }),
    run(a) {
      const t = a.value === undefined ? String(Date.now()) : need(a, "value", 100).trim();
      const ms = /^-?\d+(\.\d+)?$/.test(t) ? (Math.abs(Number(t)) < 1e11 ? Number(t) * 1000 : Number(t)) : Date.parse(t);
      if (!Number.isFinite(ms) || Number.isNaN(new Date(ms).getTime())) throw new HeadlessError("That is not a timestamp or a date.");
      return { text: `${iso(ms)}\nseconds: ${Math.floor(ms / 1000)}\nmilliseconds: ${Math.floor(ms)}`, data: { iso: iso(ms), seconds: Math.floor(ms / 1000), milliseconds: Math.floor(ms) } };
    },
  },
  {
    id: "word-counter",
    description: "Count words, characters, lines and sentences in a text, and estimate the reading time.",
    inputSchema: obj({ text: str("The text") }, ["text"]),
    run(a) {
      const t = need(a, "text", 5_000_000);
      const w = words(t).length;
      const data = { words: w, characters: [...t].length, characters_without_spaces: [...t.replace(/\s/g, "")].length, lines: t === "" ? 0 : t.split(/\r\n|\r|\n/).length, sentences: (t.match(/[.!?]+(\s|$)/g) ?? []).length, reading_minutes: Math.max(1, Math.round(w / 220)) };
      return { text: Object.entries(data).map(([k, v]) => `${k}: ${v}`).join("\n"), data };
    },
  },
  {
    id: "case-converter",
    description: "Change the case of a text: upper, lower, title, sentence, camelCase, PascalCase, snake_case, kebab-case, CONSTANT_CASE.",
    inputSchema: obj({ text: str("The text"), mode: str("Target case", { enum: [...CASES] }) }, ["text", "mode"]),
    run(a) {
      return { text: convertCase(need(a, "text"), pick(a, "mode", CASES, "lower")) };
    },
  },
];
