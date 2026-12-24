// End-to-end test: runs every file tool through the real app (webview + Rust backend + engines)
// on the fixtures in test/fixtures, then verifies each output independently with ffprobe/qpdf/python.
// Usage: node scripts/e2e.mjs [filter]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FX = join(ROOT, "test", "fixtures");
const BIN = join(ROOT, "src-tauri", "bin");
const fx = (n) => join(FX, n);
const filter = process.argv[2];

function ffprobe(p) {
  const out = execFileSync(join(BIN, "ffprobe.exe"), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", p]).toString();
  const j = JSON.parse(out);
  const v = j.streams.find((s) => s.codec_type === "video");
  const a = j.streams.find((s) => s.codec_type === "audio");
  let rot = 0;
  for (const sd of v?.side_data_list ?? []) if (typeof sd.rotation === "number") rot = sd.rotation;
  return { dur: Number(j.format.duration ?? 0), w: v?.width, h: v?.height, vcodec: v?.codec_name, acodec: a?.codec_name, hasA: !!a, hasV: !!v, rot, fmt: j.format.format_name };
}
const qpdf = (args) => spawnSync(join(BIN, "qpdf.exe"), args, { encoding: "utf8" });
const pages = (p) => Number(qpdf(["--show-npages", p]).stdout.trim());
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const py = (code) => execFileSync("python", ["-X", "utf8", "-W", "ignore", "-c", code]).toString().trim();
const exifInfo = (p) => JSON.parse(py(`
from PIL import Image; import json
im=Image.open(r'''${p}'''); ex=im.getexif()
print(json.dumps({'w':im.width,'h':im.height,'orient':ex.get(0x0112),'make':ex.get(0x010F),'gps':0x8825 in ex,'n':len(ex)}))`));


const P2 = (n) => join(FX, "phase2 & more", n);
const streamTypes = (p) => execFileSync(join(BIN, "ffprobe.exe"), ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "csv=p=0", p]).toString().trim().split(/\r?\n/);
const sevenZip = (args) => spawnSync(join(BIN, "7z.exe"), [...args.slice(0, 1), "-sccUTF-8", ...args.slice(1)], { encoding: "utf8" });
const pdfText = (p) => py(`import fitz; d=fitz.open(r'''${p}'''); print(" ".join(pg.get_text() for pg in d).replace("\\n"," "))`);
/** Mean absolute pixel difference between frame t of two videos/images, optionally in a region (fractions x0,y0,x1,y1). */
function frameDiff(a, b, t = 1, region = [0, 0, 1, 1]) {
  const grab = (src, out) => execFileSync(join(BIN, "ffmpeg.exe"), ["-v", "error", "-y", ...(t >= 0 ? ["-ss", String(t)] : []), "-i", src, "-frames:v", "1", "-update", "1", out]);
  const tmp = join(ROOT, "test", "out");
  grab(a, join(tmp, "_fa.png")); grab(b, join(tmp, "_fb.png"));
  return Number(py(`
from PIL import Image, ImageChops
a=Image.open(r'''${join(tmp, "_fa.png")}''').convert("RGB"); b=Image.open(r'''${join(tmp, "_fb.png")}''').convert("RGB").resize(a.size)
w,h=a.size; box=(int(${region[0]}*w),int(${region[1]}*h),int(${region[2]}*w),int(${region[3]}*h))
d=ImageChops.difference(a.crop(box),b.crop(box)).convert("L"); px=list(d.getdata()); print(sum(px)/len(px))`));
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const cases = [
  // ---------- video ----------
  ["compress-video", ["video1.mp4"], {}, ([o]) => { const p = ffprobe(o); assert(p.vcodec === "h264" && p.hasA && near(p.dur, 5, 0.3), JSON.stringify(p)); }],
  ["compress-video", ["video1.mp4"], { codec: "h265", noaudio: true, maxres: "480" }, ([o]) => { const p = ffprobe(o); assert(p.vcodec === "hevc" && !p.hasA && p.h === 360, JSON.stringify(p)); }],
  ["convert-video", ["video2.mp4"], { format: "webm" }, ([o]) => { const p = ffprobe(o); assert(o.endsWith(".webm") && p.vcodec === "vp9" && p.acodec === "opus" && near(p.dur, 3, 0.3), JSON.stringify(p)); }],
  ["convert-video", ["video1.mp4"], { format: "mkv", fast: true }, ([o], job) => { const p = ffprobe(o); assert(p.vcodec === "h264" && /matroska/.test(p.fmt) && job.notes.length, JSON.stringify(p)); }],
  ["convert-video", ["clip3.mov"], { format: "avi" }, ([o]) => { const p = ffprobe(o); assert(o.endsWith(".avi") && p.hasV, JSON.stringify(p)); }],
  ["trim-video", ["video1.mp4"], { start: "1", end: "3", mode: "exact" }, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 2, 0.15), `dur ${p.dur}`); }],
  ["trim-video", ["video1.mp4"], { start: "0:01", end: "0:03", mode: "fast" }, ([o]) => { const p = ffprobe(o); assert(p.dur > 1.5 && p.dur < 3.3, `dur ${p.dur}`); }],
  ["resize-video", ["video1.mp4"], { size: "50%" }, ([o]) => { const p = ffprobe(o); assert(p.w === 320 && p.h === 180, `${p.w}x${p.h}`); }],
  ["resize-video", ["video1.mp4"], { size: "custom", w: 500, h: 500, fit: "pad" }, ([o]) => { const p = ffprobe(o); assert(p.w === 500 && p.h === 500, `${p.w}x${p.h}`); }],
  ["crop-video", ["video1.mp4"], { aspect: "9:16" }, ([o]) => { const p = ffprobe(o); assert(p.h === 360 && p.w === 202, `${p.w}x${p.h}`); }],
  ["crop-video", ["video1.mp4"], { aspect: "custom", cw: 200, ch: 100, cx: 10, cy: 10 }, ([o]) => { const p = ffprobe(o); assert(p.w === 200 && p.h === 100, `${p.w}x${p.h}`); }],
  ["rotate-video", ["video1.mp4"], { rot: "cw", mode: "quick" }, ([o]) => { const p = ffprobe(o); assert(Math.abs(p.rot) === 90 && p.w === 640, JSON.stringify(p)); }],
  ["rotate-video", ["video1.mp4"], { rot: "cw", mode: "encode" }, ([o]) => { const p = ffprobe(o); assert(p.w === 360 && p.h === 640 && p.rot === 0, JSON.stringify(p)); }],
  ["rotate-video", ["video2.mp4"], { rot: "hflip" }, ([o]) => { const p = ffprobe(o); assert(p.w === 640, JSON.stringify(p)); }],
  ["merge-videos", ["video1.mp4", "video2.mp4"], {}, ([o], job) => { const p = ffprobe(o); assert(near(p.dur, 8, 0.3) && p.hasA, `dur ${p.dur}`); assert(job.notes.some((n) => /without re-encoding/.test(n)), "expected stream copy"); }],
  ["merge-videos", ["video1.mp4", "clip3.mov"], {}, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 7, 0.3) && p.hasA && p.w === 640, JSON.stringify(p)); }],
  ["mute-video", ["video1.mp4"], {}, ([o]) => { const p = ffprobe(o); assert(!p.hasA && p.hasV, JSON.stringify(p)); }],
  ["reverse-video", ["video2.mp4"], {}, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 3, 0.2) && p.hasA, JSON.stringify(p)); }],
  ["change-speed", ["video1.mp4"], { speed: "2" }, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 2.5, 0.2) && p.hasA, `dur ${p.dur}`); }],
  ["change-speed", ["video2.mp4"], { speed: "0.25" }, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 12, 0.4), `dur ${p.dur}`); }],
  ["video-to-gif", ["video1.mp4"], { length: 2, width: "320" }, ([o]) => { const p = ffprobe(o); assert(p.vcodec === "gif" && p.w === 320, JSON.stringify(p)); }],
  ["extract-audio", ["video1.mp4"], { format: "mp3" }, ([o]) => { const p = ffprobe(o); assert(p.acodec === "mp3" && !p.hasV && near(p.dur, 5, 0.2), JSON.stringify(p)); }],
  ["extract-audio", ["video1.mp4"], { format: "orig" }, ([o]) => { assert(o.endsWith(".m4a") && ffprobe(o).acodec === "aac", o); }],
  ["extract-frames", ["video1.mp4"], { mode: "interval", interval: 1, format: "jpg" }, ([o]) => { const n = readdirSync(o).filter((f) => f.endsWith(".jpg")).length; assert(n >= 5 && n <= 6, `${n} frames`); }],
  ["extract-frames", ["video2.mp4"], { mode: "count", count: 4 }, ([o]) => { const n = readdirSync(o).length; assert(n >= 4 && n <= 5, `${n} frames`); }],
  // ---------- audio ----------
  ["convert-audio", ["audio1.mp3", "audio2.wav"], { format: "flac" }, (outs) => { assert(outs.length === 2 && outs.every((o) => ffprobe(o).acodec === "flac"), outs.join()); }],
  ["convert-audio", ["audio2.wav"], { format: "opus", channels: "1" }, ([o]) => { assert(ffprobe(o).acodec === "opus", o); }],
  ["convert-audio", ["video2.mp4"], { format: "mp3" }, ([o]) => { const p = ffprobe(o); assert(p.acodec === "mp3" && !p.hasV, JSON.stringify(p)); }],
  ["trim-audio", ["audio1.mp3"], { start: "1", end: "2.5" }, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 1.5, 0.15), `dur ${p.dur}`); }],
  ["merge-audio", ["audio1.mp3", "audio2.wav"], { gap: 1, format: "m4a" }, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 8, 0.25) && p.acodec === "aac", `dur ${p.dur}`); }],
  ["clean-up-audio", ["audio1.mp3"], { hum: "50" }, ([o]) => { const p = ffprobe(o); assert(p.acodec === "mp3" && near(p.dur, 4, 0.2), JSON.stringify(p)); }],
  ["clean-up-audio", ["video2.mp4"], {}, ([o]) => { const p = ffprobe(o); assert(p.hasV && p.hasA && o.endsWith(".mp4"), JSON.stringify(p)); }],
  ["normalize-volume", ["audio2.wav"], { target: "-16" }, ([o], job) => { assert(ffprobe(o).acodec === "pcm_s16le" && job.notes.some((n) => /LUFS/.test(n)), job.notes.join()); }],
  ["change-volume", ["audio2.wav"], { unit: "db", db: 6 }, ([o]) => { assert(near(ffprobe(o).dur, 3, 0.1), o); }],
  ["change-audio-speed", ["audio2.wav"], { speed: "custom", custom: 2, pitch: true }, ([o]) => { assert(near(ffprobe(o).dur, 1.5, 0.1), o); }],
  ["change-audio-speed", ["audio1.mp3"], { speed: "0.5", pitch: false }, ([o]) => { assert(near(ffprobe(o).dur, 8, 0.2), o); }],
  // ---------- images ----------
  ["compress-images", ["photo-rotated.jpg"], {}, ([o]) => { const e = exifInfo(o); assert(statSync(o).size < statSync(fx("photo-rotated.jpg")).size && e.w === 1200 && e.h === 1600 && !e.gps, JSON.stringify(e)); }],
  ["compress-images", ["logo-alpha.png", "photo.heic"], {}, ([a, b]) => { assert(a.endsWith(".png") && b.endsWith(".jpg"), `${a} ${b}`); }],
  ["compress-images", ["photo-rotated.jpg"], { format: "webp", maxdim: "800" }, ([o]) => { const p = ffprobe(o); assert(o.endsWith(".webp") && Math.max(p.w, p.h) === 800, JSON.stringify(p)); }],
  ["convert-images", ["photo.heic", "pic.webp"], { format: "png" }, (outs) => { assert(outs.length === 2 && outs.every((o) => ffprobe(o).vcodec === "png"), outs.join()); }],
  ["convert-images", ["logo-alpha.png"], { format: "jpg" }, ([o]) => { const px = py(`from PIL import Image; print(Image.open(r'''${o}''').convert('RGB').getpixel((5,5)))`); assert(/\(25[0-5], 25[0-5], 25[0-5]\)/.test(px), `corner ${px}`); }],
  ["convert-images", ["photo-rotated.jpg"], { format: "avif" }, ([o]) => { assert(o.endsWith(".avif") && statSync(o).size > 1000, o); }],
  ["resize-images", ["photo-rotated.jpg"], { mode: "long", long: 800 }, ([o]) => { const e = exifInfo(o); assert(e.w === 600 && e.h === 800, JSON.stringify(e)); }],
  ["resize-images", ["logo-alpha.png"], { mode: "pct", pct: 50 }, ([o]) => { const e = exifInfo(o); assert(e.w === 400 && e.h === 300, JSON.stringify(e)); }],
  ["resize-images", ["logo-alpha.png"], { mode: "box", w: 2000, h: 2000, fit: "inside", noUp: true }, ([o]) => { const e = exifInfo(o); assert(e.w === 800 && e.h === 600, JSON.stringify(e)); }],
  ["crop-images", ["photo-rotated.jpg"], { aspect: "1:1" }, ([o]) => { const e = exifInfo(o); assert(e.w === 1200 && e.h === 1200, JSON.stringify(e)); }],
  ["crop-images", ["logo-alpha.png"], { aspect: "16:9" }, ([o]) => { const e = exifInfo(o); assert(e.w === 800 && e.h === 450, JSON.stringify(e)); }],
  ["rotate-images", ["logo-alpha.png"], { rot: "cw" }, ([o]) => { const e = exifInfo(o); assert(e.w === 600 && e.h === 800, JSON.stringify(e)); }],
  ["remove-metadata", ["photo-rotated.jpg"], {}, ([o]) => { const e = exifInfo(o); assert(!e.gps && !e.make && e.orient === 6 && e.w === 1600, JSON.stringify(e)); }],
  // Bulk Remove Metadata (ExifTool): HEIC stays HEIC (no re-encoding); the file has no metadata, so it is copied
  ["remove-metadata", ["photo.heic"], {}, ([o], job) => { assert(o.endsWith(".heic") && job.files[0].outcome === "ok", o); }],
  ["remove-metadata", ["photo-rotated.jpg"], { preset: "all" }, ([o], job) => { const e = exifInfo(o); assert(!e.gps && !e.make && e.orient === 6 && e.w === 1600 && job.files[0].outcome === "ok", JSON.stringify(e)); }],
  ["images-to-gif", ["photo-rotated.jpg", "pic.webp", "logo-alpha.png"], { delay: 0.3, width: "320" }, ([o]) => { const p = ffprobe(o); assert(p.vcodec === "gif" && p.w === 320, JSON.stringify(p)); }],
  ["extract-text-images", ["text.png"], {}, ([o], job) => { const t = readFileSync(o, "utf8"); assert(/Hello Kit OCR/i.test(t) && job.texts.length === 1, t); }],
  // ---------- pdf ----------
  ["merge-pdfs", ["doc.pdf", "doc3.pdf"], {}, ([o]) => { assert(pages(o) === pages(fx("doc.pdf")) + pages(fx("doc3.pdf")), `${pages(o)} pages`); }],
  ["split-pdf", ["doc3.pdf"], { mode: "each" }, ([o]) => { const n = readdirSync(o).length; assert(n === pages(fx("doc3.pdf")), `${n} files`); }],
  ["split-pdf", ["doc3.pdf"], { mode: "ranges", ranges: "1-2, 3-" }, ([o]) => { const fs = readdirSync(o); assert(fs.length === 2, fs.join()); }],
  ["compress-pdf", ["scan.pdf"], { level: "balanced" }, ([o]) => {
    const a = statSync(fx("scan.pdf")).size, b = statSync(o).size;
    assert(b < a * 0.9 && pages(o) === 3, `${a} -> ${b}`);
    // every page must still render, and look like the original (mean pixel difference small)
    const diff = Number(py(`
import fitz
a=fitz.open(r'''${fx("scan.pdf")}'''); b=fitz.open(r'''${o}''')
tot=0
for i in range(3):
  pa=a[i].get_pixmap(dpi=30).samples; pb=b[i].get_pixmap(dpi=30).samples
  tot+=sum(abs(x-y) for x,y in zip(pa,pb))/len(pa)
print(tot/3)`));
    assert(diff < 25, `pages look different (mean diff ${diff.toFixed(1)})`);
  }],
  ["compress-pdf", ["doc3.pdf"], { level: "lossless" }, ([o]) => { assert(pages(o) === pages(fx("doc3.pdf")), o); }],
  ["rotate-pdf", ["doc3.pdf"], { angle: "+90", pages: "2" }, ([o]) => { const j = JSON.parse(qpdf(["--json", "--json-key=pages", o]).stdout); assert(j.pages[1].object && pages(o) === pages(fx("doc3.pdf")), "pages"); }],
  ["delete-pages", ["doc3.pdf"], { pages: "2" }, ([o]) => { assert(pages(o) === pages(fx("doc3.pdf")) - 1, `${pages(o)}`); }],
  ["add-password", ["doc.pdf"], { pw: "secret", pw2: "secret" }, ([o]) => { assert(qpdf(["--requires-password", o]).status === 0, "should require a password"); }],
  ["watermark-pdf", ["doc3.pdf"], { text: "VERTRAULICH ÄÖÜ", layout: "diagonal" }, ([o]) => { assert(pages(o) === pages(fx("doc3.pdf")), o); }],
  ["page-numbers", ["doc3.pdf"], { format: "pageof" }, ([o]) => { assert(pages(o) === pages(fx("doc3.pdf")), o); }],
  ["images-to-pdf", ["photo-rotated.jpg", "logo-alpha.png", "photo.heic"], { size: "a4" }, ([o]) => { assert(pages(o) === 3, `${pages(o)} pages`); }],
  ["pdf-to-images", ["doc3.pdf"], { dpi: "72" }, ([o]) => { const n = readdirSync(o).length; assert(n === pages(fx("doc3.pdf")), `${n}`); }],
  ["extract-text-pdf", ["doc.pdf"], {}, ([o]) => { const t = readFileSync(o, "utf8"); assert(/Kit PDF text test/.test(t), t); }],
  ["extract-text-pdf", ["scan.pdf"], {}, (outs, job) => { assert(outs.length === 0 && /no selectable text/.test(job.texts[0]?.text), JSON.stringify(job.texts)); }],
  // ---------- files ----------
  ["hash-files", ["doc.txt"], { sha256: true, md5: true }, (_o, job) => {
    const sha = createHash("sha256").update(readFileSync(fx("doc.txt"))).digest("hex");
    assert(job.texts[0].text.includes(sha), job.texts[0].text);
  }],
  // ---------- Phase 2: media ----------
  ["media-info", ["video1.mp4"], {}, (_o, job) => { const t = job.texts[0].text; assert(/Video #0/.test(t) && /640×360/.test(t) && /Audio #1/.test(t), t); }],
  ["media-info", ["audio1.mp3"], { json: true }, ([o], job) => { const j = JSON.parse(readFileSync(o, "utf8")); assert(j.streams[0].codec_name === "mp3" && /Audio/.test(job.texts[0].text), o); }],
  ["replace-audio", ["video1.mp4"], { audio: fx("audio2.wav") }, ([o]) => { const p = ffprobe(o); assert(p.vcodec === "h264" && p.acodec === "aac" && near(p.dur, 5, 0.2), JSON.stringify(p)); }],
  ["replace-audio", ["video1.mp4"], { audio: fx("audio1.mp3"), mode: "mix", loop: true, newVol: 50 }, ([o]) => { const p = ffprobe(o); assert(p.hasA && near(p.dur, 5, 0.2), JSON.stringify(p)); }],
  ["burn-subtitles", ["video1.mp4"], { subs: P2("Untertitel – Grüße [de].srt") }, ([o]) => {
    const p = ffprobe(o); assert(p.vcodec === "h264" && p.hasA && near(p.dur, 5, 0.2), JSON.stringify(p));
    const d = frameDiff(fx("video1.mp4"), o, 1.2, [0, 0.7, 1, 1]); assert(d > 2, `subtitle not visible in the bottom of frame 1.2 s (diff ${d.toFixed(2)})`);
  }],
  ["burn-subtitles", ["video1.mp4"], { subs: P2("Untertitel – Grüße [de].srt"), mode: "soft" }, ([o]) => { const st = streamTypes(o); assert(o.endsWith(".mkv") && st.some((x) => /subrip,subtitle|srt/.test(x)), st.join(" ")); }],
  ["watermark-video", ["video2.mp4"], { kind: "text", text: "© Kit Grüße & Co: 100%", pos: "br", size: "l", opacity: 100 }, ([o]) => {
    const d = frameDiff(fx("video2.mp4"), o, 1, [0.5, 0.75, 1, 1]); const top = frameDiff(fx("video2.mp4"), o, 1, [0, 0, 0.4, 0.4]);
    assert(d > 2 && d > top * 3, `bottom-right diff ${d.toFixed(2)}, top-left ${top.toFixed(2)}`);
  }],
  ["watermark-video", ["video2.mp4"], { kind: "image", image: fx("logo-alpha.png"), pos: "tl", opacity: 80 }, ([o]) => { const d = frameDiff(fx("video2.mp4"), o, 1, [0, 0, 0.3, 0.3]); assert(d > 2 && ffprobe(o).hasA, `logo diff ${d.toFixed(2)}`); }],
  ["watermark-image", ["photo-rotated.jpg"], { kind: "text", text: "© Example", fx: 0.5, fy: 0.5, size: "l", opacity: 90 }, ([o]) => { const e = exifInfo(o); const d = frameDiff(fx("photo-rotated.jpg"), o, -1, [0.3, 0.4, 0.7, 0.6]); assert(o.endsWith(".jpg") && e.w === 1200 && e.h === 1600 && d > 2, `${JSON.stringify(e)} diff ${d.toFixed(2)}`); }],
  ["watermark-image", ["pic.webp"], { kind: "image", image: fx("logo-alpha.png"), fx: 1, fy: 1 }, ([o]) => { assert(o.endsWith(".webp") && ffprobe(o).hasV, o); }],
  // ---------- Phase 2: documents ----------
  ["office-to-pdf", ["phase2 & more/Bericht Q4 (final).docx"], {}, ([o]) => { assert(/Bericht Q4 \(final\)( \(\d+\))?\.pdf$/.test(o) && pages(o) === 1 && /Kit Office conversion test/.test(pdfText(o)), o); }],
  ["office-to-pdf", ["phase2 & more/Zahlen & Daten.xlsx", "phase2 & more/Präsentation 2026.pptx"], {}, ([a, b]) => { assert(pages(a) >= 1 && /Äpfel/.test(pdfText(a)) && pages(b) === 2, `${pages(a)} ${pages(b)}`); }],
  ["convert-documents", ["phase2 & more/Bericht Q4 (final).docx"], { to: "odt" }, ([o]) => { assert(o.endsWith(".odt") && statSync(o).size > 1000, o); }],
  ["convert-documents", ["phase2 & more/Zahlen & Daten.xlsx"], { to: "csv" }, ([o]) => { const t = readFileSync(o, "utf8"); assert(/Äpfel,3,1.5/.test(t), t); }],
  ["convert-documents", ["phase2 & more/Zahlen & Daten.xlsx"], { to: "csvde" }, ([o]) => { const t = readFileSync(o, "utf8"); assert(/Äpfel;3;1,5/.test(t), t); }],
  ["convert-documents", ["phase2 & more/Präsentation 2026.pptx"], { to: "odp" }, ([o]) => { assert(o.endsWith(".odp"), o); }],
  ["markdown-to-pdf", ["phase2 & more/Notizen – README.md"], { html: true }, ([pdf, html]) => {
    const r = JSON.parse(py(`import fitz,json; d=fitz.open(r'''${pdf}'''); print(json.dumps({"t": d[0].get_text(), "imgs": len(d[0].get_images()), "w": d[0].rect.width}))`).split(/\r?\n/).pop());
    assert(/Projekt Grüße/.test(r.t) && /Äpfel/.test(r.t) && /code block/.test(r.t) && r.t.includes("<script>") /* raw HTML is shown as inert text, the page was not rewritten */ && r.imgs >= 1 && Math.round(r.w) === 595, JSON.stringify(r));
    const h = readFileSync(html, "utf8"); assert(!/<script|onerror/i.test(h), "unsanitized HTML");
  }],
  // ---------- Phase 2: archives ----------
  ["create-archive", ["phase2 & more/Bericht Q4 (final).docx", "phase2 & more/Zahlen & Daten.xlsx", "phase2 & more/Untertitel – Grüße [de].srt"], { name: "Test & Archiv", format: "zip", password: "geheim" }, ([o]) => {
    const l = sevenZip(["l", "-slt", o]).stdout; assert(/Untertitel – Grüße \[de\]\.srt/.test(l) && /AES-256/.test(l), l.slice(-400));
    assert(sevenZip(["t", "-pwrong", o]).status !== 0, "wrong password accepted"); assert(sevenZip(["t", "-pgeheim", o]).status === 0, "right password rejected");
  }],
  ["create-archive", ["phase2 & more/Bericht Q4 (final).docx"], { format: "7z", password: "geheim", hideNames: true }, ([o]) => { assert(o.endsWith(".7z") && sevenZip(["l", "-p", o]).status !== 0, "names visible without password"); }],
  ["extract-archive", ["phase2 & more/Fotos & Dokumente.zip"], {}, ([o]) => { assert(existsSync(join(o, "Urlaub 2026", "sub dir", "data.csv")) && existsSync(join(o, "Urlaub 2026", "notiz ä.txt")), readdirSync(o).join()); }],
  // ---------- Phase 2b: video ----------
  ["compress-video", ["p2b media/Wackel Video (shaky).mp4"], { mode: "size", target: "custom", custom: 0.3 }, ([o]) => { const s = statSync(o).size, p = ffprobe(o); assert(s <= 300_000 && s > 150_000 && p.vcodec === "h264" && near(p.dur, 6, 0.3), `${s} bytes ${JSON.stringify(p)}`); }],
  ["split-video", ["video1.mp4"], { mode: "parts", parts: 2, exact: true }, ([o]) => { const fs = readdirSync(o).sort(); assert(fs.length === 2, fs.join()); const d = fs.map((f) => ffprobe(join(o, f)).dur); assert(near(d[0], 2.5, 0.15) && near(d[1], 2.5, 0.15), d.join()); }],
  ["split-video", ["video1.mp4"], { mode: "times", times: "1, 0:03", exact: false }, ([o]) => { const fs = readdirSync(o); assert(fs.length === 3 && fs.every((f) => /video1-part\d{3}\.mp4$/.test(f)), fs.join()); }],
  ["stabilize-video", ["p2b media/Wackel Video (shaky).mp4"], { strength: "medium" }, ([o]) => {
    const p = ffprobe(o); assert(p.w === 640 && near(p.dur, 6, 0.2) && p.hasA, JSON.stringify(p));
    // motion between consecutive frames must drop: compare mean frame-to-frame difference
    const motion = (f) => Number(execFileSync(join(BIN, "ffmpeg.exe"), ["-v", "error", "-i", f, "-vf", "tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-an", "-f", "null", "-"]).toString().match(/YAVG=([\d.]+)/g).map((m) => Number(m.slice(5))).reduce((a, b, _i, arr) => a + b / arr.length, 0));
    const before = motion(P2B("Wackel Video (shaky).mp4")), after = motion(o);
    assert(after < before * 0.8, `motion before ${before.toFixed(2)} after ${after.toFixed(2)}`);
  }],
  ["loop-video", ["video2.mp4"], { mode: "times", times: 3 }, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 9, 0.3) && p.hasA, JSON.stringify(p)); }],
  ["loop-video", ["video2.mp4"], { mode: "boomerang", times: 2 }, ([o]) => { const p = ffprobe(o); assert(near(p.dur, 12, 0.3) && !p.hasA, JSON.stringify(p)); }],
  ["loop-video", ["p2b media/Animation – Test.gif"], { mode: "length", length: "0:05" }, ([o]) => { const p = ffprobe(o); assert(p.vcodec === "h264" && near(p.dur, 5, 0.2), JSON.stringify(p)); }],
  ["gif-to-video", ["p2b media/Animation – Test.gif"], { repeat: 2 }, ([o]) => { const p = ffprobe(o); assert(p.vcodec === "h264" && p.w === 320 && near(p.dur, 4, 0.3) && statSync(o).size < statSync(P2B("Animation – Test.gif")).size, JSON.stringify(p)); }],
  ["gif-to-video", ["p2b media/Animation – Test.gif"], { format: "webm" }, ([o]) => { assert(ffprobe(o).vcodec === "vp9", o); }],
  ["add-text-video", ["video2.mp4"], { text: "Grüße: 100% \\n zweite Zeile", pos: "top", size: "l", style: "box", start: "0.5", end: "2" }, ([o]) => {
    const on = frameDiff(fx("video2.mp4"), o, 1, [0, 0, 1, 0.4]), off = frameDiff(fx("video2.mp4"), o, 2.6, [0, 0, 1, 0.4]);
    assert(on > 3 && off < on / 4, `text region diff at 1 s ${on.toFixed(2)}, at 2.6 s ${off.toFixed(2)}`);
  }],
  ["photos-to-slideshow", ["photo-rotated.jpg", "pic.webp", "logo-alpha.png"], { seconds: 2, transition: "fade", size: "1280x720", music: fx("audio1.mp3") }, ([o]) => { const p = ffprobe(o); assert(p.w === 1280 && p.h === 720 && near(p.dur, 6.67, 0.4) && p.hasA, JSON.stringify(p)); }],
  ["photos-to-slideshow", ["photo-rotated.jpg", "photo.heic"], { seconds: 1.5, transition: "none", size: "1080x1920", fit: "fill" }, ([o]) => { const p = ffprobe(o); assert(p.w === 1080 && p.h === 1920 && near(p.dur, 3, 0.2) && !p.hasA, JSON.stringify(p)); }],
  ["subtitle-tools", ["p2b media/Film (1999) [de].srt"], { to: "vtt", shift: 1.5 }, ([o]) => { const t = readFileSync(o, "utf8"); assert(t.startsWith("WEBVTT") && /00:00:02\.500 --> 00:00:04\.000\nGrüße aus Köln!/.test(t), t); }],
  ["subtitle-tools", ["p2b media/Anime Folge 1.ass"], { shift: -1, fps: "25>23.976" }, ([o]) => { const t = readFileSync(o, "utf8"); assert(/Dialogue: 0,0:00:00\.04,0:00:01\.61,Default/.test(t) && /\[V4\+ Styles\]/.test(t), t.slice(-300)); }],
  ["subtitle-tools", ["p2b media/talk.en.vtt"], { to: "ass" }, ([o]) => { const t = readFileSync(o, "utf8"); assert(/Dialogue: .*Hello there/.test(t), t); }],
  // ---------- Phase 2b: audio ----------
  ["change-pitch", ["audio2.wav"], { semitones: 12 }, ([o]) => {
    const freq = (f) => Number(py(`import numpy as np,subprocess\nb=subprocess.run([r'''${join(BIN, "ffmpeg.exe")}''','-v','error','-i',r'''${f}''','-ac','1','-ar','16000','-f','s16le','-'],capture_output=True).stdout\na=np.frombuffer(b,dtype=np.int16)[4000:20000].astype(float)\nsp=np.abs(np.fft.rfft(a));print(np.argmax(sp)*16000/len(a))`));
    const a = freq(fx("audio2.wav")), b = freq(o); assert(near(b / a, 2, 0.08) && near(ffprobe(o).dur, ffprobe(fx("audio2.wav")).dur, 0.1), `${a} Hz → ${b} Hz`);
  }],
  ["reverse-audio", ["audio1.mp3"], {}, ([o]) => { assert(near(ffprobe(o).dur, 4, 0.15), o); }],
  ["fade-audio", ["audio2.wav"], { fin: 1, fout: 1 }, ([o]) => {
    const rms = Number(py(`import numpy as np,subprocess\nb=subprocess.run([r'''${join(BIN, "ffmpeg.exe")}''','-v','error','-i',r'''${o}''','-ac','1','-ar','8000','-f','s16le','-'],capture_output=True).stdout\na=np.frombuffer(b,dtype=np.int16).astype(float)\nprint(np.sqrt((a[:200]**2).mean())/max(1,np.sqrt((a[8000:10000]**2).mean())))`));
    assert(rms < 0.1, `start/middle loudness ratio ${rms}`);
  }],
  ["make-ringtone", ["audio1.mp3"], { start: "0:01", length: 2, phone: "both" }, ([m4r, mp3]) => { const a = ffprobe(m4r), b = ffprobe(mp3); assert(m4r.endsWith(".m4r") && a.acodec === "aac" && near(a.dur, 2, 0.15) && b.acodec === "mp3", JSON.stringify([a, b])); }],
  ["clean-up-audio", ["audio1.mp3"], { method: "smart", strength: "strong" }, ([o]) => { const p = ffprobe(o); assert(p.acodec === "mp3" && near(p.dur, 4, 0.2), JSON.stringify(p)); }],
  // ---------- Phase 2b: images ----------
  ["gif-tools", ["p2b media/Animation – Test.gif"], { action: "compress", colors: "32", fps: "10", width: 200 }, ([o], job) => { const p = ffprobe(o); assert(p.w === 200 && statSync(o).size < statSync(P2B("Animation – Test.gif")).size && job.notes.length, JSON.stringify(p)); }],
  ["gif-tools", ["p2b media/Animation – Test.gif"], { action: "speed", speed: "2" }, ([o]) => { assert(near(ffprobe(o).dur, 1, 0.2), String(ffprobe(o).dur)); }],
  ["gif-tools", ["p2b media/Animation – Test.gif"], { action: "frames" }, ([o]) => { const n = readdirSync(o).length; assert(n >= 23 && n <= 25, `${n} frames`); }],
  ["collage", ["photo-rotated.jpg", "pic.webp", "logo-alpha.png", "photo.heic"], { layout: "grid", cols: 2, gap: 10, format: "png" }, ([o]) => { const e = exifInfo(o); assert(e.w > 400 && e.h > 400, JSON.stringify(e)); }],
  ["collage", ["photo-rotated.jpg", "logo-alpha.png"], { layout: "h", gap: 0 }, ([o]) => {
    // side by side at the smaller height (600): 450 + 800 wide; the rotated photo must be upright (portrait)
    const e = exifInfo(o); assert(e.h === 600 && e.w === 1250, JSON.stringify(e));
  }],
  ["split-image", ["logo-alpha.png"], { preset: "3x3" }, ([o]) => { const fs = readdirSync(o).sort(); assert(fs.length === 9 && fs[0] === "logo-alpha-01.png", fs.join()); const e = exifInfo(join(o, fs[8])); assert(e.w === 266 && e.h === 200, JSON.stringify(e)); }],
  ["adjust-image", ["photo-rotated.jpg"], { look: "gray", contrast: 20, border: 20 }, ([o]) => {
    const r = JSON.parse(py(`from PIL import Image;import json\nim=Image.open(r'''${o}''').convert('RGB');px=im.getpixel((im.width//2,im.height//2))\nprint(json.dumps({'w':im.width,'h':im.height,'px':px,'edge':im.getpixel((5,5))}))`));
    assert(r.w === 1240 && r.h === 1640 && Math.abs(r.px[0] - r.px[1]) < 4 && Math.abs(r.px[1] - r.px[2]) < 4 && r.edge.every((v) => v > 245), JSON.stringify(r));
  }],
  ["adjust-image", ["photo-rotated.jpg"], { radius: 20 }, ([o]) => { const a = py(`from PIL import Image\nim=Image.open(r'''${o}''');print(im.mode, im.getpixel((2,2))[3], im.getpixel((im.width//2,im.height//2))[3])`); assert(o.endsWith(".png") && /RGBA 0 255/.test(a), a); }],
  ["icon-maker", ["p2b media/flat logo.png"], { kind: "ico" }, ([o]) => { const s = py(`from PIL import Image\nprint(sorted(Image.open(r'''${o}''').info['sizes']))`); assert(/\(16, 16\).*\(256, 256\)/.test(s), s); }],
  ["icon-maker", ["p2b media/Logo – Grüße.svg"], { kind: "favicon", bg: "#000000" }, ([o]) => {
    for (const f of ["favicon.ico", "apple-touch-icon.png", "android-chrome-512x512.png", "site.webmanifest", "add-to-your-html.txt"]) assert(existsSync(join(o, f)), `missing ${f}`);
    const a = py(`from PIL import Image\nim=Image.open(r'''${join(o, "apple-touch-icon.png")}''');print(im.mode, im.size)`); assert(/RGB \(180, 180\)/.test(a), a);
  }],
  ["svg-to-png", ["p2b media/Logo – Grüße.svg"], { width: 800 }, ([o]) => { const r = py(`from PIL import Image\nim=Image.open(r'''${o}''');print(im.size, im.getpixel((0,0))[3], im.getpixel((100,200)))`); assert(/^\(800, 400\) 0 \(255, 255, 255, 255\)/.test(r), r); }],
  ["image-to-svg", ["p2b media/flat logo.png"], { colors: "8" }, ([o]) => { const t = readFileSync(o, "utf8"); assert(/^<svg[^>]*viewBox="0 0 \d+ \d+"/.test(t) && (t.match(/<path/g) ?? []).length >= 4, t.slice(0, 200)); }],
  // ---------- Phase 2b: pdf ----------
  ["repair-pdf", ["p2b media/kaputt (damaged).pdf"], {}, ([o], job) => { assert(qpdf(["--check", o]).status === 0 && pages(o) === pages(fx("doc.pdf")) && /fixed/.test(job.notes.join()), job.notes.join()); }],
  ["optimize-pdf-web", ["doc3.pdf"], {}, ([o]) => { assert(/no linearization errors/.test(qpdf(["--check-linearization", o]).stdout), "not linearized"); }],
  ["remove-pdf-metadata", ["p2b media/Bilder & Metadaten.pdf"], {}, ([o]) => { const m = JSON.parse(py(`import fitz,json;d=fitz.open(r'''${o}''');print(json.dumps([d.metadata.get('author') or '', d.metadata.get('title') or '', d.get_xml_metadata()]))`).split(/\r?\n/).pop()); assert(m.every((x) => !x), JSON.stringify(m)); }],
  ["extract-pdf-images", ["p2b media/Bilder & Metadaten.pdf"], { min: 32 }, ([o], job) => {
    const fs = readdirSync(o).sort(); assert(fs.length === 3 && fs.some((f) => f.endsWith(".jpg")) && fs[0].startsWith("page001"), fs.join() + " " + job.notes.join());
    const jpg = join(o, fs.find((f) => f.endsWith(".jpg"))); const e = exifInfo(jpg); assert(e.w === 1600 || e.w === 1200, JSON.stringify(e));
  }],
  // ---------- Phase 2b: files ----------
  ["file-type", ["p2b media/really a png.jpg", "p2b media/mystery file.bin"], { fix: true }, (outs, job) => { assert(job.texts.length === 2 && /really a \.png/.test(job.texts[0].text) && outs.some((o) => /mystery file( \(\d+\))?\.docx$/.test(o)), JSON.stringify(job.texts)); }],
  ["split-file", ["p2b media/big file (3.5 MB).bin"], { size: "custom", custom: 1 }, ([o]) => { const fs = readdirSync(o).sort(); assert(fs.length === 4 && fs[0] === "big file (3.5 MB).bin.001" && statSync(join(o, fs[0])).size === 1048576, fs.join()); }],
  ["convert-archive", ["phase2 & more/Fotos & Dokumente.zip"], { to: "7z" }, ([o]) => { const l = sevenZip(["l", o]).stdout; assert(o.endsWith(".7z") && /notiz ä\.txt/.test(l) && /data\.csv/.test(l), l.slice(-500)); }],
  ["convert-archive", ["phase2 & more/Fotos & Dokumente.zip"], { to: "tgz" }, ([o]) => { assert(/\.tar\.gz$/.test(o) && /\.tar/.test(sevenZip(["l", o]).stdout), o); }],
  ["encrypt-file", ["p2b media/kontakte.json"], { mode: "encrypt", password: "Sehr geheim 1!", confirm: "Sehr geheim 1!" }, ([o]) => { assert(/kontakte\.json( \(\d+\))?\.7z$/.test(o) && sevenZip(["l", "-pwrong", o]).status !== 0 && sevenZip(["t", "-pSehr geheim 1!", o]).status === 0, o); }],
  // ---------- Phase 2b: spreadsheets ----------
  ["spreadsheet-convert", ["p2b media/Einkauf 2 Blätter.xlsx"], { to: "csv", sheets: true }, (outs) => { assert(outs.length === 2, outs.join()); const all = outs.map((o) => readFileSync(o, "utf8")).join("\n"); assert(/Äpfel,3,1.5/.test(all) && /Möhren,1.2/.test(all), all); }],
  ["spreadsheet-convert", ["p2b media/Einkauf 2 Blätter.xlsx"], { to: "json", sheets: true }, ([o]) => { const j = JSON.parse(readFileSync(o, "utf8")); assert(j.Obst?.[0]?.Name === "Äpfel" && j.Obst[0].Preis === 1.5 && j["Gemüse"]?.length === 2, JSON.stringify(j)); }],
  ["spreadsheet-convert", ["p2b media/kontakte.json"], { to: "xlsx" }, ([o]) => { const r = py(`import openpyxl;ws=openpyxl.load_workbook(r'''${o}''').active;print([c.value for c in ws[1]], ws['A2'].value, ws['B2'].value)`); assert(/'address\.city'/.test(r) && /Anna Müller 31/.test(r), r); }],
];

