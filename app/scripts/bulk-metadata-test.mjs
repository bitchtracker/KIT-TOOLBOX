// E2E test for "Bulk Remove Metadata" (tool id remove-metadata): drives the real app through CDP (preset cards,
// switches, Start, Cancel), then verifies every output independently with the ExifTool CLI (UTF-8 argument file),
// Python/PIL (pixels) and SHA-256 (originals untouched). Needs `tauri dev` with --remote-debugging-port=9333.
// Usage: node scripts/bulk-metadata-test.mjs [filter]
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { basename, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FIX = join(ROOT, "test", "fixtures");
const OUT = join(ROOT, "test", "out", "bulk-metadata");
const WORK = join(ROOT, "test", "out", "bulk meta – ä & [x]");
const WORK2 = join(ROOT, "test", "out", "bulk overwrite – ö & [y]");
const WORK3 = join(ROOT, "test", "out", "bulk cancel – ü & [z]");
const REVIEW = join(ROOT, "test", "out", "review");
const EXIFTOOL = join(ROOT, "src-tauri", "bin", "exiftool.exe");
const TOOL = "remove-metadata";
const filter = process.argv[2];
for (const d of [OUT, WORK, WORK2, WORK3]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); }
mkdirSync(REVIEW, { recursive: true });

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };

// ---------- independent checks ----------
const CFG = join(OUT, "_fixture-ai.cfg");
writeFileSync(CFG, "%Image::ExifTool::UserDefined = ( 'Image::ExifTool::PNG::TextualData' => { 'workflow' => { Name => 'Workflow' } } );\n1;\n");
/** ExifTool CLI with arguments in a UTF-8 argument file (Unicode paths survive). */
function et(args, { cfg = false } = {}) {
  const af = join(OUT, `cli-${process.pid}.args`);
  writeFileSync(af, args.join("\n") + "\n", "utf8");
  try { return execFileSync(EXIFTOOL, [...(cfg ? ["-config", CFG] : []), "-charset", "filename=utf8", "-@", af], { encoding: "utf8" }); }
  finally { rmSync(af, { force: true }); }
}
/** Metadata keys (family-1 group:tag) of a file, without File/System/Composite/ExifTool info. */
function meta(file) {
  const j = JSON.parse(et(["-j", "-G1", "-a", "-u", file], { cfg: true }))[0];
  const o = {};
  for (const [k, v] of Object.entries(j)) if (k !== "SourceFile" && !/^(ExifTool|System|File|Composite):/.test(k)) o[k] = v;
  return o;
}
const imgHash = (file) => et(["-s3", "-api", "ImageHashType=SHA256", "-ImageDataHash", file]).trim();
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const py = (code, ...args) => execFileSync("python", ["-X", "utf8", "-W", "ignore", "-c", code, ...args], { encoding: "utf8" }).trim();
/** Same pixels (PIL decodes raw pixels, without applying orientation or ICC). HEIC: ExifTool's image-data hash. */
function samePixels(a, b) {
  if (/\.hei[cf]$/i.test(a)) return imgHash(a) === imgHash(b) && imgHash(a).length === 64;
  return py(`import sys
from PIL import Image, ImageChops
a=Image.open(sys.argv[1]); b=Image.open(sys.argv[2])
print("same" if a.size==b.size and a.mode==b.mode and ImageChops.difference(a.convert("RGBA"),b.convert("RGBA")).getbbox() is None else "diff")`, a, b) === "same";
}
const keys = (m, re) => Object.keys(m).filter((k) => re.test(k));

