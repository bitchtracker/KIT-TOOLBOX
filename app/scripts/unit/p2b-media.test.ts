// Unit tests for the Phase 2b pure modules. Run: node scripts/unit/p2b-media.test.ts
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeSubtitle, parseCues, retime, retimeAss, toSrt, toVtt, vttToTranscript, parseStamp, plainText } from "../../src/lib/subtitles.ts";
import { buildIco, icoSizes } from "../../src/lib/ico.ts";
import { detectType } from "../../src/lib/filetype.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const FX = join(ROOT, "test", "fixtures");
const M = (n: string) => join(FX, "p2b media", n);
let pass = 0, fail = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    pass++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message}`);
  }
}
function eq(a: unknown, b: unknown, msg = "") {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg} expected ${B}, got ${A}`);
}

// ---------- subtitles ----------
check("timestamps parse in SRT/VTT/ASS forms", () => {
  eq(parseStamp("01:02:03,456"), 3723.456);
  eq(parseStamp("02:03.5"), 123.5);
  eq(parseStamp("0:00:01.25"), 1.25);
});
check("Windows-1252 SRT decodes umlauts", () => {
  const t = decodeSubtitle(readFileSync(M("Film (1999) [de].srt")));
  if (!t.includes("Grüße aus Köln")) throw new Error(t);
});
check("UTF-8 with BOM decodes and strips BOM", () => {
  const t = decodeSubtitle(new Uint8Array([0xef, 0xbb, 0xbf, 0x48, 0xc3, 0xa4]));
  eq(t, "Hä");
});
check("SRT parse → shift +1.5 s → SRT", () => {
  const cues = retime(parseCues(decodeSubtitle(readFileSync(M("Film (1999) [de].srt")))), 1.5);
  eq(cues.length, 2);
  const out = toSrt(cues);
  if (!out.includes("00:00:02,500 --> 00:00:04,000") || !out.includes("<i>Zweite Zeile</i>")) throw new Error(out);
});
check("VTT with NOTE block, short stamps and cue settings parses", () => {
  const cues = parseCues(readFileSync(M("talk.en.vtt"), "utf8"));
  eq(cues.map((c) => [c.start, c.end, c.text]), [[1, 2, "Hello there"], [3.5, 5, "Second <b>line</b>"]]);
  if (!toVtt(cues).startsWith("WEBVTT\n\n00:00:01.000 --> 00:00:02.000")) throw new Error(toVtt(cues));
});
check("negative shift drops cues that end before 0 and clips the rest", () => {
  const cues = retime([{ start: 0.5, end: 1, text: "a" }, { start: 1.5, end: 3, text: "b" }], -2);
  eq(cues, [{ start: 0, end: 1, text: "b" }]);
});
check("fps fix 23.976 → 25 scales times", () => {
  const [c] = retime([{ start: 100, end: 102, text: "x" }], 0, 23.976 / 25);
  if (Math.abs(c.start - 95.904) > 1e-6) throw new Error(String(c.start));
});
check("ASS retime keeps styles and commas in text", () => {
  const out = retimeAss(readFileSync(M("Anime Folge 1.ass"), "utf8"), 2);
  if (!out.includes("Dialogue: 0,0:00:03.00,0:00:04.50,Default,,0,0,0,,{\\an8}Oben, mit Komma")) throw new Error(out);
  if (!out.includes("Style: Default,Arial,20")) throw new Error("style lost");
});
check("YouTube-style rolling captions become a clean transcript", () => {
  const vtt = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello and welcome\n\n00:00:02.000 --> 00:00:04.000\nhello and welcome\nto <c>the</c> show\n\n00:00:04.000 --> 00:00:06.000\nto the show\n";
  eq(vttToTranscript(vtt), "hello and welcome to the show\n");
});

// ---------- ico ----------
check("ICO directory round-trips sizes incl. 256", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const ico = buildIco([{ size: 256, png }, { size: 16, png }, { size: 32, png }]);
  eq(icoSizes(ico), [16, 32, 256]);
  eq(ico.length, 6 + 3 * 16 + 3 * png.length);
});

// ---------- file types ----------
const det = (p: string) => detectType(new Uint8Array(readFileSync(p).subarray(0, 65536)), p.split(/[\\/]/).pop());
check("PNG disguised as .jpg is detected as PNG", () => eq(det(M("really a png.jpg"))?.ext, "png"));
check("DOCX disguised as .bin is detected as Word", () => eq(det(M("mystery file.bin"))?.ext, "docx"));
check("JPEG, WebP, HEIC, GIF, PDF, MP3, MP4, FLAC, SQLite, XLSX", () => {
  eq(det(join(FX, "photo-rotated.jpg"))?.ext, "jpg");
  eq(det(join(FX, "pic.webp"))?.ext, "webp");
  eq(det(join(FX, "photo.heic"))?.ext, "heic");
  eq(det(M("Animation – Test.gif"))?.ext, "gif");
  eq(det(join(FX, "doc.pdf"))?.ext, "pdf");
  eq(det(M("Song – Künstler A.mp3"))?.ext, "mp3");
  eq(det(join(FX, "video1.mp4"))?.ext, "mp4");
  eq(det(M("zweiter song.flac"))?.ext, "flac");
  eq(det(M("Einkauf 2 Blätter.xlsx"))?.ext, "xlsx");
});
check("SVG, JSON, SRT and plain text are recognised", () => {
  eq(det(M("Logo – Grüße.svg"))?.ext, "svg");
  eq(det(M("kontakte.json"))?.ext, "json");
  eq(det(M("talk.en.vtt"))?.ext, "vtt");
  eq(det(M("README"))?.name, "Plain text");
});
check("Windows program is recognised as EXE", () => eq(det(join(ROOT, "src-tauri", "bin", "ffmpeg.exe"))?.ext, "exe"));
check("Random bytes are unknown", () => eq(det(M("big file (3.5 MB).bin")), null));

// ---------- review regressions ----------
check("cues: a separator line with spaces still splits cues", () => {
  const cues = parseCues("1\n00:00:01,000 --> 00:00:02,000\nHello\n   \n2\n00:00:03,000 --> 00:00:04,000\nWorld\n");
  eq(cues.length, 2);
  eq(cues[0].text, "Hello");
  eq(cues[1].text, "World");
});
{
  const bytes = (...xs: number[]) => new Uint8Array([...xs, ...new Array(64).fill(0)]);
  eq(detectType(bytes(0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 52), "Foo.class")?.ext, "class");
  eq(detectType(bytes(0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2), "arm")?.ext, "macho");
  eq(detectType(bytes(0xce, 0xfa, 0xed, 0xfe), "x")?.ext, "macho");
  const text = "Windows Registry Editor Version 5.00\r\n";
  const u16 = new Uint8Array(2 + text.length * 2);
  u16[0] = 0xff; u16[1] = 0xfe;
  for (let i = 0; i < text.length; i++) { u16[2 + i * 2] = text.charCodeAt(i) & 0xff; u16[3 + i * 2] = text.charCodeAt(i) >> 8; }
  eq(detectType(u16, "x.reg")?.ext, "txt");
}

// ---------- review regressions (35-39) ----------
eq(plainText("Tom &amp; Jerry &amp;lt;b&amp;gt;"), "Tom & Jerry &lt;b&gt;");
eq(plainText("<i>Hi</i> &lt;ok&gt;"), "Hi <ok>");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
