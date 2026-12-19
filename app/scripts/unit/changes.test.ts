// Unit tests: markup pixel helpers (blur, background detection, arrow geometry) and the ExifTool view logic.
// Run: node scripts/unit/changes.test.ts
import { arrowGeometry, blurSigma, detectBackground, gaussianBlurRect, toHex } from "../../src/lib/markup.ts";
import * as M from "../../src/lib/exiftoolview.ts";
import { fractionsFor, placeWatermark } from "../../src/lib/watermark.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };

// ---------- blur ----------
{
  const W = 120, H = 80;
  const d = new Uint8ClampedArray(W * H * 4);
  // white image with black vertical stripes ("text") everywhere
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, v = x % 6 < 2 ? 0 : 255;
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
  }
  const orig = d.slice();
  const rect = { x: 30, y: 20, w: 60, h: 40 };
  gaussianBlurRect(d, W, H, rect, 8);
  let outsideSame = true, maxDev = 0, sumIn = 0, sumOrig = 0, cnt = 0, alphaOk = true;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const inside = x >= 30 && x < 90 && y >= 20 && y < 60;
    if (!inside) { if (d[i] !== orig[i] || d[i + 3] !== 255) outsideSame = false; continue; }
    if (d[i + 3] !== 255) alphaOk = false;
    sumIn += d[i]; sumOrig += orig[i]; cnt++;
    if (x > 40 && x < 80 && y > 30 && y < 50) maxDev = Math.max(maxDev, Math.abs(d[i] - 170));
  }
  ok(outsideSame, "blur leaves pixels outside the rect untouched");
  ok(alphaOk, "blurred area stays fully opaque");
  ok(maxDev < 12, `stripes are smoothed out in the middle (max deviation ${maxDev})`);
  ok(Math.abs(sumIn / cnt - sumOrig / cnt) < 6, "blur keeps the average colour (no grey overlay)");
  ok(blurSigma(1920, 1080) >= 12 && blurSigma(100, 100) === 12 && blurSigma(20000, 20000) === 60 && blurSigma(1200, 500, 400, 120) === 20, "blur strength scales with image and area, clamped");
}
// colour preserved: a red area blurs to red, not grey
{
  const W = 40, H = 40, d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { d[i * 4] = 220; d[i * 4 + 1] = 30; d[i * 4 + 2] = 40; d[i * 4 + 3] = 255; }
  gaussianBlurRect(d, W, H, { x: 5, y: 5, w: 30, h: 30 }, 10);
  const i = (20 * W + 20) * 4;
  ok(Math.abs(d[i] - 220) <= 1 && Math.abs(d[i + 1] - 30) <= 1 && Math.abs(d[i + 2] - 40) <= 1, "uniform colour survives blur unchanged");
}

// ---------- background detection ----------
function canvasWithText(W: number, H: number, bg: number[], fg: number[]) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    // "text" block rows 20..40, glyph stripes, which also cross the selection edge on the left
    const text = y >= 20 && y < 40 && x >= 15 && x < 160 && x % 5 < 2;
    const c = text ? fg : bg;
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
  }
  return d;
}
{
  const d = canvasWithText(200, 60, [255, 255, 255], [0, 0, 0]);
  ok(toHex(detectBackground(d, 200, 60, { x: 18, y: 18, w: 120, h: 24 })) === "#ffffff", "black text on white -> white");
  const g = canvasWithText(200, 60, [51, 51, 51], [255, 255, 255]);
  ok(toHex(detectBackground(g, 200, 60, { x: 18, y: 18, w: 120, h: 24 })) === "#333333", "white text on dark grey -> #333333");
  // selection covering the whole image: falls back to its own border
  const full = canvasWithText(200, 60, [10, 200, 30], [0, 0, 0]);
  ok(toHex(detectBackground(full, 200, 60, { x: 0, y: 0, w: 200, h: 60 })) === "#0ac81e", "whole-image selection uses the inner border");
}

