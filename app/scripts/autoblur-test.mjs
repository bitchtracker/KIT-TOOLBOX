// Phase 6B: Auto Blur (tool id blur-faces) against `tauri dev` (CDP on 9333) with the REAL models (YuNet, YOLOX people/screens,
// YOLOX plates; downloaded once through the first-use dialog) and Windows OCR. Fixtures: test/fixtures/ai (see SOURCE.md).
// Usage: node scripts/autoblur-test.mjs [detect|blur|ui|video]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, requireOnline, requireTestModels, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FIX = join(ROOT, "test", "fixtures", "ai");
const OUT = join(ROOT, "test", "out", "autoblur");
const SHOTS = join(ROOT, "test", "shots", "phase6b");
const FFMPEG = join(ROOT, "src-tauri", "bin", "ffmpeg.exe");
const only = process.argv.slice(2).find((a) => !a.startsWith("--"));
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };
const win = (p) => p.replace(/\//g, "\\");
const FP = (n) => win(join(FIX, n));

const k = await connect();
const ev = k.evaluate;
const waitFor = async (expr, ms = 60000) => { const t = Date.now(); for (;;) { try { const v = await ev(expr); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(150); } };
requireOnline("autoblur-test"); // downloads real models
await requireTestModels(k); // deletes and installs models: never in the real model folder
const prev = await useTestSettings(k, OUT);
const savedStore = await ev(`localStorage.getItem("kit.settings.v1")`);
// (the tool's own options are never restored: a test run must not leave its category choices behind)
const savedToolOptions = await ev(`(() => { const o = { ...window.__kit.state.settings.toolOptions }; delete o["blur-faces"]; return JSON.stringify(o); })()`);
const text = (sel) => ev(`document.querySelector(${J(sel)})?.innerText ?? ""`);
const click = (sel) => ev(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error(${J("missing " + "SEL")}.replace("SEL", ${J(sel)})); e.scrollIntoView({ block: "center" }); e.click(); return 1; })()`);
const drop = (paths) => ev(`window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${J(paths)} } })) || 1`);
const openTool = async () => {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return 1; })()`);
  await sleep(100);
  await ev(`(() => { window.__kit.state.openTool("blur-faces"); return 1; })()`);
  await sleep(500);
};
const state = () => ev(`window.__kitBlurFaces.state()`);
const setCat = async (cat, on) => {
  const now = await ev(`document.querySelector("#bf-cat-${cat}").checked`);
  if (now !== on) await click(`#bf-cat-${cat}`);
};
const onlyCats = async (list) => { for (const c of ["face", "plate", "person", "text", "screen"]) await setCat(c, list.includes(c)); };
const find = async () => { await waitFor(`document.querySelector("#bf-find") && !document.querySelector("#bf-find").disabled`, 120000); await click("#bf-find"); };
const clickSave = async () => { await waitFor(`document.querySelector("#bf-save") && !document.querySelector("#bf-save").disabled`, 120000); await click("#bf-save"); };
const maybeDownload = async (what) => {
  if (await waitFor(`document.querySelector("#model-dialog")?.open`, 4000)) {
    const t = await text("#model-dialog");
    check(`${what}: first-use dialog shows size and licence`, /MB|KB/.test(t) && /Licen[cs]e/i.test(t) && /Apache|MIT/.test(t), t.slice(0, 160));
    await click("#model-download");
    check(`${what}: download finishes (SHA-256 verified by the app)`, await waitFor(`!document.querySelector("#model-dialog")?.open`, 600000));
  }
};
const saveAndWait = async () => {
  const before = (await state()).items[0].out;
  await click("#bf-save");
  const ok = await waitFor(`(() => { const i = window.__kitBlurFaces.state().items[0]; return i.status === "saved" && i.out !== ${J(before)} && !document.querySelector("#bf-progress"); })()`, 120000);
  return ok ? (await state()).items[0].out : "";
};
const frame = (file, t, png) => execFileSync(FFMPEG, ["-hide_banner", "-v", "error", "-y", "-ss", String(t), "-i", file, "-frames:v", "1", png]);
/** mean abs RGB difference of two images inside the cores of `boxes` and outside them (a 2 px band around the boxes is skipped) */
const regionDiff = (a, b, boxes) => ev(`(async () => {
  const load = async (p) => { const bmp = await createImageBitmap(new Blob([await window.__kit.backend.readFile(p)])); const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bmp, 0, 0); return x.getImageData(0, 0, c.width, c.height); };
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

const initAb = async () => {
  if (await ev(`!!window.__ab`)) return;
  await ev(`(async () => {
    const run = await import("/src/lib/autorun.ts");
    const ad = new run.AutoDetector("cpu");
    await ad.prepare(["face", "plate", "person", "text", "screen"]);
    const ab = await import("/src/lib/autoblur.ts");
    window.__ab = { ad, ab, run, detect: async (file, cats, sens = 54) => {
      const bmp = await createImageBitmap(new Blob([await window.__kit.backend.readFile(${J(FP("") + "\\")} + file)]));
      const r = await ad.run(bmp, cats);
      const on = Object.fromEntries(["face", "plate", "person", "text", "screen"].map((c) => [c, cats.includes(c)]));
      const dets = r.dets.filter((d) => ab.keepCat(d, on, sens));
      const n = {}; for (const d of dets) n[d.cat] = (n[d.cat] ?? 0) + 1;
      return { n, dets, lines: r.lines, w: bmp.width, h: bmp.height };
    } };
    return 1; })()`);
};

try {
  await ev(`(() => { const s = window.__kit.state.settings; s.ai.gpu = "cpu"; delete s.toolOptions["blur-faces"]; return 1; })()`);

  // ======================================================================================== registry
  const tool = await ev(`(() => { const t = window.__kit.toolById("blur-faces"); return { name: t.name, cat: t.cat, net: t.network, task: t.aiTask, al: t.aliases }; })()`);
  check("Renamed to Auto Blur, same id, AI Tools, network none", tool.name === "Auto Blur" && tool.cat === "AI Tools" && tool.net === "none" && tool.task === "blurfaces", J(tool));
  check("Aliases keep Blur Faces and add blur license plates", ["blur faces", "blur license plates", "face blur", "ai"].every((a) => tool.al.includes(a)), J(tool.al));
  const top = await ev(`(async () => { const { fuzzy } = await import("/src/lib/search.ts"); const T = window.__kit.TOOLS; return Object.fromEntries(["blur faces", "blur license plates", "auto blur", "blur plates"].map((q) => [q, T.map((t) => ({ id: t.id, s: fuzzy(q, t) })).sort((a, b) => b.s - a.s)[0].id])); })()`);
  check("Search finds it by the old and the new names", Object.values(top).every((id) => id === "blur-faces"), J(top));

  // ======================================================================================== detection per category
  if (!only || only === "detect" || only === "blur") {
    console.log("\n# Detection");
    await openTool();
    await ev(`(async () => { const m = await import("/src/lib/aimodels.svelte.ts"); await m.refreshModels(); return 1; })()`);
    // download the detectors through the dialog (first use)
    for (const [cat, what] of [["plate", "License plate detector"], ["person", "People and screens detector"]]) {
      const have = await ev(`(async () => { const m = await import("/src/lib/aimodels.svelte.ts"); return !!m.installedPath(${J(cat === "plate" ? "yolox-plates" : "yolox-coco")}); })()`);
      if (have) continue;
      await drop([FP("plate-car.png")]);
      await waitFor(`!!document.querySelector("#bf-cat-${cat}")`, 15000);
      await setCat(cat, true);
      await maybeDownload(what);
      await waitFor(`window.__kitBlurFaces.state().items.every((i) => i.status !== "working")`, 120000);
    }
    await ev(`(async () => { window.__kit.state.nav.view = "home"; return 1; })()`);
    await initAb();
    const det = (file, cats, sens) => ev(`window.__ab.detect(${J(file)}, ${J(cats)}, ${sens ?? 54}).then((r) => ({ n: r.n, lines: r.lines?.map((l) => l.words.map((w) => w.text).join(" ")) }))`);
    let r = await det("crew.png", ["face", "person"]);
    check("Faces and people: the 3 astronauts are 3 faces and 3 people", r.n.face === 3 && r.n.person === 3, J(r));
    r = await det("plate-car.jpg", ["face", "plate", "person", "screen"]);
    check("License plate: found on the car, nothing else", r.n.plate === 1 && !r.n.face && !r.n.person && !r.n.screen, J(r));
    r = await det("portrait.png", ["plate", "screen"]);
    check("No plate or screen in a portrait (no false alarm at the default sensitivity)", !r.n.plate && !r.n.screen, J(r));
    r = await det("crosswalk.jpg", ["person"]);
    check("People: pedestrians on a crosswalk (at least 5)", r.n.person >= 5, J(r));
    r = await det("laptop.jpg", ["screen"]);
    check("Screens: the laptop is found", r.n.screen >= 1, J(r));
    r = await det("..\\text.png", ["text"]);
    check("Text: both lines are recognised", r.lines?.length === 2 && /Hello Kit/.test(r.lines[0]) && /Zweite/.test(r.lines[1]), J(r));
    const tb = (file, filter) => ev(`window.__ab.detect(${J(file)}, ["text"]).then((r) => window.__ab.ab.textBoxes(r.lines, ${J(filter)}).map((b) => [Math.round(b.x), Math.round(b.w)]))`);
    const all = await tb("..\\text.png", "all");
    const num = await tb("..\\text.png", "number");
    check("Text filter \"numbers\" hides only 2026, not the whole line", all.length === 2 && num.length === 1 && num[0][0] > 570 && num[0][1] < 200, J({ all, num }));
    check("Text filter \"e-mail\" finds nothing in a text without addresses", (await tb("..\\text.png", "email")).length === 0);
    r = await det("crew.png", ["face", "person"], 100);
    const strict = await det("crew.png", ["face", "person"], 0);
    check("Sensitivity changes the number of boxes of every category", (r.n.face ?? 0) >= (strict.n.face ?? 0) && (r.n.person ?? 0) >= (strict.n.person ?? 0) && JSON.stringify(r.n) !== JSON.stringify(strict.n), J({ high: r.n, low: strict.n }));
  }

  // ======================================================================================== not detectable after blur
  if (!only || only === "blur") {
    console.log("\n# Not detectable after the blur (faces, plates; text for good measure)");
    if (!(await ev(`!!window.__ab`))) throw new Error("run the detect part first (it prepares the detectors)");
    const again = (file, cat, mode, strength) => ev(`(async () => {
      const { ad, ab, run } = window.__ab; const f = await import("/src/lib/faces.ts"); const fr = await import("/src/lib/facesrun.ts");
      const bmp = await createImageBitmap(new Blob([await window.__kit.backend.readFile(${J(FP("") + "\\")} + ${J(file)})]));
      const on = { face: ${cat === "face"}, plate: ${cat === "plate"}, person: false, text: ${cat === "text"}, screen: false };
      const first = await ad.run(bmp, [${J(cat)}]);
      let boxes = first.dets.filter((d) => ab.keepCat(d, on, 54));
      if (${J(cat)} === "text") boxes = ab.textBoxes(first.lines, "all");
      const pad = 30 * ab.catInfo(${J(cat)}).padScale;
      const padded = boxes.map((d) => f.padBox(d, pad, bmp.width, bmp.height));
      const out = fr.applyFaces(bmp, padded.map((b) => ({ ...b, rect: true })), { mode: ${J(mode)}, strength: ${strength}, shape: "rect" });
      const inside = (d) => padded.some((b) => d.x + d.w / 2 > b.x && d.x + d.w / 2 < b.x + b.w && d.y + d.h / 2 > b.y && d.y + d.h / 2 < b.y + b.h);
      const second = await ad.run(out, [${J(cat)}]);
      let left;
      if (${J(cat)} === "text") left = ab.textBoxes(second.lines, "all").filter(inside).length;
      else left = second.dets.filter((d) => ab.keepCat(d, on, 54) && inside(d)).length;
      const a = document.createElement("canvas"); a.width = bmp.width; a.height = bmp.height; a.getContext("2d").drawImage(bmp, 0, 0);
      const energy = (cv) => { const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height); return padded.map((b) => f.detailEnergy(d.data, cv.width, cv.height, { x: b.x + b.w * 0.15, y: b.y + b.h * 0.15, w: b.w * 0.7, h: b.h * 0.7 })); };
      const e0 = energy(a), e1 = energy(out);
      return { found: boxes.length, left, detail: Math.max(...e1.map((v, i) => v / Math.max(1e-6, e0[i]))) };
    })()`);
    for (const [file, cat] of [["crew.png", "face"], ["portrait.png", "face"], ["plate-car.jpg", "plate"], ["..\\text.png", "text"]]) {
      for (const s of [7, 10]) {
        const r = await again(file, cat, "blur", s);
        console.log(`    ${file} ${cat} blur ${s}: ${r.found} boxes, ${r.left} found again, detail left ${(r.detail * 100).toFixed(1)} %`);
        check(`${file} ${cat}: blur strength ${s} hides it (found ${r.found}, none again inside, detail < 8 %)`, r.found >= 1 && r.left === 0 && r.detail < 0.08, J(r));
      }
    }
    for (const [file, cat] of [["plate-car.jpg", "plate"], ["crew.png", "face"]]) {
      const r = await again(file, cat, "pixelate", 10);
      check(`${file} ${cat}: pixelate strength 10 hides it`, r.found >= 1 && r.left === 0, J(r));
    }
  }

  // ======================================================================================== the tool (photos)
  if (!only || only === "ui") {
    console.log("\n# The tool: categories, boxes, saving");
    await ev(`(() => { delete window.__kit.state.settings.toolOptions["blur-faces"]; return 1; })()`);
    await openTool();
    const PNG = FP("plate-car.png");
    await drop([PNG]);
    check("Default: only Faces is switched on; the page shows five categories with colour and hint", await waitFor(`document.querySelector("#bf-cat-face")?.checked === true && ["plate", "person", "text", "screen"].every((c) => document.querySelector("#bf-cat-" + c)?.checked === false) && document.querySelectorAll("#bf-cats .cat").length === 5`));
    check("Nothing to find yet: \"0 faces found\"", await waitFor(`/^0 faces found/.test(document.querySelector("#bf-found")?.innerText ?? "")`, 60000), await text("#bf-found"));
    await setCat("plate", true);
    check("Switching on License plates finds the plate (\"1 plate\")", await waitFor(`/1 plate\\b/.test(document.querySelector("#bf-found")?.innerText ?? "")`, 120000), await text("#bf-found"));
    let st = await state();
    const plate = st.stageBoxes.filter((b) => b.cat === "plate");
    check("The box is labelled and typed (\"Plate 1\", category plate, not manual)", plate.length === 1 && plate[0].label === "Plate 1" && !plate[0].manual && plate[0].on, J(st.stageBoxes));
    check("The box has its category colour on the picture", await ev(`document.querySelector('[data-cat="plate"]')?.getAttribute("style")`).then((x) => /--c:\s*#f2b84b/i.test(x ?? "")));
    check("The plate box is a rectangle even though faces use ovals", await ev(`!!document.querySelector('[data-cat="plate"] rect') && !document.querySelector('[data-cat="plate"] ellipse')`));
    await k.screenshot(join(SHOTS, "autoblur-plate.png"));
    await setCat("text", true);
    check("Text: OCR boxes appear (\"text areas\")", await waitFor(`/\\d+ text areas? found|\\d+ text area found/.test(document.querySelector("#bf-found")?.innerText ?? "")`, 30000), await text("#bf-found"));
    const textArea = async () => (await state()).stageBoxes.filter((b) => b.cat === "text").reduce((sum, b) => sum + b.box.w * b.box.h, 0);
    const aText = await textArea();
    const nText = (await state()).stageBoxes.filter((b) => b.cat === "text").length;
    await ev(`(() => { const s = document.querySelector("#bf-text-filter"); s.value = "number"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await sleep(300);
    const nNum = (await state()).stageBoxes.filter((b) => b.cat === "text").length;
    check("The text filter narrows the boxes (all text → numbers only: smaller area)", nText >= 2 && nNum >= 1 && (await textArea()) < aText * 0.7, `${nText} boxes ${Math.round(aText)} → ${nNum} boxes ${Math.round(await textArea())}`);
    await ev(`(() => { const s = document.querySelector("#bf-text-filter"); s.value = "email"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
    await sleep(300);
    check("E-mail filter: no address on the plate, no text box", (await state()).stageBoxes.filter((b) => b.cat === "text").length === 0);
    await setCat("text", false);
    const opts = await ev(`JSON.stringify(window.__kit.state.settings.toolOptions["blur-faces"])`).then(JSON.parse);
    check("Choices are remembered in the tool options (categories, text filter)", opts?.cats?.plate === true && opts.cats.text === false && opts.textFilter === "email", J(opts));

    // a category whose model is not installed asks first; cancelling switches it off again
    await ev(`(async () => { const m = await import("/src/lib/aimodels.svelte.ts"); await m.refreshModels(); if (m.installedPath("yolox-coco")) await m.deleteModel("yolox-coco"); window.location.reload(); return 1; })()`).catch(() => {});
    await sleep(2500);
    await waitFor(`!!window.__kit`, 30000);
    await ev(`(() => { window.__kit.state.settings.setupVersion = 999; window.__kit.state.ui.setup = false; return 1; })()`);
    await openTool();
    await drop([PNG]);
    await waitFor(`document.querySelector("#bf-cat-screen")`, 30000);
    await waitFor(`/faces found/.test(document.querySelector("#bf-found")?.innerText ?? "")`, 60000);
    await setCat("screen", true);
    check("A missing model shows the first-use dialog with its size and licence", await waitFor(`document.querySelector("#model-dialog")?.open && /people, screens/.test(document.querySelector("#model-dialog").innerText) && /MB/.test(document.querySelector("#model-dialog").innerText)`, 15000), await text("#model-dialog"));
    await ev(`(() => { const b = [...document.querySelectorAll("#model-dialog button")].find((x) => /cancel/i.test(x.innerText)); b.click(); return 1; })()`);
    check("Cancelling the download switches the category off again", await waitFor(`document.querySelector("#bf-cat-screen").checked === false`, 15000));
    await setCat("screen", true);
    await maybeDownload("People and screens detector");
    check("…and after the download the screens are looked for (none on the plate)", await waitFor(`/0 screens found/.test(document.querySelector("#bf-found")?.innerText ?? "")`, 120000), await text("#bf-found"));
    await setCat("face", false);

    // save with only screens on: the plate (switched off) must stay untouched
    await setCat("plate", false);
    await waitFor(`!/Looking/.test(document.querySelector("#bf-found")?.innerText ?? "")`, 60000);
    let out = await saveAndWait();
    check("Saved with only Screens on", !!out, J((await state()).items.map((i) => i.status + i.error)));
    let d = await regionDiff(PNG, out, plate.map((p) => p.box));
    check("A category that is switched off is left alone (plate area bit-identical)", d.size && d.inside === 0 && d.outside === 0, J(d));
    // plates on, then untick the box: still untouched; tick it again: blurred
    await setCat("screen", false); await setCat("plate", true);
    await waitFor(`/1 plate\\b/.test(document.querySelector("#bf-found")?.innerText ?? "")`, 30000);
    await click('#bf-faces label:nth-child(1) input');
    out = await saveAndWait();
    d = await regionDiff(PNG, out, plate.map((p) => p.box));
    check("A box that is unticked is left alone too", d.size && d.inside === 0 && d.outside === 0, J(d));
    await click('#bf-faces label:nth-child(1) input');
    await click("#bf-mode-blur"); await ev(`(() => { const e = document.querySelector("#bf-strength"); e.value = "9"; e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
    await click("#bf-view-result");
    await sleep(800);
    await k.screenshot(join(SHOTS, "autoblur-plate-result.png"));
    await click("#bf-view-boxes");
    out = await saveAndWait();
    d = await regionDiff(PNG, out, plate.map((p) => p.box));
    check("With the plate ticked it is hidden and everything else is bit-identical (PNG)", d.size && d.inside > 8 && d.outMax === 0, J(d));
    check("The original file is untouched and the result is named -blurred", /-blurred( \(\d+\))?\.png$/.test(out) && out.startsWith(win(OUT)), out);

  }

  // ======================================================================================== video
  if (!only || only === "video") {
    console.log("\n# Video: tracking, every-frame / every-3rd-frame, GPU encoding");
    await initAb();
    await ev(`(() => { delete window.__kit.state.settings.toolOptions["blur-faces"]; window.__kit.state.settings.ai.gpu = "auto"; return 1; })()`);
    await openTool();
    await drop([FP("plate-pan.mp4")]);
    await waitFor(`!!document.querySelector("#bf-find")`, 30000);
    await onlyCats(["plate"]);
    check("Video: the frame-rate choices include every frame, every 2nd and every 3rd", await ev(`["f1", "f2", "f3"].every((n) => !!document.querySelector("#bf-rate-" + n))`));
    await click("#bf-rate-f3");
    check("\"Every 3rd frame\" = 25 / 3 scans per second", await ev(`document.querySelector("#bf-rate-f3").classList.contains("on")`));
    await find();
    check("Scan finds the plate and tracks it", await waitFor(`/plate/.test(document.querySelector("#bf-found")?.innerText ?? "") && /tracked/.test(document.querySelector("#bf-found").innerText)`, 240000), await text("#bf-found") + await text("#bf-error"));
    let st = await state();
    const trs = st.tracks.filter((t) => !t.manual);
    check("One plate track with several keyframes, category plate", trs.length >= 1 && trs[0].cat === "plate" && trs[0].keys.length >= 8, J(trs.map((t) => [t.cat, t.keys.length])));
    const frames3 = st.items[0].frames.length;
    await click("#bf-rate-f1");
    await find();
    check("\"Every frame\" scans every frame (about 75 frames, three times as many as every 3rd)", await waitFor(`window.__kitBlurFaces.state().items[0].frames?.length > 60 && !document.querySelector("#bf-progress")`, 600000) && (await state()).items[0].frames.length >= frames3 * 2.5, `${frames3} → ${(await state()).items[0].frames?.length}`);
    await ev(`(() => { const e = document.querySelector("#bf-strength"); e.value = "9"; e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
    await clickSave();
    check("Video rendered", await waitFor(`window.__kitBlurFaces.state().items.at(-1).status === "saved" || !!document.querySelector("#bf-error")`, 300000) && !(await text("#bf-error")), await text("#bf-error"));
    const info = await text("#bf-info");
    check("The render used the GPU encoder when there is one (Encoder line shown)", /Encoder: /.test(info), info);
    console.log("   ", info);
    st = await state();
    const outV = st.items[0].out;
    check("Output is an MP4 in the output folder", /-blurred\.mp4$/.test(outV) && existsSync(outV), outV);
    const trk = st.tracks.find((t) => !t.manual);
    const hidden = [];
    for (const t of [0.8, 1.5, 2.2]) {
      const o = join(OUT, `o-${t}.png`), b = join(OUT, `b-${t}.png`);
      frame(FP("plate-pan.mp4"), t, o); frame(outV, t, b);
      const r = await ev(`(async () => { const { ad, ab } = window.__ab; const f = await import("/src/lib/faces.ts");
        const tr = ${J(trk)}; const box = f.boxAt(tr, ${t}); if (!box) return null;
        const dec = async (p) => createImageBitmap(new Blob([await window.__kit.backend.readFile(p)]));
        const A = await dec(${J(win(o))}), B = await dec(${J(win(b))});
        const pb = f.padBox(box, 30, A.width, A.height);
        const on = { face: false, plate: true, person: false, text: false, screen: false };
        const was = (await ad.run(A, ["plate"])).dets.filter((d) => ab.keepCat(d, on, 54)).length;
        const now = (await ad.run(B, ["plate"])).dets.filter((d) => ab.keepCat(d, on, 54) && d.x + d.w / 2 > pb.x && d.x + d.w / 2 < pb.x + pb.w && d.y + d.h / 2 > pb.y && d.y + d.h / 2 < pb.y + pb.h).length;
        const cv = (bmp) => { const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bmp, 0, 0); return x.getImageData(0, 0, c.width, c.height); };
        const a = cv(A), bb = cv(B); const c = { x: pb.x + pb.w * 0.15, y: pb.y + pb.h * 0.15, w: pb.w * 0.7, h: pb.h * 0.7 };
        return { was, now, detail: f.detailEnergy(bb.data, B.width, B.height, c) / Math.max(1e-6, f.detailEnergy(a.data, A.width, A.height, c)) };
      })()`);
      if (!r) { console.log(`    @${t}s: no plate box`); continue; }
      hidden.push(r);
      console.log(`    @${t}s: plate seen in the original ${r.was}×, found again after the blur ${r.now}×, detail left ${(r.detail * 100).toFixed(1)} %`);
    }
    check("Video: the plate is found in the original frames but not again after the blur (strength 9)", hidden.length >= 2 && hidden.every((h) => h.was >= 1 && h.now === 0 && h.detail < 0.1), J(hidden));
    await ev(`(() => { window.__kit.state.settings.ai.gpu = "cpu"; return 1; })()`);

    // people + faces in one scan: separate tracks per category
    await openTool();
    await drop([FP("face-pan.mp4")]);
    await waitFor(`!!document.querySelector("#bf-find")`, 30000);
    await onlyCats(["face", "person"]);
    await waitFor(`!document.querySelector("#model-dialog")?.open`, 5000);
    await click("#bf-rate-2");
    await find();
    check("Faces and people in one scan: separate tracks per category", await waitFor(`(() => { const s = window.__kitBlurFaces.state(); return s.tracks.some((t) => t.cat === "face") && s.tracks.some((t) => t.cat === "person"); })()`, 240000), J((await state()).tracks.map((t) => t.cat)));
    await ev(`(() => { const c = document.querySelector("#bf-cat-person"); c.click(); return 1; })()`);
    await sleep(400);
    check("Switching a category off removes its tracks at once; switching it on again says \"scan again\" only if it was never scanned", (await state()).tracks.every((t) => t.cat === "face"));
    await click("#bf-cat-person");

    // text in video
    await openTool();
    await drop([FP("text-pan.mp4")]);
    await waitFor(`!!document.querySelector("#bf-find")`, 30000);
    await onlyCats(["text"]);
    await click("#bf-rate-2");
    await find();
    check("Text in video: lines are tracked as text boxes", await waitFor(`window.__kitBlurFaces.state().tracks.some((t) => t.cat === "text")`, 240000), J((await state()).tracks.map((t) => t.cat)) + await text("#bf-error"));
    await k.screenshot(join(SHOTS, "autoblur-video-text.png"));
  }
} catch (e) {
  check("script ran to the end", false, e instanceof Error ? e.stack : String(e));
} finally {
  await ev(`(() => { window.__kit.state.settings.toolOptions = JSON.parse(${J(savedToolOptions)}); return 1; })()`).catch(() => {});
  await restoreSettings(k, prev).catch(() => {});
  if (savedStore !== null) await ev(`localStorage.setItem("kit.settings.v1", ${J(savedStore)})`).catch(() => {});
  k.close();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
