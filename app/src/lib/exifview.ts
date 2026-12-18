// EXIF / metadata viewer logic: parse options for exifr, human-readable formatting, summary, GPS, privacy checks.
// Pure TypeScript (erasable syntax only) so it runs in the plain-Node unit test as well as in the app.

export type MetaGroup = Record<string, unknown>;
export type MetaGroups = Record<string, MetaGroup>;

/** Minimal shape of the exifr module we use (default export of "exifr"). */
export interface ExifrLike {
  parse(data: Uint8Array | ArrayBuffer, options?: Record<string, unknown>): Promise<any>;
}

export const IMAGE_EXTS = ["jpg", "jpeg", "jfif", "png", "webp", "tif", "tiff", "heic", "heif", "avif"];

/** Everything exifr can read, grouped per segment, with translated enum values but raw date strings. */
export const PARSE_OPTIONS: Record<string, unknown> = {
  tiff: true,
  ifd0: true,
  ifd1: true,
  exif: true,
  gps: true,
  interop: true,
  iptc: true,
  xmp: true,
  icc: true,
  jfif: true,
  ihdr: true,
  makerNote: false,
  userComment: true,
  mergeOutput: false,
  translateKeys: true,
  translateValues: true,
  reviveValues: false,
  sanitize: true,
  multiSegment: true,
};

export const GROUP_ORDER = ["ifd0", "exif", "gps", "interop", "ifd1", "iptc", "xmp", "icc", "jfif", "ihdr"];
export const GROUP_LABELS: Record<string, string> = {
  ifd0: "IFD0 (image)",
  exif: "EXIF",
  gps: "GPS",
  interop: "Interop",
  ifd1: "IFD1 (thumbnail)",
  iptc: "IPTC",
  xmp: "XMP",
  icc: "ICC color profile",
  jfif: "JFIF",
  ihdr: "PNG header",
};

/** Parse metadata with the given exifr module. Returns {} when the file has no metadata. */
export async function parseMetadata(exifr: ExifrLike, bytes: Uint8Array): Promise<MetaGroups> {
  const r = await exifr.parse(bytes, PARSE_OPTIONS);
  if (!r || typeof r !== "object") return {};
  const out: MetaGroups = {};
  for (const [g, v] of Object.entries(r)) {
    if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array)) {
      if (Object.keys(v).length) out[g] = v as MetaGroup;
    }
  }
  return out;
}

/** Ordered list of group names: known groups first, then any others exifr returned. */
export function orderedGroups(groups: MetaGroups): string[] {
  const known = GROUP_ORDER.filter((g) => groups[g]);
  const rest = Object.keys(groups).filter((g) => !GROUP_ORDER.includes(g)).sort();
  return [...known, ...rest];
}

// ---------- value formatting ----------

const EXIF_DATE = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(.*)$/;

/** "2024:05:17 14:23:05" → "2024-05-17 14:23:05" (keeps a trailing timezone/subseconds). */
export function formatExifDate(v: unknown): string {
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return "";
    const p = (n: number) => String(n).padStart(2, "0");
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())} ${p(v.getHours())}:${p(v.getMinutes())}:${p(v.getSeconds())}`;
  }
  const s = String(v ?? "").trim();
  const m = EXIF_DATE.exec(s);
  if (!m) return s;
  const tail = (m[7] ?? "").trim();
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}${m[6] ? `:${m[6]}` : ""}${tail ? ` ${tail}` : ""}`;
}

/** Round a float to at most `digits` decimals without trailing zeros. */
export function roundNum(n: number, digits = 6): string {
  if (!isFinite(n)) return String(n);
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(digits)));
}

const toNum = (v: unknown): number | null => {
  if (typeof v === "number" && isFinite(v)) return v;
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === "number" && typeof v[1] === "number" && v[1] !== 0) return v[0] / v[1];
  if (typeof v === "string" && v.trim() !== "" && isFinite(Number(v))) return Number(v);
  return null;
};