// ---------- arrow ----------
{
  const g = arrowGeometry(100, 100, 300, 100, 8);
  ok(g.head[0][0] === 300 && g.head[0][1] === 100, "arrow tip is exactly the drag end point");
  const baseHalf = Math.abs(g.head[1][1] - g.head[2][1]) / 2;
  ok(baseHalf > 8 / 2 * 3, `head is much wider than the shaft (${baseHalf})`);
  ok(g.shaftEnd[0] < 300 && g.shaftEnd[0] > 300 - 8 * 4.8, "shaft ends inside the head, not at the tip");
  const d = arrowGeometry(0, 0, -50, -50, 4);
  ok(d.head[0][0] === -50 && d.head[0][1] === -50 && d.shaftEnd[0] > -50 && d.shaftEnd[1] > -50, "arrow points the right way when dragged up-left");
  const short = arrowGeometry(0, 0, 10, 0, 10);
  ok(short.head[1][0] >= 0 - 1e-9, "head of a very short arrow is scaled down to fit");
}

// ---------- watermark placement ----------
{
  const a = placeWatermark(4000, 3000, 400, 100, 1, 1);
  const m = Math.round(3000 * 0.03);
  ok(a.x === 4000 - 400 - m && a.y === 3000 - 100 - m, "fx/fy 1/1 = bottom right with margin (same as the old preset)");
  const c = placeWatermark(1000, 1000, 100, 100, 0.5, 0.5);
  ok(c.x === 450 && c.y === 450, "0.5/0.5 centres it");
  const f = fractionsFor(4000, 3000, 400, 100, 1234, 777);
  const back = placeWatermark(4000, 3000, 400, 100, f.fx, f.fy);
  ok(Math.abs(back.x - 1234) <= 1 && Math.abs(back.y - 777) <= 1, "fractionsFor inverts placeWatermark");
  const clamped = placeWatermark(1000, 500, 100, 50, 5, -5);
  ok(clamped.x === 900 && clamped.y === 0, "position is clamped inside the image");
  // same fractions on a portrait image land at the same relative spot
  const p = placeWatermark(1200, 1800, 120, 30, f.fx, f.fy);
  ok(Math.abs((p.x + 60) / 1200 - (back.x + 200) / 4000) < 0.06, "relative position is kept across aspect ratios");
}