const P2B = (n) => join(FX, "p2b media", n);

const kit = await connect();
await kit.evaluate(`(async () => { for (let i = 0; i < 100 && !window.__kit; i++) await new Promise(r => setTimeout(r, 100)); return !!window.__kit; })()`);
// write test results into test/out instead of the user's Downloads (not persisted)
const OUT = join(ROOT, "test", "out");
const prevRoot = await useTestSettings(kit, OUT);
// a crash, Ctrl+C or uncaught error restores the real settings (cdp.mjs); a job that never finishes is cut off below

async function runTool(id, files, opts) {
  const res = await kit.evaluate(`(async () => {
    const k = window.__kit;
    const t = k.toolById(${JSON.stringify(id)});
    const files = await k.backend.expandPaths(${JSON.stringify(files)});
    const opts = { ...k.state.defaultsFor(t), ...${JSON.stringify(opts)} };
    const err = t.validate?.(files, opts);
    if (err) return { status: "invalid", error: err };
    const job = k.startJob(t, files, opts);
    const deadline = Date.now() + 5 * 60_000;
    while (job.status === "running" && Date.now() < deadline) await new Promise(r => setTimeout(r, 100));
    if (job.status === "running") return { status: "timeout", error: "job still running after 5 minutes", files: [], outputs: [] };
    return JSON.parse(JSON.stringify(job));
  })()`);
  return res;
}