/** Exposure time in seconds → "1/250 s", "0.8 s", "2 s". */
export function formatExposure(v: unknown): string {
  const s = toNum(v);
  if (s === null || s <= 0) return v == null ? "" : String(v);
  if (s >= 1) return `${roundNum(s, 1)} s`;
  const inv = 1 / s;
  // Values like 0.3 / 0.4 s are more readable as decimals than as 1/3.33
  if (s >= 0.25 && Math.abs(inv - Math.round(inv)) > 0.05) return `${roundNum(s, 2)} s`;
  return `1/${Math.round(inv)} s`;
}

export function formatFNumber(v: unknown): string {
  const n = toNum(v);
  return n === null ? (v == null ? "" : String(v)) : `f/${roundNum(n, 1)}`;
}

export function formatFocal(f: unknown, f35?: unknown): string {
  const n = toNum(f);
  if (n === null) return "";
  const e = toNum(f35);
  return e && Math.round(e) !== Math.round(n) ? `${roundNum(n, 1)} mm (${Math.round(e)} mm in 35 mm terms)` : `${roundNum(n, 1)} mm`;
}

const ORIENTATION: Record<number, string> = {
  1: "Normal",
  2: "Mirrored horizontally",
  3: "Rotated 180°",
  4: "Mirrored vertically",
  5: "Mirrored horizontally, rotated 270° clockwise",
  6: "Rotated 90° clockwise",
  7: "Mirrored horizontally, rotated 90° clockwise",
  8: "Rotated 270° clockwise",
};
/** exifr's translated strings ("Rotate 90 CW") are mapped back to the same wording. */
const ORIENTATION_TEXT: Record<string, number> = {
  "horizontal (normal)": 1,
  "mirror horizontal": 2,
  "rotate 180": 3,
  "mirror vertical": 4,
  "mirror horizontal and rotate 270 cw": 5,
  "rotate 90 cw": 6,
  "mirror horizontal and rotate 90 cw": 7,
  "rotate 270 cw": 8,
};
export function orientationText(v: unknown): string {
  if (v == null || v === "") return "";
  const n = typeof v === "number" ? v : ORIENTATION_TEXT[String(v).toLowerCase()];
  return n && ORIENTATION[n] ? ORIENTATION[n] : String(v);
}

/** EXIF Flash bit field → words. Strings (already translated by exifr) are returned unchanged. */
export function flashText(v: unknown): string {
  if (v == null || v === "") return "";
  if (typeof v !== "number") return String(v);
  if (v & 0x20) return "No flash function";
  const fired = v & 1 ? "Fired" : "Did not fire";
  const mode = ({ 1: "compulsory", 2: "off", 3: "auto" } as Record<number, string>)[(v >> 3) & 3];
  const extra = [mode ? `${mode} mode` : "", v & 0x40 ? "red-eye reduction" : ""].filter(Boolean);
  return extra.length ? `${fired} (${extra.join(", ")})` : fired;
}

export function colorSpaceText(v: unknown): string {
  if (v == null || v === "") return "";
  if (v === 1) return "sRGB";
  if (v === 2) return "Adobe RGB";
  if (v === 0xffff || v === 65535) return "Uncalibrated";
  return String(v);
}

const isPrintable = (b: Uint8Array) => b.every((c) => c === 0 || c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127));

export function hexBytes(b: Uint8Array, max = 32): string {
  const parts = Array.from(b.subarray(0, max), (x) => x.toString(16).padStart(2, "0"));
  return parts.join(" ") + (b.length > max ? " …" : "");
}

/** Byte arrays: printable ASCII as text, else a shortened hex dump with the length. */
export function formatBytes(b: Uint8Array): string {
  if (b.length && isPrintable(b)) {
    const t = String.fromCharCode(...b.subarray(0, 200)).replace(/\0+$/g, "").replace(/\0/g, " ");
    if (t.trim()) return b.length > 200 ? `${t}… (${b.length} bytes)` : t;
  }
  return b.length <= 16 ? hexBytes(b, 16) : `${hexBytes(b, 16)} (${b.length} bytes)`;
}

