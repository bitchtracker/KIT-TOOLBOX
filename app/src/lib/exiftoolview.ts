// ExifTool-based metadata viewer/editor logic: parse `exiftool -j -l -a -u -G0:1` output, group it into
// categories, detect AI-generation parameters, validate edits and build ExifTool write arguments.
// Pure TypeScript (erasable syntax only) so it also runs in the plain-Node unit test.

export interface MetaRow {
  /** JSON key as printed by ExifTool, e.g. "EXIF:IFD0:Make" (unique per row) */
  key: string;
  /** family-0 group (EXIF, XMP, IPTC, File, Composite, MakerNotes, ICC_Profile, PNG, …) */
  g0: string;
  /** family-1 group (IFD0, ExifIFD, GPS, XMP-dc, IPTC, System, Canon, …) */
  g1: string;
  /** tag name, e.g. "Make" */
  name: string;
  /** human-readable tag description from ExifTool */
  desc: string;
  /** formatted (print-converted) value */
  val: unknown;
  /** raw value, only when it differs from the formatted one */
  num?: unknown;
  binary: boolean;
  list: boolean;
}

export interface Category { id: string; label: string; rows: MetaRow[] }

/** Read arguments: every tag (duplicates from different groups, unknown tags), with group names and descriptions. */
export const READ_ARGS = ["-j", "-l", "-a", "-u", "-G0:1", "-api", "largefilesupport=1"];