// Originals are never modified: hash + mtime of every input fixture, compared after each case.
const fixtureStamp = (p) => `${createHash("sha256").update(readFileSync(p)).digest("hex")}@${statSync(p).mtimeMs}`;
const fixtureStamps = new Map([...new Set(cases.flatMap((c) => c[1]))].filter((f) => existsSync(fx(f))).map((f) => [f, fixtureStamp(fx(f))]));

let pass = 0, fail = 0;
const failures = [];
const t0 = Date.now();
for (const [id, files, opts, check] of cases) {
  if (filter && !id.includes(filter)) continue;
  const label = `${id} ${files.join("+")} ${JSON.stringify(opts)}`;
  const s = Date.now();
  try {
    const job = await runTool(id, files.map(fx), opts);
    if (job.status !== "done") throw new Error(`job ${job.status}: ${job.error ?? job.files.map((f) => f.error).filter(Boolean).join("; ")}`);
    const failedFiles = job.files.filter((f) => f.status !== "done");
    if (failedFiles.length) throw new Error(`file errors: ${failedFiles.map((f) => `${f.name}: ${f.error}`).join("; ")}`);
    for (const o of job.outputs) assert(existsSync(o), `missing output ${o}`);
    for (const f of files) assert(fixtureStamp(fx(f)) === fixtureStamps.get(f), `${id}: original ${f} was modified (content hash or mtime changed)`);
    await check(job.outputs, job);
    pass++;
    console.log(`PASS ${((Date.now() - s) / 1000).toFixed(1).padStart(5)}s  ${label}`);
  } catch (e) {
    fail++;
    failures.push(`${label}\n      ${e.message}`);
    console.log(`FAIL ${((Date.now() - s) / 1000).toFixed(1).padStart(5)}s  ${label}\n      ${e.message}`);
  }
}

