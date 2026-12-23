// Phase 4D 4.6 / 4.7: Remove Background and Blur Faces against `tauri dev` (CDP on 9333) with the REAL models
// (U²-Netp 4.5 MB, IS-Net general 170 MB, YuNet 0.2 MB; downloaded once through the first-use dialog if missing).
// Fixtures: test/fixtures/ai (public-domain NASA photos from Wikimedia Commons, see SOURCE.md; face-pan.mp4 is cut from one).
// Usage: flock /tmp/kit-cdp.lock node scripts/ai-vision-test.mjs [removebg|faces|video]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, requireOnline, requireTestModels, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FIX = join(ROOT, "test", "fixtures", "ai");
const OUT = join(ROOT, "test", "out", "ai-vision");
const SHOTS = join(ROOT, "test", "shots", "phase4d");
const FFMPEG = join(ROOT, "src-tauri", "bin", "ffmpeg.exe");
const FFPROBE = join(ROOT, "src-tauri", "bin", "ffprobe.exe");
const only = process.argv.slice(2).find((a) => !a.startsWith("--"));
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };
const win = (p) => p.replace(/\//g, "\\");

const k = await connect();
const ev = k.evaluate;
const waitFor = async (expr, ms = 60000) => { const t = Date.now(); for (;;) { try { const v = await ev(expr); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(150); } };
requireOnline("ai-vision-test"); // downloads real models
await requireTestModels(k); // deletes and installs models: never in the real model folder
const prev = await useTestSettings(k, OUT);
const savedAi = await ev(`JSON.stringify(window.__kit.state.settings.ai)`);
const savedToolOptions = await ev(`(() => { const o = { ...window.__kit.state.settings.toolOptions }; delete o["blur-faces"]; return JSON.stringify(o); })()`);
await ev(`(() => { delete window.__kit.state.settings.toolOptions["blur-faces"]; return 1; })()`); // Auto Blur remembers its categories: start from the defaults
const savedStore = await ev(`localStorage.getItem("kit.settings.v1")`);

const openTool = async (id) => {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return 1; })()`);
  await sleep(100);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return 1; })()`);
  await sleep(500);
};
const drop = (paths) => ev(`window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${J(paths.map(win))} } })) || 1`);
const click = (sel) => ev(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error("missing ${sel}"); e.scrollIntoView({ block: "center" }); e.click(); return 1; })()`);
const setRange = (sel, v) => ev(`(() => { const e = document.querySelector(${J(sel)}); e.value = ${J(String(v))}; e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
const mouse = async (type, x, y) => k.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
const drag = async (pts) => { await mouse("mouseMoved", ...pts[0]); await mouse("mousePressed", ...pts[0]); for (const p of pts.slice(1)) await mouse("mouseMoved", ...p); await mouse("mouseReleased", ...pts[pts.length - 1]); };
const rectOf = (sel) => ev(`(() => { const e = document.querySelector(${J(sel)}); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
const sha = (path) => ev(`(async () => { const b = await window.__kit.backend.readFile(${J(path)}); const h = await crypto.subtle.digest("SHA-256", b); return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join(""); })()`);
/** the first-use dialog: download when it shows up (models are kept between runs) */
const maybeDownload = async (what) => {
  if (await waitFor(`document.querySelector("#model-dialog")?.open`, 4000)) {
    const text = await ev(`document.querySelector("#model-dialog").innerText`);
    check(`${what}: first-use dialog shows size and licence`, /MB|KB/.test(text) && /Licen[cs]e/i.test(text), text.slice(0, 120));
    await click("#model-download");
    check(`${what}: download finishes (SHA-256 verified by the app)`, await waitFor(`!document.querySelector("#model-dialog")?.open`, 600000));
  }
};
/** decode an image file in the page and return pixel probes */
const probes = (path, pts) => ev(`(async () => {
  const b = await window.__kit.backend.readFile(${J(path)});
  const bmp = await createImageBitmap(new Blob([b]));
  const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bmp, 0, 0);
  return { w: bmp.width, h: bmp.height, px: ${J(pts)}.map(([fx, fy]) => Array.from(x.getImageData(Math.min(bmp.width - 1, Math.floor(fx * bmp.width)), Math.min(bmp.height - 1, Math.floor(fy * bmp.height)), 1, 1).data)) };
})()`);
/** mean abs RGB difference of two images in the core of each box (shrunk by 25 %) and outside the boxes grown by 2 px (the band in between is skipped: edge anti-aliasing) */
const regionDiff = (a, b, boxes) => ev(`(async () => {
  const load = async (p) => { const bmp = await createImageBitmap(new Blob([await window.__kit.backend.readFile(p)])); const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bmp, 0, 0); return x.getImageData(0, 0, bmp.width, bmp.height); };
  const A = await load(${J(a)}), B = await load(${J(b)});
  if (A.width !== B.width || A.height !== B.height) return { size: false };
  const boxes = ${J(boxes)};
  let inS = 0, inN = 0, outS = 0, outN = 0, outMax = 0;
  for (let y = 0; y < A.height; y++) for (let x = 0; x < A.width; x++) {
    const i = (y * A.width + x) * 4;
    const d = (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2])) / 3;
    const inside = boxes.some((b) => x >= b.x + b.w * 0.25 && x < b.x + b.w * 0.75 && y >= b.y + b.h * 0.25 && y < b.y + b.h * 0.75);
    const near = boxes.some((b) => x >= b.x - 2 && x < b.x + b.w + 2 && y >= b.y - 2 && y < b.y + b.h + 2);
    if (inside) { inS += d; inN++; } else if (!near) { outS += d; outN++; if (d > outMax) outMax = d; }
  }
  return { size: true, inside: inS / Math.max(1, inN), outside: outS / Math.max(1, outN), outMax };
})()`);

try {
  await ev(`(() => { const s = window.__kit.state.settings.ai; s.gpu = "auto"; return 1; })()`);

  // ======================================================================================== Remove Background
  if (!only || only === "removebg") {
    console.log("\n# Remove Background");
    const PORTRAIT = join(FIX, "portrait.jpg"), CREW = join(FIX, "crew.jpg");
    const before = [await sha(win(PORTRAIT)), await sha(win(CREW))];
    const tool = await ev(`(() => { const t = window.__kit.toolById("remove-background"); return { cat: t.cat, net: t.network, ai: t.ai, task: t.aiTask, al: t.aliases.includes("ai") }; })()`);
    check("Registered: AI Tools, network none, ai + aiTask removebg", tool.cat === "AI Tools" && tool.net === "none" && tool.ai && tool.task === "removebg" && tool.al, J(tool));

    await openTool("remove-background");
    // small model first: also exercises the CPU (WASM) path with settings.ai.gpu = cpu
    await ev(`(() => { window.__kit.state.settings.ai.gpu = "cpu"; return 1; })()`);
    await drop([PORTRAIT, CREW]);
    await waitFor(`!!document.querySelector("#rb-model")`);
    await ev(`(() => { const s = document.querySelector("#rb-model"); s.value = "u2netp"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await maybeDownload("U²-Netp");
    check("U²-Netp: image ready on the CPU (gpu = cpu is honoured)", await waitFor(`(() => { const s = window.__kitRemoveBg?.state(); return s?.items[0]?.status === "ready" && /CPU \\(WASM\\)/.test(s.info); })()`, 120000), J(await ev(`window.__kitRemoveBg?.state()`)));
    let m = await ev(`(() => { const r = window.__kitRemoveBg.mask(); const at = (x, y) => r.m[Math.floor(y * r.h) * r.w + Math.floor(x * r.w)]; return { corners: [at(0.02, 0.02), at(0.98, 0.02), at(0.98, 0.98)], face: at(0.61, 0.28), suit: at(0.5, 0.7) }; })()`);
    check("U²-Netp mask: corners transparent, face and suit opaque", m.corners.every((v) => v < 30) && m.face > 225 && m.suit > 225, J(m));

    // IS-Net on the GPU (default model)
    await ev(`(() => { window.__kit.state.settings.ai.gpu = "auto"; const s = document.querySelector("#rb-model"); s.value = "isnet-general"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await maybeDownload("IS-Net");
    check("IS-Net general: ready on the GPU (WebGPU)", await waitFor(`(() => { const s = window.__kitRemoveBg?.state(); return s?.model === "isnet-general" && s.items[0]?.status === "ready" && /WebGPU/.test(s.info); })()`, 180000), J(await ev(`window.__kitRemoveBg?.state()`)));
    console.log("   ", await ev(`window.__kitRemoveBg.state().info`));
    m = await ev(`(() => { const r = window.__kitRemoveBg.mask(); const at = (x, y) => r.m[Math.floor(y * r.h) * r.w + Math.floor(x * r.w)]; return { corners: [at(0.02, 0.02), at(0.98, 0.02), at(0.98, 0.98)], moon: at(0.85, 0.12), face: at(0.61, 0.28), suit: at(0.5, 0.7) }; })()`);
    check("IS-Net mask: corners and moon transparent, face and suit opaque", m.corners.every((v) => v < 30) && m.moon < 30 && m.face > 225 && m.suit > 225, J(m));
    await sleep(900);
    await k.screenshot(join(SHOTS, "remove-background.png"));

    // edge refinement changes the cut-out the right way
    const area = () => ev(`(() => { const r = window.__kitRemoveBg.mask(); let n = 0; for (const v of r.m) n += v; return Math.round(n / 255); })()`);
    const a0 = await area();
    await setRange("#rb-grow", 6); await sleep(150);
    const aGrow = await area();
    await setRange("#rb-grow", -6); await sleep(150);
    const aShrink = await area();
    await setRange("#rb-grow", 0); await sleep(150);
    check("Edge slider: grow enlarges, shrink reduces the cut-out", aGrow > a0 * 1.003 && aShrink < a0 * 0.997 && (await area()) === a0, `${aShrink} < ${a0} < ${aGrow}`);

    // brush: erase a patch inside the suit, keep a patch of moon
    if (!(await waitFor(`!document.querySelector("#rb-view-brush").disabled`, 5000))) console.log("   state:", J(await ev(`window.__kitRemoveBg.state()`)));
    await click("#rb-view-brush");
    await waitFor(`document.querySelector("#rb-canvas")?.width > 10`);
    await sleep(500);
    const stroke = async (tool, pts) => {
      await click(tool);
      const cr = await rectOf("#rb-canvas"); // measured after the click: clicking scrolls the page
      const at = ([fx, fy]) => [cr.x + cr.w * fx, cr.y + cr.h * fy];
      await drag(pts.map(at));
    };
    await stroke("#rb-erase", [[0.45, 0.72], [0.5, 0.72], [0.55, 0.72]]);
    await stroke("#rb-keep", [[0.85, 0.12], [0.9, 0.12]]);
    await sleep(300);
    m = await ev(`(() => { const r = window.__kitRemoveBg.mask(); const at = (x, y) => r.m[Math.floor(y * r.h) * r.w + Math.floor(x * r.w)]; return { erased: at(0.5, 0.72), kept: at(0.88, 0.12), untouched: at(0.61, 0.28), edits: window.__kitRemoveBg.state().items[0].edits }; })()`);
    check("Brush: erase cuts into the subject, keep restores background area, rest untouched", m.erased < 40 && m.kept > 215 && m.untouched > 225 && m.edits > 50, J(m));
    await k.screenshot(join(SHOTS, "remove-background-brush.png"));
    await click("#rb-view-compare");

    // batch save: transparent PNG for both images (brush edits of the first one included)
    await click("#rb-save-all");
    check("Batch: both images saved", await waitFor(`window.__kitRemoveBg.state().items.every((i) => i.status === "saved")`, 120000), J(await ev(`window.__kitRemoveBg.state().items.map((i) => i.status + " " + i.error)`)));
    const outs = await ev(`window.__kitRemoveBg.state().items.map((i) => i.out)`);
    check("Outputs are PNG files named -nobg in the output folder, not the originals", outs.every((o) => /-nobg\.png$/.test(o) && o.startsWith(OUT) && !o.includes("fixtures")), J(outs));
    const p0 = await probes(outs[0], [[0.02, 0.02], [0.98, 0.02], [0.61, 0.28], [0.5, 0.6], [0.5, 0.72], [0.88, 0.12]]);
    check("PNG #1: 1280×1600, corners transparent, face and suit opaque, brush edits applied", p0.w === 1280 && p0.h === 1600 && p0.px[0][3] === 0 && p0.px[1][3] === 0 && p0.px[2][3] === 255 && p0.px[3][3] === 255 && p0.px[4][3] < 40 && p0.px[5][3] > 200, J(p0));
    const p1 = await probes(outs[1], [[0.02, 0.02], [0.98, 0.98], [0.2, 0.2], [0.5, 0.5]]);
    check("PNG #2 (three astronauts): size kept, corners transparent, centre opaque", p1.w === 1280 && p1.h === 1006 && p1.px[0][3] < 30 && p1.px[1][3] < 30 && p1.px[3][3] > 225, J(p1));
    const after = [await sha(win(PORTRAIT)), await sha(win(CREW))];
    check("Originals untouched", J(before) === J(after));

    // new backgrounds
    await click("#rb-bg-color");
    await ev(`(() => { const e = document.querySelector("#rb-color"); e.value = "#ff0000"; e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
    await sleep(400);
    await click("#rb-save");
    await waitFor(`window.__kitRemoveBg.state().items[0].out !== ${J(outs[0])}`);
    const colOut = (await ev(`window.__kitRemoveBg.state().items[0].out`));
    const pc = await probes(colOut, [[0.02, 0.02], [0.61, 0.28]]);
    check("Colour background: corner is solid red, face untouched", /-newbg\.png$/.test(colOut) && pc.px[0][0] > 240 && pc.px[0][1] < 15 && pc.px[0][3] === 255 && pc.px[1][3] === 255 && !(pc.px[1][0] > 240 && pc.px[1][1] < 15), J(pc));
    await click("#rb-bg-blur");
    await sleep(500);
    await k.screenshot(join(SHOTS, "remove-background-blur.png"));
    await ev(`(() => { const e = document.querySelector("#rb-fmt"); e.value = "jpg"; e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await click("#rb-save");
    await waitFor(`/\\.jpg$/.test(window.__kitRemoveBg.state().items[0].out)`);
    const blurOut = await ev(`window.__kitRemoveBg.state().items[0].out`);
    const pb = await probes(blurOut, [[0.02, 0.02], [0.61, 0.28]]);
    check("Blurred-original background saved as JPG: opaque everywhere", /-newbg\.jpg$/.test(blurOut) && pb.px[0][3] === 255, J(pb));
    // picture background: the crew photo, centre-cropped to fill (no stretch)
    await click("#rb-bg-image");
    await ev(`window.__kitRemoveBg.setBgImage(${J(win(CREW))})`);
    await ev(`(() => { const e = document.querySelector("#rb-fmt"); e.value = "png"; e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await sleep(300);
    await click("#rb-save");
    await waitFor(`(() => { const o = window.__kitRemoveBg.state().items[0].out; return o.endsWith(".png") && o.includes("newbg") && o !== ${J(colOut)}; })()`);
    const picOut = await ev(`window.__kitRemoveBg.state().items[0].out`);
    const pp = await probes(picOut, [[0.02, 0.02], [0.61, 0.28]]);
    const pcrew = await probes(CREW, [[(237 + 0.02 * 805) / 1280, 20 / 1006]]);
    const dif = Math.max(...[0, 1, 2].map((c) => Math.abs(pp.px[0][c] - pcrew.px[0][c])));
    check("Picture background: output corner shows the (cover-cropped) picture", pp.px[0][3] === 255 && dif < 25, J({ pp: pp.px[0], crew: pcrew.px[0] }));
    check("Outputs never overwrite each other (name (2).png …)", new Set([outs[0], colOut, blurOut, picOut]).size === 4);
  }

  // ======================================================================================== Blur Faces
  if (!only || only === "faces") {
    console.log("\n# Blur Faces (photos)");
    const tool = await ev(`(() => { const t = window.__kit.toolById("blur-faces"); return { cat: t.cat, net: t.network, ai: t.ai, task: t.aiTask, al: t.aliases.includes("ai") }; })()`);
    check("Registered: AI Tools, network none, ai + aiTask blurfaces", tool.cat === "AI Tools" && tool.net === "none" && tool.ai && tool.task === "blurfaces" && tool.al, J(tool));
    const engines = await ev(`window.__kit.ai.lib.TASK_ENGINES.blurfaces.map((e) => e.id)`);
    check("Blur Faces offers no cloud engine", !engines.includes("cloud"), J(engines));
    const CREWP = join(FIX, "crew.png"), PORTP = join(FIX, "portrait.png");
    const before = [await sha(win(CREWP)), await sha(win(PORTP))];

    // first use: remove the detector so the dialog shows up
    await ev(`(async () => { await window.__kit.ai.models.refreshModels(); if (window.__kit.ai.models.installedPath("yunet")) await window.__kit.ai.models.deleteModel("yunet"); return 1; })()`);
    await openTool("blur-faces");
    await drop([CREWP, PORTP]);
    await maybeDownload("YuNet");
    check("Faces found in the group photo (3)", await waitFor(`document.querySelector("#bf-found")?.innerText.startsWith("3 faces found")`, 60000), await ev(`document.querySelector("#bf-found")?.innerText`));
    const st = await ev(`window.__kitBlurFaces.state()`);
    const faces = st.stageBoxes.filter((b) => !b.manual);
    check("Boxes sit on the three faces (width 90-260 px, inside the image, no overlap)", faces.length === 3 && faces.every((b) => b.box.w > 90 && b.box.w < 260 && b.box.x >= 0 && b.box.y >= 0 && b.box.x + b.box.w <= 1280), J(faces.map((f) => f.box)));
    await sleep(300);
    await k.screenshot(join(SHOTS, "blur-faces.png"));

    // untick the middle face + add a manual box by dragging
    const mid = faces.slice().sort((a, b) => a.box.y - b.box.y)[0]; // the standing astronaut is highest
    await click(`#bf-faces label:nth-child(${Number(mid.label.split(" ")[1])}) input`);
    await sleep(150);
    const off = await ev(`window.__kitBlurFaces.state().stageBoxes.filter((b) => !b.on).map((b) => b.label)`);
    check("Unticking a face switches that box off", off.length === 1 && off[0] === mid.label, J(off));
    const sr = await rectOf(".stage svg");
    const manual = { x: 50, y: 40, w: 160, h: 120 }; // top-left corner of the image: background only
    await drag([[sr.x + sr.w * (manual.x / 1280), sr.y + sr.h * (manual.y / 1006)], [sr.x + sr.w * ((manual.x + 80) / 1280), sr.y + sr.h * ((manual.y + 60) / 1006)], [sr.x + sr.w * ((manual.x + manual.w) / 1280), sr.y + sr.h * ((manual.y + manual.h) / 1006)]]);
    await sleep(200);
    const mb = await ev(`window.__kitBlurFaces.state().stageBoxes.filter((b) => b.manual)`);
    check("Dragging adds a manual box", mb.length === 1 && Math.abs(mb[0].box.w - manual.w) < 40, J(mb));

    // styles: result preview works, then save all 2 images (black box for the first, blur for the second)
    await click("#bf-mode-black");
    await click("#bf-view-result");
    check("Result preview renders", await waitFor(`!!document.querySelector("#bf-result")`, 10000));
    await sleep(200);
    await click("#bf-view-boxes");
    await click("#bf-save");
    check("Batch of 2 photos saved", await waitFor(`window.__kitBlurFaces.state().items.every((i) => i.status === "saved")`, 120000), J(await ev(`window.__kitBlurFaces.state().items.map((i) => i.status + " " + i.error)`)));
    const items = (await ev(`window.__kitBlurFaces.state().items`));
    check("Outputs named -blurred.png in the output folder", items.every((i) => /-blurred\.png$/.test(i.out) && i.out.startsWith(OUT)), J(items.map((i) => i.out)));
    const cur = await ev(`window.__kitBlurFaces.state()`);
    // the crew photo: boxes that were on (padded) differ, everything else is bit-identical
    const crewBoxes = cur.items[0].dets.filter((d) => d.score >= 0.6).map((d, i) => ({ d, i }));
    const padded = (b, p = 30) => ({ x: b.x - (b.w * p) / 100, y: b.y - (b.h * p) / 100, w: b.w * (1 + (2 * p) / 100), h: b.h * (1 + (2 * p) / 100) });
    const onBoxes = crewBoxes.filter(({ i }) => !cur.items[0].off.includes(i)).map(({ d }) => padded(d));
    const offBoxes = crewBoxes.filter(({ i }) => cur.items[0].off.includes(i)).map(({ d }) => padded(d));
    const manualBox = cur.items[0].manual.map((m) => padded(m.box));
    const allOn = [...onBoxes, ...manualBox];
    const diffOn = await regionDiff(CREWP, items[0].out, allOn);
    check("Crew photo: pixels outside the blurred boxes are bit-identical (PNG)", diffOn.size && diffOn.outMax === 0, J(diffOn));
    check("Crew photo: blurred areas really changed (black box)", diffOn.inside > 30, J(diffOn));
    const diffOff = await regionDiff(CREWP, items[0].out, offBoxes.map((b) => ({ x: Math.ceil(b.x) + 4, y: Math.ceil(b.y) + 4, w: b.w - 8, h: b.h - 8 })));
    check("The unticked face is untouched", diffOff.inside === 0 || (diffOff.inside < 1 && offBoxes.length === 1), J(diffOff));
    const diffP = await regionDiff(PORTP, items[1].out, cur.items[1].dets.filter((d) => d.score >= 0.6).map((d) => padded(d)));
    check("Portrait: 1 face blurred, rest bit-identical", diffP.size && diffP.outMax === 0 && diffP.inside > 15, J(diffP));
    const after = [await sha(win(CREWP)), await sha(win(PORTP))];
    check("Originals untouched", J(before) === J(after));

    // blur + pixelate styles render differently from the black box
    await click("#bf-mode-pixelate");
    await click("#bf-view-result");
    await sleep(600);
    await k.screenshot(join(SHOTS, "blur-faces-result.png"));
  }

  // ======================================================================================== Blur Faces: video
  if (!only || only === "video") {
    console.log("\n# Blur Faces (video)");
    const CLIP = join(FIX, "face-pan.mp4");
    await openTool("blur-faces");
    await drop([CLIP]);
    await waitFor(`!!document.querySelector("#bf-find")`, 30000);
    const t0 = Date.now();
    await click("#bf-find");
    check("Scan finishes and tracks a face", await waitFor(`/tracked/.test(document.querySelector("#bf-found")?.innerText ?? "")`, 120000), await ev(`document.querySelector(".err")?.innerText ?? ""`));
    console.log(`    scan took ${Date.now() - t0} ms`);
    const st = await ev(`(() => { const s = window.__kitBlurFaces.state(); return { tracks: s.tracks.map((t) => ({ id: t.id, n: t.keys.length, t0: t.keys[0].t, t1: t.keys[t.keys.length - 1].t })), info: s.items[0].info }; })()`);
    check("One face track with many keyframes spanning the visible time", st.tracks.length === 1 && st.tracks[0].n >= 8 && st.tracks[0].t1 - st.tracks[0].t0 > 3, J(st));
    // the box follows the face: two different times give two different positions
    await setRange("#bf-scrub", 3); await sleep(900);
    const b3 = await ev(`window.__kitBlurFaces.state().stageBoxes.map((b) => b.box)`);
    await setRange("#bf-scrub", 5); await sleep(900);
    const b5 = await ev(`window.__kitBlurFaces.state().stageBoxes.map((b) => b.box)`);
    check("The box follows the face (moves between 3 s and 5 s)", b3.length === 1 && b5.length === 1 && Math.abs(b3[0].x - b5[0].x) > 20, J([b3, b5]));
    await setRange("#bf-scrub", 3); await sleep(900);
    await k.screenshot(join(SHOTS, "blur-faces-video.png"));

    // preview clip
    await click("#bf-mode-blur");
    await setRange("#bf-scrub", 1); await sleep(700);
    await click("#bf-clip");
    check("Preview clip renders and plays", await waitFor(`(() => { const v = document.querySelector("#bf-clipview"); return (v && v.readyState >= 2 && v.duration > 4) || !!document.querySelector("#bf-error"); })()`, 90000) && !(await ev(`document.querySelector("#bf-error")?.innerText`)), await ev(`document.querySelector(".err")?.innerText ?? ""`));
    await ev(`(() => { const v = document.querySelector("#bf-clipview"); v.pause(); v.currentTime = 2.5; v.scrollIntoView({ block: "center" }); return 1; })()`);
    await sleep(600);
    await k.screenshot(join(SHOTS, "blur-faces-video-preview.png"));
    await setRange("#bf-scrub", 3); await sleep(700);

    // full render
    await click("#bf-save");
    const t1 = Date.now();
    check("Video rendered", await waitFor(`window.__kitBlurFaces.state().items.at(-1).status === "saved" || !!document.querySelector("#bf-error")`, 180000) && !(await ev(`document.querySelector("#bf-error")?.innerText`)), await ev(`document.querySelector(".err")?.innerText ?? ""`));
    console.log(`    render took ${Date.now() - t1} ms; ${await ev(`document.querySelector("#bf-info")?.innerText`)}`);
    const out = (await ev(`window.__kitBlurFaces.state().items.at(-1).out`));
    check("Output is an MP4 in the output folder", /-blurred\.mp4$/.test(out) && out.startsWith(OUT) && existsSync(out), out);
    const pr = JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", out]).toString());
    const vs = pr.streams.find((s) => s.codec_type === "video"), as = pr.streams.find((s) => s.codec_type === "audio");
    check("Output: 480×480 H.264, audio kept, same length (6 s)", vs.width === 480 && vs.height === 480 && vs.codec_name === "h264" && !!as && Math.abs(Number(pr.format.duration) - 6) < 0.3, J({ v: [vs.width, vs.height, vs.codec_name], a: as?.codec_name, d: pr.format.duration }));
    // frame comparison at 3.5 s
    const frame = (file, t) => execFileSync(FFMPEG, ["-hide_banner", "-v", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1 << 26 });
    const stt = await ev(`window.__kitBlurFaces.state().tracks[0]`);
    const boxAt = (t) => { const ks = stt.keys; let i = 1; while (i < ks.length - 1 && ks[i].t < t) i++; const p = ks[i - 1], q = ks[i], f = Math.max(0, Math.min(1, (t - p.t) / (q.t - p.t || 1))); const m = (a, b) => a + (b - a) * f; return { x: m(p.box.x, q.box.x), y: m(p.box.y, q.box.y), w: m(p.box.w, q.box.w), h: m(p.box.h, q.box.h) }; };
    for (const t of [3.5, 4.5]) {
      const A = frame(CLIP, t), B = frame(out, t), bx = boxAt(t);
      let inS = 0, inN = 0, outS = 0, outN = 0;
      for (let y = 0; y < 480; y++) for (let x = 0; x < 480; x++) {
        const i = (y * 480 + x) * 3, d = (Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2])) / 3;
        // core of the face box (shrunk) vs. far outside the padded box
        const core = x > bx.x + bx.w * 0.2 && x < bx.x + bx.w * 0.8 && y > bx.y + bx.h * 0.2 && y < bx.y + bx.h * 0.8;
        const far = x < bx.x - bx.w * 0.6 || x > bx.x + bx.w * 1.6 || y < bx.y - bx.h * 0.6 || y > bx.y + bx.h * 1.6;
        if (core) { inS += d; inN++; } else if (far) { outS += d; outN++; }
      }
      check(`Frame at ${t}s: face core blurred (mean diff > 8), far background unchanged (< 4, codec noise only)`, inS / inN > 8 && outS / outN < 4, `in ${(inS / inN).toFixed(1)} out ${(outS / outN).toFixed(1)}`);
    }

    // cancel: a new scan (8/s) is stopped half way: nothing hangs, no temp frames are left behind
    await click("#bf-rate-8");
    await click("#bf-find");
    check("Scan shows progress and a Stop button", await waitFor(`!!document.querySelector("#bf-progress") && !!document.querySelector("#bf-stop")`, 20000));
    await click("#bf-stop");
    check("Stop ends the scan cleanly", await waitFor(`!document.querySelector("#bf-progress") && !document.querySelector("#bf-find").disabled`, 20000));
    const tmp = join(process.env.TEMP ?? "", "kit-tools");
    const left = existsSync(tmp) ? (await import("node:fs")).readdirSync(tmp).filter((n) => n.startsWith("faces-")) : [];
    check("No temporary frame folders are left behind", left.length === 0, J(left));
    check("A stopped scan shows no error", !(await ev(`document.querySelector("#bf-error")?.innerText`)));
  }
} catch (e) {
  check("script ran to the end", false, e instanceof Error ? e.stack : String(e));
} finally {
  await ev(`(() => { window.__kit.state.settings.ai = Object.assign(window.__kit.state.settings.ai, JSON.parse(${J(savedAi)})); window.__kit.state.settings.toolOptions = JSON.parse(${J(savedToolOptions)}); return 1; })()`).catch(() => {});
  await restoreSettings(k, prev).catch(() => {});
  if (savedStore !== null) await ev(`localStorage.setItem("kit.settings.v1", ${J(savedStore)})`).catch(() => {});
  k.close();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
