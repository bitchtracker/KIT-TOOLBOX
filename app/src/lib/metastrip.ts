// Bulk Remove Metadata: preset planning (which tags to remove / keep), ExifTool arguments, verification of the
// re-read output and the completion summary. Pure TypeScript (erasable syntax only), so the unit test runs it
// with plain Node: `node scripts/unit/metastrip.test.ts`.
import { AI_SOFTWARE, isAiRow, valueText, writeTag, type MetaRow } from "./exiftoolview.ts";
import type { JobReport } from "./types.ts";

export type Preset = "all" | "standard" | "ai";

export const PRESETS: { value: Preset; label: string; desc: string }[] = [
  { value: "all", label: "All", desc: "Removes every tag ExifTool can remove: EXIF, XMP, IPTC, GPS, MakerNotes, thumbnails, comments, PNG text, AI data. The colour profile and orientation are kept unless you switch that off." },
  { value: "standard", label: "Standard", desc: "Removes location, camera / device and date & time data. Keeps copyright, author, descriptions, colour profiles and AI-generation data." },
  { value: "ai", label: "AI Only", desc: "Removes only AI-generation data: prompts, seeds, samplers, models, workflows, generator names and AI provenance. Keeps camera, GPS, dates, copyright, author and colour profiles." },
];

/** Image formats ExifTool 13.69 can write (`exiftool -listwf`, image types only). */
export const STRIP_EXT = [
  "jpg", "jpeg", "jpe", "jfif", "png", "apng", "webp", "tif", "tiff", "heic", "heif", "hif", "avif", "gif", "jxl", "jp2", "j2k", "jpf", "jpx", "jpm",
  "jxr", "hdp", "wdp", "psd", "psb", "mpo", "dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "sr2", "orf", "ori", "rw2", "rwl", "raf", "pef",
  "srw", "erf", "3fr", "iiq", "mef", "mos", "mrw", "x3f", "raw", "thm",
];

/** Read arguments that add a hash of the image data (pixels / compressed image stream, without metadata). */
export const HASH_ARGS = ["-api", "ImageHashType=SHA256", "-api", "RequestTags=ImageDataHash"];
export const imageHash = (rows: MetaRow[]) => {
  const r = rows.find((x) => x.name === "ImageDataHash");
  return r ? valueText(r.val) : "";
};

/**
 * Whether ExifTool's read shows a damaged or unsupported file. ExifTool still "reads" many broken files and only
 * warns (e.g. "JPEG format error"); such files must fail instead of being copied as if they were clean.
 */
export function readProblem(r: { rows: MetaRow[]; warnings: string[]; errors: string[] }): string {
  if (r.errors.length) return r.errors[0];
  const bad = r.warnings.find((w) => !/^\[minor\]/i.test(w) && /format error|^corrupted (image|file|jpeg|png)|^truncated (jpeg|png|tiff|image|file)|^not a valid|^unexpected end of file|^file is empty|^unknown file type/i.test(w));
  if (bad) return bad;
  if (!r.rows.some((x) => x.name === "FileType")) return "Unknown file type";
  return "";
}

// ---------- classification ----------
/** Information about the file or values calculated by ExifTool, not metadata stored in it. */
const INFO_G0 = new Set(["File", "System", "Composite", "ExifTool"]);
export const isInfo = (r: MetaRow) => INFO_G0.has(r.g0) && !(r.g0 === "File" && r.name === "Comment");