// ---------- fixtures (work copies with Unicode / & / [] / spaces in names) ----------
const F = {
  ki: join(WORK, "KI Bild [seed 1234] & Grüße.png"),
  urlaub: join(WORK, "Urlaub 2024 – Café & Strand.jpg"),
  rich: join(WORK, "Reich – Ünïcode & [rich] 東京.jpg"),
  farbe: join(WORK, "Farbe [ICC] & KI.png"),
  webp: join(WORK, "Web – Bild & [1].webp"),
  tif: join(WORK, "Scan – Ü [tif].tif"),
  heic: join(WORK, "Handy Foto – é.heic"),
  bad: join(WORK, "kaputt ö.jpg"),
};
function makeFixtures() {
  copyFileSync(join(FIX, "metadata", "KI Bild [seed 1234] & Grüße.png"), F.ki);
  copyFileSync(join(FIX, "metadata", "Urlaub 2024 – Café & Strand.jpg"), F.urlaub);
  copyFileSync(F.urlaub, F.rich);
  copyFileSync(F.ki, F.farbe);
  copyFileSync(join(FIX, "photo.heic"), F.heic);
  const icc = join(OUT, "_srgb.icc");
  py(`import sys
from PIL import Image, ImageCms
open(sys.argv[1],"wb").write(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
im=Image.new("RGB",(320,200))
im.putdata([(x%256,(y*3)%256,(x+y)%256) for y in range(200) for x in range(320)])
im.save(sys.argv[2], lossless=True)
im.save(sys.argv[3], compression=None)`, icc, F.webp, F.tif);
  const ai = "a cat in a hat, Steps: 20, Sampler: Euler a, CFG scale: 7, Seed: 42, Model: flux1-dev";
  const DST = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
  const w = (file, tags, cfg = false) => et(["-m", "-overwrite_original", ...tags, file], { cfg });
  w(F.rich, [`-ICC_Profile<=${icc}`, "-XMP-photoshop:City=Berlin", "-XMP-photoshop:Country=Deutschland", "-IPTC:City=Berlin", "-IPTC:DateCreated=2024:07:15",
    "-IPTC:CodedCharacterSet=UTF8", "-IPTC:CopyrightNotice=© Anna", "-XMP-exif:DateTimeOriginal=2024:07:15 18:30:00", "-IFD0:ImageDescription=Strand am Abend – Grüße",
    `-ExifIFD:UserComment=${ai}`, `-XMP-iptcExt:DigitalSourceType=${DST}`, "-XMP-xmp:CreatorTool=GIMP 2.10", "-IFD0:Software=Stable Diffusion WebUI",
    "-XMP-dc:Rights=© Anna", "-XMP-dc:Creator=Anna Beispiel", "-IFD0:ModifyDate=2024:07:16 10:00:00", "-XMP-aux:SerialNumber=AUX-1"]);
  w(F.farbe, [`-ICC_Profile<=${icc}`, "-PNG:Copyright=© Kit", "-PNG:CreationTime=2024:01:02 03:04:05", "-PNG:Software=ComfyUI", "-PNG:Make=KitCam",
    "-PNG:Workflow={\"nodes\": [{\"type\": \"KSampler\"}]}"], true);
  w(F.webp, [`-ICC_Profile<=${icc}`, "-IFD0:Make=KitCam", "-IFD0:Model=Web 1", "-GPSLatitude=48.1", "-GPSLatitudeRef=N", "-GPSLongitude=11.5", "-GPSLongitudeRef=E",
    "-ExifIFD:DateTimeOriginal=2023:05:01 12:00:00", "-IFD0:Copyright=© Web", "-IFD0:Artist=Web Artist", `-XMP-iptcExt:DigitalSourceType=${DST}`]);
  w(F.tif, ["-IFD0:Make=ScanCo", "-IFD0:Model=S1", "-GPSLatitude=40.0", "-GPSLatitudeRef=N", "-ExifIFD:DateTimeOriginal=2022:02:02 02:02:02", "-IFD0:Copyright=© Scan",
    "-IFD0:Artist=Scan Artist", `-ExifIFD:UserComment=${ai}`]);
  w(F.heic, ["-IFD0:Make=KitPhone", "-IFD0:Model=P1", "-GPSLatitude=52.5", "-GPSLatitudeRef=N", "-ExifIFD:DateTimeOriginal=2024:07:15 18:30:00", "-IFD0:Copyright=© Phone"]);
  writeFileSync(F.bad, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10]), Buffer.from("Exif\0\0garbage-garbage-garbage")]));
  const m = meta(F.rich);
  assert(m["ExifIFD:UserComment"] && m["ICC-header:ProfileVersion"] && m["XMP-iptcExt:DigitalSourceType"] && m["GPS:GPSLatitude"], "rich fixture incomplete: " + J(Object.keys(m)));
  assert(meta(F.farbe)["PNG:Workflow"] && meta(F.heic)["GPS:GPSLatitude"] && meta(F.webp)["GPS:GPSLatitude"] && meta(F.tif)["IFD0:Make"], "fixtures incomplete");
}
makeFixtures();
const ORIG = Object.fromEntries(Object.entries(F).map(([k, p]) => [k, sha(p)]));
const SRC = Object.fromEntries(Object.entries(F).filter(([k]) => k !== "bad").map(([k, p]) => [k, meta(p)]));

