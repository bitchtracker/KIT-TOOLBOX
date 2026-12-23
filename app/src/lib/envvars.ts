// Environment Variables editor: pure helpers (unit-tested in scripts/unit/envvars.test.ts).

export interface EnvVar { name: string; value: string; expand: boolean }
export interface EnvChange { name: string; value: string | null; expand: boolean }
export interface EnvSnapshot { version: number; created_ms: number; reason: string; user: EnvVar[]; system: EnvVar[] }
export type Scope = "user" | "system";

/** Length thresholds (UTF-16 characters):
 *  - 32,767: hard maximum for one variable value (Windows refuses longer values).
 *  - 8,191: maximum cmd.exe command line; an expanded PATH beyond this breaks `set`/`path` in cmd and
 *    scripts that echo it.
 *  - 2,047: older tools and installers (and some MAX_PATH-era APIs) only read about 2 KB of PATH and
 *    silently truncate the rest; `setx` even truncates at 1,024.
 */
export const LIMITS = { max: 32767, cmd: 8191, legacy: 2047, name: 16383 } as const;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** Why `name` cannot be a variable name (empty string = fine). Control characters would break the .reg text. */
export function nameProblem(name: string): string {
  const n = name.trim();
  if (!n) return "Enter a name";
  if (n.includes("=")) return "Names cannot contain “=”";
  if (CONTROL_CHARS.test(name)) return "Names cannot contain line breaks or other control characters";
  if (n.length > LIMITS.name) return `Names can have at most ${LIMITS.name} characters`;
  return "";
}

/** Variables that are `;`-separated lists by convention even when they hold a single entry. */
const LIST_NAMES = new Set(["path", "pathext", "psmodulepath", "include", "lib", "libpath", "classpath", "pythonpath"]);

export function splitList(value: string): string[] {
  return value.split(";").map((s) => s.trim()).filter((s) => s !== "");
}

export function joinList(entries: string[]): string {
  return entries.map((s) => s.trim()).filter((s) => s !== "").join(";");
}

export function isListVar(name: string, value: string): boolean {
  return LIST_NAMES.has(name.toLowerCase()) || splitList(value).length > 1;
}

/** New values containing `%` default to REG_EXPAND_SZ. */
export function defaultExpand(value: string): boolean {
  return value.includes("%");
}

/** Case-insensitive lookup map (Windows variable names are case-insensitive). Later maps win. */
export function envMap(...sources: (Record<string, string> | EnvVar[])[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const s of sources) {
    if (Array.isArray(s)) for (const v of s) m.set(v.name.toLowerCase(), v.value);
    else for (const [k, v] of Object.entries(s)) m.set(k.toLowerCase(), v);
  }
  return m;
}

/** One expansion pass like ExpandEnvironmentStrings: known `%VAR%` replaced, unknown ones kept. */
export function expandVars(value: string, map: Map<string, string>): { text: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const text = value.replace(/%([^%;=]+)%/g, (all, name: string) => {
    const v = map.get(name.toLowerCase());
    if (v === undefined) {
      if (!unresolved.includes(name)) unresolved.push(name);
      return all;
    }
    return v;
  });
  return { text, unresolved };
}