/** Groups that describe the image format itself (they can't be removed without breaking the file). */
const STRUCT_G0 = new Set(["JFIF", "APP14", "Adobe", "RIFF", "QuickTime", "MPF", "Jpeg2000", "JXL", "BMP", "PSD"]);
const PNG_STRUCT = new Set([
  "ImageWidth", "ImageHeight", "BitDepth", "ColorType", "Compression", "Filter", "Interlace", "Palette", "Transparency", "BackgroundColor",
  "Gamma", "SRGBRendering", "PixelsPerUnitX", "PixelsPerUnitY", "PixelUnits", "WhitePointX", "WhitePointY", "RedX", "RedY", "GreenX", "GreenY",
  "BlueX", "BlueY", "SignificantBits", "AnimationFrames", "AnimationPlays", "VirtualImageWidth", "VirtualImageHeight",
]);
const TIFF_STRUCT = new Set([
  "ImageWidth", "ImageHeight", "BitsPerSample", "Compression", "PhotometricInterpretation", "StripOffsets", "SamplesPerPixel", "RowsPerStrip",
  "StripByteCounts", "PlanarConfiguration", "XResolution", "YResolution", "ResolutionUnit", "Predictor", "TileWidth", "TileLength", "TileOffsets",
  "TileByteCounts", "SampleFormat", "ExtraSamples", "FillOrder", "SubfileType", "OldSubfileType", "ColorMap", "YCbCrSubSampling",
  "YCbCrPositioning", "YCbCrCoefficients", "ReferenceBlackWhite", "JPEGTables", "Thresholding", "MinSampleValue", "MaxSampleValue",
  "SubIFDs", "CFARepeatPatternDim", "DNGVersion", "DNGBackwardVersion", "BlackLevel", "WhiteLevel", "DefaultCropOrigin", "DefaultCropSize",
]);
/** Part of the file structure: never targeted, and harmless when left behind. */
export function isStructural(r: MetaRow): boolean {
  if (STRUCT_G0.has(r.g0)) return true;
  if (r.g0 === "PNG") return PNG_STRUCT.has(r.name);
  if (r.g0 === "GIF") return !/^(Comment|XMPToolkit|Text|Title)$/.test(r.name);
  if (r.g0 === "EXIF") return TIFF_STRUCT.has(r.name);
  return false;
}

export const isIcc = (r: MetaRow) => r.g0 === "ICC_Profile" || (r.g0 === "PNG" && r.name === "ProfileName");
export const isOrientation = (r: MetaRow) => r.name === "Orientation" && (r.g0 === "EXIF" || r.g1 === "XMP-tiff");

const SOFTWARE = /^(Software|CreatorTool|ProcessingSoftware|HostComputer)$/;
const LOCATION = /^(GPS.*|City|Sub-?location|Province-?State|State|Country.*|Location.*|WorldRegion)$/;
const CAMERA = new RegExp("^(Make|Model|UniqueCameraModel|LocalizedCameraModel|CameraModelName|CameraLabel|.*SerialNumber|Lens.*|.*Firmware.*|" +
  "OwnerName|CameraOwnerName|ImageUniqueID|ExposureTime|ShutterSpeedValue|FNumber|ApertureValue|MaxApertureValue|" +
  "Exposure(Program|Mode|Compensation|Index|BiasValue)|ISO.*|PhotographicSensitivity|SensitivityType|StandardOutputSensitivity|" +
  "RecommendedExposureIndex|FocalLength.*|FocalPlane.*|MeteringMode|LightSource|Flash|Flash(Energy|Fired|Mode|Function|Return|RedEyeMode|Compensation)|" +
  "WhiteBalance|DigitalZoomRatio|SceneCaptureType|SceneType|SensingMethod|FileSource|GainControl|Contrast|Saturation|Sharpness|" +
  "SubjectDistance.*|SubjectArea|SubjectLocation|BrightnessValue|CustomRendered|CFAPattern|SpectralSensitivity|OECF|DeviceSettingDescription|" +
  "CameraElevationAngle|Temperature|Humidity|Pressure|WaterDepth|Acceleration|ApproximateFocusDistance|ImageNumber)$");
const DATETIME = /Date|^Time(Created|Sent|Stamp|Zone.*)$|TimeCreated$|TimeSent$|TimeOriginal$|TimeDigitized$|^OffsetTime|^SubSecTime|^TimeZone|^CreationTime$|^TimeStamp$|^ModDate$|^HistoryWhen$|Timestamp$/;
const COPYRIGHT = /^(Copyright.*|Rights|CopyrightNotice|CopyrightFlag|CopyrightStatus|Marked|UsageTerms|WebStatement|Licensor.*|License.*|Credit|Source)$/;
const AUTHOR = /^(Artist|Creator(?!Tool).*|Author.*|By-line.*|Writer-Editor|CaptionWriter|XPAuthor)$/;
const DESCRIPTION = /^(ImageDescription|Description.*|Caption-Abstract|Caption|Title.*|ObjectName|Headline|Subject|Keywords|UserComment|Comment|XPComment|XPTitle|XPSubject|XPKeywords|Label|Instructions|SpecialInstructions|Notes)$/;