// ---------- app driving ----------
const k = await connect();
const ev = k.evaluate;
const prev = await useTestSettings(k, OUT);
const prevOpts = await ev(`JSON.stringify(window.__kit.state.settings.toolOptions[${J(TOOL)}] ?? null)`);
async function waitFor(expr, ms = 20000) {
  for (let t = 0; t < ms; t += 100) { const v = await ev(expr); if (v) return v; await sleep(100); }
  throw new Error("timeout: " + expr);
}
const click = (sel) => ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error(${J("no element " + sel)}); el.scrollIntoView({ block: "center" }); el.click(); return true; })()`);
async function openFresh() {
  await ev(`(() => { const K = window.__kit, t = K.toolById(${J(TOOL)}), st = K.state.toolState(t); st.jobId = ""; st.files = []; K.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(TOOL)}); return true; })()`);
  await waitFor(`document.querySelector("main h1")?.textContent.includes("Bulk Remove Metadata") && !!document.querySelector(".card[data-choice]")`);
}
/** Add files or folders the way a drop does (expand folders, filter by accepted type). */
const addPaths = (paths) => ev(`(async () => { const K = window.__kit, t = K.toolById(${J(TOOL)}); K.state.addFiles(t, await K.backend.expandPaths(${J(paths)})); await new Promise(r => setTimeout(r, 50)); return K.state.toolState(t).files.length; })()`);
const fileCount = () => ev(`Number(document.querySelector("main h2 small")?.textContent.trim())`);
async function setSwitch(label, on) {
  const cur = await ev(`document.querySelector('button[role=switch][aria-label=${J(label)}]')?.getAttribute("aria-checked")`);
  assert(cur !== null && cur !== undefined, "switch missing: " + label);
  if ((cur === "true") !== on) await click(`button[role=switch][aria-label=${J(label)}]`);
  assert((await ev(`document.querySelector('button[role=switch][aria-label=${J(label)}]').getAttribute("aria-checked")`)) === String(on), "switch didn't change: " + label);
}
async function choose(preset, o = {}) {
  await click(`.card[data-choice="${preset}"]`);
  assert(await ev(`document.querySelector('.card[data-choice="${preset}"]').getAttribute("aria-checked") === "true"`), "preset not selected");
  if (preset === "all") { await setSwitch("Keep colour profile", o.keepIcc ?? true); await setSwitch("Keep orientation", o.keepOrientation ?? true); }
  await setSwitch("Overwrite original files", !!o.overwrite);
}
const latestJob = () => ev(`(() => { const js = window.__kit.jobs.filter(j => j.toolId === ${J(TOOL)}); const j = js[js.length - 1]; return j ? JSON.parse(JSON.stringify(j)) : null; })()`);
async function start() {
  const before = (await latestJob())?.id ?? "";
  await click("#start");
  await waitFor(`(() => { const js = window.__kit.jobs.filter(j => j.toolId === ${J(TOOL)}); return js.length && js[js.length - 1].id !== ${J(before)}; })()`);
}
async function waitDone(ms = 180000) {
  await waitFor(`(() => { const js = window.__kit.jobs.filter(j => j.toolId === ${J(TOOL)}); return js.length && js[js.length - 1].status !== "running"; })()`, ms);
  await waitFor(`!!document.querySelector("#job-report")`, 5000);
  return latestJob();
}
const reportStats = () => ev(`Object.fromEntries([...document.querySelectorAll("#job-report .stat")].map(s => [s.querySelector("small").textContent.trim(), s.querySelector("b").textContent.trim()]))`);
const reportText = () => ev(`document.querySelector("#job-report")?.innerText ?? ""`);
const outFor = (job, srcPath) => {
  const stem = basename(srcPath, extname(srcPath));
  return job.outputs.find((o) => basename(o).startsWith(stem + "-clean"));
};
const fileOf = (job, srcPath) => job.files.find((f) => f.path === srcPath);

/** Check the report's numbers against the job's per-file states. */
async function checkSummary(job) {
  const s = await reportStats();
  const done = job.files.filter((f) => f.status === "done" || f.status === "failed");
  const okN = job.files.filter((f) => f.status === "done" && f.outcome === "ok").length;
  const partN = job.files.filter((f) => f.status === "done" && f.outcome === "partial").length;
  const failN = job.files.filter((f) => f.status === "failed").length;
  const removed = job.files.reduce((a, f) => a + (f.data?.removed?.length ?? 0), 0);
  assert(s["Successful"] === String(okN) && s["Partially successful"] === String(partN) && s["Failed"] === String(failN), "summary counts " + J(s));
  assert(s["Processed"].startsWith(String(done.length)), "processed " + J(s));
  assert(s["Fields removed"] === String(removed), `fields removed ${s["Fields removed"]} vs ${removed}`);
  return s;
}
function checkOriginals(...names) {
  for (const n of names) assert(sha(F[n]) === ORIG[n], `original changed: ${F[n]}`);
}
const ALL_FILES = () => [WORK];

// ---------- tests ----------
const tests = {
  async "ui: name, preset cards, switches, folder + queue"() {
    await openFresh();
    const cards = await ev(`[...document.querySelectorAll(".card[data-choice]")].map(c => ({ v: c.dataset.choice, label: c.querySelector("b").textContent, desc: c.querySelector("small")?.textContent ?? "", on: c.getAttribute("aria-checked") }))`);
    assert(J(cards.map((c) => c.label)) === J(["All", "Standard", "AI Only"]), "card labels " + J(cards));
    assert(cards.every((c) => c.desc.length > 40), "each preset explains itself");
    assert(cards.find((c) => c.v === "standard").on === "true", "Standard is the default");
    assert(!(await ev(`!!document.querySelector('button[aria-label="Keep colour profile"]')`)), "ICC switch only for All");
    await click('.card[data-choice="all"]');
    const help = await ev(`[...document.querySelectorAll(".opt")].find(o => o.textContent.includes("Keep colour profile"))?.textContent ?? ""`);
    assert(/colour|look/i.test(help) && /dull|shift/i.test(help), "ICC warning text: " + help);
    assert(await ev(`!!document.querySelector('button[aria-label="Keep orientation"]')`), "orientation switch for All");
    await click('.card[data-choice="standard"]');
    await setSwitch("Overwrite original files", true);
    assert(await ev(`!!document.querySelector("#inplace-note")`), "in-place note shown when overwriting");
    await setSwitch("Overwrite original files", false);
    assert(await ev(`!document.querySelector("#inplace-note") && document.querySelector("footer")?.textContent.includes("Change")`), "output folder picker shown by default");
    assert(await ev(`!!document.querySelector("#add-folder") && document.querySelector(".drop").textContent.includes("folders")`), "folder selection offered");
    const n = await addPaths([WORK]);
    assert(n === 8, "folder add: " + n);
    assert((await fileCount()) === 8, "count shown");
    // remove one file from the queue, then add the folder again (duplicates skipped)
    await ev(`(() => { const line = [...document.querySelectorAll(".line")].find(l => l.textContent.includes("kaputt")); line.querySelector('button[aria-label="Remove file"]').click(); return true; })()`);
    await sleep(80);
    assert((await fileCount()) === 7, "remove from queue");
    assert((await addPaths([WORK, F.urlaub])) === 8, "re-add without duplicates");
    await ev(`(() => { document.querySelectorAll("main *").forEach((e) => { if (e.scrollTop) e.scrollTop = 0; }); return true; })()`);
    await sleep(100);
    await k.screenshot(join(REVIEW, "bulk-metadata-1-presets.png"));
  },

  async "standard: location/camera/dates removed, copyright/descriptions/ICC/AI kept, corrupt file fails"() {
    await openFresh();
    await addPaths(ALL_FILES());
    await choose("standard");
    await start();
    const job = await waitDone();
    await k.screenshot(join(REVIEW, "bulk-metadata-3-summary-standard.png"));
    const bad = fileOf(job, F.bad);
    assert(bad.status === "failed" && /damaged or not a valid image/i.test(bad.error ?? ""), "corrupt file: " + J(bad));
    assert(await ev(`document.querySelector('[data-file="kaputt ö.jpg"]')?.dataset.state === "failed"`), "corrupt shown as failed");
    const GONE = /^(GPS:|IFD0:(Make|Model|ModifyDate|Software)$|ExifIFD:(DateTimeOriginal|SerialNumber|LensModel|ExposureTime|FNumber|ISO|OffsetTime.*)$|IPTC:(City|DateCreated)$|XMP-photoshop:(City|Country)$|XMP-exif:|XMP-aux:|XMP-xmp:CreatorTool$|PNG:(CreationTime|Make)$|Canon|Apple)/;
    const KEPT = /^(IFD0:(Copyright|Artist|ImageDescription|Orientation)$|XMP-dc:(Rights|Creator)$|IPTC:(CopyrightNotice|Keywords)$|PNG:(Copyright|Description.*|Parameters|Prompt|Workflow)$|ICC-header:|ICC_Profile:|ExifIFD:UserComment$|XMP-iptcExt:DigitalSourceType$)/;
    for (const [name, src] of Object.entries(SRC)) {
      const jf = fileOf(job, F[name]);
      assert(jf.status === "done" && jf.outcome === "ok", `${name}: ${J({ s: jf.status, o: jf.outcome, d: jf.detail, e: jf.error, nr: jf.data?.notRemoved, lost: jf.data?.lost })}`);
      const o = outFor(job, F[name]);
      assert(o && existsSync(o), name + ": output missing");
      const m = meta(o);
      // AI-generator Software is AI metadata, which Standard keeps
      const gone = keys(src, GONE).filter((t) => !(t === "IFD0:Software" && /Stable Diffusion/.test(src[t])) && !(t === "PNG:Software"));
      const left = gone.filter((t) => t in m);
      assert(!left.length, `${name}: still there: ${J(left)}`);
      const kept = keys(src, KEPT).filter((t) => !(t in m));
      assert(!kept.length, `${name}: lost: ${J(kept)}`);
      if (name === "rich") assert(m["IFD0:Software"] === "Stable Diffusion WebUI", "AI Software kept by Standard");
      assert(samePixels(F[name], o), name + ": pixels changed");
    }
    checkOriginals(...Object.keys(F));
    const s = await checkSummary(job);
    assert(s["Failed"] === "1" && s["Successful"] === "7", "summary: " + J(s));
    const txt = await reportText();
    assert(txt.includes(OUT) && /kaputt ö\.jpg: /.test(txt) && txt.includes("GPS:GPSLatitude"), "summary text: " + txt.slice(0, 400));
  },

  async "ai only: only AI data removed, camera/GPS/dates/copyright/author/ICC kept"() {
    await openFresh();
    await addPaths(ALL_FILES());
    await choose("ai");
    await start();
    const job = await waitDone();
    await k.screenshot(join(REVIEW, "bulk-metadata-4-summary-ai.png"));
    const GONE = /^(PNG:(Parameters|Prompt|Workflow)$|ExifIFD:UserComment$|XMP-iptcExt:DigitalSourceType$)/;
    const KEPT = /^(IFD0:(Make|Model|Copyright|Artist|ImageDescription|ModifyDate|Orientation)$|ExifIFD:(DateTimeOriginal|SerialNumber|LensModel|ExposureTime)$|GPS:|IPTC:|XMP-photoshop:|XMP-exif:|XMP-dc:|XMP-aux:|XMP-xmp:CreatorTool$|PNG:(Copyright|Description.*|CreationTime|Make)$|ICC-header:|ICC_Profile:)/;
    for (const [name, src] of Object.entries(SRC)) {
      const jf = fileOf(job, F[name]);
      assert(jf.status === "done" && jf.outcome === "ok", `${name}: ${J({ s: jf.status, o: jf.outcome, d: jf.detail, e: jf.error, nr: jf.data?.notRemoved, lost: jf.data?.lost })}`);
      const o = outFor(job, F[name]);
      const m = meta(o);
      const gone = [...keys(src, GONE), ...(name === "rich" ? ["IFD0:Software"] : []), ...(name === "farbe" ? ["PNG:Software"] : [])];
      const left = gone.filter((t) => t in m);
      assert(!left.length, `${name}: AI data left: ${J(left)}`);
      const lost = keys(src, KEPT).filter((t) => !(t in m));
      assert(!lost.length, `${name}: non-AI data lost: ${J(lost)}`);
      if (name === "rich") assert(m["XMP-xmp:CreatorTool"] === "GIMP 2.10", "GIMP is not AI");
      assert(samePixels(F[name], o), name + ": pixels changed");
    }
    assert(fileOf(job, F.ki).data.removed.length === 2 && fileOf(job, F.farbe).data.removed.length === 4, "removed counts");
    assert(fileOf(job, F.urlaub).detail.includes("nothing to remove"), "file without AI data reported");
    checkOriginals(...Object.keys(F));
    await checkSummary(job);
  },

  async "all: everything removable gone, colour profile + orientation kept by default"() {
    await openFresh();
    await addPaths(ALL_FILES());
    await choose("all", { keepIcc: true, keepOrientation: true });
    await start();
    const job = await waitDone();
    await k.screenshot(join(REVIEW, "bulk-metadata-5-summary-all.png"));
    for (const [name, src] of Object.entries(SRC)) {
      const jf = fileOf(job, F[name]);
      assert(jf.status === "done" && jf.outcome === "ok", `${name}: ${J({ s: jf.status, o: jf.outcome, d: jf.detail, e: jf.error, nr: jf.data?.notRemoved })}`);
      const o = outFor(job, F[name]);
      const m = meta(o);
      const STRUCT = /^(PNG:(ImageWidth|ImageHeight|BitDepth|ColorType|Compression|Filter|Interlace|ProfileName)$|ICC-header:|ICC_Profile:|ICC-.*:|IFD0:(Orientation|YCbCrPositioning)$|RIFF:|QuickTime:|ItemList:|Meta:|HEVC:|.*:(ImageWidth|ImageHeight|BitsPerSample|Compression|PhotometricInterpretation|StripOffsets|SamplesPerPixel|RowsPerStrip|StripByteCounts|PlanarConfiguration|XResolution|YResolution|ResolutionUnit)$)/;
      const left = Object.keys(m).filter((t) => !STRUCT.test(t));
      assert(!left.length, `${name}: metadata left by All: ${J(left)}`);
      const hadIcc = Object.keys(src).some((t) => /^ICC-header:/.test(t));
      assert(!hadIcc || Object.keys(m).some((t) => /^ICC-header:/.test(t)), name + ": ICC not kept");
      if (src["IFD0:Orientation"]) assert(m["IFD0:Orientation"] === src["IFD0:Orientation"], name + ": orientation not kept");
      assert(samePixels(F[name], o), name + ": pixels changed");
    }
    checkOriginals(...Object.keys(F));
    await checkSummary(job);
    assert(/Kept on purpose/.test(await reportText()), "kept-on-purpose section");
  },

  async "all without colour profile / orientation"() {
    await openFresh();
    await addPaths([F.rich, F.urlaub, F.farbe]);
    await choose("all", { keepIcc: false, keepOrientation: false });
    await start();
    const job = await waitDone();
    for (const n of ["rich", "urlaub", "farbe"]) {
      const jf = fileOf(job, F[n]);
      assert(jf.status === "done" && jf.outcome === "ok", `${n}: ${J(jf)}`);
      const m = meta(outFor(job, F[n]));
      const left = Object.keys(m).filter((t) => !/^PNG:(ImageWidth|ImageHeight|BitDepth|ColorType|Compression|Filter|Interlace)$/.test(t));
      assert(!left.length, `${n}: left: ${J(left)}`);
      assert(samePixels(F[n], outFor(job, F[n])), n + ": pixels changed");
    }
    await ev(`(() => { const K = window.__kit, t = K.toolById(${J(TOOL)}), st = K.state.toolState(t); st.opts.keepIcc = true; st.opts.keepOrientation = true; return true; })()`);
  },

  async "overwrite: files changed in place, ExifTool backup kept, no output files"() {
    const a = join(WORK2, "Überschreiben & [1].jpg"), b = join(WORK2, "KI – überschreiben.png");
    copyFileSync(F.rich, a);
    copyFileSync(F.ki, b);
    const sa = sha(a), sb = sha(b);
    const before = existsSync(OUT) ? JSON.stringify(readdirSync(OUT, { recursive: true }).sort()) : "";
    await openFresh();
    await addPaths([WORK2]);
    await choose("ai", { overwrite: true });
    await start();
    const job = await waitDone();
    await setSwitch("Overwrite original files", false).catch(() => {});
    for (const [p, s0] of [[a, sa], [b, sb]]) {
      const jf = fileOf(job, p);
      assert(jf.status === "done" && jf.outcome === "ok", J(jf));
      assert(existsSync(p + "_original") && sha(p + "_original") === s0, "backup missing or different: " + p);
      assert(sha(p) !== s0, "file not changed in place: " + p);
      assert(samePixels(p + "_original", p), "pixels changed: " + p);
      assert(/backup: /.test(jf.detail), "backup mentioned: " + jf.detail);
    }
    const m = meta(a), mb = meta(b);
    assert(!m["ExifIFD:UserComment"] && !m["XMP-iptcExt:DigitalSourceType"] && m["GPS:GPSLatitude"] && m["IFD0:Make"], "in-place AI Only result: " + J(Object.keys(m)));
    assert(!mb["PNG:Parameters"] && !mb["PNG:Prompt"] && mb["PNG:Description-de"], "in-place PNG");
    assert(job.outDir === "" && job.outputs.length === 0, "no output folder / files for in-place");
    assert(JSON.stringify(readdirSync(OUT, { recursive: true }).sort()) === before, "nothing written to the output folder");
    assert(!readdirSync(WORK2).some((f) => /_exiftool_tmp/.test(f)), "temp files left");
    assert(/changed in place/i.test(await reportText()), "summary says in place");
  },

  async "cancel: stops the queue, no half-written files"() {
    for (let i = 1; i <= 40; i++) copyFileSync(F.rich, join(WORK3, `Kopie ä & [${String(i).padStart(2, "0")}].jpg`));
    await openFresh();
    await addPaths([WORK3]);
    await choose("standard");
    await start();
    await waitFor(`(() => { const js = window.__kit.jobs.filter(j => j.toolId === ${J(TOOL)}); const j = js[js.length - 1]; return j.files.filter(f => f.status === "done").length >= 2 && j.files.some(f => f.status === "running"); })()`, 60000);
    await k.screenshot(join(REVIEW, "bulk-metadata-2-progress.png"));
    const prog = await ev(`({ bar: !!document.querySelector("progress"), cancel: [...document.querySelectorAll("footer button")].some(b => b.textContent.trim() === "Cancel") })`);
    assert(prog.bar && prog.cancel, "progress + cancel shown " + J(prog));
    await ev(`[...document.querySelectorAll("footer button")].find(b => b.textContent.trim() === "Cancel").click()`);
    const job = await waitDone(60000);
    assert(job.status === "cancelled", "status " + job.status);
    const doneFiles = job.files.filter((f) => f.status === "done");
    const cancelled = job.files.filter((f) => f.status === "cancelled");
    assert(doneFiles.length >= 2 && cancelled.length >= 1 && doneFiles.length < 40, `done ${doneFiles.length}, cancelled ${cancelled.length}`);
    assert(job.outputs.length === doneFiles.length, "outputs = finished files");
    const day = join(OUT, readdirSync(OUT).find((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
    const copies = readdirSync(day).filter((f) => f.startsWith("Kopie"));
    assert(copies.length === doneFiles.length, `files in output folder ${copies.length} vs done ${doneFiles.length}`);
    assert(!readdirSync(day).some((f) => /_exiftool_tmp/.test(f)), "ExifTool temp file left");
    for (const o of job.outputs) assert(!("GPS:GPSLatitude" in meta(o)), "finished output not clean");
    const s = await reportStats();
    assert(s["Processed"] === `${doneFiles.length} of 40`, "processed " + J(s));
    assert(/not processed/.test(await reportText()), "cancel mentioned in summary");
  },

  async "no leftover ExifTool processes, argument or config files"() {
    await sleep(800);
    const tasks = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
    const procs = tasks.split(/\r?\n/).filter((l) => /^"(exiftool|perl)\.exe"/i.test(l));
    assert(procs.length === 0, "ExifTool still running: " + J(procs));
    const tmp = join(tmpdir(), "kit-tools");
    const left = existsSync(tmp) ? readdirSync(tmp).filter((f) => f.startsWith("kit-exiftool-")) : [];
    assert(left.length === 0, "argument/config files left: " + J(left));
  },
};

let pass = 0, fail = 0;
try {
  for (const [name, fn] of Object.entries(tests)) {
    if (filter && !name.includes(filter)) continue;
    const t0 = Date.now();
    try {
      await fn();
      pass++;
      console.log(`PASS ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${name}`);
    } catch (e) {
      fail++;
      console.log(`FAIL ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${name}\n     ${e.message}`);
    }
  }
} finally {
  await ev(`(() => { const K = window.__kit, s = K.state.settings, v = ${prevOpts};
    if (v === null) delete s.toolOptions[${J(TOOL)}]; else s.toolOptions[${J(TOOL)}] = v;
    const t = K.toolById(${J(TOOL)}), st = K.state.toolState(t); st.jobId = ""; st.files = []; Object.assign(st.opts, K.state.defaultsFor(t));
    K.state.nav.view = "home"; return true; })()`).catch((e) => console.log("could not restore tool options:", e.message));
  await restoreSettings(k, prev);
  k.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
