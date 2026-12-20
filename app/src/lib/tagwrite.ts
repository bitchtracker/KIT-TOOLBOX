// Shared audio tag writing (Tag Editor, BPM & Key Finder): builds the ffmpeg arguments that copy a file with new
// metadata. Streams are copied, never re-encoded; the caller always writes to a new file (originals stay untouched).
// ffmpeg maps the -metadata keys to ID3 frames / MP4 atoms / Vorbis comments per container.

/** Formats that can carry a cover picture through ffmpeg's stream copy. */
export const COVER_OK = ["mp3", "m4a", "m4b", "flac", "mp4", "aac"];

export interface TagWrite {
  input: string;
  output: string;
  /** file name of the input (for its extension and the user-facing note) */
  name: string;
  /** ffmpeg metadata key → value (values are trimmed) */
  meta: Record<string, string>;
  /** the input already has an attached picture */
  hasCover: boolean;
  /** default "keep" */
  cover?: "keep" | "replace" | "remove";
  /** image path for cover = "replace" */
  newCover?: string;
}

/** Arguments for `ctx.ffmpeg` (everything after the global flags), plus a note when the cover had to be dropped. */
export function tagWriteArgs(w: TagWrite): { args: string[]; note?: string } {
  const dot = w.name.lastIndexOf(".");
  const ext = dot > 0 ? w.name.slice(dot + 1).toLowerCase() : "";
  const cover = w.cover ?? "keep";
  const canCover = COVER_OK.includes(ext);
  const meta: string[] = [];
  for (const [k, v] of Object.entries(w.meta)) meta.push("-metadata", `${k}=${v.trim()}`);
  let args: string[];
  let note: string | undefined;
  if (cover === "replace" && canCover) {
    // keep audio + tags, swap the picture
    args = ["-i", w.input, "-i", w.newCover ?? "", "-map", "0:a", "-map", "1:v", "-c", "copy", "-disposition:v:0", "attached_pic",
      "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)", ...(ext === "mp3" ? ["-id3v2_version", "3"] : [])];
  } else if (cover === "remove" || cover === "replace") {
    args = ["-i", w.input, "-map", "0:a", "-c", "copy"];
    if (cover === "replace") note = `${w.name}: ${ext.toUpperCase()} files can't hold a cover picture here; tags were still saved.`;
  } else {
    args = ["-i", w.input, "-map", "0", "-c", "copy", ...(w.hasCover ? ["-disposition:v:0", "attached_pic"] : []), ...(ext === "mp3" ? ["-id3v2_version", "3"] : [])];
  }
  return { args: [...args, "-map_metadata", "0", ...meta, w.output], note };
}

// ---- BPM / key fields per container (what the bundled ffmpeg actually writes) ----
// ID3 (mp3): TBPM / TKEY text frames. Vorbis comments (flac, ogg, opus) and Matroska: BPM / INITIALKEY.
// ASF (wma): WM/BeatsPerMinute / WM/InitialKey. MP4 (m4a): the integer `tmpo` atom; ffmpeg can't write the
// freeform ----:com.apple.iTunes:initialkey atom, so the key is skipped there.
const BPM_KEY_FIELDS: Record<string, { bpm: string; key?: string }> = {
  mp3: { bpm: "TBPM", key: "TKEY" },
  flac: { bpm: "BPM", key: "INITIALKEY" },
  ogg: { bpm: "BPM", key: "INITIALKEY" },
  oga: { bpm: "BPM", key: "INITIALKEY" },
  opus: { bpm: "BPM", key: "INITIALKEY" },
  mka: { bpm: "BPM", key: "INITIALKEY" },
  wma: { bpm: "WM/BeatsPerMinute", key: "WM/InitialKey" },
  m4a: { bpm: "tmpo" },
  m4b: { bpm: "tmpo" },
};

export const canWriteBpmKey = (ext: string) => ext.toLowerCase() in BPM_KEY_FIELDS;

/**
 * Metadata for a BPM (written as a whole number, like the ID3 spec and MP4 atom require) and a key text, or null
 * when the container has no such fields. `skipped` lists what this container can't store.
 */
export function bpmKeyTags(ext: string, bpm: number | null, key: string | null): { meta: Record<string, string>; skipped: ("bpm" | "key")[] } | null {
  const f = BPM_KEY_FIELDS[ext.toLowerCase()];
  if (!f) return null;
  const meta: Record<string, string> = {};
  const skipped: ("bpm" | "key")[] = [];
  if (bpm !== null && bpm > 0) meta[f.bpm] = String(Math.round(bpm));
  if (key) {
    if (f.key) meta[f.key] = key;
    else skipped.push("key");
  }
  return { meta, skipped };
}