export type Cat = "ai" | "icc" | "orientation" | "location" | "camera" | "datetime" | "copyright" | "author" | "description" | "software" | "other";

/** Category of a stored metadata row (call only for rows that are not info/structural). `ai` = keys from aiKeys(). */
export function categorize(r: MetaRow, ai: Set<string>): Cat {
  if (ai.has(r.key)) return "ai";
  if (isIcc(r)) return "icc";
  if (isOrientation(r)) return "orientation";
  if (r.g0 === "MakerNotes" || r.g1 === "XMP-aux") return "camera";
  if (SOFTWARE.test(r.name)) return "software";
  if (r.g1 === "GPS" || LOCATION.test(r.name)) return "location";
  if (r.g1 !== "XMP-crs" && CAMERA.test(r.name)) return "camera";
  if (DATETIME.test(r.name)) return "datetime";
  if (COPYRIGHT.test(r.name) || r.g1 === "XMP-xmpRights") return "copyright";
  if (AUTHOR.test(r.name)) return "author";
  if (DESCRIPTION.test(r.name)) return "description";
  return "other";
}

// ---------- AI detection ----------
/** PNG text keywords of AI generators (declared writable by the built-in ExifTool config, see exiftool.rs). */
const AI_PNG = /^(Parameters|Prompt|Workflow|Dream|SdMetadata2?|Sd-metadata|InvokeaiMetadata|InvokeaiGraph|Invokeai_metadata|Invokeai_graph|GenerationData|Generation_data|GenerationTime|FooocusScheme|Fooocus_scheme|NegativePrompt|NegativePromptText|Lora|Seed|Sampler|CfgScale|ModelHash|AestheticScore)$/;
const A1111 = (t: string) => /\bSteps: ?\d+/.test(t) && /\b(Sampler|CFG scale|Seed):/i.test(t);
const MIDJOURNEY = /\bJob ID: ?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SYNTHETIC = /(trainedAlgorithmicMedia|compositeSynthetic|algorithmicMedia|compositeWithTrainedAlgorithmicMedia)/i;

/** Whether the C2PA / JUMBF content credentials state AI generation (a camera's own C2PA manifest is not AI). */
export function c2paIsAi(rows: MetaRow[]): boolean {
  return rows.some((r) => r.g0 === "JUMBF" && !r.binary && (SYNTHETIC.test(valueText(r.val)) || (/Generator|Agent|Software|Name/i.test(r.name) && AI_SOFTWARE.test(valueText(r.val)))));
}

/** History entries (xmpMM:History) that name an AI generator, and whether every entry does. */
export function aiHistory(rows: MetaRow[]): { any: boolean; all: boolean } {
  const agents = rows.filter((r) => r.g1 === "XMP-xmpMM" && r.name === "HistorySoftwareAgent").flatMap((r) => (Array.isArray(r.val) ? r.val : [r.val]).map(String));
  const ai = agents.filter((a) => AI_SOFTWARE.test(a));
  return { any: ai.length > 0, all: ai.length > 0 && ai.length === agents.length };
}

/** Keys of rows holding AI-generation data. Context-aware: NovelAI and Midjourney store the prompt in normal text tags. */
export function aiKeys(rows: MetaRow[]): Set<string> {
  const keys = new Set<string>();
  const novelai = rows.some((r) => /^(Software|Source)$/.test(r.name) && /novelai/i.test(valueText(r.val)))
    || rows.some((r) => r.name === "Comment" && /"(uc|n_samples|noise_schedule)"\s*:/.test(valueText(r.val)));
  let novelPrompt = "";
  for (const r of rows) {
    if (r.name !== "Comment") continue;
    try { const j = JSON.parse(valueText(r.val)); if (typeof j?.prompt === "string") novelPrompt = j.prompt; } catch { /* not JSON */ }
  }
  for (const r of rows) {
    if (isInfo(r) || isStructural(r) || r.g0 === "JUMBF" || r.binary) continue;
    if (r.g1 === "XMP-xmpMM" && /^History/.test(r.name)) continue; // handled as a whole (aiHistory)
    const t = valueText(r.val);
    let ai = isAiRow(r) || (r.g0 === "PNG" && AI_PNG.test(r.name));
    if (!ai && /^(Software|CreatorTool|ClaimGenerator|Source|ProcessingSoftware)$/.test(r.name) && AI_SOFTWARE.test(t)) ai = true;
    if (!ai && /^(Description.*|ImageDescription|Caption-Abstract|XPComment|UserComment|Comment)$/.test(r.name) && (A1111(t) || MIDJOURNEY.test(t))) ai = true;
    if (!ai && novelai && r.g0 === "PNG" && (/^Title/.test(r.name) && /^AI generated image$/i.test(t.trim()) || /^Description/.test(r.name) && (!novelPrompt || t.trim() === novelPrompt.trim()))) ai = true;
    if (ai) keys.add(r.key);
  }
  return keys;
}

