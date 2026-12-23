// Regex tester evaluation. It runs inside a worker (see regex.worker.ts) so a catastrophic pattern can be stopped.
// Erasable TypeScript only (runs in plain Node for the unit test).

export interface RegexRequest { pattern: string; flags: string; text: string; replace: string; withReplace: boolean; max: number }
export interface RegexMatch { index: number; text: string; groups: (string | undefined)[]; named: Record<string, string | undefined> | null }
export interface RegexResult { matches: RegexMatch[]; replaced: string }

/** Matches (plain, cloneable objects) and, when asked, the replaced text. `flags` must already contain "g" when all matches are wanted. */
export function evalRegex(r: RegexRequest): RegexResult {
  const re = new RegExp(r.pattern, r.flags.includes("g") ? r.flags : r.flags + "g");
  const global = r.flags.includes("g");
  const matches: RegexMatch[] = [];
  let m: RegExpExecArray | null;
  while (r.text && (m = re.exec(r.text)) && matches.length < r.max) {
    matches.push({ index: m.index, text: m[0], groups: m.slice(1), named: m.groups ? { ...m.groups } : null });
    if (m[0] === "") re.lastIndex++;
    if (!global) break;
  }
  const replaced = r.withReplace ? r.text.replace(new RegExp(r.pattern, r.flags), r.replace) : "";
  return { matches, replaced };
}