/** Comparison key for a list entry: expanded, unquoted, lower-case, no trailing slashes, `/`→`\`. */
export function entryKey(entry: string, map?: Map<string, string>): string {
  let s = entry.trim().replace(/^"(.*)"$/, "$1");
  if (map) s = expandVars(s, map).text;
  s = s.replace(/\//g, "\\").toLowerCase();
  while (s.length > 1 && s.endsWith("\\") && !/^[a-z]:\\$/.test(s)) s = s.slice(0, -1);
  return s;
}

/** For every entry that repeats an earlier one: index → index of the first occurrence. */
export function findDuplicates(entries: string[], map?: Map<string, string>): Map<number, number> {
  const seen = new Map<string, number>();
  const dup = new Map<number, number>();
  entries.forEach((e, i) => {
    const k = entryKey(e, map);
    if (!k) return;
    const first = seen.get(k);
    if (first === undefined) seen.set(k, i);
    else dup.set(i, first);
  });
  return dup;
}

export function removeDuplicates(entries: string[], map?: Map<string, string>): string[] {
  const d = findDuplicates(entries, map);
  return entries.filter((_, i) => !d.has(i));
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list.slice();
  const out = list.slice();
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

export interface LengthWarning { level: "error" | "warn" | "info"; message: string }

/** Warnings for one value (raw) and its expanded form. */
export function lengthWarnings(raw: string, expanded = raw): LengthWarning[] {
  const out: LengthWarning[] = [];
  const n = raw.length;
  const e = expanded.length;
  const fmt = (x: number) => x.toLocaleString("en-US");
  if (n > LIMITS.max) out.push({ level: "error", message: `${fmt(n)} characters — Windows allows at most ${fmt(LIMITS.max)}; this value cannot be saved.` });
  else if (n > LIMITS.max * 0.9) out.push({ level: "warn", message: `${fmt(n)} characters — close to the ${fmt(LIMITS.max)} maximum.` });
  if (e > LIMITS.cmd) out.push({ level: "warn", message: `Expanded length ${fmt(e)} exceeds the ${fmt(LIMITS.cmd)}-character cmd.exe command-line limit; cmd scripts may fail.` });
  else if (e > LIMITS.legacy) out.push({ level: "info", message: `Expanded length ${fmt(e)} is over ${fmt(LIMITS.legacy)}; some older tools and installers only read the first ~2 KB.` });
  return out;
}

export interface VarDiff { scope: Scope; name: string; kind: "added" | "removed" | "changed"; before?: EnvVar; after?: EnvVar }

function diffScope(scope: Scope, a: EnvVar[], b: EnvVar[]): VarDiff[] {
  const out: VarDiff[] = [];
  const am = new Map(a.map((v) => [v.name.toLowerCase(), v]));
  const bm = new Map(b.map((v) => [v.name.toLowerCase(), v]));
  for (const [k, after] of bm) {
    const before = am.get(k);
    if (!before) out.push({ scope, name: after.name, kind: "added", after });
    else if (before.value !== after.value || before.expand !== after.expand) out.push({ scope, name: after.name, kind: "changed", before, after });
  }
  for (const [k, before] of am) if (!bm.has(k)) out.push({ scope, name: before.name, kind: "removed", before });
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

/** What changes when going from snapshot `from` to snapshot `to`. */
export function diffSnapshots(from: Pick<EnvSnapshot, "user" | "system">, to: Pick<EnvSnapshot, "user" | "system">): VarDiff[] {
  return [...diffScope("user", from.user, to.user), ...diffScope("system", from.system, to.system)];
}

/** Registry changes that turn `current` into `target` for one scope. */
export function changesFor(current: EnvVar[], target: EnvVar[]): EnvChange[] {
  return diffScope("user", current, target).map((d) =>
    d.kind === "removed" ? { name: d.name, value: null, expand: false } : { name: d.name, value: d.after!.value, expand: d.after!.expand },
  );
}

export const EXPORT_KIND = "kit-env-export";

export function exportJson(s: Pick<EnvSnapshot, "user" | "system">, now = Date.now()): string {
  return JSON.stringify({ kind: EXPORT_KIND, version: 1, created_ms: now, user: s.user, system: s.system }, null, 2);
}

/** Validates an export (or a backup file). Missing scopes are left out of the result (= unchanged). */
export function parseImport(text: string): { ok: true; user?: EnvVar[]; system?: EnvVar[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "This file is not valid JSON." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, error: "This is not a Kit environment export." };
  const j = parsed as Record<string, unknown>;
  if (j.kind !== undefined && j.kind !== EXPORT_KIND) return { ok: false, error: "This is not a Kit environment export." };
  if (j.user === undefined && j.system === undefined) return { ok: false, error: "The file contains no User or System variables." };
  const res: { ok: true; user?: EnvVar[]; system?: EnvVar[] } = { ok: true };
  for (const scope of ["user", "system"] as const) {
    const list = j[scope];
    if (list === undefined) continue;
    if (!Array.isArray(list)) return { ok: false, error: `“${scope}” must be a list.` };
    const seen = new Set<string>();
    const vars: EnvVar[] = [];
    for (const [i, item] of (list as unknown[]).entries()) {
      const v = (item && typeof item === "object" ? item : {}) as { name?: unknown; value?: unknown; expand?: unknown };
      if (typeof v.name !== "string" || typeof v.value !== "string") return { ok: false, error: `${scope} entry ${i + 1} needs a text “name” and “value”.` };
      const name = v.name.trim();
      if (nameProblem(v.name)) return { ok: false, error: `${scope} entry ${i + 1}: “${JSON.stringify(v.name).slice(1, -1)}” is not a valid variable name.` };
      if (v.value.includes("\0")) return { ok: false, error: `${scope} variable ${name} contains an invalid character.` };
      if (v.value.length > LIMITS.max) return { ok: false, error: `${scope} variable ${name} is longer than ${LIMITS.max} characters.` };
      if (seen.has(name.toLowerCase())) return { ok: false, error: `${scope} variable ${name} appears twice.` };
      seen.add(name.toLowerCase());
      vars.push({ name, value: v.value, expand: typeof v.expand === "boolean" ? v.expand : defaultExpand(v.value) });
    }
    res[scope] = vars;
  }
  return res;
}

export function validName(name: string): string {
  return nameProblem(name);
}