// ---------- planning ----------
export interface PlanOpts { keepIcc?: boolean; keepOrientation?: boolean }
export interface Plan {
  preset: Preset;
  /** ExifTool arguments that remove the targets (without -o / file name) */
  args: string[];
  /** rows expected to be gone afterwards */
  targets: MetaRow[];
  /** rows that must still be there afterwards (everything else the preset doesn't remove) */
  preserve: MetaRow[];
  /** rows kept on purpose although the preset would remove them (colour profile / orientation in "All") */
  keptByChoice: MetaRow[];
  /** information for the user, e.g. data that can only be removed as a whole */
  notes: string[];
  /** load the built-in config that makes AI PNG text keywords deletable */
  aiConfig: boolean;
}

/** Categories the Standard preset removes. */
const STANDARD_TAKES: Cat[] = ["location", "camera", "datetime", "software"];
/** Values that ExifTool rewrites or drops on its own (packet toolkit names, digests, offsets): not compared afterwards. */
const VOLATILE = /^(XMPToolkit|IPTCDigest|CurrentIPTCDigest|ExifByteOrder)$|(Offset|Offsets|Start|ByteCounts?)$/;

/**
 * EXIF tags ExifTool manages itself: it creates them with a new EXIF directory and drops them together with a
 * directory that has nothing else left (e.g. ExifIFD after removing all camera settings).
 */
const EXIF_MANDATORY = /^(ExifVersion|ComponentsConfiguration|FlashpixVersion|ColorSpace|ExifImageWidth|ExifImageHeight|InteropIndex|InteropVersion|GPSVersionID|YCbCrPositioning|XResolution|YResolution|ResolutionUnit)$/;
export const isExifHousekeeping = (r: MetaRow) => r.g0 === "EXIF" && EXIF_MANDATORY.test(r.name);