/** Degrees/minutes/seconds triple → 52° 31′ 12.36″ */
export function formatDms(v: unknown[]): string {
  const [d, m, s] = v.map((x) => toNum(x) ?? 0);
  return `${roundNum(d, 0)}° ${roundNum(m, 0)}′ ${roundNum(s, 2)}″`;
}

const DATE_KEYS = /date|time(stamp)?$/i;

/** Format any metadata value for display. `key` lets a few known tags get nicer wording. */
export function formatValue(key: string, v: unknown): string {
  if (v == null) return "";
  if (v instanceof Uint8Array) return formatBytes(v);
  if (v instanceof ArrayBuffer) return formatBytes(new Uint8Array(v));
  if (v instanceof Date) return formatExifDate(v);
  switch (key) {
    case "ExposureTime":
      return formatExposure(v);
    case "FNumber":
      return formatFNumber(v);
    case "FocalLength":
      return formatFocal(v);
    case "Orientation":
      return orientationText(v);
    case "Flash":
      return flashText(v);
    case "ColorSpace":
      return colorSpaceText(v);
    case "GPSLatitude":
    case "GPSLongitude":
    case "GPSDestLatitude":
    case "GPSDestLongitude":
      if (Array.isArray(v) && v.length === 3) return formatDms(v);
      break;
    case "GPSAltitude":
      if (typeof v === "number") return `${roundNum(v, 1)} m`;
      break;
  }
  if (typeof v === "number") return roundNum(v);
  if (typeof v === "string") return DATE_KEYS.test(key) ? formatExifDate(v) : v;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) {
    if (v.length > 32 && v.every((x) => typeof x === "number")) return `${v.slice(0, 16).map((x) => roundNum(x)).join(", ")}, … (${v.length} values)`;
    return v.map((x) => formatValue("", x)).join(", ");
  }
  if (typeof v === "object") {
    try {
      const s = JSON.stringify(v, jsonReplacer);
      return s.length > 300 ? s.slice(0, 300) + "…" : s;
    } catch {
      return String(v);
    }
  }
  return String(v);
}

// ---------- summary / GPS / privacy ----------

export interface SummaryRow {
  key: string;
  label: string;
  value: string;
}

const first = (groups: MetaGroups, keys: string[], order = ["ifd0", "exif", "xmp", "ihdr", "iptc"]): unknown => {
  for (const g of order) {
    const grp = groups[g];
    if (!grp) continue;
    for (const k of keys) {
      const v = grp[k];
      if (v != null && v !== "") return v;
    }
  }
  return undefined;
};

