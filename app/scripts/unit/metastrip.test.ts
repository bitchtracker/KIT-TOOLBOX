// Unit tests: Bulk Remove Metadata presets (classification, AI detection, ExifTool arguments, verification, summary).
// Run: node scripts/unit/metastrip.test.ts
import { parseExiftoolJson, type MetaRow } from "../../src/lib/exiftoolview.ts";
import * as S from "../../src/lib/metastrip.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

/** Build rows the way the app gets them: ExifTool -j -l -G0:1 JSON parsed by parseExiftoolJson. */
function rows(tags: Record<string, unknown>): MetaRow[] {
  const obj: Record<string, unknown> = { SourceFile: "C:/x/a.jpg" };
  for (const [k, v] of Object.entries(tags)) obj[k] = v !== null && typeof v === "object" && !Array.isArray(v) ? v : { desc: k, val: v };
  return parseExiftoolJson(JSON.stringify([obj])).rows;
}
const without = (rs: MetaRow[], ...keys: string[]) => rs.filter((r) => !keys.includes(r.key));
const keysOf = (rs: MetaRow[]) => rs.map((r) => r.key).sort();

// ---------- a camera JPEG ----------
const photo = rows({
  "File:FileType": "JPEG",
  "File:ImageDataHash": "aaa",
  "JFIF:JFIFVersion": "1.01",
  "EXIF:IFD0:Make": "KitTestCam",
  "EXIF:IFD0:Model": "Model X",
  "EXIF:IFD0:Orientation": { desc: "Orientation", val: "Rotate 90 CW", num: 6 },
  "EXIF:IFD0:Artist": "Anna Beispiel",
  "EXIF:IFD0:Copyright": "© 2024 Anna",
  "EXIF:IFD0:ImageDescription": "Strand am Abend",
  "EXIF:IFD0:Software": "Adobe Photoshop 25.0",
  "EXIF:IFD0:ModifyDate": "2024:07:16 10:00:00",
  "EXIF:ExifIFD:ExposureTime": "1/250",
  "EXIF:ExifIFD:FNumber": "4.0",
  "EXIF:ExifIFD:ISO": 200,
  "EXIF:ExifIFD:DateTimeOriginal": "2024:07:15 18:30:00",
  "EXIF:ExifIFD:OffsetTimeOriginal": "+02:00",
  "EXIF:ExifIFD:SerialNumber": "SN-0042",
  "EXIF:ExifIFD:LensModel": "Kit 24-70mm",
  "EXIF:ExifIFD:FlashpixVersion": "0100",
  "EXIF:ExifIFD:UserComment": "Schöner Tag",
  "EXIF:GPS:GPSLatitude": "52 deg 31' 12.00\"",
  "EXIF:GPS:GPSLongitude": "13 deg 24' 36.00\"",
  "EXIF:IFD1:ThumbnailImage": "(Binary data 949 bytes, use -b option to extract)",
  "MakerNotes:Canon:InternalSerialNumber": "XYZ",
  "MakerNotes:Canon:FirmwareVersion": "1.0.2",
  "IPTC:City": "Berlin",
  "IPTC:Keywords": "Urlaub",
  "IPTC:DateCreated": "2024:07:15",
  "XMP:XMP-x:XMPToolkit": "Image::ExifTool 13.69",
  "XMP:XMP-dc:Subject": ["Strand", "Meer"],
  "XMP:XMP-dc:Rights": "© Anna",
  "XMP:XMP-exif:GPSAltitude": "34 m",
  "XMP:XMP-photoshop:DateCreated": "2024:07:15",
  "XMP:XMP-photoshop:Country": "Deutschland",
  "XMP:XMP-iptcExt:LocationCreatedCity": "Berlin",
  "XMP:XMP-aux:Lens": "Kit 24-70",
  "XMP:XMP-xmp:CreatorTool": "GIMP 2.10",
  "XMP:XMP-iptcCore:CreatorCity": "Hamburg",
  "ICC_Profile:ICC-header:ProfileDateTime": "2023:01:01 00:00:00",
  "ICC_Profile:ICC-header:DeviceModel": "",
  "ICC_Profile:ICC_Profile:ProfileDescription": "sRGB",
  "Composite:GPSPosition": "52, 13",
});