export function planStrip(rows: MetaRow[], preset: Preset, o: PlanOpts = {}): Plan {
  const meta = rows.filter((r) => !isInfo(r) && !isStructural(r));
  const ai = aiKeys(rows);
  const notes: string[] = [];
  const targets: MetaRow[] = [];
  const keptByChoice: MetaRow[] = [];
  const args: string[] = [];
  const add = (a: string) => { if (!args.includes(a)) args.push(a); };

  if (preset === "all") {
    const keepIcc = o.keepIcc !== false, keepOri = o.keepOrientation !== false;
    const ori = rows.find((r) => isOrientation(r) && r.g0 === "EXIF");
    // -all= deletes the whole EXIF (and XMP) block; only a non-default EXIF orientation is copied back below.
    // Orientation 1 (upright) and XMP-only orientation are really removed, so they must not be in the "kept" list.
    const oriKept = !!ori && Number(ori.num ?? 1) !== 1;
    for (const r of meta) {
      if ((keepIcc && isIcc(r)) || (keepOri && oriKept && ori !== undefined && r.key === ori.key)) keptByChoice.push(r);
      else targets.push(r);
    }
    if (targets.length) {
      add("-all=");
      if (keepIcc) add("--ICC_Profile:all");
      // in TIFF-based files (TIFF, DNG, most RAW) IFD0 is the image's own directory: -all= keeps it, so its
      // descriptive tags (Make, Artist, Copyright, …) are deleted one by one
      for (const r of targets) if (r.g0 === "EXIF" && r.g1 === "IFD0") add(`-IFD0:${r.name}=`);
      // -all= also deletes the EXIF orientation; copy it back so portrait photos aren't shown sideways
      if (keepOri && oriKept) args.push("-tagsFromFile", "@", "-EXIF:Orientation");
    }
    if (keepIcc && meta.some(isIcc)) notes.push("Colour profile kept (switch it off to remove it as well).");
    if (rows.some((r) => r.g0 === "JUMBF") && targets.some((r) => r.g0 === "JUMBF")) notes.push("C2PA content credentials are removed as a whole.");
    return { preset, args, targets, preserve: keptByChoice.slice(), keptByChoice, notes, aiConfig: false };
  }

  if (preset === "standard") {
    for (const r of meta) {
      if (!STANDARD_TAKES.includes(categorize(r, ai))) continue;
      targets.push(r);
      if (r.g0 === "EXIF" && r.g1 === "GPS") add("-GPS:all=");
      else if (r.g0 === "MakerNotes") add("-MakerNotes:all=");
      else if (r.g1 === "XMP-iptcExt" && /^LocationCreated/.test(r.name)) add("-XMP-iptcExt:LocationCreated=");
      else if (r.g1 === "XMP-iptcExt" && /^LocationShown/.test(r.name)) add("-XMP-iptcExt:LocationShown=");
      else add(`-${writeTag(r)}=`);
    }
  } else {
    const KNOWN_XMP = /^XMP-(x|xmp|dc|exif|exifEX|tiff|aux|photoshop|iptcCore|iptcExt|xmpMM|xmpRights|crs|plus|xmpBJ|xmpTPg|xmpDM|pdf|lr|mwg-rs|mwg-kw|GPano|GCamera|GImage|GDepth|Device|hdrgm|apple-fi)$/;
    const aiGroups = new Set<string>();
    for (const r of meta) {
      if (r.g0 !== "XMP" || KNOWN_XMP.test(r.g1) || !ai.has(r.key)) continue;
      // an unknown XMP namespace holding only AI data (e.g. a generator's own schema) is removed as a whole
      if (meta.filter((x) => x.g1 === r.g1).every((x) => ai.has(x.key))) aiGroups.add(r.g1);
    }
    for (const r of meta) {
      if (!ai.has(r.key)) continue;
      targets.push(r);
      add(aiGroups.has(r.g1) ? `-${r.g1}:all=` : `-${writeTag(r)}=`);
    }
    const hist = aiHistory(rows);
    if (hist.all) {
      for (const r of meta) if (r.g1 === "XMP-xmpMM" && /^History/.test(r.name)) targets.push(r);
      add("-XMP-xmpMM:History=");
      notes.push("The XMP edit history only listed AI tools and was removed as a whole.");
    } else if (hist.any) {
      notes.push("The XMP edit history mentions an AI tool next to other software. It was kept: ExifTool can only remove the whole history, which would also delete unrelated editing information.");
    }
    if (c2paIsAi(rows)) {
      for (const r of meta) if (r.g0 === "JUMBF") targets.push(r);
      add("-JUMBF:all=");
      notes.push("The C2PA content credentials declare AI generation. They can't be edited selectively, so the whole C2PA manifest was removed.");
    }
  }
  const tk = new Set(targets.map((r) => r.key));
  const preserve = meta.filter((r) => !tk.has(r.key) && !VOLATILE.test(r.name) && !isExifHousekeeping(r));
  return { preset, args, targets, preserve, keptByChoice, notes, aiConfig: preset === "ai" };
}

/**
 * Full ExifTool argument list for one file. Copies go to `out` (must not exist yet: `-o` refuses to overwrite);
 * in-place writes keep ExifTool's `FILE_original` backup. `-overwrite_original` is never used: combined with
 * `-o` ExifTool would delete the source file.
 */
export function buildPresetArgs(file: string, plan: Plan, target: { out: string } | { overwrite: true }): string[] {
  if (!/^[A-Za-z]:[\\/]|^\\\\/.test(file)) throw new Error("Expected an absolute file path.");
  if (!plan.args.length) throw new Error("Nothing to remove.");
  if (plan.args.some((a) => /overwrite_original/i.test(a))) throw new Error("Unsafe argument.");
  const args = ["-m", "-api", "largefilesupport=1", ...plan.args];
  if ("out" in target) args.push("-o", target.out);
  args.push(file);
  return args;
}

// ---------- verification ----------
export const fieldLabel = (r: MetaRow) => `${r.g0 === r.g1 || !r.g1 ? r.g0 : r.g1}:${r.name}`;

