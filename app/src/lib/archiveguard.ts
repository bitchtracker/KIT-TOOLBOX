// Zip-bomb guard for archive extraction: read the declared sizes from `7z l -slt` and refuse
// archives that would unpack to an absurd amount of data before anything is written to disk.

/** Hard cap on the declared unpacked size of one archive. */
export const MAX_UNPACKED = 200 * 1024 ** 3;
/** Above this unpacked size an extreme compression ratio is treated as a bomb. */
const RATIO_FLOOR = 2 * 1024 ** 3;
const MAX_RATIO = 1000;

/** Sum the `Size = n` lines of the file entries in a `7z l -slt` listing (header block is skipped). */
export function declaredUnpackedSize(listing: string): number {
  const at = listing.search(/^-{5,}\s*$/m);
  if (at < 0) return 0;
  let total = 0;
  for (const m of listing.slice(at).matchAll(/^Size = (\d+)\s*$/gm)) total += Number(m[1]);
  return total;
}

const fmt = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.ceil(n / 1024 ** 2)} MB`);

/** Error text if extracting would be unreasonable, else null. `archiveBytes` = size of the archive file. */
export function unpackedSizeProblem(unpacked: number, archiveBytes: number): string | null {
  if (unpacked > MAX_UNPACKED) return `This archive would unpack to ${fmt(unpacked)}, which is more than Kit will extract (${fmt(MAX_UNPACKED)}).`;
  if (unpacked > RATIO_FLOOR && archiveBytes > 0 && unpacked / archiveBytes > MAX_RATIO) {
    return `This archive is only ${fmt(archiveBytes)} but would unpack to ${fmt(unpacked)}. That looks like a zip bomb, so it was not extracted.`;
  }
  return null;
}