// classification
{
  const ai = S.aiKeys(photo);
  const cat = (k: string) => S.categorize(photo.find((r) => r.key === k)!, ai);
  eq(ai.size, 0, "no AI data in a camera photo (Photoshop / GIMP are not AI)");
  eq(cat("EXIF:ExifIFD:ExposureTime"), "camera", "ExposureTime is camera");
  eq(cat("EXIF:ExifIFD:FlashpixVersion"), "other", "FlashpixVersion is not camera");
  eq(cat("MakerNotes:Canon:FirmwareVersion"), "camera", "MakerNotes are camera");
  eq(cat("XMP:XMP-aux:Lens"), "camera", "XMP-aux is camera");
  eq(cat("EXIF:GPS:GPSLatitude"), "location", "GPS");
  eq(cat("IPTC:City"), "location", "IPTC City");
  eq(cat("XMP:XMP-photoshop:Country"), "location", "XMP Country");
  eq(cat("XMP:XMP-iptcExt:LocationCreatedCity"), "location", "LocationCreated struct");
  eq(cat("EXIF:ExifIFD:OffsetTimeOriginal"), "datetime", "OffsetTime");
  eq(cat("IPTC:DateCreated"), "datetime", "IPTC date");
  eq(cat("EXIF:IFD0:Copyright"), "copyright", "Copyright");
  eq(cat("XMP:XMP-dc:Rights"), "copyright", "Rights");
  eq(cat("EXIF:IFD0:Artist"), "author", "Artist");
  eq(cat("XMP:XMP-iptcCore:CreatorCity"), "author", "CreatorCity is author contact, not the photo location");
  eq(cat("XMP:XMP-xmp:CreatorTool"), "software", "CreatorTool is software, not author");
  eq(cat("EXIF:IFD0:ImageDescription"), "description", "description");
  eq(cat("ICC_Profile:ICC-header:ProfileDateTime"), "icc", "ICC dates belong to the colour profile");
  eq(cat("EXIF:IFD0:Orientation"), "orientation", "orientation");
  ok(S.isInfo(photo.find((r) => r.key === "Composite:GPSPosition")!), "Composite is info");
  ok(S.isStructural(photo.find((r) => r.key === "JFIF:JFIFVersion")!), "JFIF is structure");
}

// Standard
{
  const p = S.planStrip(photo, "standard");
  const t = keysOf(p.targets);
  for (const k of ["EXIF:IFD0:Make", "EXIF:IFD0:Model", "EXIF:IFD0:Software", "EXIF:IFD0:ModifyDate", "EXIF:ExifIFD:ExposureTime", "EXIF:ExifIFD:FNumber", "EXIF:ExifIFD:ISO",
    "EXIF:ExifIFD:DateTimeOriginal", "EXIF:ExifIFD:OffsetTimeOriginal", "EXIF:ExifIFD:SerialNumber", "EXIF:ExifIFD:LensModel", "EXIF:GPS:GPSLatitude", "EXIF:GPS:GPSLongitude",
    "MakerNotes:Canon:InternalSerialNumber", "IPTC:City", "IPTC:DateCreated", "XMP:XMP-exif:GPSAltitude", "XMP:XMP-photoshop:DateCreated", "XMP:XMP-photoshop:Country",
    "XMP:XMP-iptcExt:LocationCreatedCity", "XMP:XMP-aux:Lens", "XMP:XMP-xmp:CreatorTool"]) ok(t.includes(k), `standard targets ${k}`);
  for (const k of ["EXIF:IFD0:Artist", "EXIF:IFD0:Copyright", "EXIF:IFD0:ImageDescription", "EXIF:IFD0:Orientation", "EXIF:ExifIFD:UserComment", "IPTC:Keywords",
    "XMP:XMP-dc:Rights", "XMP:XMP-dc:Subject", "ICC_Profile:ICC-header:ProfileDateTime", "ICC_Profile:ICC_Profile:ProfileDescription", "EXIF:IFD1:ThumbnailImage",
    "XMP:XMP-iptcCore:CreatorCity", "EXIF:ExifIFD:FlashpixVersion", "Composite:GPSPosition", "JFIF:JFIFVersion"]) ok(!t.includes(k), `standard keeps ${k}`);
  for (const a of ["-GPS:all=", "-MakerNotes:all=", "-IFD0:Make=", "-ExifIFD:DateTimeOriginal=", "-IPTC:City=", "-XMP-exif:GPSAltitude=", "-XMP-iptcExt:LocationCreated=", "-XMP-photoshop:DateCreated="])
    ok(p.args.includes(a), `standard arg ${a}`);
  ok(!p.args.some((a) => /GPSLatitude=|InternalSerialNumber=/.test(a)), "group deletes replace per-tag args for GPS / MakerNotes");
  eq(p.args.filter((a) => a === "-GPS:all=").length, 1, "group args are not repeated");
  const pk = keysOf(p.preserve);
  for (const k of ["EXIF:IFD0:Copyright", "EXIF:IFD0:Artist", "ICC_Profile:ICC_Profile:ProfileDescription", "EXIF:IFD0:Orientation"]) ok(pk.includes(k), `standard preserves ${k}`);
  ok(!pk.includes("XMP:XMP-x:XMPToolkit"), "XMPToolkit is volatile");
  ok(!p.aiConfig, "standard doesn't need the AI config");
}