/** The key facts most people look for. `dims` (from the decoded preview) is used when the file has no size tags. */
export function buildSummary(groups: MetaGroups, dims?: { width: number; height: number } | null): SummaryRow[] {
  const rows: SummaryRow[] = [];
  const add = (key: string, label: string, value: string) => {
    if (value && value.trim()) rows.push({ key, label, value: value.trim() });
  };
  const s = (v: unknown) => (v == null ? "" : formatValue("", v));
  add("Make", "Camera make", s(first(groups, ["Make"])));
  add("Model", "Camera model", s(first(groups, ["Model"])));
  add("Lens", "Lens", s(first(groups, ["LensModel", "Lens", "LensInfo"], ["exif", "xmp", "ifd0"])) || s(first(groups, ["LensMake"], ["exif"])));
  add("DateTaken", "Date taken", formatExifDate(first(groups, ["DateTimeOriginal", "CreateDate", "DateCreated", "ModifyDate"], ["exif", "ifd0", "xmp", "iptc"]) ?? ""));
  add("ExposureTime", "Exposure", formatExposure(first(groups, ["ExposureTime"], ["exif"])));
  add("FNumber", "Aperture", formatFNumber(first(groups, ["FNumber"], ["exif"])));
  add("ISO", "ISO", s(first(groups, ["ISO", "ISOSpeedRatings", "PhotographicSensitivity"], ["exif"])));
  add("FocalLength", "Focal length", formatFocal(first(groups, ["FocalLength"], ["exif"]), first(groups, ["FocalLengthIn35mmFormat", "FocalLengthIn35mmFilm"], ["exif"])));
  add("Flash", "Flash", flashText(first(groups, ["Flash"], ["exif"])));
  const w = toNum(first(groups, ["ExifImageWidth", "PixelXDimension", "ImageWidth"], ["exif", "ifd0", "ihdr"]));
  const h = toNum(first(groups, ["ExifImageHeight", "PixelYDimension", "ImageHeight"], ["exif", "ifd0", "ihdr"]));
  if (w && h) add("Dimensions", "Dimensions", `${w} × ${h} px`);
  else if (dims?.width && dims.height) add("Dimensions", "Dimensions", `${dims.width} × ${dims.height} px`);
  add("Orientation", "Orientation", orientationText(first(groups, ["Orientation"], ["ifd0", "xmp"])));
  add("Software", "Software", s(first(groups, ["Software", "CreatorTool"], ["ifd0", "xmp"])));
  const cs = first(groups, ["ColorSpace"], ["exif"]);
  const icc = groups.icc?.ProfileDescription ?? groups.icc?.Description;
  add("ColorSpace", "Color space", [colorSpaceText(cs), icc ? `profile: ${s(icc)}` : ""].filter(Boolean).join(", "));
  return rows;
}

export interface GpsInfo {
  lat: number;
  lon: number;
  alt: number | null;
  latText: string;
  lonText: string;
  url: string;
}

const dmsToDec = (v: unknown, ref: unknown): number | null => {
  let n: number | null = null;
  if (Array.isArray(v) && v.length >= 1) {
    const [d, m = 0, s = 0] = v.map((x) => toNum(x) ?? 0);
    n = d + m / 60 + s / 3600;
  } else n = toNum(v);
  if (n === null) return null;
  return /^[SW]/i.test(String(ref ?? "")) ? -Math.abs(n) : n;
};