const BINARY_RE = /^\(Binary data \d+ bytes/;

/** Parse the JSON ExifTool prints for one file. */
export function parseExiftoolJson(stdout: string): { file: string; rows: MetaRow[]; warnings: string[]; errors: string[] } {
  let arr: unknown;
  try {
    arr = JSON.parse(stdout);
  } catch {
    throw new Error("ExifTool returned output that could not be read.");
  }
  const obj = (Array.isArray(arr) ? arr[0] : null) as Record<string, any> | null;
  if (!obj || typeof obj !== "object") throw new Error("ExifTool returned no metadata for this file.");
  const rows: MetaRow[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  for (const [key, v] of Object.entries(obj)) {
    if (key === "SourceFile") continue;
    const parts = key.split(":");
    const name = parts.pop()!;
    const g0 = parts[0] ?? "";
    const g1 = parts[1] ?? g0;
    const isObj = v !== null && typeof v === "object" && !Array.isArray(v) && "val" in v;
    const val = isObj ? (v as any).val : v;
    const num = isObj && "num" in (v as any) ? (v as any).num : undefined;
    const desc = isObj ? String((v as any).desc ?? name) : name;
    if (g0 === "ExifTool" && name === "Warning") warnings.push(String(val));
    if (g0 === "ExifTool" && name === "Error") errors.push(String(val));
    rows.push({ key, g0, g1, name, desc, val, num, binary: typeof val === "string" && BINARY_RE.test(val), list: Array.isArray(val) });
  }
  return { file: String(obj.SourceFile ?? ""), rows, warnings, errors };
}

/** Display text of a value (lists one item per line, objects as JSON). Never truncated. */
export function valueText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map((x) => valueText(x)).join("\n");
  if (typeof v === "object") return JSON.stringify(v, null, 2);
  return String(v);
}
export const rowText = (r: MetaRow, raw: boolean) => valueText(raw && r.num !== undefined ? r.num : r.val);

// ---------- categories ----------
export const CATEGORY_LABELS: Record<string, string> = {
  AI: "AI generation parameters",
  EXIF: "EXIF",
  GPS: "GPS / location",
  XMP: "XMP",
  IPTC: "IPTC",
  MakerNotes: "MakerNotes (camera-specific)",
  ICC_Profile: "ICC color profile",
  PNG: "PNG chunks & text",
  JFIF: "JFIF",
  Photoshop: "Photoshop",
  APP14: "Adobe APP14",
  MPF: "Multi-picture (MPF)",
  JUMBF: "JUMBF / C2PA content credentials",
  QuickTime: "QuickTime / HEIF",
  RIFF: "RIFF / WebP",
  Composite: "Composite (calculated by ExifTool)",
  File: "File & system",
  ExifTool: "ExifTool",
};
const ORDER = ["AI", "EXIF", "GPS", "XMP", "IPTC", "MakerNotes", "ICC_Profile", "PNG", "JFIF", "Photoshop", "APP14", "MPF", "JUMBF", "QuickTime", "RIFF"];
const LAST = ["Composite", "File", "ExifTool"];

export const categoryOf = (r: MetaRow) => (r.g1 === "GPS" || (r.g0 === "XMP" && /^GPS/.test(r.name)) ? "GPS" : r.g0);

/** Keys of rows that look like AI image-generation data (prompts, sampler settings, workflows, C2PA AI flags). */
const AI_NAMES = /^(parameters|prompt|negativeprompt|workflow|dream|sd-?metadata|invokeai[_-]?(metadata|graph)|generation[_-]?data|aestheticscore|ai[_-]?(prompt|model)|seed|sampler|cfgscale|novelai.*|comfy.*)$/i;
/** Names of AI image generators (Software / CreatorTool / C2PA claim generator values). Not ordinary editors. */
export const AI_SOFTWARE = /(stable ?diffusion|automatic1111|a1111|sd\.next|comfyui|invoke ?ai|novelai|midjourney|dall[·.\- ]?e|chatgpt|openai|gpt-image|gpt-4o|fooocus|firefly|imagen|gemini|leonardo|draw ?things|diffusionbee|flux|ideogram|recraft|kandinsky|nightcafe|craiyon|dreamstudio|stability ai|bing image creator|image creator from microsoft|microsoft designer|easy ?diffusion|nmkd|sdxl)/i;
export function isAiRow(r: MetaRow): boolean {
  if (r.binary) return false;
  const t = valueText(r.val);
  if (AI_NAMES.test(r.name)) return true;
  if (/^(UserComment|Comment|Description|ImageDescription)$/.test(r.name) && /\bSteps: ?\d+/.test(t) && /\b(Sampler|CFG scale|Seed):/i.test(t)) return true;
  if (r.name === "Comment" && /"(prompt|uc|steps|sampler|seed)"\s*:/.test(t)) return true; // NovelAI JSON comment
  if (/^(Software|CreatorTool|ClaimGenerator|Source)$/.test(r.name) && AI_SOFTWARE.test(t)) return true;
  if (r.name === "DigitalSourceType" && /(trainedAlgorithmicMedia|compositeSynthetic|algorithmicMedia)/i.test(t)) return true;
  if (r.g0 === "JUMBF" && /(trainedAlgorithmicMedia|c2pa\.created|generative)/i.test(t)) return true;
  return false;
}

export function buildCategories(rows: MetaRow[]): Category[] {
  const map = new Map<string, MetaRow[]>();
  const ai = rows.filter(isAiRow);
  if (ai.length) map.set("AI", ai);
  for (const r of rows) {
    const c = categoryOf(r);
    if (!map.has(c)) map.set(c, []);
    map.get(c)!.push(r);
  }
  const rank = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : LAST.includes(id) ? 1000 + LAST.indexOf(id) : 500);
  return [...map.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([id, rs]) => ({ id, label: CATEGORY_LABELS[id] ?? id, rows: rs }));
}