// All
{
  const p = S.planStrip(photo, "all", { keepIcc: true, keepOrientation: true });
  eq(p.args, ["-all=", "--ICC_Profile:all", "-IFD0:Make=", "-IFD0:Model=", "-IFD0:Artist=", "-IFD0:Copyright=", "-IFD0:ImageDescription=", "-IFD0:Software=", "-IFD0:ModifyDate=", "-tagsFromFile", "@", "-EXIF:Orientation"], "all args, keeping ICC + orientation");
  ok(p.keptByChoice.every((r) => S.isIcc(r) || S.isOrientation(r)) && p.keptByChoice.length === 4, "kept by choice: 3 ICC rows + orientation");
  ok(!p.targets.some((r) => S.isInfo(r) || S.isStructural(r)), "all never targets info/structure rows");
  ok(p.targets.some((r) => r.key === "EXIF:IFD1:ThumbnailImage"), "all removes the thumbnail");
  const p2 = S.planStrip(photo, "all", { keepIcc: false, keepOrientation: false });
  eq(p2.args.filter((a) => !a.startsWith("-IFD0:")), ["-all="], "all args without keeping anything");
  ok(p2.args.includes("-IFD0:Orientation="), "orientation deleted when not kept");
  ok(p2.targets.some((r) => S.isIcc(r)) && p2.keptByChoice.length === 0, "ICC targeted when not kept");
  const upright = photo.map((r) => (r.name === "Orientation" ? { ...r, val: "Horizontal (normal)", num: 1 } : r));
  ok(!S.planStrip(upright, "all").args.includes("-tagsFromFile"), "normal orientation isn't copied back");
  const upPlan = S.planStrip(upright, "all");
  ok(upPlan.targets.some(S.isOrientation) && !upPlan.preserve.some(S.isOrientation), "upright orientation is removed, not expected to stay");
  ok(!upPlan.keptByChoice.some(S.isOrientation), "upright orientation isn't listed as kept by choice");
  const empty = rows({ "File:FileType": "PNG", "PNG:ImageWidth": 10, "PNG:ImageHeight": 10 });
  eq(S.planStrip(empty, "all").args, [], "nothing to remove → no args");
}