// password round trip: protect, then remove with the right and the wrong password
if (!filter || "remove-password".includes(filter)) {
  const prot = await runTool("add-password", [fx("doc.pdf")], { pw: "pa55", pw2: "pa55" });
  const wrong = await runTool("remove-password", [prot.outputs[0]], { pw: "nope" });
  const right = await runTool("remove-password", [prot.outputs[0]], { pw: "pa55" });
  const ok = wrong.status === "failed" && /password/i.test(wrong.error ?? "") && right.status === "done" && qpdf(["--is-encrypted", right.outputs[0]]).status === 2;
  ok ? pass++ : (fail++, failures.push(`remove-password round trip: wrong=${wrong.status}/${wrong.error} right=${right.status}`));
  console.log(`${ok ? "PASS" : "FAIL"}         remove-password round trip (wrong password rejected, right one unlocks)`);
}

// invalid combination is refused before running; password-protected 7z round trip
if (!filter || "convert-documents".includes(filter)) {
  const r = await runTool("convert-documents", [P2("Präsentation 2026.pptx")], { to: "docx" });
  const ok = r.status === "invalid" && /PPTX|ODP|PDF/.test(r.error);
  ok ? pass++ : (fail++, failures.push(`convert-documents pptx->docx should be refused: ${JSON.stringify(r)}`));
  console.log(`${ok ? "PASS" : "FAIL"}         convert-documents refuses PowerPoint → Word (${r.error})`);
}
if (!filter || "extract-archive".includes(filter)) {
  const made = await runTool("create-archive", [P2("Zahlen & Daten.xlsx")], { name: "pw test", format: "7z", password: "äöü pass" });
  const none = await runTool("extract-archive", [made.outputs[0]], { password: "" });
  const good = await runTool("extract-archive", [made.outputs[0]], { password: "äöü pass" });
  const ok = none.status === "failed" && /password/i.test(none.error ?? "") && good.status === "done" && existsSync(join(good.outputs[0], "Zahlen & Daten.xlsx"));
  ok ? pass++ : (fail++, failures.push(`7z password round trip: none=${none.status}/${none.error} good=${good.status}/${good.error}`));
  console.log(`${ok ? "PASS" : "FAIL"}         7z password round trip (missing password explained, right one extracts)`);
}