export interface StripResult {
  status: "ok" | "partial" | "failed";
  removed: string[];
  notRemoved: { field: string; reason: string }[];
  /** left behind because they are part of the file format */
  structural: string[];
  keptByChoice: string[];
  /** fields the preset should have kept but that are gone */
  lost: string[];
  notes: string[];
  imageUnchanged: boolean | null;
  message: string;
}

const present = (after: MetaRow[], r: MetaRow) =>
  isOrientation(r) ? after.some((a) => isOrientation(a) && valueText(a.val) === valueText(r.val)) : after.some((a) => a.key === r.key);

/** Why ExifTool didn't remove a tag: its warning if it gave one, otherwise a general reason. */
function reasonFor(r: MetaRow, warnings: string[], fileType: string): string {
  const w = warnings.find((x) => x.includes(`'${writeTag(r)}'`) || x.includes(` ${writeTag(r)} `) || x.includes(`${r.name}'`));
  if (w) return w;
  if (r.g0 === "XMP" && r.g1 !== "XMP") return "ExifTool can't remove this XMP field on its own";
  return `ExifTool can't remove this tag from ${fileType ? `a ${fileType}` : "this"} file`;
}

/**
 * Compare the metadata before and after removal: every target must be gone, every preserved row still there and
 * the image data hash (when ExifTool can compute one for the format) unchanged.
 */
export function verifyStrip(before: MetaRow[], after: MetaRow[], plan: Plan, warnings: string[] = []): StripResult {
  const fileType = valueText(before.find((r) => r.name === "FileType")?.val ?? "");
  const removed: string[] = [], notRemoved: { field: string; reason: string }[] = [], structural: string[] = [], lost: string[] = [];
  for (const r of plan.targets) {
    if (!present(after, r)) removed.push(fieldLabel(r));
    else notRemoved.push({ field: fieldLabel(r), reason: reasonFor(r, warnings, fileType) });
  }
  for (const r of plan.preserve) if (!present(after, r)) lost.push(fieldLabel(r));
  const notes = plan.notes.slice();
  if (plan.preset !== "all") {
    const tk = new Set(plan.targets.map((r) => r.key));
    const dropped = before.filter((r) => isExifHousekeeping(r) && !tk.has(r.key) && !present(after, r)).map(fieldLabel);
    if (dropped.length) notes.push(`ExifTool also dropped the housekeeping tags of the EXIF directory that became empty (${dropped.join(", ")}).`);
  }
  if (plan.preset === "all") {
    // anything ExifTool left besides the targets: file structure (fine) or metadata it can't remove
    const known = new Set(plan.targets.map((r) => r.key));
    const oriBack = plan.keptByChoice.some(isOrientation);
    for (const r of after) {
      if (!isStructural(r) || isInfo(r) || known.has(r.key)) continue;
      if (oriBack && r.g1 === "IFD0" && r.name === "YCbCrPositioning") continue; // ExifTool adds it when the orientation is copied back
      structural.push(fieldLabel(r));
    }
    const kept = new Set(plan.keptByChoice.map((r) => r.key));
    for (const r of after) {
      if (isInfo(r) || isStructural(r) || known.has(r.key) || kept.has(r.key) || isOrientation(r) && plan.keptByChoice.some(isOrientation)) continue;
      notRemoved.push({ field: fieldLabel(r), reason: reasonFor(r, warnings, fileType) });
    }
  }
  const hb = imageHash(before), ha = imageHash(after);
  const imageUnchanged = hb && ha ? hb === ha : null;
  let status: StripResult["status"] = "ok";
  let message: string;
  if (imageUnchanged === false) {
    status = "failed";
    message = "The image data changed while writing, so the result was discarded.";
  } else if (plan.targets.length && !removed.length) {
    status = "failed";
    message = "None of the selected metadata could be removed from this file.";
  } else if (notRemoved.length || lost.length) {
    status = "partial";
    message = [
      `${removed.length} field${removed.length === 1 ? "" : "s"} removed`,
      notRemoved.length ? `${notRemoved.length} could not be removed` : "",
      lost.length ? `${lost.length} field${lost.length === 1 ? "" : "s"} that should have been kept are gone` : "",
    ].filter(Boolean).join(" · ");
  } else {
    message = plan.targets.length ? `Verified: ${removed.length} field${removed.length === 1 ? "" : "s"} removed` : "Verified: no matching metadata found, nothing to remove";
  }
  if (status !== "failed" && imageUnchanged) message += " · image data unchanged";
  return { status, removed, notRemoved, structural: [...new Set(structural)], keptByChoice: plan.keptByChoice.map(fieldLabel), lost, notes, imageUnchanged, message };
}