// ---------- AI data ----------
const sdPng = rows({
  "File:FileType": "PNG",
  "PNG:ImageWidth": 640,
  "PNG:Parameters": "a lighthouse at dusk\nNegative prompt: blurry\nSteps: 28, Sampler: DPM++ 2M Karras, CFG scale: 6.5, Seed: 1234567890, Model: sdxl_base",
  "PNG:Prompt": "{\"3\": {\"class_type\": \"KSampler\"}}",
  "PNG:Workflow": "{\"nodes\": []}",
  "PNG:Description-de": "Leuchtturm – Grüße 東京",
  "PNG:Copyright": "© Kit",
  "PNG:CreationTime": "2024:01:02 03:04:05",
});
{
  const p = S.planStrip(sdPng, "ai");
  eq(keysOf(p.targets), ["PNG:PNG:Parameters", "PNG:PNG:Prompt", "PNG:PNG:Workflow"].map((k) => k.replace("PNG:PNG:", "PNG:")).sort(), "AI Only targets the A1111 / ComfyUI chunks");
  eq(p.args, ["-PNG:Parameters=", "-PNG:Prompt=", "-PNG:Workflow="], "AI Only args");
  ok(p.aiConfig, "AI Only loads the AI PNG config");
  ok(keysOf(p.preserve).includes("PNG:Description-de") && keysOf(p.preserve).includes("PNG:Copyright") && keysOf(p.preserve).includes("PNG:CreationTime"), "AI Only keeps description, copyright, date");
  const st = S.planStrip(sdPng, "standard");
  eq(keysOf(st.targets), ["PNG:CreationTime"], "Standard keeps AI data, removes the date");
}
{
  const r = rows({
    "File:FileType": "JPEG",
    "EXIF:IFD0:Make": "Canon",
    "EXIF:IFD0:Software": "ComfyUI",
    "EXIF:ExifIFD:UserComment": "portrait\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 42",
    "EXIF:GPS:GPSLatitude": "1",
    "XMP:XMP-iptcExt:DigitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    "XMP:XMP-xmp:CreatorTool": "Adobe Firefly",
    "XMP:XMP-dc:Description": "A normal caption",
    "XMP:XMP-dc:Creator": "Anna",
    "XMP:XMP-sdgen:Seed": "42",
    "XMP:XMP-sdgen:Sampler": "Euler",
    "XMP:XMP-photoshop:History": "edited",
  });
  const p = S.planStrip(r, "ai");
  eq(p.args.sort(), ["-ExifIFD:UserComment=", "-IFD0:Software=", "-XMP-iptcExt:DigitalSourceType=", "-XMP-sdgen:all=", "-XMP-xmp:CreatorTool="].sort(), "AI Only args for EXIF/XMP AI fields + an AI-only XMP namespace");
  ok(!p.targets.some((x) => ["EXIF:IFD0:Make", "EXIF:GPS:GPSLatitude", "XMP:XMP-dc:Description", "XMP:XMP-dc:Creator"].includes(x.key)), "AI Only keeps camera, GPS, caption, author");
  const ps = rows({ "EXIF:IFD0:Software": "Adobe Photoshop 2024", "XMP:XMP-xmp:CreatorTool": "Adobe Lightroom Classic", "PNG:Software": "GIMP 2.10" });
  eq(S.aiKeys(ps).size, 0, "Photoshop / Lightroom / GIMP are not AI");
  const gens = ["Stable Diffusion", "AUTOMATIC1111", "ComfyUI", "Fooocus", "Midjourney", "DALL·E 3", "ChatGPT", "Adobe Firefly", "FLUX.1-dev", "NovelAI", "Ideogram"];
  for (const g of gens) ok(S.aiKeys(rows({ "EXIF:IFD0:Software": g })).size === 1, `generator recognised: ${g}`);
}
// NovelAI keeps the prompt in normal PNG text tags
{
  const nai = rows({
    "PNG:Title": "AI generated image",
    "PNG:Description": "a cat in a hat",
    "PNG:Software": "NovelAI",
    "PNG:Source": "Stable Diffusion XL 8BA2AF87",
    "PNG:GenerationTime": "3.2",
    "PNG:Comment": "{\"prompt\": \"a cat in a hat\", \"uc\": \"lowres\", \"steps\": 28, \"seed\": 1}",
    "PNG:Copyright": "mine",
  });
  eq([...S.aiKeys(nai)].sort(), ["PNG:Comment", "PNG:Description", "PNG:GenerationTime", "PNG:Software", "PNG:Source", "PNG:Title"], "NovelAI fields");
  const plain = rows({ "PNG:Title": "AI generated image", "PNG:Description": "a cat in a hat" });
  eq(S.aiKeys(plain).size, 0, "no AI evidence → title/description stay");
  const mj = rows({ "PNG:Description": "a cat --ar 3:2 Job ID: 0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b", "PNG:Author": "user" });
  eq([...S.aiKeys(mj)], ["PNG:Description"], "Midjourney description with Job ID");
}
// C2PA and edit history
{
  const c2 = rows({
    "File:FileType": "PNG",
    "JUMBF:JUMBF:JUMDLabel": "c2pa",
    "JUMBF:JUMBF:ClaimGeneratorInfoName": "ChatGPT",
    "JUMBF:JUMBF:ActionsDigitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
  });
  const p = S.planStrip(c2, "ai");
  eq(p.args, ["-JUMBF:all="], "AI C2PA manifest removed as a whole");
  ok(p.notes.some((x) => /as a whole|whole C2PA/.test(x)), "note explains C2PA goes as a whole");
  const cam = rows({ "JUMBF:JUMBF:JUMDLabel": "c2pa", "JUMBF:JUMBF:ClaimGeneratorInfoName": "Leica M11-P", "JUMBF:JUMBF:ActionsAction": "c2pa.created" });
  eq(S.planStrip(cam, "ai").args, [], "a camera's C2PA manifest is not AI");
  const hAll = rows({ "XMP:XMP-xmpMM:HistorySoftwareAgent": ["Adobe Firefly"], "XMP:XMP-xmpMM:HistoryAction": ["created"] });
  const ph = S.planStrip(hAll, "ai");
  ok(ph.args.includes("-XMP-xmpMM:History=") && ph.targets.length === 2, "history listing only AI tools is removed");
  const hMix = rows({ "XMP:XMP-xmpMM:HistorySoftwareAgent": ["Adobe Firefly", "Adobe Photoshop 25.0"], "XMP:XMP-xmpMM:HistoryAction": ["created", "saved"] });
  const pm = S.planStrip(hMix, "ai");
  ok(!pm.args.length && pm.notes.some((x) => /history/i.test(x)), "mixed history kept and reported");
}