// split → join from just the .001 part must give back the identical file
if (!filter || "join-files".includes(filter)) {
  const src = P2B("big file (3.5 MB).bin");
  const split = await runTool("split-file", [src], { size: "custom", custom: 1 });
  const first = join(split.outputs[0], "big file (3.5 MB).bin.001");
  const joined = await runTool("join-files", [first], {});
  const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
  const ok = joined.status === "done" && sha(joined.outputs[0]) === sha(src) && /4 parts/.test(joined.notes.join());
  ok ? pass++ : (fail++, failures.push(`split/join round trip: ${JSON.stringify({ s: joined.status, e: joined.error, n: joined.notes })}`));
  console.log(`${ok ? "PASS" : "FAIL"}         split → join round trip (identical SHA-256, parts found from .001)`);
}
// encrypt → decrypt: wrong password refused, right one restores the original bytes
if (!filter || "encrypt-file".includes(filter)) {
  const src = P2B("kontakte.json");
  const enc = await runTool("encrypt-file", [src], { mode: "encrypt", password: "Pässwort 123", confirm: "Pässwort 123" });
  const bad = await runTool("encrypt-file", [enc.outputs[0]], { mode: "decrypt", password: "falsch!!" });
  const good = await runTool("encrypt-file", [enc.outputs[0]], { mode: "decrypt", password: "Pässwort 123" });
  const mismatch = await runTool("encrypt-file", [src], { mode: "encrypt", password: "abcdefgh", confirm: "abcdefgX" });
  const ok = bad.status === "failed" && /Wrong password/.test(bad.error ?? bad.files?.[0]?.error ?? "") && good.status === "done"
    && readFileSync(good.outputs[0], "utf8") === readFileSync(src, "utf8") && mismatch.status === "invalid";
  ok ? pass++ : (fail++, failures.push(`encrypt/decrypt round trip: bad=${bad.status}/${bad.error} good=${good.status}/${good.error} mismatch=${mismatch.status}`));
  console.log(`${ok ? "PASS" : "FAIL"}         encrypt → decrypt round trip (wrong password refused, mismatched confirmation refused)`);
}

console.log(`\n${pass} passed, ${fail} failed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (failures.length) console.log("\nFailures:\n  " + failures.join("\n  "));
await restoreSettings(kit, prevRoot);
kit.close();
process.exit(fail ? 1 : 0);
