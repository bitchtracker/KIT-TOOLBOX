// Phase 4D 4.8 Make PDF Searchable, against `tauri dev` (CDP on 9333).
// Builds scanned-style fixtures (text PDF → rendered → skewed / upside-down / sideways → image-only PDF) and checks the tool
// with the real Windows OCR engine: known words come back, at the right place, pages look identical, originals untouched.
// Run: flock /tmp/kit-cdp.lock node scripts/ai-ocrpdf-test.mjs
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out");
const FX = join(OUT, "ocrpdf-fixtures");
rmSync(FX, { recursive: true, force: true });
mkdirSync(FX, { recursive: true });
const SHOTS = join(ROOT, "test", "shots", "phase4d");
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

// ------------------------------------------------------------------ fixtures
const KEYS = ["Marmalade", "Zeppelin", "Quartzite", "Wombat"];
const SENT = [
  "The %K contract between Northwind Traders and Contoso Limited was signed on Tuesday.",
  "All shipments must arrive before the end of the quarter, otherwise the invoice is void.",
  "Please contact the office manager if the delivery address changes during transport.",
  "Payment terms are thirty days net, with a discount of two percent for early payment.",
  "The warehouse inventory was counted twice and both counts agree with the ledger.",
  "A copy of this agreement has been sent to every department head for their records.",
  "Questions about the %K order should be addressed to customer support in writing.",
  "Our engineers verified that the new equipment satisfies every requirement listed above.",
  "The committee approved the budget for the coming year without any further changes.",
  "Thank you for choosing our company; we look forward to a long and happy cooperation.",
];
async function textPdf(path, pagesText) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const key of pagesText) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Report on ${key}`, { x: 60, y: 720, size: 26, font, color: rgb(0, 0, 0) });
    SENT.forEach((s, i) => page.drawText(s.replaceAll("%K", key), { x: 60, y: 670 - i * 36, size: 12.5, font }));
  }
  writeFileSync(path, await doc.save());
}
await textPdf(join(FX, "text.pdf"), KEYS);
await textPdf(join(FX, "mixed-text.pdf"), ["Alpha", "Beta"]);

const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const prev = await useTestSettings(k, OUT);
const savedOpts = await ev(`JSON.stringify(window.__kit.state.settings.toolOptions ?? {})`);
const savedLs = await ev(`localStorage.getItem("kit.settings.v1")`);

// page-side helpers
await ev(`window.__ocrT = {
  async renderScan(path, pageNo, mode, dpi) {
    const pdf = await window.__kit.editors.loadPdfJs(path);
    const page = await pdf.getPage(pageNo);
    const vp = page.getViewport({ scale: dpi / 72 });
    const O = new OffscreenCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
    const g = O.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, O.width, O.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    let out = O;
    if (mode !== "plain") {
      const sw = mode === "side";
      out = new OffscreenCanvas(sw ? O.height : O.width, sw ? O.width : O.height);
      const h = out.getContext("2d"); h.fillStyle = "#fff"; h.fillRect(0, 0, out.width, out.height);
      if (mode === "skew") { h.translate(out.width / 2, out.height / 2); h.rotate(2.5 * Math.PI / 180); h.translate(-out.width / 2, -out.height / 2); }
      if (mode === "flip") { h.translate(out.width, out.height); h.rotate(Math.PI); }
      if (mode === "side") { h.translate(out.width, 0); h.rotate(Math.PI / 2); }
      h.drawImage(O, 0, 0);
    }
    const blob = await out.convertToBlob({ type: "image/jpeg", quality: 0.8 });
    const b = new Uint8Array(await blob.arrayBuffer());
    let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return { b64: btoa(s), w: out.width, h: out.height };
  },
  async texts(path) {
    const pdf = await window.__kit.editors.loadPdfJs(path);
    const out = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const p = await (await pdf.getPage(i)).getTextContent();
      out.push(p.items.map((x) => x.str).join(" ").replace(/\\s+/g, " ").trim());
    }
    return { n: pdf.numPages, pages: out };
  },
  /** centre of the first item containing \`word\`, in display points (y down) of the page as shown */
  async where(path, pageNo, word) {
    const pdf = await window.__kit.editors.loadPdfJs(path);
    const page = await pdf.getPage(pageNo);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const it = tc.items.find((x) => x.str.includes(word));
    if (!it) return null;
    const m = vp.transform, t = it.transform;
    const P = (x, y) => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
    const L = Math.hypot(t[0], t[1]), idx = it.str.indexOf(word);
    const f0 = idx / it.str.length, f1 = (idx + word.length) / it.str.length;
    const a = P(t[4] + (t[0] / L) * it.width * f0, t[5] + (t[1] / L) * it.width * f0), b = P(t[4] + (t[0] / L) * it.width * f1, t[5] + (t[1] / L) * it.width * f1);
    return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, W: vp.width, H: vp.height, str: it.str };
  },
  async gray(path, pageNo, scale) {
    const pdf = await window.__kit.editors.loadPdfJs(path);
    const page = await pdf.getPage(pageNo);
    const vp = page.getViewport({ scale });
    const c = new OffscreenCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    return Array.from(g.getImageData(0, 0, c.width, c.height).data);
  },
  async run(files, opts) {
    const k = window.__kit, t = k.toolById("make-pdf-searchable");
    const fs = await k.backend.expandPaths(files);
    const job = k.startJob(t, fs, { ...k.state.defaultsFor(t), ...opts });
    window.__ocrJob = job;
    while (job.status === "running") await new Promise((r) => setTimeout(r, 150));
    return JSON.parse(JSON.stringify(job));
  },
}; true`);

async function buildScan(path, modes, srcPdf, dpi = 200) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < modes.length; i++) {
    if (modes[i] === "text") continue;
    const r = await ev(`window.__ocrT.renderScan(${J(srcPdf)}, ${i + 1}, ${J(modes[i])}, ${dpi})`);
    const img = await doc.embedJpg(Buffer.from(r.b64, "base64"));
    const page = doc.addPage([(r.w * 72) / dpi, (r.h * 72) / dpi]);
    page.drawImage(img, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  }
  writeFileSync(path, await doc.save());
}
const textPath = join(FX, "text.pdf");
const scanPath = join(FX, "scan.pdf");
await buildScan(scanPath, ["skew", "flip", "plain", "side"], textPath.replaceAll("\\", "/"));

// mixed: page 1 real text, page 2 scanned, page 3 real text
{
  const mixedText = join(FX, "mixed-text.pdf");
  const doc = await PDFDocument.create();
  const src = await PDFDocument.load(readFileSync(mixedText));
  const [p1] = await doc.copyPages(src, [0]);
  doc.addPage(p1);
  const r = await ev(`window.__ocrT.renderScan(${J(textPath)}, 2, "skew", 200)`);
  const img = await doc.embedJpg(Buffer.from(r.b64, "base64"));
  const pg = doc.addPage([(r.w * 72) / 200, (r.h * 72) / 200]);
  pg.drawImage(img, { x: 0, y: 0, width: pg.getWidth(), height: pg.getHeight() });
  const [p3] = await doc.copyPages(src, [1]);
  doc.addPage(p3);
  writeFileSync(join(FX, "mixed.pdf"), await doc.save());
}
const mixedPath = join(FX, "mixed.pdf");

const results = [];
try {
  const t = await ev(`(() => { const t = window.__kit.toolById("make-pdf-searchable"); return { name: t.name, cat: t.cat, ai: t.ai, aiTask: t.aiTask, net: t.network, aliases: t.aliases }; })()`);
  check("registered: AI Tools category, ai + aiTask ocrpdf, no network", t.cat === "AI Tools" && t.ai === true && t.aiTask === "ocrpdf" && t.net === "none" && t.aliases.includes("ai"), J(t));

  // ------------------------------------------------------------ scan with skew / upside down / sideways
  const shaBefore = sha(scanPath);
  const t0 = Date.now();
  const job = await ev(`window.__ocrT.run([${J(scanPath)}], {})`);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  check("job finished", job.status === "done" && job.files[0].status === "done", J(job.files[0]));
  const outPath = job.outputs[0];
  check("output name is 'name (searchable).pdf' in the output folder", /scan \(searchable\)( \(\d+\))?\.pdf$/.test(outPath ?? "") && existsSync(outPath), outPath);
  check("original untouched (sha256 unchanged)", sha(scanPath) === shaBefore);
  const text = await ev(`window.__ocrT.texts(${J(outPath)})`);
  check("page count unchanged", text.n === 4, J(text));
  check("each page's known keyword was recognised (skewed p1, upside-down p2, plain p3, sideways p4)", KEYS.every((w, i) => text.pages[i].includes(w)), J(text.pages.map((p) => p.slice(0, 80))));
  const detail = job.files[0].detail ?? "";
  check("summary says 4 of 4 pages searchable with a word count", /^4 of 4 pages searchable, [\d,]+ words/.test(detail), detail);
  check("file outcome ok, rotation and deskew recorded", job.files[0].outcome === "ok" && job.files[0].data.rotated.includes(2) && job.files[0].data.rotated.includes(4) && job.files[0].data.deskewed.includes(1), J(job.files[0].data));
  check("report built", job.report?.stats?.[1]?.value === "4 of 4", J(job.report?.stats));
  const nWords = Number(/, ([\d,]+) words/.exec(detail)?.[1].replace(/,/g, ""));
  const refWords = 10 * 13; // ten sentences of 12–14 words, give or take
  check("recognition found most words (>= 75% of ~130 per page)", nWords >= 0.75 * refWords * 4, `${nWords}`);

  // positions: the keyword's centre in the output must sit where the word was drawn in the source (after the scan transform)
  const spots = [];
  for (let i = 0; i < 4; i++) {
    const src = await ev(`window.__ocrT.where(${J(textPath)}, ${i + 1}, ${J(KEYS[i])})`);
    const dst = await ev(`window.__ocrT.where(${J(outPath)}, ${i + 1}, ${J(KEYS[i])})`);
    if (!src || !dst) { spots.push(`p${i + 1} missing`); continue; }
    let [x, y] = [src.x, src.y];
    const mode = ["skew", "flip", "plain", "side"][i];
    if (mode === "skew") { const r = (2.5 * Math.PI) / 180, cx = src.W / 2, cy = src.H / 2; [x, y] = [cx + (x - cx) * Math.cos(r) - (y - cy) * Math.sin(r), cy + (x - cx) * Math.sin(r) + (y - cy) * Math.cos(r)]; }
    if (mode === "flip") [x, y] = [src.W - x, src.H - y];
    if (mode === "side") [x, y] = [src.H - y, x];
    spots.push(Math.hypot(dst.x - x, dst.y - y));
  }
  check("text layer sits on the words (within 12 pt) on all four pages", spots.every((d) => typeof d === "number" && d < 12), J(spots));

  // identical look
  let worst = 0;
  for (let i = 1; i <= 4; i++) {
    const a = await ev(`window.__ocrT.gray(${J(scanPath)}, ${i}, 1)`), b = await ev(`window.__ocrT.gray(${J(outPath)}, ${i}, 1)`);
    let d = 0;
    for (let j = 0; j < a.length; j++) d = Math.max(d, Math.abs(a[j] - b[j]));
    worst = Math.max(worst, a.length === b.length ? d : 255);
  }
  check("pages render pixel-identical to the original (max channel difference 0)", worst === 0, `max diff ${worst}`);
  console.log(`      (4 pages, ${secs} s incl. save/optimise/verify, "${detail}")`);

  // ------------------------------------------------------------ options off: no rotation, no deskew, no optimise
  const plain = await ev(`window.__ocrT.run([${J(scanPath)}], { autoRotate: false, deskew: false, optimize: false })`);
  const pt = await ev(`window.__ocrT.texts(${J(plain.outputs[0])})`);
  check("autoRotate off: the plain page is still read, the upside-down page is not", plain.status === "done" && pt.pages[2].includes(KEYS[2]) && !pt.pages[1].includes(KEYS[1]), J(pt.pages.map((p) => p.length)));
  check("autoRotate off: unreadable pages are reported", plain.files[0].outcome === "partial" || plain.files[0].data.searchable < 4 || pt.pages[1].length > 0, plain.files[0].detail);

  // ------------------------------------------------------------ mixed: skip pages that already have text
  const mixedBefore = await ev(`window.__ocrT.texts(${J(mixedPath)})`);
  const mixed = await ev(`window.__ocrT.run([${J(mixedPath)}], {})`);
  const mt = await ev(`window.__ocrT.texts(${J(mixed.outputs[0])})`);
  check("mixed PDF: pages with text are left as they are", mixed.status === "done" && mt.pages[0] === mixedBefore.pages[0] && mt.pages[2] === mixedBefore.pages[2], J([mt.pages[0], mixedBefore.pages[0]]));
  check("mixed PDF: the scanned page got text", mt.pages[1].includes(KEYS[1]) && mixedBefore.pages[1] === "", mt.pages[1].slice(0, 60));
  check("mixed PDF: 2 pages reported as already having text, 3 of 3 searchable", mixed.files[0].data.skipped === 2 && /^3 of 3 pages searchable/.test(mixed.files[0].detail), mixed.files[0].detail);
  const mixedAll = await ev(`window.__ocrT.run([${J(mixedPath)}], { skipText: false })`);
  const ma = await ev(`window.__ocrT.texts(${J(mixedAll.outputs[0])})`);
  check("mixed PDF, skip off: the text pages are recognised too (extra text added)", mixedAll.files[0].data.skipped === 0 && ma.pages[0].length > mixedBefore.pages[0].length, `${ma.pages[0].length} vs ${mixedBefore.pages[0].length}`);

  // ------------------------------------------------------------ batch + cancel + unreadable input
  const both = await ev(`window.__ocrT.run([${J(scanPath)}, ${J(mixedPath)}], { dpi: "150" })`);
  check("batch of two PDFs: two outputs, both done", both.status === "done" && both.outputs.length === 2 && both.files.every((f) => f.status === "done"), J(both.files.map((f) => f.status)));
  await ev(`(async () => { const { cancelJob } = await import("/src/lib/jobs.svelte.ts"); const k = window.__kit, t = k.toolById("make-pdf-searchable"); const job = k.startJob(t, await k.backend.expandPaths([${J(scanPath)}]), { ...k.state.defaultsFor(t) }); window.__ocrJob = job; return true; })()`);
  let seen = "";
  for (let i = 0; i < 400; i++) { seen = await ev(`window.__ocrJob.statusText`); if (/^Page [12] of/.test(seen) || (await ev(`window.__ocrJob.status`)) !== "running") break; await sleep(25); }
  await ev(`import("/src/lib/jobs.svelte.ts").then((m) => m.cancelJob(window.__ocrJob.id))`);
  for (let i = 0; i < 100 && (await ev(`window.__ocrJob.status`)) === "running"; i++) await sleep(150);
  const cj = await ev(`JSON.parse(JSON.stringify(window.__ocrJob))`);
  check("cancel stops the job and leaves no output", cj.status === "cancelled" && cj.outputs.length === 0, J({ s: cj.status, o: cj.outputs, seen }));
  const bad = join(FX, "broken.pdf");
  writeFileSync(bad, "%PDF-1.4 not really");
  const badJob = await ev(`window.__ocrT.run([${J(bad)}], {})`);
  check("a damaged PDF fails with a readable message", badJob.files[0].status === "failed" && /could not be opened|not supported/i.test(badJob.files[0].error ?? ""), badJob.files[0].error);
  const nolang = await ev(`window.__ocrT.run([${J(scanPath)}], { lang: "xx-ZZ" })`);
  check("an uninstalled OCR language explains how to add it", nolang.files[0].status === "failed" && /Add a language/.test(nolang.files[0].error ?? ""), nolang.files[0].error);

  // ------------------------------------------------------------ screenshots
  // (a dev-server reload by another agent's edit can reset the page: retry the whole UI sequence)
  const done = join(SHOTS, "make-pdf-searchable-done.png");
  let ui = false;
  for (let attempt = 0; attempt < 3 && !ui; attempt++) {
    try {
      await ev(`(() => { const j = window.__kit.jobs; for (let i = j.length - 1; i >= 0; i--) if (j[i].toolId === "make-pdf-searchable" && j[i].status !== "running") j.splice(i, 1); window.__kit.state.nav.view = "home"; return true; })()`);
      await sleep(150);
      await ev(`(() => { window.__kit.state.openTool("make-pdf-searchable"); return true; })()`);
      await sleep(500);
      await ev(`(async () => { const k = window.__kit; k.state.toolState(k.toolById("make-pdf-searchable")).files = []; k.state.addFiles(k.toolById("make-pdf-searchable"), await k.backend.expandPaths([${J(scanPath)}])); return true; })()`);
      await sleep(1200);
      await k.screenshot(join(SHOTS, "make-pdf-searchable.png"));
      await ev(`(() => { document.querySelector("#start")?.click(); return true; })()`);
      for (let i = 0; i < 100 && !(await ev(`!!document.querySelector("#job-report")`)); i++) await sleep(300);
      await sleep(500);
      await k.screenshot(done);
      ui = await ev(`!!document.querySelector("#job-report")`);
    } catch (e) { console.log("      ui attempt failed:", String(e).slice(0, 200)); }
  }
  check("UI: starting from the tool page produces the report", ui);
} finally {
  await ev(`(() => { const k = window.__kit; k.state.toolState(k.toolById("make-pdf-searchable")).files = []; return true; })()`);
  await ev(`(() => { window.__kit.state.settings.toolOptions = JSON.parse(${J(savedOpts)}); return true; })()`);
  if (savedLs !== null) await ev(`localStorage.setItem("kit.settings.v1", ${J(savedLs)})`);
  await restoreSettings(k, prev);
  k.close();
}
console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