// ---------- arguments ----------
{
  const p = S.planStrip(sdPng, "ai");
  const a = S.buildPresetArgs("C:\\Bilder\\KI Bild [seed 1234] & Grüße.png", p, { out: "D:\\out\\KI Bild [seed 1234] & Grüße-clean.png" });
  eq(a.slice(0, 3), ["-m", "-api", "largefilesupport=1"], "common args");
  eq(a.slice(-3), ["-o", "D:\\out\\KI Bild [seed 1234] & Grüße-clean.png", "C:\\Bilder\\KI Bild [seed 1234] & Grüße.png"], "-o then source");
  const b = S.buildPresetArgs("C:\\a.png", p, { overwrite: true });
  ok(!b.includes("-o") && b[b.length - 1] === "C:\\a.png", "in place: no -o");
  ok(![...a, ...b].some((x) => /overwrite_original/i.test(x)), "never -overwrite_original");
  let threw = false; try { S.buildPresetArgs("rel.png", p, { overwrite: true }); } catch { threw = true; }
  ok(threw, "relative path rejected");
  threw = false; try { S.buildPresetArgs("C:\\a.png", S.planStrip(rows({ "PNG:ImageWidth": 1 }), "ai"), { overwrite: true }); } catch { threw = true; }
  ok(threw, "empty plan rejected");
  ok(!a.some((x) => /[\r\n]/.test(x)), "no line breaks in args");
}