export function osmUrl(lat: number, lon: number, zoom = 16): string {
  const la = lat.toFixed(6);
  const lo = lon.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=${zoom}/${la}/${lo}`;
}

/** Decimal GPS position from the GPS group (or XMP exif:GPS* as fallback). Null when absent or 0/0. */
export function gpsInfo(groups: MetaGroups): GpsInfo | null {
  const g = groups.gps ?? {};
  let lat = typeof g.latitude === "number" ? g.latitude : dmsToDec(g.GPSLatitude, g.GPSLatitudeRef);
  let lon = typeof g.longitude === "number" ? g.longitude : dmsToDec(g.GPSLongitude, g.GPSLongitudeRef);
  if ((lat == null || lon == null) && groups.xmp) {
    const x = groups.xmp;
    const parseXmp = (s: unknown) => {
      const m = /^(\d+)[,\s]+([\d.]+)(?:[,\s]+([\d.]+))?\s*([NSEW])$/i.exec(String(s ?? "").trim());
      return m ? dmsToDec([Number(m[1]), Number(m[2]), Number(m[3] ?? 0)], m[4]) : toNum(s);
    };
    lat ??= parseXmp(x.GPSLatitude);
    lon ??= parseXmp(x.GPSLongitude);
  }
  if (lat == null || lon == null || !isFinite(lat) || !isFinite(lon)) return null;
  if (lat === 0 && lon === 0) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  let alt = toNum(g.GPSAltitude);
  if (alt !== null) {
    const ref = g.GPSAltitudeRef;
    const below = ref === 1 || (ref instanceof Uint8Array && ref[0] === 1) || /below/i.test(String(ref ?? ""));
    if (below) alt = -alt;
  }
  return {
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
    alt,
    latText: `${Math.abs(lat).toFixed(6)}° ${lat >= 0 ? "N" : "S"}`,
    lonText: `${Math.abs(lon).toFixed(6)}° ${lon >= 0 ? "E" : "W"}`,
    url: osmUrl(lat, lon),
  };
}

const SERIAL_KEYS = /^(SerialNumber|BodySerialNumber|CameraSerialNumber|LensSerialNumber|InternalSerialNumber|ImageUniqueID)$/i;
const OWNER_KEYS = /^(OwnerName|CameraOwnerName|Artist|Creator|By-line|Byline|Copyright)$/i;

/** Personal details that are worth stripping before sharing: location, serial numbers, owner/author names. */
export function privacyFindings(groups: MetaGroups): string[] {
  const found = new Set<string>();
  if (gpsInfo(groups)) found.add("location");
  for (const grp of Object.values(groups)) {
    for (const [k, v] of Object.entries(grp)) {
      if (v == null || v === "" || (Array.isArray(v) && !v.length)) continue;
      if (SERIAL_KEYS.test(k) && k !== "ImageUniqueID") found.add("serial number");
      else if (OWNER_KEYS.test(k)) found.add("owner / author name");
    }
  }
  return [...found];
}

export function privacyMessage(findings: string[]): string {
  if (!findings.length) return "";
  if (findings.includes("location")) {
    const rest = findings.filter((f) => f !== "location");
    return rest.length ? `This photo contains location data (and ${rest.join(", ")}).` : "This photo contains location data.";
  }
  return `This photo contains personal details: ${findings.join(", ")}.`;
}

// ---------- filter / export ----------

export interface TagRow {
  group: string;
  key: string;
  value: string;
}

export function groupRows(groups: MetaGroups, group: string): TagRow[] {
  return Object.entries(groups[group] ?? {}).map(([key, v]) => ({ group, key, value: formatValue(key, v) }));
}

/** Rows of all groups whose tag name, group or formatted value contains the query (case-insensitive). */
export function filterRows(rows: TagRow[], query: string): TagRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) => r.key.toLowerCase().includes(q) || r.value.toLowerCase().includes(q) || r.group.toLowerCase() === q);
}

function jsonReplacer(_k: string, v: unknown): unknown {
  if (v instanceof Uint8Array) return isPrintable(v) && v.length ? String.fromCharCode(...v).replace(/\0+$/g, "") : `hex:${Array.from(v, (x) => x.toString(16).padStart(2, "0")).join("")}`;
  if (typeof v === "number" && !isFinite(v)) return String(v);
  if (typeof v === "bigint") return String(v);
  return v;
}

/** JSON export: raw values (byte arrays as text or "hex:…"), plus summary and decimal GPS. */
export function metadataToJson(file: string, groups: MetaGroups, summary: SummaryRow[]): string {
  const gps = gpsInfo(groups);
  const obj = {
    file,
    summary: Object.fromEntries(summary.map((r) => [r.key, r.value])),
    gps: gps ? { latitude: gps.lat, longitude: gps.lon, altitude: gps.alt, openStreetMap: gps.url } : null,
    groups: Object.fromEntries(orderedGroups(groups).map((g) => [g, groups[g]])),
  };
  return JSON.stringify(obj, jsonReplacer, 2);
}

/** Plain-text export: one "Tag: value" line per tag, grouped. */
export function metadataToText(file: string, groups: MetaGroups, summary: SummaryRow[]): string {
  const out: string[] = [file, ""];
  if (summary.length) {
    out.push("[Summary]");
    for (const r of summary) out.push(`${r.label}: ${r.value}`);
    out.push("");
  }
  for (const g of orderedGroups(groups)) {
    out.push(`[${GROUP_LABELS[g] ?? g}]`);
    for (const r of groupRows(groups, g)) out.push(`${r.key}: ${r.value}`);
    out.push("");
  }
  return out.join("\r\n").trimEnd() + "\r\n";
}