// ---------- summary ----------
export interface FileOutcome { name: string; status: string; error?: string; result?: StripResult }

/** Count labels, collapsing groups with many removed tags ("MakerNotes:Canon (143 tags)"). */
export function groupLabels(labels: string[], collapseOver = 12): string[] {
  const byGroup = new Map<string, string[]>();
  for (const l of labels) {
    const g = l.slice(0, l.lastIndexOf(":"));
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g)!.push(l);
  }
  const out: string[] = [];
  for (const [g, ls] of byGroup) {
    const uniq = new Map<string, number>();
    for (const l of ls) uniq.set(l, (uniq.get(l) ?? 0) + 1);
    if (uniq.size > collapseOver) out.push(`${g} (${ls.length} tags)`);
    else for (const [l, c] of uniq) out.push(c > 1 ? `${l} ×${c}` : l);
  }
  return out;
}

export function summarizeStrip(files: FileOutcome[], outDir: string, inPlace: boolean, preset: Preset): JobReport {
  const done = files.filter((f) => f.status === "done" || f.status === "failed");
  const ok = done.filter((f) => f.status === "done" && f.result?.status === "ok").length;
  const partial = done.filter((f) => f.status === "done" && f.result?.status === "partial").length;
  const failed = done.filter((f) => f.status === "failed").length;
  const cancelled = files.filter((f) => f.status === "cancelled" || f.status === "queued").length;
  const removed = done.flatMap((f) => f.result?.removed ?? []);
  const notRemoved = done.flatMap((f) => (f.result?.notRemoved ?? []).map((n) => `${f.name}: ${n.field} — ${n.reason}`));
  const structural = done.flatMap((f) => f.result?.structural ?? []);
  const lost = done.flatMap((f) => (f.result?.lost ?? []).map((l) => `${f.name}: ${l}`));
  const errors = files.filter((f) => f.error).map((f) => `${f.name}: ${f.error}`);
  const notes = [...new Set(done.flatMap((f) => f.result?.notes ?? []))];
  const kept = [...new Set(done.flatMap((f) => f.result?.keptByChoice ?? []))];
  const label = PRESETS.find((p) => p.value === preset)?.label ?? preset;
  const stats: JobReport["stats"] = [
    { label: "Processed", value: String(done.length) + (cancelled ? ` of ${files.length}` : "") },
    { label: "Successful", value: String(ok), tone: ok ? "ok" : undefined },
    { label: "Partially successful", value: String(partial), tone: partial ? "warn" : undefined },
    { label: "Failed", value: String(failed), tone: failed ? "bad" : undefined },
    { label: "Fields removed", value: String(removed.length) },
    { label: "Not removable", value: String(notRemoved.length), tone: notRemoved.length ? "warn" : undefined },
  ];
  const sections: JobReport["sections"] = [
    { title: inPlace ? "Files changed in place" : "Output folder", items: [inPlace ? "Originals were overwritten. ExifTool kept a backup of each next to it: NAME.ext_original" : outDir] },
  ];
  if (errors.length) sections.push({ title: "Errors", items: errors, tone: "bad" });
  if (lost.length) sections.push({ title: "Removed although the preset keeps them", items: lost, tone: "bad" });
  if (notRemoved.length) sections.push({ title: "Could not be removed", items: notRemoved, tone: "warn" });
  if (removed.length) sections.push({ title: `Removed (${label})`, items: groupLabels(removed) });
  if (kept.length) sections.push({ title: "Kept on purpose", items: groupLabels(kept) });
  if (structural.length) sections.push({ title: "Left in place: part of the image format, not removable", items: groupLabels(structural) });
  if (notes.length) sections.push({ title: "Notes", items: notes });
  if (cancelled) sections.push({ title: "Cancelled", items: [`${cancelled} file${cancelled === 1 ? " was" : "s were"} not processed.`], tone: "warn" });
  return { stats, sections };
}