// ---------- exiftool view ----------
{
  const json = JSON.stringify([{
    SourceFile: "C:/x/a b.jpg",
    "ExifTool:ExifToolVersion": { desc: "ExifTool Version Number", val: 13.69 },
    "File:System:FileName": { desc: "File Name", val: "a b.jpg" },
    "File:System:FileModifyDate": { desc: "File Modification Date/Time", val: "2024:01:02 03:04:05+01:00" },
    "EXIF:IFD0:Make": { desc: "Make", val: "Canon" },
    "EXIF:IFD0:Model": { desc: "Camera Model Name", val: "Canon EOS R5" },
    "EXIF:IFD0:Orientation": { desc: "Orientation", num: 6, val: "Rotate 90 CW" },
    "EXIF:ExifIFD:DateTimeOriginal": { desc: "Date/Time Original", val: "2024:07:15 18:30:00" },
    "EXIF:ExifIFD:SerialNumber": { desc: "Serial Number", val: "123" },
    "EXIF:GPS:GPSLatitude": { desc: "GPS Latitude", num: 52.52, val: "52 deg 31' 12.00\"" },
    "EXIF:IFD1:ThumbnailImage": { desc: "Thumbnail Image", val: "(Binary data 5022 bytes, use -b option to extract)" },
    "XMP:XMP-dc:Subject": { desc: "Subject", val: ["Strand", "Meer"] },
    "IPTC:Keywords": { desc: "Keywords", val: "Urlaub" },
    "PNG:Parameters": { desc: "Parameters", val: "a cat\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1" },
    "Composite:GPSLatitude": { desc: "GPS Latitude", num: 52.52, val: "52 deg 31' 12.00\" N" },
    "Composite:GPSLongitude": { desc: "GPS Longitude", num: 13.41, val: "13 deg 24' 36.00\" E" },
  }]);
  const p = M.parseExiftoolJson(json);
  ok(p.rows.length === 15, `parsed all tags (${p.rows.length})`);
  const kw = p.rows.find((r) => r.name === "Keywords")!;
  ok(kw.g0 === "IPTC" && kw.g1 === "IPTC" && M.writeTag(kw) === "IPTC:Keywords", "two-part key -> g0 = g1");
  const mk = p.rows.find((r) => r.name === "Make")!;
  ok(M.writeTag(mk) === "IFD0:Make" && M.listwGroup(mk) === "EXIF", "EXIF rows write via family-1 group, writability via EXIF list");
  const fm = p.rows.find((r) => r.name === "FileModifyDate")!;
  ok(M.writeTag(fm) === "System:FileModifyDate" && M.listwGroup(fm) === "File", "file date writable via System group");
  ok(M.listwGroup(p.rows.find((r) => r.name === "FileName")!) === "", "file name is read-only");
  ok(M.listwGroup(p.rows.find((r) => r.g0 === "Composite")!) === "", "composite tags are read-only");
  ok(M.listwGroup(p.rows.find((r) => r.name === "ThumbnailImage")!) === "", "binary tags are not edited as text");
  const sub = p.rows.find((r) => r.name === "Subject")!;
  ok(sub.list && M.valueText(sub.val) === "Strand\nMeer", "lists display one item per line");
  const o = p.rows.find((r) => r.name === "Orientation")!;
  ok(M.rowText(o, false) === "Rotate 90 CW" && M.rowText(o, true) === "6", "raw values available");
  const cats = M.buildCategories(p.rows).map((c) => c.id);
  ok(cats[0] === "AI" && cats.includes("GPS") && cats.indexOf("EXIF") < cats.indexOf("XMP") && cats.at(-1) === "ExifTool", `category order ${cats.join(",")}`);
  ok(M.buildCategories(p.rows).find((c) => c.id === "GPS")!.rows.length === 1, "GPS rows from EXIF:GPS");
  ok(M.filterRows(p.rows, "canon r5").length === 1 && M.filterRows(p.rows, "rotate").length === 1 && M.filterRows(p.rows, "XMP-dc").length === 1, "filter searches names, groups and values");
  ok(M.gpsInfo(p.rows)?.lat === 52.52, "GPS from composite numbers");
  ok(M.privacyFindings(p.rows).includes("GPS location") && M.privacyFindings(p.rows).includes("device serial number"), "privacy findings");
  ok(M.isAiRow(p.rows.find((r) => r.name === "Parameters")!), "A1111 parameters detected as AI data");
  ok(M.isAiRow({ ...mk, name: "UserComment", val: "x\nSteps: 30, Sampler: DPM++, CFG scale: 5, Seed: 9" }), "A1111 JPEG UserComment detected");
  ok(M.isAiRow({ ...mk, name: "DigitalSourceType", val: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia" }), "IPTC AI source type detected");
  ok(!M.isAiRow(mk), "normal tags are not AI");
  const sum = M.buildSummary(p.rows);
  ok(sum.find((s) => s.label === "Camera / device")?.value === "Canon EOS R5", "summary avoids repeating the make");

  ok(M.baseTagName("Description-de") === "Description" && M.baseTagName("Title-en-US") === "Title" && M.baseTagName("By-line") === "By-line", "language suffix stripped for writability");
  ok(M.isWritable({ ...mk, name: "Description-de" }, new Set(["Description"])) && !M.isWritable(mk, new Set(["Model"])), "isWritable");
  // validation
  const dto = p.rows.find((r) => r.name === "DateTimeOriginal")!;
  ok(M.validateChange("ExifIFD:DateTimeOriginal", "2024:13:01 00:00:00", false, dto) !== null, "invalid month rejected");
  ok(M.validateChange("ExifIFD:DateTimeOriginal", "15.07.2024", false, dto) !== null, "wrong date format rejected");
  ok(M.validateChange("ExifIFD:DateTimeOriginal", "2024:07:15 18:30:00+02:00", false, dto) === null, "valid date with zone accepted");
  ok(M.validateChange("XMP-dc:Title", "", false) !== null, "empty value rejected");
  ok(M.validateChange("bad tag!", "x", false) !== null, "invalid tag name rejected");
  ok(M.validateChange("IFD0:Orientation", "abc", true, o) !== null && M.validateChange("IFD0:Orientation", "6", true, o) === null, "raw numeric validation");
  ok(M.validateChange("IFD0:Model", "a\nb", false, p.rows.find((r) => r.name === "Model")) !== null, "multi-line rejected for plain EXIF strings");

  // write args
  ok(M.encodeValue(" a&b\n<c> ") === "&#x20;a&amp;b&#xa;&lt;c&gt;&#x20;", "values are entity-encoded for -E");
  const args = M.buildWriteArgs("C:\\Fotos\\Grüße & [1].jpg", [
    { tag: "IFD0:Artist", op: "set", value: "Jörg", raw: false, list: false },
    { tag: "XMP-dc:Subject", op: "set", value: "a\nb, c\n", raw: false, list: true },
    { tag: "IPTC:Keywords", op: "del" },
    { tag: "IFD0:Orientation", op: "set", value: "6", raw: true, list: false },
  ], { out: "C:\\out\\x.jpg" });
  ok(JSON.stringify(args) === JSON.stringify(["-E", "-m", "-api", "largefilesupport=1", "-IFD0:Artist=Jörg", "-XMP-dc:Subject=a", "-XMP-dc:Subject=b, c", "-IPTC:Keywords=", "-IFD0:Orientation#=6", "-IPTC:CodedCharacterSet=UTF8", "-o", "C:\\out\\x.jpg", "C:\\Fotos\\Grüße & [1].jpg"]), "write args " + JSON.stringify(args));
  ok(args.every((a) => !/[\r\n]/.test(a)), "no line breaks in arguments");
  let threw = false;
  try { M.buildWriteArgs("-delete_original", [], { overwrite: true }); } catch { threw = true; }
  ok(threw, "relative / option-like file paths are refused");
  ok(JSON.stringify(M.buildStripArgs("C:\\a.jpg", true, { overwrite: true })) === JSON.stringify(["-m", "-all=", "--ICC_Profile:all", "C:\\a.jpg"]), "strip args keep ICC");

  const wr = M.parseWriteResult("    1 image files created\r\n", "Warning: [minor] Some warning - C:\\x\\a b.jpg\r\n", 0);
  ok(wr.ok && wr.warnings[0] === "[minor] Some warning", "write result + warning without path");
  ok(!M.parseWriteResult("    1 image files copied\r\n", "Warning: Tag 'XMP-dc:Foo' is not defined\r\n", 0).ok, "copied-without-changes counts as failure");
  ok(!M.parseWriteResult("    0 image files updated\r\n    1 files weren't updated due to errors\r\n", "Error: Not a valid JPEG - C:\\a.jpg", 1).ok, "errors fail");

  const v = M.verifyChanges(p.rows, [{ tag: "IFD0:Make", op: "set", value: "Canon", raw: false, list: false }, { tag: "IPTC:Keywords", op: "del" }, { tag: "XMP-dc:Title", op: "set", value: "x", raw: false, list: false }]);
  ok(v[0].ok && !v[1].ok && !v[2].ok, "verification detects present/absent values " + JSON.stringify(v));
}

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