/** Case-insensitive filter over group, tag name, description and value (formatted and raw). */
export function filterRows(rows: MetaRow[], query: string): MetaRow[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = `${r.g0}:${r.g1}:${r.name} ${r.desc} ${valueText(r.val)} ${r.num !== undefined ? valueText(r.num) : ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// ---------- summary / GPS / privacy ----------
const find = (rows: MetaRow[], ...names: string[]) => {
  for (const n of names) {
    const [g, t] = n.includes(":") ? n.split(":") : ["", n];
    const r = rows.find((x) => x.name === t && (!g || x.g0 === g || x.g1 === g) && !x.binary);
    if (r) return r;
  }
  return undefined;
};

export function buildSummary(rows: MetaRow[]): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const add = (label: string, ...names: string[]) => {
    const r = find(rows, ...names);
    if (r) out.push({ label, value: valueText(r.val) });
  };
  const make = find(rows, "Make")?.val, model = find(rows, "Model")?.val;
  if (make || model) {
    const mk = String(make ?? ""), md = String(model ?? "");
    out.push({ label: "Camera / device", value: md.toLowerCase().startsWith(mk.toLowerCase()) ? md : `${mk} ${md}`.trim() });
  }
  add("Lens", "Composite:LensID", "LensModel", "Lens");
  add("Taken", "DateTimeOriginal", "Composite:SubSecDateTimeOriginal", "CreateDate", "PNG:CreationTime", "DateCreated");
  add("Dimensions", "Composite:ImageSize", "ImageSize");
  add("Megapixels", "Composite:Megapixels");
  add("Exposure", "ExposureTime", "Composite:ShutterSpeed");
  add("Aperture", "FNumber", "Composite:Aperture");
  add("ISO", "ISO");
  add("Focal length", "FocalLength", "Composite:FocalLength35efl");
  add("Software", "Software", "CreatorTool");
  add("Color space", "ColorSpace", "ColorSpaceData", "ProfileDescription");
  add("Bit depth", "BitDepth", "BitsPerSample");
  add("Compression", "Compression", "EncodingProcess");
  add("File type", "File:FileType");
  add("File size", "File:FileSize", "System:FileSize");
  return out;
}

export function gpsInfo(rows: MetaRow[]): { lat: number; lon: number; alt: number | null; text: string; url: string } | null {
  const la = find(rows, "Composite:GPSLatitude"), lo = find(rows, "Composite:GPSLongitude");
  const lat = Number(la?.num ?? la?.val), lon = Number(lo?.num ?? lo?.val);
  if (!la || !lo || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  const al = find(rows, "Composite:GPSAltitude", "GPSAltitude");
  const altN = Number(al?.num ?? NaN);
  return {
    lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6, alt: Number.isFinite(altN) ? altN : null,
    text: `${valueText(la.val)}, ${valueText(lo.val)}`,
    url: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`,
  };
}

export function privacyFindings(rows: MetaRow[]): string[] {
  const f: string[] = [];
  if (gpsInfo(rows)) f.push("GPS location");
  if (rows.some((r) => /SerialNumber$/i.test(r.name) && valueText(r.val).trim())) f.push("device serial number");
  if (rows.some((r) => /^(Artist|Creator|Author|OwnerName|By-line|CameraOwnerName|Copyright|Rights)$/.test(r.name) && valueText(r.val).trim())) f.push("author / owner name");
  if (rows.some(isAiRow)) f.push("AI prompt / generation settings");
  return f;
}

// ---------- writing ----------
/** Groups whose tags are information about the file or calculated by ExifTool, not stored metadata. */
const READ_ONLY_G0 = new Set(["Composite", "ExifTool", "System"]);
/** The only File-group tags the editor writes (file dates and the JPEG comment); renaming/moving is not offered. */
const FILE_WRITABLE = new Set(["FileModifyDate", "FileCreateDate", "Comment"]);

/** Group name to ask `exiftool -listw -<group>:All` for this row ("" = never writable). */
export function listwGroup(r: MetaRow): string {
  if (READ_ONLY_G0.has(r.g0) || r.binary) return "";
  if (r.g0 === "File") return FILE_WRITABLE.has(r.name) ? "File" : "";
  if (r.g0 === "XMP") return r.g1; // XMP-dc, XMP-exif, … (family-1 lists are precise for XMP)
  return r.g0;
}

/** Tag name without an XMP/PNG language suffix ("Description-de" -> "Description", "Title-en-US" -> "Title"). */
export const baseTagName = (name: string) => name.replace(/-[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/, "");
/** Whether ExifTool can write this row, given the writable tag names of its group. */
export const isWritable = (r: MetaRow, names: Set<string> | undefined) => !!names && (names.has(r.name) || names.has(baseTagName(r.name)));

/** Parse `exiftool -listw -X:All` output into the set of tag names. */
export function parseListw(stdout: string): Set<string> {
  const names = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) if (/^\s+\S/.test(line)) for (const n of line.trim().split(/\s+/)) names.add(n);
  return names;
}
export function parseListwf(stdout: string): Set<string> {
  return new Set(parseListw(stdout).values());
}

