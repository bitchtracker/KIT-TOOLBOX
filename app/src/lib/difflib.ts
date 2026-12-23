// Diff tool computation. It runs inside a worker (see diff.worker.ts): character diffs of large texts are slow.
// Erasable TypeScript only (runs in plain Node for the unit test).
import { diffArrays, diffWordsWithSpace, diffChars, createTwoFilesPatch } from "diff";

export type DiffMode = "lines" | "words" | "chars";
export interface Part { value: string; added?: boolean; removed?: boolean; count?: number }
export interface DiffRequest { a: string; b: string; mode: DiffMode; ignoreWs: boolean; ignoreCase: boolean }
export interface PatchRequest { a: string; b: string; aName: string; bName: string }

const nl = (s: string) => s.replace(/\r\n?/g, "\n");

/** Line-level parts built from the original lines; `equal` only decides which lines count as the same. */
function lineParts(A: string, B: string, equal: (x: string, y: string) => boolean): Part[] {
  const al = A.split("\n"), bl = B.split("\n");
  const join = (arr: string[], start: number, n: number) => arr.slice(start, start + n).join("\n");
  const out: Part[] = [];
  let ia = 0, ib = 0;
  for (const ch of diffArrays(al, bl, { comparator: equal })) {
    const n = ch.value.length;
    if (!n) continue;
    if (ch.added) { out.push({ value: join(bl, ib, n), added: true, count: n }); ib += n; }
    else if (ch.removed) { out.push({ value: join(al, ia, n), removed: true, count: n }); ia += n; }
    else { out.push({ value: join(al, ia, n), count: n }); ia += n; ib += n; }
  }
  return out;
}

export function computeDiff(r: DiffRequest): Part[] {
  if (!r.a && !r.b) return [];
  if (r.mode === "lines") {
    // Ignore case / spacing only decides which lines count as equal; the output is always the original text.
    const norm = (l: string) => {
      let x = r.ignoreWs ? l.trim().replace(/\s+/g, " ") : l;
      if (r.ignoreCase) x = x.toLowerCase();
      return x;
    };
    const ignore = r.ignoreWs || r.ignoreCase;
    return lineParts(nl(r.a), nl(r.b), (x, y) => x === y || (ignore && norm(x) === norm(y)));
  }
  // words / characters: no normalisation, so the display is the original text
  return (r.mode === "words" ? diffWordsWithSpace(r.a, r.b) : diffChars(r.a, r.b)).map((p) => ({ value: p.value, added: p.added, removed: p.removed }));
}

export function computePatch(r: PatchRequest): string {
  return createTwoFilesPatch(r.aName, r.bName, nl(r.a), nl(r.b), "", "", { context: 3 });
}
