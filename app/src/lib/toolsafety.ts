// Pure safety helpers shared by the tools (no app imports, unit-testable with plain node).

/** Escape `%` in a folder path so ffmpeg's image2 muxer (printf-style patterns) takes it literally. */
export const imageSeqPattern = (dir: string, fileName: string) => `${dir.replace(/%/g, "%%")}\\${fileName}`;

/** Raw yuv420p frames held by ffmpeg's `reverse` filter, in bytes (an estimate). */
export function reverseMemoryBytes(p: { duration: number; fps: number; width: number; height: number }) {
  const fps = p.fps > 0 ? p.fps : 30;
  return Math.max(0, p.duration) * fps * p.width * p.height * 1.5;
}

export const REVERSE_LIMIT_BYTES = 2 * 1024 ** 3;

/** Error message when reversing this clip would need too much memory, else null. */
export function reverseProblem(p: { duration: number; fps: number; width: number; height: number }, limit = REVERSE_LIMIT_BYTES): string | null {
  const need = reverseMemoryBytes(p);
  if (need <= limit) return null;
  const gb = (need / 1024 ** 3).toFixed(1);
  return `Reversing needs about ${gb} GB of memory for this clip (it is held in memory as raw frames). Cut it shorter or lower the resolution first.`;
}

/** Total unpacked size from the footer of `7z l` (`<date> <size> <packed> N files, M folders`); null when there is no footer. Only the last lines of the output are needed. */
export function sevenZipTotalSize(listing: string): number | null {
  let total: number | null = null;
  for (const m of listing.matchAll(/(?<=\s)(\d+)\s+(?:\d+\s+)?\d+ files?\b/g)) total = Number(m[1]);
  return total;
}

const GiB = 1024 ** 3;

/** Why unpacking `total` bytes of an archive of `archiveSize` bytes should be refused, or null. `free` = free bytes on the target drive when known. */
export function unpackProblem(total: number, archiveSize: number, free?: number): string | null {
  const gb = (n: number) => (n / GiB).toFixed(1);
  if (free !== undefined && total > Math.max(0, free - GiB)) {
    return `This archive unpacks to ${gb(total)} GB but only ${gb(free)} GB are free on the drive (1 GB is kept in reserve).`;
  }
  if (total > 10 * GiB && archiveSize > 0 && total / archiveSize > 1000) {
    return `This archive unpacks to ${gb(total)} GB from ${gb(archiveSize)} GB, a ratio typical of a zip bomb. It was not unpacked.`;
  }
  return null;
}

/** Drive root ("C:\") of an absolute Windows path, lower-cased; null for UNC/relative paths. */
export const driveOf = (p: string) => (/^[A-Za-z]:[\\/]/.test(p) ? `${p[0].toLowerCase()}:\\` : null);

const norm = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const inside = (child: string, dir: string) => child === dir || child.startsWith(`${dir}\\`);

/** Paths created for a failed/cancelled unit that are not (and do not contain, or lie inside) a registered result. */
export function partialsToClean(owned: string[], outputs: string[]): string[] {
  const outs = outputs.map(norm);
  const seen = new Set<string>();
  const res: string[] = [];
  for (const o of owned) {
    const n = norm(o);
    if (seen.has(n)) continue;
    seen.add(n);
    if (outs.some((x) => inside(x, n) || inside(n, x))) continue;
    res.push(o);
  }
  return res;
}