/** Tags that rename, move or link the file itself: writing them changes where the original lives. */
const LOCATION_TAGS = new Set(["filename", "directory", "hardlink", "symlink", "testname"]);

/**
 * Why `tag` (as typed, "Group:Tag" or "Group:Group:Tag") must not be written, or null. Only the file dates and the
 * file comment may be written in the File/System groups; renaming, moving or linking the original is never offered,
 * and ExifTool's own and Composite tags are derived values.
 */
export function lockedTag(tag: string): string | null {
  const parts = tag.split(":").map((p) => p.trim().toLowerCase());
  const name = parts.pop() ?? "";
  if (LOCATION_TAGS.has(name)) return `"${tag}" would rename, move or link the original file. Kit does not change where a file is stored.`;
  const fileGroup = parts.some((g) => g === "file" || g === "system");
  if (fileGroup && ![...FILE_WRITABLE].some((n) => n.toLowerCase() === name)) {
    return `Only the file's dates and comment can be written in the ${tag.split(":")[0]} group.`;
  }
  if (parts.some((g) => g === "exiftool" || g === "composite")) return `${tag.split(":")[0]} tags are calculated by ExifTool and can't be written.`;
  return null;
}

/** Tag reference used to write/delete this exact row: family-1 group + name ("IFD0:Artist", "XMP-dc:Title"). */
export const writeTag = (r: MetaRow) => `${r.g0 === "File" && r.g1 === "System" ? "System" : r.g1}:${r.name}`;

export type Change = { tag: string; op: "set"; value: string; raw: boolean; list: boolean } | { tag: string; op: "del" };

const TAG_RE = /^(?:[A-Za-z0-9][\w-]*:){0,2}[A-Za-z][\w-]*$/;
const DATE_RE = /^(\d{4}):(\d{2}):(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
export const looksLikeDate = (v: unknown) => typeof v === "string" && /^\d{4}:\d{2}:\d{2}( \d{2}:\d{2}|$)/.test(v);

/**
 * Check a value before it is written. `current` is the row being edited (undefined when adding a tag).
 * Returns an error message, or null if the value can be handed to ExifTool (which validates further).
 */
export function validateChange(tag: string, value: string, raw: boolean, current?: MetaRow): string | null {
  if (!TAG_RE.test(tag)) return `"${tag}" is not a valid tag name. Use Group:Tag, e.g. XMP-dc:Title or IFD0:Artist.`;
  const locked = lockedTag(tag);
  if (locked) return locked;
  if (value.length > 65535) return "The value is too long (max 64 KB).";
  if (!value.trim()) return "Enter a value, or remove the tag instead.";
  const name = tag.split(":").pop()!;
  const isDate = current ? looksLikeDate(current.val) : /(Date|DateTime\w*)$/.test(name) && !/Stamp$/.test(name);
  if (isDate && !raw) {
    const m = DATE_RE.exec(value.trim());
    if (!m) return "Use the date format YYYY:MM:DD HH:MM:SS (time and time zone optional), e.g. 2024:07:15 18:30:00.";
    const [mo, d, h, mi, s] = [m[2], m[3], m[4] ?? "0", m[5] ?? "0", m[6] ?? "0"].map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return "That date or time doesn't exist.";
  }
  if (raw && current && typeof current.num === "number" && !/^\s*-?\d+(\.\d+)?([eE][-+]?\d+)?\s*$/.test(value)) return "The raw value of this tag is a number.";
  if (!current?.list && /[\r\n]/.test(value) && /^(IFD0|IFD1|ExifIFD|GPS|InteropIFD|EXIF)$/.test(tag.split(":")[0] ?? "") && !/Comment|Description|Copyright|Artist|Notes/.test(name)) {
    return "This EXIF tag can't hold several lines.";
  }
  return null;
}

/**
 * Escape a value for writing with `-E`: ExifTool decodes HTML entities when -E is given, so line breaks
 * (which can't appear in an argument file) and leading/trailing spaces (which argument files trim) survive.
 */
export function encodeValue(v: string): string {
  let s = v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r\n?/g, "\n").replace(/\n/g, "&#xa;").replace(/\t/g, "&#x9;");
  s = s.replace(/^ +/, (m) => "&#x20;".repeat(m.length)).replace(/ +$/, (m) => "&#x20;".repeat(m.length));
  return s;
}