// ---------- verification ----------
{
  const p = S.planStrip(photo, "standard");
  const tk = new Set(p.targets.map((r) => r.key));
  const after = photo.filter((r) => !tk.has(r.key) && !r.key.startsWith("Composite:GPS"));
  const v = S.verifyStrip(photo, after, p);
  eq(v.status, "ok", "standard verified ok");
  eq(v.removed.length, p.targets.length, "every target counted as removed");
  eq(v.imageUnchanged, true, "same image hash → unchanged");
  ok(/Verified/.test(v.message) && /image data unchanged/.test(v.message), "message: " + v.message);
  // ExifTool drops ExifVersion/FlashpixVersion with an ExifIFD that became empty: a note, not a loss
  const vh = S.verifyStrip(photo, without(after, "EXIF:ExifIFD:FlashpixVersion"), p);
  ok(vh.status === "ok" && vh.notes.some((x) => /housekeeping/.test(x) && x.includes("ExifIFD:FlashpixVersion")), "EXIF housekeeping drop is a note: " + JSON.stringify(vh));
  // a target that stays → partial, with ExifTool's warning as the reason
  const stuck = [...after, photo.find((r) => r.key === "IPTC:City")!];
  const v2 = S.verifyStrip(photo, stuck, p, ["Sorry, IPTC:City doesn't exist or isn't writable"]);
  eq(v2.status, "partial", "target left → partial");
  eq(v2.notRemoved, [{ field: "IPTC:City", reason: "Sorry, IPTC:City doesn't exist or isn't writable" }], "reason from warning");
  // a preserved field disappears → partial
  const v3 = S.verifyStrip(photo, without(after, "EXIF:IFD0:Copyright"), p);
  eq(v3.status, "partial", "lost copyright → partial");
  eq(v3.lost, ["IFD0:Copyright"], "lost list");
  // nothing removed → failed
  eq(S.verifyStrip(photo, photo, p).status, "failed", "nothing removed → failed");
  // pixels changed → failed
  const changed = after.map((r) => (r.name === "ImageDataHash" ? { ...r, val: "bbb" } : r));
  const v4 = S.verifyStrip(photo, changed, p);
  ok(v4.status === "failed" && v4.imageUnchanged === false, "image hash differs → failed");
  // no hash available (format without ImageDataHash support) → not claimed
  eq(S.verifyStrip(without(photo, "File:ImageDataHash"), without(after, "File:ImageDataHash"), p).imageUnchanged, null, "no hash → unknown");
}
{
  // All: structure that stays is reported, not counted as a failure; other leftovers are
  const p = S.planStrip(photo, "all");
  const after = rows({
    "File:FileType": "JPEG", "File:ImageDataHash": "aaa",
    "APP14:Adobe:DCTEncodeVersion": 100,
    "EXIF:IFD0:Orientation": { desc: "Orientation", val: "Rotate 90 CW", num: 6 },
    "EXIF:IFD0:YCbCrPositioning": "Centered",
    "ICC_Profile:ICC-header:ProfileDateTime": "2023:01:01 00:00:00",
    "ICC_Profile:ICC-header:DeviceModel": "",
    "ICC_Profile:ICC_Profile:ProfileDescription": "sRGB",
  });
  const v = S.verifyStrip(photo, after, p);
  eq(v.status, "ok", "all verified ok: " + JSON.stringify(v.notRemoved));
  eq(v.structural, ["Adobe:DCTEncodeVersion"], "APP14 reported as file structure");
  eq(v.keptByChoice.length, 4, "kept by choice listed");
  const v2 = S.verifyStrip(photo, [...after, ...rows({ "XMP:XMP-unknown:Thing": "x" })], p);
  eq(v2.status, "partial", "metadata left by All → partial");
  eq(v2.notRemoved[0].field, "XMP-unknown:Thing", "left-over field named");
  const v3 = S.verifyStrip(photo, without(after, "ICC_Profile:ICC_Profile:ProfileDescription"), p);
  ok(v3.status === "partial" && v3.lost.includes("ICC_Profile:ProfileDescription"), "kept ICC must survive");
}
{
  // AI Only verified with the real fixture's layout
  const p = S.planStrip(sdPng, "ai");
  const after = without(sdPng, "PNG:Parameters", "PNG:Prompt", "PNG:Workflow");
  const v = S.verifyStrip(sdPng, after, p);
  eq(v.status, "ok", "AI Only ok");
  eq(v.removed.sort(), ["PNG:Parameters", "PNG:Prompt", "PNG:Workflow"], "AI fields removed");
  const v2 = S.verifyStrip(sdPng, without(after, "PNG:Description-de"), p);
  eq(v2.status, "partial", "description lost in AI Only → partial");
}

