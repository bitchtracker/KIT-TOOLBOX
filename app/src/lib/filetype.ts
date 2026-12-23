// File type detection from content ("magic bytes"). Pure function, no app imports.

export interface FileType {
  name: string;
  mime: string;
  ext: string;
  alt?: string[];
  /** generic text/markup: the extension can't be derived from the content, so it never counts as a mismatch */
  generic?: boolean;
}

const T = (name: string, mime: string, ext: string, alt?: string[]): FileType => ({ name, mime, ext, alt });
const G = (name: string, mime: string, ext: string, alt?: string[]): FileType => ({ name, mime, ext, alt, generic: true });

const ascii = (b: Uint8Array, off: number, len: number) => {
  let s = "";
  for (let i = off; i < off + len && i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
};
const at = (b: Uint8Array, off: number, sig: number[]) => sig.every((v, i) => b[off + i] === v);
const str = (b: Uint8Array, off: number, s: string) => ascii(b, off, s.length) === s;

/** Types identified by the ISO-BMFF "ftyp" brand (MP4, MOV, HEIC, AVIF, M4A, 3GP…). */
function ftyp(b: Uint8Array): FileType | null {
  if (!str(b, 4, "ftyp")) return null;
  const brands = [ascii(b, 8, 4), ...Array.from({ length: 8 }, (_, i) => ascii(b, 16 + i * 4, 4))].map((x) => x.trim());
  const has = (...xs: string[]) => brands.some((x) => xs.includes(x));
  const major = brands[0];
  if (has("avif", "avis")) return T("AVIF image", "image/avif", "avif");
  if (has("heic", "heix", "heim", "heis", "mif1", "msf1") && !has("isom", "mp41", "mp42")) return T("HEIC image (iPhone photo)", "image/heic", "heic", ["heif"]);
  if (major === "qt") return T("QuickTime video", "video/quicktime", "mov");
  if (has("M4A", "M4B")) return major === "M4B" ? T("Audiobook (M4B)", "audio/mp4", "m4b", ["m4a"]) : T("MPEG-4 audio (AAC/ALAC)", "audio/mp4", "m4a", ["m4b", "aac"]);
  if (has("M4V")) return T("MPEG-4 video", "video/mp4", "m4v", ["mp4"]);
  if (major.startsWith("3g")) return T("3GP video", "video/3gpp", "3gp", ["3g2"]);
  if (has("crx")) return T("Canon raw photo (CR3)", "image/x-canon-cr3", "cr3");
  return T("MPEG-4 video", "video/mp4", "mp4", ["m4v", "m4a", "mov"]);
}

/** ZIP-based formats: look at the first entry names inside the local headers. */
function zipKind(b: Uint8Array): FileType {
  const names: string[] = [];
  let off = 0;
  for (let n = 0; n < 40 && off + 30 < b.length && at(b, off, [0x50, 0x4b, 0x03, 0x04]); n++) {
    const comp = b[off + 18] | (b[off + 19] << 8) | (b[off + 20] << 16) | (b[off + 21] << 24);
    const nlen = b[off + 26] | (b[off + 27] << 8);
    const xlen = b[off + 28] | (b[off + 29] << 8);
    const name = ascii(b, off + 30, nlen);
    names.push(name);
    if (name === "mimetype") {
      const mt = ascii(b, off + 30 + nlen + xlen, Math.min(comp, 80));
      if (mt === "application/epub+zip") return T("EPUB e-book", mt, "epub");
      if (mt.includes("opendocument.text")) return T("OpenDocument text", mt, "odt");
      if (mt.includes("opendocument.spreadsheet")) return T("OpenDocument spreadsheet", mt, "ods");
      if (mt.includes("opendocument.presentation")) return T("OpenDocument presentation", mt, "odp");
      if (mt.includes("opendocument.graphics")) return T("OpenDocument drawing", mt, "odg");
    }
    // stop if sizes are deferred to a data descriptor (we can't skip reliably)
    if (b[off + 6] & 0x08) break;
    off += 30 + nlen + xlen + comp;
  }
  const any = (re: RegExp) => names.some((x) => re.test(x));
  if (any(/^word\//)) return T("Word document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx", ["docm", "dotx"]);
  if (any(/^xl\//)) return T("Excel workbook", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx", ["xlsm", "xltx"]);
  if (any(/^ppt\//)) return T("PowerPoint presentation", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx", ["pptm", "ppsx"]);
  if (any(/^AndroidManifest\.xml$/) || any(/^classes\.dex$/)) return T("Android app (APK)", "application/vnd.android.package-archive", "apk");
  if (any(/^META-INF\/MANIFEST\.MF$/)) return T("Java archive (JAR)", "application/java-archive", "jar");
  if (any(/^\[Content_Types\]\.xml$/)) return T("Office Open XML document", "application/zip", "docx", ["xlsx", "pptx"]);
  if (any(/^manifest\.json$/) && any(/\.js$/)) return T("Browser extension / ZIP", "application/zip", "zip", ["xpi", "crx"]);
  return T("ZIP archive", "application/zip", "zip", ["cbz", "xpi", "nupkg", "whl", "vsix", "ipa", "kmz", "3mf"]);
}

function textKind(b: Uint8Array, name: string): FileType | null {
  const n = Math.min(b.length, 8192);
  if (!n) return T("Empty file", "application/x-empty", "txt");
  let s: string;
  let isUtf16 = false;
  if (n >= 4 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) {
    // UTF-16 text with BOM (e.g. .reg exports, PowerShell 5 redirects)
    isUtf16 = true;
    const dec = new TextDecoder(b[0] === 0xff ? "utf-16le" : "utf-16be").decode(b.subarray(2, n));
    let bad = 0;
    for (let i = 0; i < dec.length; i++) {
      const c = dec.charCodeAt(i);
      if (c === 0 || c < 9 || (c > 13 && c < 32 && c !== 27)) bad++;
    }
    if (bad / Math.max(1, dec.length) > 0.02) return null;
    s = dec.replace(/^\uFEFF/, "").trimStart();
  } else {
    let bad = 0;
    for (let i = 0; i < n; i++) {
      const c = b[i];
      if (c === 0) return null; // binary
      if (c < 9 || (c > 13 && c < 32 && c !== 27)) bad++;
    }
    if (bad / n > 0.02) return null;
    s = new TextDecoder("utf-8").decode(b.subarray(0, n)).replace(/^\uFEFF/, "").trimStart();
  }
  const low = s.slice(0, 600).toLowerCase();
  if (low.startsWith("<?xml") || low.startsWith("<svg")) {
    if (/<svg[\s>]/.test(low)) return T("SVG vector image", "image/svg+xml", "svg");
    if (/<rss[\s>]|<feed[\s>]/.test(low)) return T("RSS/Atom feed", "application/rss+xml", "xml", ["rss", "atom"]);
    if (/<gpx[\s>]/.test(low)) return T("GPS track (GPX)", "application/gpx+xml", "gpx");
    if (/<kml[\s>]/.test(low)) return T("Google Earth (KML)", "application/vnd.google-earth.kml+xml", "kml");
    return G("XML document", "application/xml", "xml", ["plist", "config", "csproj", "xaml", "xsd", "xsl", "xslt", "wsdl", "xhtml", "resx", "manifest", "props", "targets", "vcxproj"]);
  }
  if (/^<!doctype html|^<html[\s>]|<head[\s>]|<body[\s>]/.test(low)) return T("Web page (HTML)", "text/html", "html", ["htm", "xhtml"]);
  if (low.startsWith("{\\rtf")) return T("Rich Text (RTF)", "application/rtf", "rtf");
  if (low.startsWith("%!ps")) return T(/epsf/.test(low.slice(0, 40)) ? "Encapsulated PostScript" : "PostScript", "application/postscript", low.includes("epsf") ? "eps" : "ps", ["ps", "eps"]);
  if (low.startsWith("webvtt")) return T("WebVTT subtitles", "text/vtt", "vtt");
  if (/^\d+\r?\n\d\d:\d\d:\d\d[,.]\d{3} --> /.test(s)) return T("SRT subtitles", "application/x-subrip", "srt");
  if (/^\[script info\]/i.test(s)) return T("ASS subtitles", "text/x-ssa", "ass", ["ssa"]);
  if (/^begin:vcard/i.test(s)) return T("Contact card (vCard)", "text/vcard", "vcf");
  if (/^begin:vcalendar/i.test(s)) return T("Calendar (iCalendar)", "text/calendar", "ics");
  if (/^#!\s*\/.*\b(bash|sh|zsh)\b/.test(s)) return T("Shell script", "text/x-shellscript", "sh");
  if (/^#!\s*\/.*python/.test(s)) return T("Python script", "text/x-python", "py");
  if (/^-----BEGIN (CERTIFICATE|PUBLIC KEY|RSA |EC |OPENSSH |PRIVATE KEY|PGP)/.test(s)) return T("Key / certificate (PEM)", "application/x-pem-file", "pem", ["crt", "cer", "key", "asc", "pub"]);
  if (/^[[{]/.test(s)) {
    try {
      const all = isUtf16
        ? new TextDecoder(b[0] === 0xff ? "utf-16le" : "utf-16be").decode(b).replace(/^\uFEFF/, "")
        : new TextDecoder().decode(b).replace(/^\uFEFF/, "");
      JSON.parse(all);
      return T("JSON data", "application/json", "json", ["geojson", "ipynb", "har"]);
    } catch { /* not complete/valid JSON */ }
  }
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["csv", "tsv"].includes(ext)) return T("CSV table", "text/csv", ext, ["csv", "tsv"]);
  if (["md", "markdown"].includes(ext)) return T("Markdown text", "text/markdown", "md", ["markdown"]);
  const TEXT_EXT = ["txt", "log", "ini", "cfg", "conf", "yaml", "yml", "toml", "js", "mjs", "cjs", "jsx", "ts", "tsx", "css", "scss", "sass", "less", "vue", "svelte", "php", "py", "bat", "cmd", "ps1", "c", "h", "cpp", "cs", "java", "rs", "go", "sql", "nfo", "lua", "sh", "json", "xml", "srt", "env", "gitignore", "reg", "properties", "html", "htm", "tex", "rst", "asm", "readme"];
  return G("Plain text", "text/plain", "txt", TEXT_EXT);
}

export function detectType(b: Uint8Array, name = ""): FileType | null {
  if (b.length >= 4) {
    // images
    if (at(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return T("PNG image", "image/png", "png", ["apng"]);
    if (at(b, 0, [0xff, 0xd8, 0xff])) return T("JPEG image", "image/jpeg", "jpg", ["jpeg", "jfif", "jpe"]);
    if (str(b, 0, "GIF87a") || str(b, 0, "GIF89a")) return T("GIF image", "image/gif", "gif");
    if (str(b, 0, "RIFF") && str(b, 8, "WEBP")) return T("WebP image", "image/webp", "webp");
    if (str(b, 0, "BM") && b.length > 26 && (b[14] === 40 || b[14] === 12 || b[14] === 108 || b[14] === 124)) return T("BMP image", "image/bmp", "bmp", ["dib"]);
    if (at(b, 0, [0x49, 0x49, 0x2a, 0x00]) || at(b, 0, [0x4d, 0x4d, 0x00, 0x2a])) {
      if (str(b, 8, "CR")) return T("Canon raw photo (CR2)", "image/x-canon-cr2", "cr2");
      return T("TIFF image (or camera raw)", "image/tiff", "tif", ["tiff", "dng", "nef", "arw", "orf", "rw2"]);
    }
    if (at(b, 0, [0x00, 0x00, 0x01, 0x00]) && b[4] > 0 && b[5] === 0) return T("Windows icon", "image/x-icon", "ico");
    if (at(b, 0, [0x00, 0x00, 0x02, 0x00]) && b[4] > 0 && b[5] === 0) return T("Windows cursor", "image/x-win-bitmap", "cur");
    if (str(b, 0, "8BPS")) return T("Photoshop document", "image/vnd.adobe.photoshop", "psd", ["psb"]);
    if (at(b, 0, [0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20])) return T("JPEG 2000 image", "image/jp2", "jp2", ["jpx", "j2k"]);
    if (at(b, 0, [0xff, 0x0a]) || at(b, 0, [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20])) return T("JPEG XL image", "image/jxl", "jxl");
    if (str(b, 0, "qoif")) return T("QOI image", "image/qoi", "qoi");
    const ft = ftyp(b);
    if (ft) return ft;
    // documents
    if (str(b, 0, "%PDF-")) return T("PDF document", "application/pdf", "pdf", ["ai"]);
    if (at(b, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
      const s = ascii(b, 0, b.length).replace(/\0/g, "");
      if (s.includes("WordDocument")) return T("Word 97–2003 document", "application/msword", "doc", ["dot"]);
      if (s.includes("Workbook") || s.includes("Book")) return T("Excel 97–2003 workbook", "application/vnd.ms-excel", "xls", ["xlt"]);
      if (s.includes("PowerPoint Document")) return T("PowerPoint 97–2003", "application/vnd.ms-powerpoint", "ppt", ["pps"]);
      if (s.includes("__substg1.0_")) return T("Outlook message", "application/vnd.ms-outlook", "msg");
      return T("Microsoft compound file (MSI, old Office…)", "application/x-ole-storage", "msi", ["doc", "xls", "ppt", "msg", "msp"]);
    }
    if (str(b, 0, "SQLite format 3\0")) return T("SQLite database", "application/vnd.sqlite3", "sqlite", ["db", "sqlite3", "db3"]);
    // archives
    if (at(b, 0, [0x50, 0x4b, 0x03, 0x04])) return zipKind(b);
    if (at(b, 0, [0x50, 0x4b, 0x05, 0x06])) return T("ZIP archive (empty)", "application/zip", "zip");
    if (str(b, 0, "Rar!\x1a\x07")) return T("RAR archive", "application/vnd.rar", "rar");
    if (at(b, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return T("7-Zip archive", "application/x-7z-compressed", "7z");
    if (at(b, 0, [0x1f, 0x8b])) return T("GZIP archive", "application/gzip", "gz", ["tgz"]);
    if (str(b, 0, "BZh")) return T("BZIP2 archive", "application/x-bzip2", "bz2", ["tbz2"]);
    if (at(b, 0, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return T("XZ archive", "application/x-xz", "xz", ["txz"]);
    if (at(b, 0, [0x28, 0xb5, 0x2f, 0xfd])) return T("Zstandard archive", "application/zstd", "zst");
    if (str(b, 0, "MSCF")) return T("Windows cabinet", "application/vnd.ms-cab-compressed", "cab");
    if (b.length > 262 && str(b, 257, "ustar")) return T("TAR archive", "application/x-tar", "tar");
    if (b.length > 32774 && str(b, 32769, "CD001")) return T("Disc image (ISO)", "application/x-iso9660-image", "iso");
    if (str(b, 0, "xar!")) return T("XAR / macOS package", "application/x-xar", "pkg", ["xar"]);
    if (str(b, 0, "!<arch>\ndebian")) return T("Debian package", "application/vnd.debian.binary-package", "deb");
    if (at(b, 0, [0xed, 0xab, 0xee, 0xdb])) return T("RPM package", "application/x-rpm", "rpm");
    // programs
    if (str(b, 0, "MZ")) {
      const pe = b.length > 64 ? b[60] | (b[61] << 8) | (b[62] << 16) | (b[63] << 24) : 0;
      if (pe > 0 && pe + 24 < b.length && str(b, pe, "PE\0\0")) {
        const ch = b[pe + 22] | (b[pe + 23] << 8);
        return ch & 0x2000 ? T("Windows library (DLL)", "application/x-msdownload", "dll", ["sys", "ocx", "cpl", "drv"]) : T("Windows program", "application/vnd.microsoft.portable-executable", "exe", ["scr", "com", "sys"]);
      }
      return T("DOS/Windows program", "application/x-msdownload", "exe", ["com", "dll"]);
    }
    if (at(b, 0, [0x7f, 0x45, 0x4c, 0x46])) return T("Linux program (ELF)", "application/x-elf", "elf", ["so", "o", "bin", ""]);
    // Mach-O: big-endian and little-endian, 32/64-bit
    if (at(b, 0, [0xfe, 0xed, 0xfa, 0xce]) || at(b, 0, [0xce, 0xfa, 0xed, 0xfe]) || at(b, 0, [0xfe, 0xed, 0xfa, 0xcf]) || at(b, 0, [0xcf, 0xfa, 0xed, 0xfe])) {
      return T("macOS program (Mach-O)", "application/x-mach-binary", "macho", ["dylib", ""]);
    }
    if (at(b, 0, [0xca, 0xfe, 0xba, 0xbe])) {
      // Java class: magic, minor (0), major version (45 = Java 1.1 … 80+)
      // fat Mach-O: magic, count of architectures (big-endian, typically 1–20)
      const major = (b[6] << 8) | b[7];
      if (b[4] === 0 && b[5] === 0 && major >= 1 && major <= 30 && major < 45) return T("macOS program (Mach-O)", "application/x-mach-binary", "macho", ["dylib", ""]);
      return T("Java class", "application/java-vm", "class");
    }
    if (at(b, 0, [0x00, 0x61, 0x73, 0x6d])) return T("WebAssembly", "application/wasm", "wasm");
    if (at(b, 0, [0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00])) return T("Windows shortcut", "application/x-ms-shortcut", "lnk");
    if (str(b, 0, "regf")) return T("Windows registry hive", "application/octet-stream", "dat", ["hiv"]);
    if (str(b, 0, "Cr24")) return T("Chrome extension", "application/x-chrome-extension", "crx");
    // audio / video
    if (str(b, 0, "ID3") || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return T("MP3 audio", "audio/mpeg", "mp3");
    if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return T("AAC audio (ADTS)", "audio/aac", "aac");
    if (str(b, 0, "fLaC")) return T("FLAC audio", "audio/flac", "flac");
    if (str(b, 0, "OggS")) {
      const s = ascii(b, 0, 80);
      if (s.includes("OpusHead")) return T("Opus audio", "audio/ogg", "opus", ["ogg"]);
      if (s.includes("theora")) return T("Ogg video", "video/ogg", "ogv", ["ogg"]);
      return T("Ogg Vorbis audio", "audio/ogg", "ogg", ["oga"]);
    }
    if (str(b, 0, "RIFF") && str(b, 8, "WAVE")) return T("WAV audio", "audio/wav", "wav");
    if (str(b, 0, "RIFF") && str(b, 8, "AVI ")) return T("AVI video", "video/x-msvideo", "avi");
    if (str(b, 0, "FORM") && (str(b, 8, "AIFF") || str(b, 8, "AIFC"))) return T("AIFF audio", "audio/aiff", "aiff", ["aif"]);
    if (str(b, 0, "MThd")) return T("MIDI music", "audio/midi", "mid", ["midi"]);
    if (str(b, 0, "#!AMR")) return T("AMR voice recording", "audio/amr", "amr");
    if (at(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
      const s = ascii(b, 0, 64);
      return s.includes("webm") ? T("WebM video", "video/webm", "webm") : T("Matroska video (MKV)", "video/x-matroska", "mkv", ["mka", "mk3d"]);
    }
    if (at(b, 0, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) return T("Windows Media (WMV/WMA)", "video/x-ms-asf", "wmv", ["wma", "asf"]);
    if (str(b, 0, "FLV\x01")) return T("Flash video", "video/x-flv", "flv");
    if (b[0] === 0x47 && b.length > 376 && b[188] === 0x47 && b[376] === 0x47) return T("MPEG transport stream", "video/mp2t", "ts", ["mts", "m2ts"]);
    if (at(b, 0, [0x00, 0x00, 0x01, 0xba])) return T("MPEG video", "video/mpeg", "mpg", ["mpeg", "vob"]);
    // fonts
    if (at(b, 0, [0x00, 0x01, 0x00, 0x00, 0x00])) return T("TrueType font", "font/ttf", "ttf");
    if (str(b, 0, "OTTO")) return T("OpenType font", "font/otf", "otf");
    if (str(b, 0, "wOFF")) return T("Web font (WOFF)", "font/woff", "woff");
    if (str(b, 0, "wOF2")) return T("Web font (WOFF2)", "font/woff2", "woff2");
    if (str(b, 0, "ttcf")) return T("TrueType font collection", "font/collection", "ttc");
    // misc
    if (str(b, 0, "d8:announce") || str(b, 0, "d13:announce-list") || str(b, 0, "d4:info")) return T("BitTorrent file", "application/x-bittorrent", "torrent");
    if (at(b, 0, [0x23, 0x45, 0x58, 0x54, 0x4d, 0x33, 0x55])) return T("M3U playlist", "audio/x-mpegurl", "m3u", ["m3u8"]);
    if (str(b, 0, "BEGIN:VCARD")) return T("Contact card (vCard)", "text/vcard", "vcf");
    if (str(b, 0, "-----BEGIN PGP MESSAGE")) return T("PGP encrypted message", "application/pgp-encrypted", "asc", ["gpg", "pgp"]);
    if (str(b, 0, "age-encryption.org")) return T("age encrypted file", "application/octet-stream", "age");
    if (at(b, 0, [0x4b, 0x44, 0x4d, 0x56])) return T("VMware disk (VMDK)", "application/x-vmdk", "vmdk");
    if (str(b, 0, "conectix")) return T("Virtual hard disk (VHD)", "application/x-vhd", "vhd");
    if (str(b, 0, "vhdxfile")) return T("Virtual hard disk (VHDX)", "application/x-vhdx", "vhdx");
  }
  return textKind(b, name);
}
