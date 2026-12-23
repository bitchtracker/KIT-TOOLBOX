// Duplicate finder grouping. Erasable TypeScript only (runs in plain Node for the unit test).

export interface DupFile { path: string; size: number }

/** Case-insensitive, separator-agnostic identity of a Windows path (the same file reached through overlapping folders). */
export const pathKey = (p: string): string => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();

/**
 * Files that could have a twin: each physical path once (overlapping folders list it twice), at least `minBytes`,
 * and sharing their size with another file. Grouping pushes into one array per size, so it stays linear.
 */
export function sizeCandidates<T extends DupFile>(all: T[], minBytes: number): T[] {
  const seen = new Set<string>();
  const bySize = new Map<number, T[]>();
  for (const f of all) {
    if (f.size < minBytes) continue;
    const k = pathKey(f.path);
    if (seen.has(k)) continue;
    seen.add(k);
    const g = bySize.get(f.size);
    if (g) g.push(f);
    else bySize.set(f.size, [f]);
  }
  const out: T[] = [];
  for (const g of bySize.values()) if (g.length > 1) for (const f of g) out.push(f);
  return out;
}
