// Zip-bomb guard for archive extraction: read the declared sizes from `7z l -slt` and refuse
// archives that would unpack to an absurd amount of data before anything is written to disk.

/** Hard cap on the declared unpacked size of one archive. */
export const MAX_UNPACKED = 200 * 1024 ** 3;
/** Above this unpacked size an extreme compression ratio is treated as a bomb. */
const RATIO_FLOOR = 2 * 1024 ** 3;
const MAX_RATIO = 1000;

/** Adds up the sizes of a `7z l -slt` listing line by line as the lines stream in. `exec` only keeps the last 60 lines of a
 *  process's output, so a listing must never be summed from `stdout`: a normal archive has many more lines than that. */
export class ListingSizer {
  total = 0;
  /** true once the `----------` line that starts the entry list was seen */
  sawBody = false;
  feed = (line: string, stream: "out" | "err" = "out") => {
    if (stream !== "out") return;
    if (!this.sawBody) { if (/^-{5,}\s*$/.test(line)) this.sawBody = true; return; }
    const m = /^Size = (\d+)\s*$/.exec(line);
    if (m) this.total += Number(m[1]);
  };
}

/** The declared unpacked size of an archive, read from the streamed `7z l -slt` listing. `null`: 7-Zip could not read the
 *  archive (the extraction then reports the real error). Throws when 7-Zip said it worked but the listing is incomplete,
 *  so a truncated listing can never look like a small archive. */
export async function listedUnpackedSize(run: (onLine: ListingSizer["feed"]) => Promise<{ code: number }>): Promise<number | null> {
  const sizer = new ListingSizer();
  const r = await run(sizer.feed);
  if (r.code !== 0) return null;
  if (!sizer.sawBody) throw new Error("Kit could not read the size list of this archive, so it was not extracted.");
  return sizer.total;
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