/** Arguments for writing `changes` to `file`: into a new file `out`, or in place (ExifTool keeps FILE_original). */
export function buildWriteArgs(file: string, changes: Change[], target: { out: string } | { overwrite: true }): string[] {
  if (!/^[A-Za-z]:[\\/]|^\\\\/.test(file)) throw new Error("Expected an absolute file path.");
  const args = ["-E", "-m", "-api", "largefilesupport=1"];
  // -m: minor warnings (e.g. a value longer than IPTC recommends) don't block the write; they are reported.
  let iptc = false;
  for (const c of changes) {
    if (c.tag.startsWith("IPTC:")) iptc = true;
    if (c.op === "del") args.push(`-${c.tag}=`);
    else {
      const items = c.list ? c.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : [c.value];
      for (const it of items) args.push(`-${c.tag}${c.raw ? "#" : ""}=${encodeValue(it)}`);
    }
  }
  if (iptc) args.push("-IPTC:CodedCharacterSet=UTF8"); // so umlauts etc. in IPTC are stored as UTF-8
  if ("out" in target) args.push("-o", target.out);
  args.push(file);
  return args;
}

/** Arguments for removing all metadata ExifTool can remove (optionally keeping the colour profile). */
export function buildStripArgs(file: string, keepIcc: boolean, target: { out: string } | { overwrite: true }): string[] {
  if (!/^[A-Za-z]:[\\/]|^\\\\/.test(file)) throw new Error("Expected an absolute file path.");
  const args = ["-m", "-all="];
  if (keepIcc) args.push("--ICC_Profile:all");
  if ("out" in target) args.push("-o", target.out);
  args.push(file);
  return args;
}

/** Interpret ExifTool's summary lines and messages after a write. */
export function parseWriteResult(stdout: string, stderr: string, code: number): { ok: boolean; warnings: string[]; errors: string[] } {
  const lines = `${stderr}\n${stdout}`.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // messages end in " - <file path>": drop the path, the user knows which file it is
  const clean = (l: string, p: string) => l.replace(p, "").replace(/ - (?:[A-Za-z]:[\\/]|\\\\).*$/, "").trim();
  const warnings = lines.filter((l) => l.startsWith("Warning:")).map((l) => clean(l, "Warning:"));
  const errors = lines.filter((l) => l.startsWith("Error:")).map((l) => clean(l, "Error:"));
  const created = /\b1 image files? (updated|created)\b/.test(stdout) || /\b1 image files? created\b/.test(stdout);
  return { ok: code === 0 && created && !errors.length, warnings, errors };
}

/** Compare the re-read metadata with the requested changes. */
export function verifyChanges(rows: MetaRow[], changes: Change[]): { tag: string; ok: boolean; note: string }[] {
  return changes.map((c) => {
    const [g, n] = c.tag.includes(":") ? [c.tag.slice(0, c.tag.lastIndexOf(":")), c.tag.slice(c.tag.lastIndexOf(":") + 1)] : ["", c.tag];
    const hits = rows.filter((r) => r.name.toLowerCase() === n.toLowerCase() && (!g || [r.g0, r.g1, writeTag(r).split(":")[0]].some((x) => x.toLowerCase() === g.toLowerCase())));
    if (c.op === "del") return { tag: c.tag, ok: hits.length === 0, note: hits.length ? "still present" : "removed" };
    if (!hits.length) return { tag: c.tag, ok: false, note: "not found after saving" };
    const want = c.list ? c.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join("\n") : c.value.trim();
    const got = hits.map((h) => valueText(c.raw && h.num !== undefined ? h.num : h.val).trim());
    if (got.includes(want)) return { tag: c.tag, ok: true, note: "saved" };
    return { tag: c.tag, ok: true, note: `saved; ExifTool reads it back as "${got[0].slice(0, 80)}"` };
  });
}