// ---------- summary ----------
{
  const okR = S.verifyStrip(sdPng, without(sdPng, "PNG:Parameters", "PNG:Prompt", "PNG:Workflow"), S.planStrip(sdPng, "ai"));
  const partR = S.verifyStrip(sdPng, without(sdPng, "PNG:Parameters", "PNG:Prompt"), S.planStrip(sdPng, "ai"), ["Warning: Tag 'PNG:Workflow' is not defined"]);
  const rep = S.summarizeStrip([
    { name: "a.png", status: "done", result: okR },
    { name: "b.png", status: "done", result: partR },
    { name: "kaputt ö.jpg", status: "failed", error: "This file is damaged or not a valid image (File format error)." },
    { name: "d.png", status: "cancelled" },
  ], "D:\\Out\\2026-12-19", false, "ai");
  const stat = (l: string) => rep.stats.find((s) => s.label === l)?.value;
  eq(stat("Processed"), "3 of 4", "processed");
  eq(stat("Successful"), "1", "successful");
  eq(stat("Partially successful"), "1", "partial");
  eq(stat("Failed"), "1", "failed");
  eq(stat("Fields removed"), "5", "fields removed (3 + 2)");
  eq(stat("Not removable"), "1", "not removable");
  const sec = (t: string) => rep.sections.find((s) => s.title.startsWith(t));
  eq(sec("Output folder")?.items, ["D:\\Out\\2026-12-19"], "output dir");
  ok(sec("Errors")!.items[0].startsWith("kaputt ö.jpg: This file is damaged"), "error listed");
  ok(/Workflow — Warning: Tag 'PNG:Workflow' is not defined|Workflow — Tag 'PNG:Workflow' is not defined/.test(sec("Could not be removed")!.items[0]), "not removable listed: " + sec("Could not be removed")!.items[0]);
  ok(sec("Removed (AI Only)")!.items.includes("PNG:Parameters ×2"), "removed fields aggregated");
  ok(!!sec("Cancelled"), "cancelled files mentioned");
  const inplace = S.summarizeStrip([{ name: "a.png", status: "done", result: okR }], "", true, "standard");
  ok(/backup/.test(inplace.sections[0].items[0]) && inplace.sections[0].title === "Files changed in place", "in-place summary mentions backups");
  eq(S.groupLabels(Array.from({ length: 20 }, (_, i) => `Canon:T${i}`).concat(["IFD0:Make", "IFD0:Make"])), ["Canon (20 tags)", "IFD0:Make ×2"], "groupLabels collapses big groups");
}
// damaged files
{
  const p = (tags: Record<string, unknown>) => parseExiftoolJson(JSON.stringify([{ SourceFile: "x", ...tags }]));
  eq(S.readProblem(p({ "ExifTool:Warning": "JPEG format error", "File:FileType": "JPEG" })), "JPEG format error", "JPEG format error → damaged");
  eq(S.readProblem(p({ "ExifTool:Error": "File format error" })), "File format error", "error → damaged");
  eq(S.readProblem(p({ "ExifTool:Warning": "[minor] Possibly incorrect maker notes offsets", "File:FileType": "JPEG" })), "", "minor warnings are fine");
  eq(S.readProblem(p({ "File:FileSize": "35 bytes" })), "Unknown file type", "no file type → unknown");
  eq(S.readProblem(p({ "ExifTool:Warning": "Invalid EXIF text encoding for UserComment", "File:FileType": "JPEG" })), "", "harmless warnings on valid files are fine");
  eq(S.readProblem(p({ "ExifTool:Warning": "Bad MakerNotes offset", "File:FileType": "JPEG" })), "", "maker-note warnings are fine");
  eq(S.readProblem(p({ "ExifTool:Warning": "Truncated PNG image", "File:FileType": "PNG" })), "Truncated PNG image", "truncated image → damaged");
  eq(S.readProblem(p({ "File:FileType": "PNG" })), "", "clean read");
}
// All on a TIFF: IFD0 is kept by -all=, its descriptive tags are deleted one by one
{
  const tif = rows({ "File:FileType": "TIFF", "EXIF:IFD0:ImageWidth": 320, "EXIF:IFD0:StripOffsets": 216, "EXIF:IFD0:Make": "ScanCo", "EXIF:IFD0:Copyright": "© Scan" });
  const p = S.planStrip(tif, "all");
  eq(p.args, ["-all=", "--ICC_Profile:all", "-IFD0:Make=", "-IFD0:Copyright="], "TIFF all args");
  ok(!p.targets.some((r) => r.name === "StripOffsets" || r.name === "ImageWidth"), "TIFF structure never targeted");
}
ok(S.STRIP_EXT.includes("heic") && S.STRIP_EXT.includes("webp") && S.STRIP_EXT.includes("tif") && !S.STRIP_EXT.includes("bmp"), "accepted formats = ExifTool-writable");
eq(S.PRESETS.map((p) => p.label), ["All", "Standard", "AI Only"], "three presets");

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
