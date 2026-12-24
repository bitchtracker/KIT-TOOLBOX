// E2E checks for the Changes.md round (Base64/URL fix, Organize Folder, watermark preview, annotate editor,
// ExifTool metadata editor), driven through the real app with real mouse events (CDP Input) where it matters.
// Outputs are verified independently (Python/PIL, ExifTool CLI). Needs `tauri dev` with --remote-debugging-port=9333.
// Usage: node scripts/changes-test.mjs [filter]
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FIX = join(ROOT, "test", "fixtures");
const OUT = join(ROOT, "test", "out", "changes");
const WORK = join(ROOT, "test", "out", "changes work ä & [x]");
const EXIFTOOL = join(ROOT, "src-tauri", "bin", "exiftool.exe");
const filter = process.argv[2];
rmSync(OUT, { recursive: true, force: true });
rmSync(WORK, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(WORK, { recursive: true });

const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prev = await useTestSettings(k, OUT);
const assert = (c, m) => { if (!c) throw new Error(m); };
async function waitFor(expr, ms = 15000) {
  for (let t = 0; t < ms; t += 100) { const v = await ev(expr); if (v) return v; await sleep(100); }
  throw new Error("timeout: " + expr);
}
async function open(id) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(300);
}
const drop = (paths) => ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${J(paths)} } })); return true; })()`);
const click = (sel) => ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error(${J("no element " + sel)}); el.click(); return true; })()`);
const setVal = (sel, value) => ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error(${J("no " + sel)});
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${J(value)}); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
const rect = (sel) => ev(`(() => { const r = document.querySelector(${J(sel)})?.getBoundingClientRect(); return r && { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; })()`);
const mouse = (type, x, y, buttons = 1) => k.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });
async function drag(x1, y1, x2, y2, steps = 8) {
  await mouse("mouseMoved", x1, y1, 0);
  await mouse("mousePressed", x1, y1);
  for (let i = 1; i <= steps; i++) await mouse("mouseMoved", x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps);
  await mouse("mouseReleased", x2, y2, 0);
  await sleep(120);
}
async function clickAt(x, y) { await mouse("mouseMoved", x, y, 0); await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y, 0); await sleep(80); }
const py = (code, ...args) => execFileSync("python", ["-c", code, ...args], { encoding: "utf8" }).trim();
// like the app: arguments through a UTF-8 argument file, so Unicode paths survive
const exif = (...args) => {
  const af = join(OUT, "cli.args");
  writeFileSync(af, ["-j", "-G1", "-a", ...args].join("\n") + "\n", "utf8");
  try { return JSON.parse(execFileSync(EXIFTOOL, ["-charset", "filename=utf8", "-@", af], { encoding: "utf8" }))[0]; } finally { rmSync(af, { force: true }); }
};
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const newest = (dir, re) => readdirSync(dir).filter((f) => re.test(f)).map((f) => join(dir, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
const today = new Date().toISOString().slice(0, 10);
const outDay = () => join(OUT, readdirSync(OUT).find((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) ?? today);

const tests = {
  async "base64 + url (open and work)"() {
    await open("base64");
    assert((await ev(`document.querySelector("main h1")?.textContent`))?.includes("Base64"), "Base64 did not open");
    await setVal("main textarea", "Grüße & Co ✓");
    let out = await ev(`document.querySelectorAll("main textarea")[1].value`);
    assert(out === Buffer.from("Grüße & Co ✓").toString("base64"), "encode: " + out);
    await ev(`[...document.querySelectorAll("main .seg button")].find((b) => b.textContent === "Decode").click()`);
    await sleep(50);
    await setVal("main textarea", Buffer.from("Grüße & Co ✓").toString("base64"));
    out = await ev(`document.querySelectorAll("main textarea")[1].value`);
    assert(out === "Grüße & Co ✓", "decode: " + out);
    await setVal("main textarea", "@@@not base64@@@");
    assert((await ev(`document.querySelector("main .err")?.textContent ?? ""`)).includes("isn't valid Base64"), "invalid Base64 not reported");
    await open("url-encode");
    assert((await ev(`document.querySelector("main h1")?.textContent`))?.includes("URL Encode"), "URL tool did not open");
    await setVal("main textarea", "a b&c=ü/?");
    out = await ev(`document.querySelectorAll("main textarea")[1].value`);
    assert(out === encodeURIComponent("a b&c=ü/?"), "url encode: " + out);
    await ev(`[...document.querySelectorAll("main .seg button")].find((b) => b.textContent === "Decode").click()`);
    await sleep(50);
    await setVal("main textarea", "a%20b%26c%3D%C3%BC+x");
    out = await ev(`document.querySelectorAll("main textarea")[1].value`);
    assert(out === "a b&c=ü x", "url decode: " + out);
    await setVal("main textarea", "%E0%A4%A");
    assert((await ev(`document.querySelector("main .err")?.textContent ?? ""`)).includes("invalid % sequence"), "bad % sequence not reported");
  },

  async "organize folder rename"() {
    const t = await ev(`(() => { const t = window.__kit.toolById("organize-downloads"); return { name: t.name, desc: t.desc }; })()`);
    assert(t.name === "Organize Folder" && !/Organize Downloads/.test(t.desc), J(t));
    await open("organize-downloads");
    assert((await ev(`document.querySelector("main h1")?.textContent`)).includes("Organize Folder"), "heading");
    // search finds it by its new name (and still by "downloads")
    await ev(`(() => { window.__kit.state.nav.view = "home"; window.__kit.state.ui.palette = true; return true; })()`);
    await sleep(200);
    for (const q of ["organize folder", "downloads"]) {
      await setVal("dialog input", q);
      await sleep(150);
      const names = await ev(`[...document.querySelectorAll("dialog #results button")].map((e) => e.textContent)`);
      assert(names.some((n) => n.includes("Organize Folder")) && !names.some((n) => n.includes("Organize Downloads")), q + " → " + J(names.slice(0, 5)));
    }
    await ev(`(() => { document.querySelector("dialog")?.close(); window.__kit.state.ui.palette = false; return true; })()`);
  },

  async "watermark preview, drag, export matches"() {
    // Start remembers the tool's options in the user's settings: put the real ones back afterwards
    const savedOpts = await ev(`JSON.stringify(window.__kit.state.settings.toolOptions["watermark-image"] ?? null)`);
    try { await watermarkTest(); } finally {
      await ev(`(() => { const s = window.__kit.state.settings; const v = ${savedOpts}; if (v === null) delete s.toolOptions["watermark-image"]; else s.toolOptions["watermark-image"] = v; window.__kit.state.saveSettings(); return true; })()`);
    }
  },
};
async function watermarkTest() {
  {
    // two images with different sizes and aspect ratios (names like real camera files)
    const a = join(WORK, "IMG_2041 Strand & Meer.png"), b = join(WORK, "Portrait [hoch] ü.jpg");
    py(`from PIL import Image\nImage.new("RGB",(1600,900),(30,60,140)).save(r"${a}")\nImage.new("RGB",(800,1200),(30,60,140)).save(r"${b}", quality=95)`);
    await open("watermark-image");
    await ev(`(() => { const t = window.__kit.toolById("watermark-image"); const st = window.__kit.state.toolStates["watermark-image"]; st.files = []; st.jobId = "";
      Object.assign(st.opts, { kind: "text", text: "© Kit Test", color: "#ff2020", size: "l", opacity: 100, fx: 1, fy: 1 });
      window.__kit.state.addFiles(t, [{ path: ${J(a)}, name: "IMG_2041 Strand & Meer.png", size: 1 }, { path: ${J(b)}, name: "Portrait [hoch] ü.jpg", size: 1 }]); return true; })()`);
    await waitFor(`!!document.querySelector(".wm-preview canvas") && document.querySelector(".wm-preview canvas").width > 10`);
    await ev(`document.querySelector(".wm-preview canvas").scrollIntoView({ block: "center" })`);
    await sleep(300);
    const cr = await rect(".wm-preview canvas");
    // the watermark starts bottom right: drag it from there to the upper-left quarter
    const W = 1600, H = 900, s = cr.w / W;
    const fs = Math.round(H * 0.09), m = Math.round(900 * 0.03);
    const start = { x: cr.x + (W - m - 60) * s, y: cr.y + (H - m - fs / 2) * s };
    await drag(start.x, start.y, cr.x + cr.w * 0.3, cr.y + cr.h * 0.3, 12);
    await sleep(200);
    const o = await ev(`(() => { const o = window.__kit.state.toolStates["watermark-image"].opts; return { fx: o.fx, fy: o.fy }; })()`);
    assert(o.fx > 0.05 && o.fx < 0.5 && o.fy > 0.05 && o.fy < 0.6, "drag did not move the watermark freely: " + J(o));
    // snapshot of the preview (downscaled copy of the export) for comparison
    const prevPng = join(OUT, "preview.png");
    const dataUrl = await ev(`document.querySelector(".wm-preview canvas").toDataURL("image/png")`);
    writeFileSync(prevPng, Buffer.from(dataUrl.split(",")[1], "base64"));
    // preview updates live when a setting changes
    const before = await ev(`document.querySelector(".wm-preview canvas").toDataURL()`);
    await ev(`(() => { window.__kit.state.toolStates["watermark-image"].opts.color = "#20ff20"; return true; })()`);
    await sleep(150);
    assert((await ev(`document.querySelector(".wm-preview canvas").toDataURL()`)) !== before, "preview did not update for a colour change");
    await ev(`(() => { window.__kit.state.toolStates["watermark-image"].opts.color = "#ff2020"; return true; })()`);
    await sleep(150);
    // nothing has been written yet
    assert(!existsSync(OUT) || !readdirSync(OUT).some((d) => /^\d{4}-/.test(d) && readdirSync(join(OUT, d)).some((f) => f.includes("watermarked"))), "files written before Start");
    await click("#start");
    await waitFor(`(() => { const st = window.__kit.state.toolStates["watermark-image"]; const j = window.__kit.jobs.find((j) => j.id === st.jobId); return j && j.status !== "running" && j.status; })()`, 60000);
    const job = await ev(`(() => { const st = window.__kit.state.toolStates["watermark-image"]; const j = window.__kit.jobs.find((j) => j.id === st.jobId); return { status: j.status, outputs: [...j.outputs], err: j.files.map((f) => f.error) }; })()`);
    assert(job.status === "done" && job.outputs.length === 2, J(job));
    const outA = job.outputs.find((p) => p.includes("IMG_2041")), outB = job.outputs.find((p) => p.includes("Portrait"));
    // independent check: red pixel bounding box in each output vs. the expected spot from fx/fy
    const r = JSON.parse(py(`
import json,sys
from PIL import Image
def box(p):
    im=Image.open(p).convert("RGB"); W,H=im.size; px=im.load()
    xs=[];ys=[]
    for y in range(0,H,2):
        for x in range(0,W,2):
            r,g,b=px[x,y]
            if r>200 and g<90 and b<90: xs.append(x); ys.append(y)
    return dict(W=W,H=H,x0=min(xs),x1=max(xs),y0=min(ys),y1=max(ys))
pa,pb,pv=sys.argv[1:4]
a=box(pa); b=box(pb)
# preview vs export: downscale the export to the preview size and compare
ex=Image.open(pa).convert("RGB"); pv=Image.open(pv).convert("RGB"); ex=ex.resize(pv.size, Image.LANCZOS)
import itertools
d=0;n=0
pe=ex.load(); pp=pv.load()
for y in range(0,pv.size[1],2):
    for x in range(0,pv.size[0],2):
        d+=sum(abs(i-j) for i,j in zip(pe[x,y],pp[x,y])); n+=3
print(json.dumps(dict(a=a,b=b,diff=d/n)))`, outA, outB, prevPng));
    const ca = { x: (r.a.x0 + r.a.x1) / 2 / r.a.W, y: (r.a.y0 + r.a.y1) / 2 / r.a.H };
    const cb = { x: (r.b.x0 + r.b.x1) / 2 / r.b.W, y: (r.b.y0 + r.b.y1) / 2 / r.b.H };
    assert(ca.x < 0.5 && ca.y < 0.5, "export A watermark not where it was dragged: " + J(ca));
    assert(Math.abs(ca.x - cb.x) < 0.15 && Math.abs(ca.y - cb.y) < 0.15, `relative position differs between aspect ratios: ${J(ca)} vs ${J(cb)}`);
    assert(r.diff < 6, "preview and export differ (mean abs diff " + r.diff.toFixed(2) + ")");
    // expected exact position from the shared placement math
    const exp = await ev(`(async () => { const W = await import("/src/lib/watermark.ts"); const o = window.__kit.state.toolStates["watermark-image"].opts;
      const l = W.renderWatermarkLayer(o, 1600, 900); return W.placeWatermark(1600, 900, l.width, l.height, o.fx, o.fy); })()`);
    assert(Math.abs(r.a.x0 - exp.x) < 12 && Math.abs(r.a.y0 - exp.y) < 20, `export position ${r.a.x0},${r.a.y0} vs expected ${exp.x},${exp.y}`);
    // logo watermark also previews
    await ev(`(() => { const st = window.__kit.state.toolStates["watermark-image"]; st.jobId = ""; Object.assign(st.opts, { kind: "image", image: ${J(join(FIX, "logo-alpha.png"))} }); return true; })()`);
    await waitFor(`!!document.querySelector(".wm-preview canvas")`);
    await sleep(500);
    assert(!(await ev(`document.querySelector(".wm-preview .err")?.textContent ?? ""`)), "logo preview error");
    await ev(`(() => { const st = window.__kit.state.toolStates["watermark-image"]; st.files = []; Object.assign(st.opts, { kind: "text", text: "© ", fx: 1, fy: 1, size: "m", opacity: 70, color: "#ffffff" }); return true; })()`);
  }
}
const tests2 = {

  async "annotate: selection box right edge"() {
    await open("screenshot");
    await drop([join(FIX, "text.png")]);
    await waitFor(`!!document.querySelector(".ttool canvas")`);
    // The right end of the selection box: the last button's end padding was pulled back from 22px to 14px
    // (-8 CSS px ≈ 2.1 mm at 96 DPI, in the requested 7–11 px / 2–3 mm range; CSS px scale with Windows DPI).
    const measure = (menu) => ev(`(() => { const seg = document.querySelector(".seg.tools"); const bs = [...seg.querySelectorAll("button")]; const sr = seg.getBoundingClientRect(); const lastEl = bs.at(-1); const last = lastEl.getBoundingClientRect(); const first = bs[0].getBoundingClientRect();
      const hit = document.elementFromPoint(sr.right - 6, last.top + last.height / 2);
      // clickable area right into the bottom-right corner of the padded end (visible box = clickable area)
      const corner = document.elementFromPoint(last.right - 2, last.bottom - 6);
      // the right edge the bar would have with the previous 22px end padding, measured live in the same layout
      lastEl.style.paddingRight = "22px"; const prev = seg.getBoundingClientRect(); const oldRight = prev.right, oldLeft = prev.left; lastEl.style.paddingRight = "";
      const range = document.createRange(); range.selectNodeContents(lastEl); const text = range.getBoundingClientRect();
      return { menu: ${JSON.stringify(menu)}, segRight: sr.right, oldRight, oldLeft, segLeft: sr.left, segW: sr.width, segH: sr.height, oldW: prev.width, lastRight: last.right, lastW: last.width, firstW: first.width, firstLeft: first.left, hit: hit === bs.at(-1), corner: corner === lastEl, dpr: devicePixelRatio, pad: getComputedStyle(lastEl).paddingRight, padL: getComputedStyle(lastEl).paddingLeft, labels: bs.map((b) => b.textContent.trim()), lastTitle: lastEl.title, hasRedact: !!seg.querySelector('[data-tool="redact"]'), blank: bs.filter((b) => !b.textContent.trim()).length, clipped: bs.filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent.trim()), textInside: text.left >= last.left && text.right <= last.right, textGap: last.right - text.right, active: seg.querySelector("button.on")?.textContent.trim() ?? "" }; })()`);
    const annotate = await measure("annotate");
    assert(annotate.labels.includes("Censor") && !annotate.labels.some((l) => /match background/i.test(l)), "annotate menu should show Censor, not Match background: " + J(annotate.labels));
    assert(/censor/i.test(annotate.lastTitle) && !/match background/i.test(annotate.lastTitle), "Censor tooltip: " + J(annotate.lastTitle));
    // the "Black box" option is gone; the menu has exactly the remaining tools (no empty button, gap or separator left behind)
    assert(!annotate.labels.some((l) => /black box/i.test(l)) && !annotate.hasRedact, "annotate menu still offers Black box: " + J(annotate.labels));
    assert(J(annotate.labels) === J(["Arrow", "Box", "Circle", "Line", "Pen", "Highlight", "Text", "Steps", "Pixelate", "Blur", "Censor"]), "annotate menu options: " + J(annotate.labels));
    assert(annotate.blank === 0, "empty button in the annotate menu");
    assert(annotate.hit && annotate.corner, "the area near the right edge isn't part of the last button (visible box ≠ clickable area): " + J(annotate));
    assert(Math.abs(annotate.segRight - annotate.lastRight - 3) < 1.5, "last button doesn't reach the box edge: " + J(annotate));
    assert(annotate.pad === "14px", "right padding " + annotate.pad);
    assert(annotate.padL === "12px", "left padding of the last button changed: " + annotate.padL);
    // right edge pulled in by 7–11 CSS px compared with the old 22px end padding, measured in the same layout
    const shrink = annotate.oldRight - annotate.segRight;
    assert(shrink >= 7 && shrink <= 11, "right edge moved by " + shrink + " CSS px (expected 7–11): " + J({ old: annotate.oldRight, now: annotate.segRight, dpr: annotate.dpr }));
    // nothing else moved: left edge, height and the other buttons stay where they were
    assert(Math.abs(annotate.oldLeft - annotate.segLeft) < 0.01 && Math.abs(annotate.segH - 36) < 0.01, "bar position/height changed: " + J({ oldLeft: annotate.oldLeft, segLeft: annotate.segLeft, segH: annotate.segH }));
    assert(Math.abs(annotate.oldW - annotate.segW - shrink) < 0.01, "bar width change doesn't match the padding reduction: " + J({ segW: annotate.segW, oldW: annotate.oldW, shrink }));
    assert(Math.abs(annotate.firstLeft - annotate.segLeft - 3) < 1.5, "left edge changed");
    // the label is not clipped and keeps clear of the right edge (14px end padding > the shared 12px, never cramped)
    assert(annotate.clipped.length === 0, "clipped button label in the annotate menu: " + J(annotate.clipped));
    assert(annotate.textInside && annotate.textGap >= 13.5, "last label too close to / outside the button's right edge: " + J({ gap: annotate.textGap, pad: annotate.pad, textInside: annotate.textInside }));
    // the other menu length: Redact has 3 tools, last is Blur, same end padding and no clipping
    await open("redact-image");
    await drop([join(FIX, "text.png")]);
    await waitFor(`!!document.querySelector(".ttool canvas")`);
    const redact = await measure("redact");
    assert(J(redact.labels) === J(["Censor", "Pixelate", "Blur"]), "redact menu options changed: " + J(redact.labels));
    assert(redact.pad === "14px", "redact right padding " + redact.pad);
    assert(redact.hit && redact.corner, "redact: the area near the right edge isn't part of the last button: " + J(redact));
    assert(Math.abs(redact.segRight - redact.lastRight - 3) < 1.5 && Math.abs(redact.segRight - redact.oldRight + 8) < 1.01, "redact right edge: " + J({ now: redact.segRight, old: redact.oldRight }));
    assert(redact.clipped.length === 0 && redact.textInside, "redact label clipped or outside its button: " + J({ clipped: redact.clipped, gap: redact.textGap }));
  },

  async "annotate: arrow, movable text, undo, export"() {
    await open("screenshot");
    const blank = join(WORK, "blank canvas.png");
    py(`from PIL import Image\nImage.new("RGB",(1000,600),(255,255,255)).save(r"${blank}")`);
    await drop([blank]);
    await waitFor(`!!document.querySelector(".ttool canvas") && document.querySelector(".ttool canvas").width === 1000`);
    // pixel-level arrow check through the shared renderer (same code as export)
    const ar = await ev(`(async () => { const I = window.__kit.imaging; const img = new Image(); const c0 = document.createElement("canvas"); c0.width = 400; c0.height = 400; const g = c0.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0,0,400,400);
      const c = document.createElement("canvas");
      I.renderMarkup(c, c0, [{ kind: "arrow", x1: 50, y1: 200, x2: 350, y2: 200, color: "#ff0000", width: 10 }, { kind: "arrow", x1: 300, y1: 350, x2: 100, y2: 50, color: "#0000ff", width: 6 }]);
      const x = c.getContext("2d"); const px = (a, b) => [...x.getImageData(a, b, 1, 1).data];
      return { tip: px(348, 200), beyond: px(352, 200), shaftTop: px(120, 196), outsideShaft: px(120, 189), headWide: px(320, 186), back: px(46, 200), tip2: px(101, 52), beyond2: px(98, 47) }; })()`);
    const red = (p) => p[0] > 200 && p[1] < 80, white = (p) => p[0] > 240 && p[1] > 240 && p[2] > 240, blue = (p) => p[2] > 200 && p[0] < 80;
    assert(red(ar.tip) && white(ar.beyond), "arrow tip overshoots / not sharp: " + J(ar));
    assert(red(ar.shaftTop) && white(ar.outsideShaft) && red(ar.headWide), "arrowhead not wider than the shaft: " + J(ar));
    assert(white(ar.back), "shaft start has a rounded cap: " + J(ar.back));
    assert(blue(ar.tip2) && white(ar.beyond2), "diagonal arrow doesn't point at the drag end: " + J(ar));

    // text: place, then move it with a real mouse drag, undo/redo, export
    await click('[data-tool="text"]');
    await ev(`document.querySelector(".ttool canvas").scrollIntoView({ block: "nearest" })`);
    const cr = await rect(".ttool canvas");
    const sx = cr.w / 1000;
    await clickAt(cr.x + 100 * sx, cr.y + 100 * sx);
    await waitFor(`!!document.getElementById("mk-text")`);
    await setVal("#mk-text", "MOVE ME");
    await ev(`document.getElementById("mk-text").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
    await sleep(150);
    const redAt = (x0, y0, w, h) => ev(`(() => { const c = document.querySelector(".ttool canvas"); const d = c.getContext("2d").getImageData(${x0}, ${y0}, ${w}, ${h}).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i+1] < 90 && d[i+2] < 90) n++; return n; })()`);
    const before = await redAt(90, 90, 250, 80);
    assert(before > 50, "text not drawn " + before);
    await click('[data-tool="arrow"]'); // moving works with any tool
    await drag(cr.x + 130 * sx, cr.y + 115 * sx, cr.x + 630 * sx, cr.y + 415 * sx, 10);
    const oldSpot = await redAt(90, 90, 250, 80), newSpot = await redAt(590, 390, 250, 80);
    assert(oldSpot < 5 && newSpot > 50, `text not moved (old ${oldSpot}, new ${newSpot})`);
    const sel = await ev(`(() => { const c = document.querySelector(".ttool canvas"); const d = c.getContext("2d").getImageData(580, 380, 300, 110).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i+2] > 200 && d[i] < 60 && d[i+1] > 100) n++; return n; })()`);
    assert(sel > 20, "no selection indicator around the selected text");
    // move again, then undo twice / redo once
    await drag(cr.x + 630 * sx, cr.y + 415 * sx, cr.x + 430 * sx, cr.y + 215 * sx, 6);
    assert((await redAt(390, 190, 250, 80)) > 50, "second move failed");
    await ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }))`);
    await sleep(100);
    assert((await redAt(590, 390, 250, 80)) > 50, "undo of the move failed");
    await ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }))`);
    await sleep(100);
    assert((await redAt(90, 90, 250, 80)) > 50, "second undo failed");
    await ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "y", ctrlKey: true }))`);
    await sleep(100);
    assert((await redAt(590, 390, 250, 80)) > 50, "redo failed");
    // export: text at the final position, no selection outline in the file
    await click("#mk-save");
    await sleep(1200);
    const saved = newest(outDay(), /^blank canvas-annotated.*\.png$/);
    assert(saved, "no annotated file saved");
    const chk = JSON.parse(py(`
import json,sys
from PIL import Image
im=Image.open(sys.argv[1]).convert("RGB"); px=im.load()
def cnt(x0,y0,w,h,f):
    return sum(1 for y in range(y0,y0+h) for x in range(x0,x0+w) if f(px[x,y]))
red=lambda p:p[0]>200 and p[1]<90 and p[2]<90
blue=lambda p:p[2]>200 and p[0]<60 and p[1]>100
print(json.dumps(dict(old=cnt(90,90,250,80,red), new=cnt(590,390,250,80,red), sel=cnt(560,370,340,130,blue))))`, saved));
    assert(chk.old < 5 && chk.new > 50 && chk.sel === 0, "export doesn't match the editor: " + J(chk));
  },

  async "annotate: text rotation (handle, angle input, reset, move, edit, delete, undo, export)"() {
    await open("screenshot");
    const blank = join(WORK, "rotate canvas.png");
    py(`from PIL import Image\nImage.new("RGB",(1000,600),(255,255,255)).save(r"${blank}")`);
    await drop([blank]);
    await waitFor(`!!document.querySelector(".ttool canvas") && document.querySelector(".ttool canvas").width === 1000`);
    await click('[data-tool="text"]');
    await ev(`document.querySelector(".ttool canvas").scrollIntoView({ block: "nearest" })`);
    await sleep(150);
    const cr = await rect(".ttool canvas");
    const sx = cr.w / 1000; // CSS px per image px
    const scr = ([x, y]) => [cr.x + x * sx, cr.y + y * sx];
    await clickAt(...scr([350, 260]));
    await waitFor(`!!document.getElementById("mk-text")`);
    await setVal("#mk-text", "ROTATE ME");
    await ev(`document.getElementById("mk-text").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
    await sleep(150);
    const textWidth = Number(await ev(`document.querySelector('.ttool input[type="range"]').value`)); // the text's size setting
    // the editor's shapes are internal: compute the expected geometry for an equal probe shape with the same
    // pure functions the editor uses (textBox, selectionOverlay), and check the result on the canvas pixels
    const geo = (rot, x1, y1) => ev(`(async () => { const I = window.__kit.imaging, M = await import("/src/lib/markup.ts"); const c = document.querySelector(".ttool canvas");
      const s = { kind: "text", x1: ${x1}, y1: ${y1}, x2: ${x1}, y2: ${y1}, color: "#ff3b30", width: ${textWidth}, text: "ROTATE ME", rot: ${rot} };
      const b = I.textBox(s); const u = c.width / c.getBoundingClientRect().width; const o = M.selectionOverlay(b, ${rot}, u, c.width, c.height);
      return { box: b, center: M.boxCenter(b), handle: [o.handles[0].x, o.handles[0].y], r: o.handles[0].r, corners: o.corners, u }; })()`);
    const redCount = (x0, y0, w, h) => ev(`(() => { const c = document.querySelector(".ttool canvas"); const d = c.getContext("2d").getImageData(${x0}, ${y0}, ${w}, ${h}).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i+1] < 90 && d[i+2] < 90) n++; return n; })()`);
    // red-pixel principal axis angle (degrees, 0 = horizontal, clockwise) + centroid on the editor canvas
    const axis = () => ev(`(() => { const c = document.querySelector(".ttool canvas"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0, sx = 0, sy = 0; const pts = [];
      for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) { const i = (y * c.width + x) * 4; if (d[i] > 200 && d[i+1] < 90 && d[i+2] < 90) { pts.push(x, y); sx += x; sy += y; n++; } }
      if (!n) return null; const mx = sx / n, my = sy / n; let a = 0, b = 0, cc = 0; for (let k = 0; k < pts.length; k += 2) { const dx = pts[k] - mx, dy = pts[k+1] - my; a += dx * dx; b += dx * dy; cc += dy * dy; }
      return { n, cx: mx, cy: my, ang: (Math.atan2(2 * b, a - cc) / 2) * 180 / Math.PI }; })()`);
    const angleVal = () => ev(`document.getElementById("mk-rot")?.value ?? null`);
    const g0 = await geo(0, 350, 260);
    const a0 = await axis();
    assert(a0 && Math.abs(a0.ang) < 3, "text not horizontal at start: " + J(a0));
    // selected after placing: the angle field shows 0 and the rotation handle is drawn above the box
    assert((await angleVal()) === "0", "angle field: " + (await angleVal()));
    assert(await ev(`document.getElementById("mk-rot-reset").disabled`), "reset should be disabled at 0°");
    const handlePx = await ev(`(() => { const c = document.querySelector(".ttool canvas"); const d = c.getContext("2d").getImageData(${Math.round(g0.handle[0] - g0.r - 2)}, ${Math.round(g0.handle[1] - g0.r - 2)}, ${Math.round(2 * g0.r + 4)}, ${Math.round(2 * g0.r + 4)}).data; let w = 0, b = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 245 && d[i+1] > 245 && d[i+2] > 245) w++; if (d[i+2] > 200 && d[i] < 60 && d[i+1] > 100) b++; } return { w, b }; })()`);
    assert(handlePx.b > 10, "no rotation handle drawn above the selected text: " + J(handlePx));
    // hovering the handle shows the grab cursor
    await mouse("mouseMoved", ...scr(g0.handle), 0);
    await sleep(80);
    assert(await ev(`document.querySelector(".ttool canvas").classList.contains("rotatable")`), "no grab cursor over the handle " + J({ g0, cr }));
    // drag the handle to ~45°: pointer goes from the handle (straight above the centre) to a point 45° clockwise
    const rot = (p, c, deg) => { const a = deg * Math.PI / 180, dx = p[0] - c[0], dy = p[1] - c[1]; return [c[0] + dx * Math.cos(a) - dy * Math.sin(a), c[1] + dx * Math.sin(a) + dy * Math.cos(a)]; };
    async function rotateDrag(from, c, deg, steps = 12, readoutCheck = false) {
      await mouse("mouseMoved", ...scr(from), 0);
      await mouse("mousePressed", ...scr(from));
      let readout = null;
      for (let i = 1; i <= steps; i++) {
        await mouse("mouseMoved", ...scr(rot(from, c, (deg * i) / steps)));
        if (readoutCheck && i === Math.round(steps / 2)) readout = await ev(`document.getElementById("mk-rot-readout")?.textContent ?? null`);
      }
      await mouse("mouseReleased", ...scr(rot(from, c, deg)), 0);
      await sleep(150);
      return readout;
    }
    // grab: pressing the handle without moving must not change anything (no jump)
    await mouse("mouseMoved", ...scr(g0.handle), 0);
    await mouse("mousePressed", ...scr(g0.handle));
    await sleep(60);
    const grabbing = await ev(`document.getElementById("mk-rot-readout")?.textContent ?? null`);
    await mouse("mouseReleased", ...scr(g0.handle), 0);
    await sleep(100);
    assert((await angleVal()) === "0", "grabbing the handle changed the angle: " + (await angleVal()));
    assert(grabbing === "0°", "angle readout while holding the handle: " + J(grabbing));
    const readout45 = await rotateDrag(g0.handle, g0.center, 45, 12, true);
    const v45 = Number(await angleVal());
    assert(Math.abs(v45 - 45) < 1.5, "handle drag to 45° gave " + v45);
    const ro = readout45 && Number(readout45.slice(0, -1).replace(",", ".")); // shown in the system's number format
    assert(readout45 && /^\d+([.,]\d)?°$/.test(readout45) && ro > 15 && ro < 30, "no live angle readout while rotating: " + J(readout45));
    assert(!(await ev(`!!document.getElementById("mk-rot-readout")`)), "angle readout stays after the drag");
    const a45 = await axis();
    assert(Math.abs(a45.ang - v45) < 4, `rendered text angle ${a45.ang.toFixed(1)} ≠ ${v45}`);
    assert(Math.hypot(a45.cx - g0.center[0], a45.cy - g0.center[1]) < 6, "rotation is not around the text centre: " + J({ a45, c: g0.center }));
    assert(!(await ev(`document.getElementById("mk-rot-reset").disabled`)), "reset disabled for rotated text");
    // continue to ~200° in a second gesture (beyond 180°: full-circle, continuous)
    const g45 = await geo(v45, 350, 260);
    await rotateDrag(g45.handle, g45.center, 155, 20);
    const v200 = Number(await angleVal());
    assert(Math.abs(v200 - 200) < 2, "handle drag to 200° gave " + v200);
    const a200 = await axis();
    assert(Math.abs(((a200.ang - (v200 - 180)) + 540) % 180 - 0) < 4 || Math.abs(((a200.ang - (v200 - 180)) + 540) % 180 - 180) < 4, `rendered angle at 200°: ${a200.ang.toFixed(1)}`);
    assert(Math.hypot(a200.cx - g0.center[0], a200.cy - g0.center[1]) < 6, "centre moved while rotating: " + J(a200));
    // undo: one entry per drag gesture → back to 45, then 0; redo twice → 200 again
    const key = (k2) => ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: ${J(k2)}, ctrlKey: true }))`);
    await key("z"); await sleep(120);
    assert(Math.abs(Number(await angleVal()) - v45) < 0.05, "undo after the second drag: " + (await angleVal()));
    await key("z"); await sleep(120);
    assert((await angleVal()) === "0", "second undo should restore 0°: " + (await angleVal()));
    await key("z"); await sleep(120);
    assert((await redCount(0, 0, 1000, 600)) === 0, "third undo should remove the text (placing was the only earlier entry)");
    await key("y"); await key("y"); await key("y"); await sleep(150);
    // undo dropped the selection together with the text: select it again by clicking it
    const c200 = g0.center;
    await clickAt(...scr(c200));
    assert(Math.abs(Number(await angleVal()) - v200) < 0.05, "redo did not restore 200°: " + (await angleVal()));
    // numeric input: exact value, one history entry per committed change (spaces/commas tolerated)
    await setVal("#mk-rot", "-30");
    await sleep(100);
    assert((await angleVal()) === "330", "numeric -30 should normalise to 330: " + (await angleVal()));
    const a330 = await axis();
    assert(Math.abs(a330.ang - -30) < 4, "rendered angle for 330°: " + a330.ang);
    await setVal("#mk-rot", "12.5");
    await sleep(100);
    assert((await angleVal()) === "12.5", "numeric 12.5: " + (await angleVal()));
    await key("z"); await sleep(120);
    await clickAt(...scr(c200));
    assert((await angleVal()) === "330", "undo of a numeric change: " + (await angleVal()));
    await key("y"); await sleep(120);
    await clickAt(...scr(c200));
    assert((await angleVal()) === "12.5", "redo of a numeric change: " + (await angleVal()));
    // reset to 0°, undoable
    await click("#mk-rot-reset");
    await sleep(100);
    assert((await angleVal()) === "0" && Math.abs((await axis()).ang) < 3, "reset to 0° failed");
    await key("z"); await sleep(120);
    await clickAt(...scr(c200));
    assert((await angleVal()) === "12.5", "undo of reset: " + (await angleVal()));
    // set a clear angle for the move/edit/export checks
    await setVal("#mk-rot", "60");
    await sleep(100);
    // move the rotated text by dragging a point that's only inside the ROTATED box (outside the unrotated one)
    const g60 = await geo(60, 350, 260);
    const alongText = rot([g60.center[0] + g60.box.w * 0.4, g60.center[1]], g60.center, 60); // far end of the text, along its axis
    const unrotHit = alongText[1] > g60.box.y + g60.box.h || alongText[1] < g60.box.y;
    assert(unrotHit, "test point should lie outside the unrotated box: " + J({ alongText, box: g60.box }));
    await click('[data-tool="arrow"]'); // moving works with any tool
    await drag(...scr(alongText), ...scr([alongText[0] + 200, alongText[1] + 100]), 10);
    const am = await axis();
    assert(Math.hypot(am.cx - (g60.center[0] + 200), am.cy - (g60.center[1] + 100)) < 8, "rotated text not moved by dragging it: " + J({ am, from: g60.center }));
    assert(Math.abs(am.ang - 60) < 4, "rotation lost when moving: " + am.ang);
    assert((await angleVal()) === "60", "angle after move " + (await angleVal()));
    // the move is one undo entry
    await key("z"); await sleep(120);
    const back = await axis();
    assert(Math.hypot(back.cx - g60.center[0], back.cy - g60.center[1]) < 8, "undo of the move: " + J(back));
    await key("y"); await sleep(120);
    const movedC = [g60.center[0] + 200, g60.center[1] + 100];
    // a click outside the rotated box (but inside the unrotated one) does not grab the text
    const offAxis = [movedC[0] - g60.box.w * 0.4, movedC[1] + g60.box.h * 0.45]; // away from the handle
    const onRotated = (await ev(`(async () => { const M = await import("/src/lib/markup.ts"); const I = window.__kit.imaging; const s = { kind: "text", x1: ${350 + 200}, y1: ${260 + 100}, x2: 0, y2: 0, color: "#f00", width: ${textWidth}, text: "ROTATE ME" }; const b = I.textBox(s); return [M.hitRotatedBox(${J(offAxis)}, b, 0), M.hitRotatedBox(${J(offAxis)}, b, 60)]; })()`));
    assert(onRotated[0] && !onRotated[1], "probe point check " + J(onRotated));
    await clickAt(...scr(offAxis));
    assert((await angleVal()) === null, "clicking beside the rotated text should deselect it (hit test must use the rotated frame)");
    // double-click edit on the rotated text: content changes, rotation/colour/size kept, corner pinned
    await clickAt(...scr(movedC));
    await k.send("Input.dispatchMouseEvent", { type: "mousePressed", x: scr(movedC)[0], y: scr(movedC)[1], button: "left", buttons: 1, clickCount: 2 });
    await k.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: scr(movedC)[0], y: scr(movedC)[1], button: "left", buttons: 0, clickCount: 2 });
    await waitFor(`!!document.getElementById("mk-text")`);
    assert((await ev(`document.getElementById("mk-text").value`)) === "ROTATE ME", "editor doesn't show the text");
    await setVal("#mk-text", "ROTATED TEXT");
    await ev(`document.getElementById("mk-text").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
    await sleep(150);
    assert((await angleVal()) === "60", "rotation lost after editing: " + (await angleVal()));
    const ae = await axis();
    assert(Math.abs(ae.ang - 60) < 4 && ae.n > (am.n * 1.1), "edited text not drawn rotated / longer: " + J({ ae, am }));
    // export: identical to the preview without the overlay, no handle/outline pixels
    const prevPng = join(OUT, "rot-preview.png");
    const pv = await ev(`document.querySelector(".ttool canvas").toDataURL("image/png")`); // editor canvas incl. the overlay
    writeFileSync(prevPng, Buffer.from(pv.split(",")[1], "base64"));
    await click("#mk-save");
    await sleep(1200);
    const saved = newest(outDay(), /^rotate canvas-annotated.*\.png$/);
    assert(saved, "no annotated file saved");
    const chk = JSON.parse(py(`
import json,sys,math
from PIL import Image
ex=Image.open(sys.argv[1]).convert("RGB"); pv=Image.open(sys.argv[2]).convert("RGB")
W,H=ex.size; pe=ex.load(); pp=pv.load()
red=lambda p:p[0]>200 and p[1]<90 and p[2]<90
blue=lambda p:p[2]>200 and p[0]<60 and p[1]>100
def stats(px):
    pts=[(x,y) for y in range(0,H,2) for x in range(0,W,2) if red(px[x,y])]
    n=len(pts); mx=sum(p[0] for p in pts)/n; my=sum(p[1] for p in pts)/n
    a=sum((p[0]-mx)**2 for p in pts); b=sum((p[0]-mx)*(p[1]-my) for p in pts); c=sum((p[1]-my)**2 for p in pts)
    return dict(n=n,cx=mx,cy=my,ang=math.degrees(math.atan2(2*b,a-c)/2))
# pixels where export and preview differ visibly (> 6 levels; rotated glyph anti-aliasing may vary by 1):
# only the editor overlay (white / blue / bluish blends on the white background) may differ
diff=0; diffNonOverlay=0
for y in range(H):
    for x in range(W):
        e=pe[x,y]; q=pp[x,y]
        if max(abs(e[i]-q[i]) for i in range(3))>6:
            diff+=1
            # overlay pixels are blue/white (B=255) or anti-aliased blends of them over the text: bluer than the export
            if not (blue(q) or (q[0]>240 and q[1]>240 and q[2]>240) or (q[2]>q[0]+10 and q[2]>q[1]) or q[2]>e[2]+6): diffNonOverlay+=1
print(json.dumps(dict(e=stats(pe),p=stats(pp),blue=sum(1 for y in range(H) for x in range(W) if blue(pe[x,y])),size=[W,H],diff=diff,diffNon=diffNonOverlay)))`, saved, prevPng));
    assert(J(chk.size) === J([1000, 600]), "export size " + J(chk.size));
    assert(chk.blue === 0, "selection outline / handle leaked into the export: " + chk.blue + " blue pixels");
    assert(Math.abs(chk.e.ang - 60) < 4 && Math.abs(chk.e.ang - chk.p.ang) < 1, "exported text angle " + J(chk));
    assert(Math.hypot(chk.e.cx - chk.p.cx, chk.e.cy - chk.p.cy) < 1.5 && Math.abs(chk.e.n - chk.p.n) <= Math.max(3, chk.p.n * 0.02), "export not at the preview's place: " + J(chk));
    assert(chk.diff > 0 && chk.diffNon === 0, "export differs from the preview beyond the selection overlay: " + J({ diff: chk.diff, non: chk.diffNon }));
    // Delete removes the rotated text (selected via its rotated box), undo brings it back
    await clickAt(...scr(movedC));
    assert((await angleVal()) === "60", "rotated text not selectable after export");
    await ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }))`);
    await sleep(120);
    assert((await redCount(0, 0, 1000, 600)) === 0 && (await angleVal()) === null, "Delete didn't remove the rotated text");
    await key("z"); await sleep(120);
    assert((await redCount(0, 0, 1000, 600)) > 50, "undo of Delete");
  },

  async "annotate: text resizing (handles, rotated frame, font-size input, undo, move/rotate/edit/delete, export)"() {
    await open("screenshot");
    const blank = join(WORK, "resize canvas.png");
    py(`from PIL import Image\nImage.new("RGB",(1000,600),(255,255,255)).save(r"${blank}")`);
    await drop([blank]);
    await waitFor(`!!document.querySelector(".ttool canvas") && document.querySelector(".ttool canvas").width === 1000`);
    await click('[data-tool="text"]');
    await ev(`document.querySelector(".ttool canvas").scrollIntoView({ block: "nearest" })`);
    await sleep(150);
    const cr = await rect(".ttool canvas");
    const sx = cr.w / 1000;
    const scr = ([x, y]) => [cr.x + x * sx, cr.y + y * sx];
    // remember the exact image point the app gets for the click, so the test's model of the text is exact
    await ev(`(() => { const c = document.querySelector(".ttool canvas"); c.addEventListener("pointerdown", (e) => { const r = c.getBoundingClientRect(); window.__rzDown = [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height]; }, { once: true }); return true; })()`);
    await clickAt(...scr([230, 200]));
    await waitFor(`!!document.getElementById("mk-text")`);
    await setVal("#mk-text", "RESIZE ME");
    await ev(`document.getElementById("mk-text").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
    await sleep(150);
    const [px1, py1] = await ev(`window.__rzDown`);
    const textWidth = Number(await ev(`document.querySelector('.ttool input[type="range"]').value`));
    const sizeVal = () => ev(`document.getElementById("mk-size")?.value ?? null`);
    const angleVal = () => ev(`document.getElementById("mk-rot")?.value ?? null`);
    const key = (k2, ctrl = true) => ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: ${J(k2)}, ctrlKey: ${ctrl} }))`);
    // the test's model of the text; geometry comes from the app's own pure functions (textBox, selectionOverlay, anchorShift)
    let m = { x1: px1, y1: py1, size: Math.max(12, textWidth * 6), rot: 0, text: "RESIZE ME" };
    const shape = (mm) => ({ kind: "text", x1: mm.x1, y1: mm.y1, x2: mm.x1, y2: mm.y1, color: "#ff3b30", width: textWidth, fontSize: mm.size, text: mm.text, rot: mm.rot });
    const geo = (mm) => ev(`(async () => { const I = window.__kit.imaging, M = await import("/src/lib/markup.ts"); const c = document.querySelector(".ttool canvas");
      const s = ${J(shape(mm))}; const b = I.textBox(s); const u = c.width / c.getBoundingClientRect().width; const o = M.selectionOverlay(b, s.rot, u, c.width, c.height);
      return { box: b, center: M.boxCenter(b), corners: M.rotatedCorners(b, s.rot), handles: Object.fromEntries(o.handles.map((h) => [h.id, [h.x, h.y]])), u }; })()`);
    const resizedModel = async (mm, size, fx, fy) => {
      const r = await ev(`(async () => { const I = window.__kit.imaging, M = await import("/src/lib/markup.ts"); const s = ${J(shape(mm))}; const n = { ...s, fontSize: ${size} };
        const [dx, dy] = M.anchorShift(I.textBox(s), I.textBox(n), s.rot, ${fx}, ${fy}); return [s.x1 + dx, s.y1 + dy]; })()`);
      return { ...mm, size, x1: r[0], y1: r[1] };
    };
    // red text pixels in the text's rotated frame, relative to anchor A: bounding box + count
    const redLocal = (A, deg) => ev(`(() => { const c = document.querySelector(".ttool canvas"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const a = -${deg} * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a); let l = 1e9, t = 1e9, r = -1e9, b = -1e9, n = 0, edge = 0;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i] > 200 && d[i+1] < 90 && d[i+2] < 90) {
        if (x === 0 || y === 0 || x === c.width - 1 || y === c.height - 1) edge++;
        const dx = x + 0.5 - ${A[0]}, dy = y + 0.5 - ${A[1]}; const qx = dx * cos - dy * sin, qy = dx * sin + dy * cos;
        if (qx < l) l = qx; if (qx > r) r = qx; if (qy < t) t = qy; if (qy > b) b = qy; n++; } }
      return { l, t, r, b, n, edge }; })()`);
    const scaled = (a, b, f, tol, what) => {
      const e = { l: a.l * f, t: a.t * f, r: a.r * f, b: a.b * f };
      const off = Math.max(...["l", "t", "r", "b"].map((s) => Math.abs(b[s] - e[s])));
      assert(b.edge === 0, what + ": text left the canvas");
      assert(off <= tol, `${what}: text not scaled ×${f.toFixed(3)} around the anchor (off by ${off.toFixed(2)} px) ` + J({ before: a, after: b, expected: e }));
    };
    const hoverCursor = async (p) => { await mouse("mouseMoved", ...scr(p), 0); await sleep(60); return ev(`document.querySelector(".ttool canvas").style.cursor`); };
    // drag a resize handle from its centre to anchor + k × (handle − anchor): exactly ×k along the handle's axis
    async function resizeDrag(id, A, f, steps = 10, mid) {
      const g = await geo(m);
      const H = g.handles[id];
      assert(H, `no "${id}" handle on the selected text: ` + J(Object.keys(g.handles)));
      const T = [A[0] + f * (H[0] - A[0]), A[1] + f * (H[1] - A[1])];
      await mouse("mouseMoved", ...scr(H), 0);
      await mouse("mousePressed", ...scr(H));
      let live = null;
      for (let i = 1; i <= steps; i++) {
        await mouse("mouseMoved", ...scr([H[0] + ((T[0] - H[0]) * i) / steps, H[1] + ((T[1] - H[1]) * i) / steps]));
        if (i === Math.round(steps / 2)) live = { size: await sizeVal(), readout: await ev(`document.getElementById("mk-size-readout")?.textContent ?? null`), cursor: await ev(`document.querySelector(".ttool canvas").style.cursor`), shot: mid ? await k.screenshot(mid) : null };
      }
      await mouse("mouseReleased", ...scr(T), 0);
      await sleep(150);
      return live;
    }

    const size0 = m.size;
    assert(Number(await sizeVal()) === size0, `font-size field after placing: ${await sizeVal()} (expected ${size0})`);
    // the new field shares the fixed-height row with the angle field: no wrap, canvas doesn't move
    const row = await ev(`(() => { const r = document.querySelector(".ctx").getBoundingClientRect(); const a = document.getElementById("mk-rot").getBoundingClientRect(); const s = document.getElementById("mk-size").getBoundingClientRect(); return { h: r.height, sameLine: Math.abs(a.top - s.top) < 1, inside: s.right <= r.right + 0.5, sw: document.querySelector(".ctx").scrollWidth, cw: document.querySelector(".ctx").clientWidth }; })()`);
    assert(row.h === 32 && row.sameLine && row.inside && row.sw <= row.cw, "font-size field breaks the fixed row: " + J(row));
    const crSel = await rect(".ttool canvas");
    assert(Math.abs(crSel.y - cr.y) < 0.5 && Math.abs(crSel.w - cr.w) < 0.5, "canvas moved when the text got selected: " + J({ cr, crSel }));
    // handles: corners drawn (white square, blue border) and the cursor shows the direction
    let g = await geo(m);
    for (const id of ["nw", "ne", "se", "sw"]) assert(g.handles[id], "missing corner handle " + id);
    const sq = await ev(`(() => { const c = document.querySelector(".ttool canvas"); const [x, y] = ${J(g.handles.se)}; const d = c.getContext("2d").getImageData(Math.round(x) - 6, Math.round(y) - 6, 13, 13).data; let w = 0, b = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] > 245 && d[i+1] > 245 && d[i+2] > 245) w++; if (d[i+2] > 200 && d[i] < 60 && d[i+1] > 100) b++; } return { w, b }; })()`);
    assert(sq.b > 8, "no resize handle drawn at the se corner: " + J(sq));
    assert((await hoverCursor(g.handles.se)) === "nwse-resize" && (await hoverCursor(g.handles.ne)) === "nesw-resize", "resize cursors (unrotated)");
    assert((await hoverCursor(g.center)) === "", "resize cursor stays over the text body");

    // 1) unrotated: drag the se corner outwards ×1.8 → bigger font, nw corner fixed
    const A1 = g.corners[0];
    const before1 = await redLocal(A1, 0);
    const live1 = await resizeDrag("se", A1, 1.8);
    const s1 = Number(await sizeVal());
    assert(Math.abs(s1 - size0 * 1.8) < size0 * 1.8 * 0.02, `se drag ×1.8: font ${s1}, expected ≈${size0 * 1.8}`);
    assert(live1.size && Number(live1.size) > size0 * 1.2 && Number(live1.size) < s1 - 1, "no live size update while dragging: " + J(live1));
    assert(live1.readout && /^\d+([.,]\d)? px$/.test(live1.readout) && live1.cursor === "nwse-resize", "live size readout / cursor while dragging: " + J(live1));
    assert(!(await ev(`!!document.getElementById("mk-size-readout")`)), "size readout stays after the drag");
    scaled(before1, await redLocal(A1, 0), s1 / size0, 2.5, "se drag (unrotated)");
    m = await resizedModel(m, s1, 0, 0);
    // one undo entry per gesture: undo → exactly the original size, redo → the dragged size
    await key("z"); await sleep(120);
    assert(Number(await sizeVal()) === size0, "undo of the resize drag: " + (await sizeVal()));
    await key("y"); await sleep(120);
    assert(Number(await sizeVal()) === s1, "redo of the resize drag: " + (await sizeVal()));

    // 2) rotate to 30° (numeric), then drag the rotated se corner ×1.5: pointer maths in the rotated frame
    await setVal("#mk-rot", "30");
    await sleep(100);
    m = { ...m, rot: 30 };
    g = await geo(m);
    assert((await hoverCursor(g.handles.se)) === "ns-resize" && (await hoverCursor(g.handles.sw)) === "ew-resize", "resize cursors follow the 30° rotation");
    const A2 = g.corners[0];
    const before2 = await redLocal(A2, 30);
    await resizeDrag("se", A2, 1.5);
    const s2 = Number(await sizeVal());
    assert(Math.abs(s2 - s1 * 1.5) < s1 * 1.5 * 0.02, `rotated se drag ×1.5: font ${s2}, expected ≈${s1 * 1.5}`);
    assert((await angleVal()) === "30", "rotation lost while resizing: " + (await angleVal()));
    scaled(before2, await redLocal(A2, 30), s2 / s1, 2.5, "se drag (30°)");
    m = await resizedModel(m, s2, 0, 0);
    mkdirSync(join(ROOT, "test", "out", "review"), { recursive: true });
    await mouse("mouseMoved", cr.x + 5, cr.y + cr.h - 5, 0);
    await k.screenshot(join(ROOT, "test", "out", "review", "resize-rotated-selected.png"));

    // 3) shrink with the rotated nw corner ×0.8: the se corner stays fixed
    g = await geo(m);
    const A3 = g.corners[2];
    const before3 = await redLocal(A3, 30);
    await resizeDrag("nw", A3, 0.8);
    const s3 = Number(await sizeVal());
    assert(Math.abs(s3 - s2 * 0.8) < s2 * 0.8 * 0.02 && s3 < s2, `rotated nw drag ×0.8: font ${s3}, expected ≈${s2 * 0.8}`);
    scaled(before3, await redLocal(A3, 30), s3 / s2, 2.5, "nw drag (30°)");
    m = await resizedModel(m, s3, 1, 1);

    // 4) numeric font size: exact value, centre fixed, one entry per committed change; limits and bad input
    g = await geo(m);
    const before4 = await redLocal(g.center, 30);
    await setVal("#mk-size", "64");
    await sleep(100);
    assert((await sizeVal()) === "64", "numeric font size: " + (await sizeVal()));
    scaled(before4, await redLocal(g.center, 30), 64 / s3, 2.5, "numeric size (centre)");
    m = await resizedModel(m, 64, 0.5, 0.5);
    await setVal("#mk-size", "3");
    await sleep(100);
    assert((await sizeVal()) === "8", "font size below the minimum should clamp to 8: " + (await sizeVal()));
    await key("z"); await sleep(120);
    assert((await sizeVal()) === "64", "undo of the clamped size: " + (await sizeVal()));
    await setVal("#mk-size", "");
    await sleep(100);
    assert((await sizeVal()) === "64", "empty input must keep the size: " + (await sizeVal()));
    await key("z"); await sleep(120);
    assert(Number(await sizeVal()) === s3, "empty input must not add an undo entry: " + (await sizeVal()));
    await key("y"); await sleep(120);
    assert((await sizeVal()) === "64", "redo numeric: " + (await sizeVal()));

    // 5) edge handle (rotated): e ×1.25 along the text's own axis, the w edge's midpoint stays
    g = await geo(m);
    const A5 = [(g.corners[0][0] + g.corners[3][0]) / 2, (g.corners[0][1] + g.corners[3][1]) / 2];
    const before5 = await redLocal(A5, 30);
    await resizeDrag("e", A5, 1.25, 10, join(ROOT, "test", "out", "review", "resize-dragging.png"));
    const s5 = Number(await sizeVal());
    assert(Math.abs(s5 - 80) < 80 * 0.02, `rotated e drag ×1.25: font ${s5}, expected ≈80`);
    scaled(before5, await redLocal(A5, 30), s5 / 64, 2.5, "e drag (30°)");
    m = await resizedModel(m, s5, 0, 0.5);
    await mouse("mouseMoved", cr.x + 5, cr.y + cr.h - 5, 0);
    await sleep(80);
    await k.screenshot(join(ROOT, "test", "out", "review", "resize-rotated-large.png"));
    // undo chain: e drag → 64 → (numeric) → s3 → (nw drag) → s2; redo back to s5
    await key("z"); await sleep(100);
    assert((await sizeVal()) === "64", "undo e drag: " + (await sizeVal()));
    await key("z"); await sleep(100);
    assert(Number(await sizeVal()) === s3, "undo numeric: " + (await sizeVal()));
    await key("z"); await sleep(100);
    assert(Number(await sizeVal()) === s2, "undo nw drag: " + (await sizeVal()));
    await key("y"); await key("y"); await key("y"); await sleep(150);
    assert(Number(await sizeVal()) === s5 && (await angleVal()) === "30", "redo chain: " + (await sizeVal()));

    // 6) export: same renderer → identical to a fresh render of the model at the new font size (re-rendered,
    // not stretched), identical to the preview apart from the overlay, sharp, no handles/outline
    const refPng = join(OUT, "resize-reference.png"), prevPng = join(OUT, "resize-preview.png");
    const ref = await ev(`(() => { const I = window.__kit.imaging; const img = document.createElement("canvas"); img.width = 1000; img.height = 600; const x = img.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, 1000, 600);
      const c = document.createElement("canvas"); I.renderMarkup(c, img, [${J(shape(m))}]); return c.toDataURL("image/png"); })()`);
    writeFileSync(refPng, Buffer.from(ref.split(",")[1], "base64"));
    const pv = await ev(`document.querySelector(".ttool canvas").toDataURL("image/png")`);
    writeFileSync(prevPng, Buffer.from(pv.split(",")[1], "base64"));
    await click("#mk-save");
    await sleep(1200);
    const saved = newest(outDay(), /^resize canvas-annotated.*\.png$/);
    assert(saved, "no annotated file saved");
    const chk = JSON.parse(py(`
import json,sys
from PIL import Image
ex=Image.open(sys.argv[1]).convert("RGB"); rf=Image.open(sys.argv[2]).convert("RGB"); pv=Image.open(sys.argv[3]).convert("RGB")
W,H=ex.size; pe=ex.load(); pr=rf.load(); pp=pv.load()
blue=lambda p:p[2]>200 and p[0]<60 and p[1]>100
d=lambda a,b:max(abs(a[i]-b[i]) for i in range(3))
refDiff=sum(1 for y in range(H) for x in range(W) if d(pe[x,y],pr[x,y])>6)
pvDiffNon=0
for y in range(H):
    for x in range(W):
        e=pe[x,y]; q=pp[x,y]
        if d(e,q)>6 and not (blue(q) or (q[0]>240 and q[1]>240 and q[2]>240) or (q[2]>q[0]+10 and q[2]>q[1]) or q[2]>e[2]+6): pvDiffNon+=1
nb=sum(1 for y in range(H) for x in range(W) if blue(pe[x,y]))
bb=Image.eval(ex.convert("L"),lambda v:255-v).getbbox()
def sharp(im):
    px=im.load(); w,h=im.size; strong=edge=0
    for y in range(h-1):
        for x in range(w-1):
            for q in (px[x+1,y],px[x,y+1]):
                v=d(px[x,y],q)
                if v>16: edge+=1
                if v>96: strong+=1
    return strong/max(1,edge)
crop=ex.crop(bb)
cw,ch=crop.size
# control: the same text as a bitmap stretched up from 1/1.6 of its size (what bitmap scaling would give)
soft=crop.resize((max(1,cw*5//8),max(1,ch*5//8)),Image.BILINEAR).resize((cw,ch),Image.BILINEAR)
print(json.dumps(dict(size=[W,H],refDiff=refDiff,pvDiffNon=pvDiffNon,blue=nb,bbox=bb,sharp=sharp(crop),soft=sharp(soft))))`, saved, refPng, prevPng));
    assert(J(chk.size) === J([1000, 600]), "export size " + J(chk.size));
    assert(chk.blue === 0, "handles / outline leaked into the export: " + chk.blue + " blue pixels");
    assert(chk.refDiff === 0, "export differs from a fresh render at the new font size (same place/size): " + chk.refDiff + " px");
    assert(chk.pvDiffNon === 0, "export differs from the preview beyond the selection overlay: " + chk.pvDiffNon + " px");
    console.log("  sharpness", chk.sharp.toFixed(3), "stretched-bitmap control", chk.soft.toFixed(3));
    assert(chk.sharp > 0.08 && chk.sharp > chk.soft * 2 + 0.03, "exported text is not sharp: " + J({ sharp: chk.sharp, softControl: chk.soft }));

    // 7) the rotated + resized text still moves, rotates, edits (double-click) and deletes, with undo
    g = await geo(m);
    await click('[data-tool="arrow"]');
    const rA = await redLocal([0, 0], 0);
    await drag(...scr(g.center), ...scr([g.center[0] + 120, g.center[1] + 60]), 10);
    const rB = await redLocal([0, 0], 0);
    assert(Math.abs(rB.l - rA.l - 120) < 2 && Math.abs(rB.t - rA.t - 60) < 2 && Math.abs(rB.n - rA.n) <= Math.max(3, rA.n * 0.02), "rotated+resized text not moved: " + J({ rA, rB }));
    assert(Number(await sizeVal()) === s5 && (await angleVal()) === "30", "size/rotation lost when moving");
    await key("z"); await sleep(100);
    const rU = await redLocal([0, 0], 0);
    assert(Math.abs(rU.l - rA.l) < 0.5 && Math.abs(rU.t - rA.t) < 0.5, "undo of the move (one entry)");
    await key("y"); await sleep(100);
    m = { ...m, x1: m.x1 + (rB.l - rA.l), y1: m.y1 + (rB.t - rA.t) };
    g = await geo(m);
    // rotate +25° with the round handle: size stays
    const rot = (p, c, deg) => { const a = deg * Math.PI / 180, dx = p[0] - c[0], dy = p[1] - c[1]; return [c[0] + dx * Math.cos(a) - dy * Math.sin(a), c[1] + dx * Math.sin(a) + dy * Math.cos(a)]; };
    await mouse("mouseMoved", ...scr(g.handles.rotate), 0);
    await mouse("mousePressed", ...scr(g.handles.rotate));
    for (let i = 1; i <= 10; i++) await mouse("mouseMoved", ...scr(rot(g.handles.rotate, g.center, 2.5 * i)));
    await mouse("mouseReleased", ...scr(rot(g.handles.rotate, g.center, 25)), 0);
    await sleep(150);
    const a7 = Number(await angleVal());
    assert(Math.abs(a7 - 55) < 1.5 && Number(await sizeVal()) === s5, "rotating the resized text: " + J({ a7, size: await sizeVal() }));
    // double-click edit: content changes, size and rotation kept
    await clickAt(...scr(g.center));
    await k.send("Input.dispatchMouseEvent", { type: "mousePressed", x: scr(g.center)[0], y: scr(g.center)[1], button: "left", buttons: 1, clickCount: 2 });
    await k.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: scr(g.center)[0], y: scr(g.center)[1], button: "left", buttons: 0, clickCount: 2 });
    await waitFor(`!!document.getElementById("mk-text")`);
    assert((await ev(`document.getElementById("mk-text").value`)) === "RESIZE ME", "editor doesn't show the text");
    await setVal("#mk-text", "RESIZED");
    await ev(`document.getElementById("mk-text").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))`);
    await sleep(150);
    assert(Number(await sizeVal()) === s5 && Math.abs(Number(await angleVal()) - a7) < 0.05, "size/rotation lost after editing: " + J({ s: await sizeVal(), a: await angleVal() }));
    const rE = await redLocal([0, 0], 0);
    assert(rE.n > 50 && rE.n < rB.n, "edited (shorter) text not drawn: " + J({ rE, rB }));
    // Delete, then undo brings it back with its size
    await ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }))`);
    await sleep(120);
    assert((await redLocal([0, 0], 0)).n === 0 && (await sizeVal()) === null, "Delete didn't remove the text");
    await key("z"); await sleep(120);
    assert((await redLocal([0, 0], 0)).n === rE.n, "undo of Delete");
    await clickAt(...scr(g.center));
    assert(Number(await sizeVal()) === s5, "size after undoing Delete: " + (await sizeVal()));
    // the pen Size slider doesn't change an existing text
    await setVal('.ttool input[type="range"]', "12");
    await sleep(100);
    assert((await redLocal([0, 0], 0)).n === rE.n && Number(await sizeVal()) === s5, "pen Size slider changed the existing text");
    await setVal('.ttool input[type="range"]', String(textWidth));
  },

  async "redact: censor, real blur + pixelate, burned into the export"() {
    const src = join(WORK, "chat screenshot.png");
    // black text on white (left) and white text on dark grey (right)
    py(`from PIL import Image, ImageDraw, ImageFont
im=Image.new("RGB",(1200,500),(255,255,255)); d=ImageDraw.Draw(im)
d.rectangle([600,0,1199,499], fill=(51,51,51))
f=ImageFont.truetype(r"C:\\Windows\\Fonts\\arial.ttf", 34)
for i in range(4):
    d.text((40,60+i*50),"Secret text line %d" % i, fill=(0,0,0), font=f)
    d.text((640,60+i*50),"Private %d chat" % i, fill=(255,255,255), font=f)
for x in range(0,600,7): d.line([(x,330),(x,480)], fill=(220,40,40), width=3)
for x in range(700,1100,7): d.line([(x,330),(x,480)], fill=(220,40,40), width=3)
im.save(r"${src}")`);
    await open("redact-image");
    await drop([src]);
    await waitFor(`!!document.querySelector(".ttool canvas") && document.querySelector(".ttool canvas").width === 1200`);
    const cr = await rect(".ttool canvas");
    const s = cr.w / 1200;
    const at = (x, y) => [cr.x + x * s, cr.y + y * s];
    // the redact menu offers Censor, Pixelate and Blur only: the "Black box" option is gone, Censor is preselected
    const menu = await ev(`(() => { const seg = document.querySelector(".ttool .seg.tools"); const bs = [...seg.querySelectorAll("button")]; const c = seg.querySelector('[data-tool="match"]');
      return { labels: bs.map((b) => b.textContent.trim()), title: c?.title ?? "", hint: document.querySelector(".ttool > small")?.textContent ?? "", active: seg.querySelector("button.on")?.dataset.tool ?? "", hasRedact: !!seg.querySelector('[data-tool="redact"]'), blank: bs.filter((b) => !b.textContent.trim()).length }; })()`);
    assert(menu.labels.includes("Censor") && !menu.labels.some((l) => /match background/i.test(l)), "redact menu labels: " + J(menu.labels));
    assert(!menu.labels.some((l) => /black box/i.test(l)) && !menu.hasRedact, "redact menu still offers Black box: " + J(menu.labels));
    assert(J(menu.labels) === J(["Censor", "Pixelate", "Blur"]), "redact menu options: " + J(menu.labels));
    assert(menu.blank === 0, "empty button in the redact menu");
    assert(menu.active === "match", "default redact tool should be Censor: " + menu.active);
    assert(/censor/i.test(menu.title) && !/match background/i.test(menu.title), "Censor tooltip: " + J(menu.title));
    assert(menu.hint.includes("Censor") && !/match background/i.test(menu.hint) && !/black box/i.test(menu.hint), "redact hint: " + J(menu.hint));
    // Censor over the black text (white bg) and over the white text (dark bg)
    await click('[data-tool="match"]');
    await drag(...at(30, 55), ...at(400, 255));
    await waitFor(`!!document.getElementById("mk-match-color")`);
    const c1 = await ev(`document.getElementById("mk-match-color").value`);
    await drag(...at(630, 55), ...at(980, 255));
    const c2 = await ev(`document.getElementById("mk-match-color").value`);
    assert(c1 === "#ffffff" && c2 === "#333333", `detected colours ${c1} / ${c2}`);
    // manual override of the selected (second) area, then back to auto via undo
    await setVal("#mk-match-color", "#123456");
    await sleep(100);
    const px = (x, y) => ev(`[...document.querySelector(".ttool canvas").getContext("2d").getImageData(${x}, ${y}, 1, 1).data].slice(0,3)`);
    assert(J(await px(800, 150)) === J([0x12, 0x34, 0x56]), "colour override not applied");
    await ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }))`);
    await sleep(100);
    assert(J(await px(800, 150)) === J([51, 51, 51]), "undo of the colour override failed");
    // real blur over the red stripes
    await click('[data-tool="blur"]');
    await drag(...at(100, 340), ...at(500, 470));
    await sleep(300);
    // pixelate over the red stripes on the grey half
    await click('[data-tool="pixelate"]');
    await drag(...at(700, 340), ...at(1000, 470));
    await sleep(300);
    await click("#mk-save");
    await sleep(1500);
    const saved = newest(outDay(), /^chat screenshot-redacted.*\.png$/);
    assert(saved, "no redacted file");
    const r = JSON.parse(py(`
import json,sys
from PIL import Image
im=Image.open(sys.argv[1]); print(json.dumps(dict(mode=im.mode, frames=getattr(im,"n_frames",1))))
im=im.convert("RGBA"); px=im.load()
def region(x0,y0,x1,y1):
    vals=[px[x,y] for y in range(y0,y1) for x in range(x0,x1)]
    return vals
w=region(32,57,398,253); g=region(632,57,978,253)
blur=region(110,350,490,460); orig=Image.open(sys.argv[2]).convert("RGBA").load()
ob=[orig[x,y] for y in range(350,460) for x in range(110,490)]
pix=region(702,342,998,468)
prow=[px[x,400] for x in range(702,998)]
pchanges=sum(1 for i in range(1,len(prow)) if prow[i]!=prow[i-1])
import statistics as st
def var(v): return st.pvariance([p[0] for p in v])
mean=lambda v,i: sum(p[i] for p in v)/len(v)
outside_same=all(px[x,y]==orig[x,y] for y in range(0,500,5) for x in range(0,1200,5) if not ((30<=x<=402 and 55<=y<=257) or (628<=x<=982 and 53<=y<=257) or (60<=x<=540 and 300<=y<=500) or (695<=x<=1005 and 335<=y<=475)))
print(json.dumps(dict(white=all(p==(255,255,255,255) for p in w), grey=all(p==(51,51,51,255) for p in g),
  blurVar=var(blur), origVar=var(ob), meanR=(mean(blur,0),mean(ob,0)), meanG=(mean(blur,1),mean(ob,1)), alpha=min(p[3] for p in blur), outside=outside_same,
  pixAlpha=min(p[3] for p in pix), pixChanges=pchanges,
  pixDiff=sum(1 for y in range(342,468,6) for x in range(702,998,6) if px[x,y]!=orig[x,y]))))`, saved, src).split("\n").pop());
    assert(r.white && r.grey, "censor areas aren't solid, opaque background colour: " + J(r));
    assert(r.alpha === 255, "blurred area is not opaque");
    assert(r.blurVar < r.origVar * 0.05, `blur too weak (variance ${r.blurVar.toFixed(0)} vs ${r.origVar.toFixed(0)})`);
    assert(Math.abs(r.meanR[0] - r.meanR[1]) < 8 && Math.abs(r.meanG[0] - r.meanG[1]) < 8, "blur changed the colours (grey overlay?) " + J(r));
    // pixelated area: opaque, the 7 px stripes merged into ~8 px blocks (far fewer colour changes per row than the original ~84)
    assert(r.pixAlpha === 255, "pixelated area is not opaque");
    assert(r.pixChanges > 0 && r.pixChanges <= 40, "pixelated area still shows the stripes: " + r.pixChanges + " colour changes");
    assert(r.pixDiff > 100, "pixelated area was not changed in the export: " + r.pixDiff);
    assert(r.outside, "pixels outside the redacted areas changed");
    // the original text can't be recovered: OCR-free check, no dark pixels left in the white area, no light in the grey one
  },

  async "exiftool: read, categories, AI, filter, raw"() {
    await open("exif-viewer");
    await waitFor(`!document.querySelector("#exif-fallback") && !!document.querySelector("#exif-drop")`, 20000);
    const png = join(WORK, "KI Bild [seed 1234] & Grüße.png");
    copyFileSync(join(FIX, "metadata", "KI Bild [seed 1234] & Grüße.png"), png);
    await drop([png]);
    await waitFor(`document.querySelector("#exif-file")?.textContent?.includes("KI Bild")`, 20000);
    await waitFor(`!!document.querySelector('[data-group="AI"]')`);
    const ai = await ev(`[...document.querySelectorAll('[data-group="AI"] tr[data-tag]')].map((r) => r.dataset.tag)`);
    assert(ai.includes("PNG:Parameters") && ai.includes("PNG:Prompt"), "AI parameters not detected: " + J(ai));
    const params = await ev(`document.querySelector('[data-group="AI"] tr[data-tag="PNG:Parameters"] .val').textContent`);
    assert(params.includes("Negative prompt: blurry") && params.includes("\n"), "multi-line value truncated or flattened");
    const desc = await ev(`[...document.querySelectorAll("tr[data-tag]")].find((r) => /:Description(-[A-Za-z-]+)?$/.test(r.dataset.tag))?.querySelector(".val").textContent ?? ""`);
    assert(desc.includes("Grüße 東京"), "Unicode value wrong: " + desc + " " + (await ev(`JSON.stringify([...document.querySelectorAll("tr[data-tag]")].map((r) => r.dataset.tag))`)));
    // JPEG with EXIF/GPS/XMP/IPTC/thumbnail
    const jpg = join(WORK, "Urlaub 2024 – Café & Strand.jpg");
    copyFileSync(join(FIX, "metadata", "Urlaub 2024 – Café & Strand.jpg"), jpg);
    await drop([jpg]);
    await waitFor(`document.querySelector("#exif-file")?.textContent?.includes("Urlaub")`, 20000);
    await waitFor(`document.querySelectorAll("tr.editable").length > 5`, 20000);
    const groups = await ev(`[...document.querySelectorAll("details[data-group]")].map((d) => d.dataset.group)`);
    for (const g of ["EXIF", "GPS", "XMP", "IPTC", "Composite", "File"]) assert(groups.includes(g), `category ${g} missing: ${J(groups)}`);
    const count = await ev(`document.querySelector("#exif-count").textContent`);
    const cli = Object.keys(exif("-u", jpg)).length - 1;
    const n = Number(count.match(/(\d+) tags/)[1]);
    assert(n >= cli, `fewer tags than ExifTool reports (${n} < ${cli})`);
    // read-only vs editable
    await ev(`document.querySelector('details[data-group="File"]').open = true`);
    await sleep(200);
    const ro = await ev(`(() => { const r = document.querySelector('tr[data-tag="File:System:FileName"]'); return r && !r.classList.contains("editable") && !!r.querySelector(".ro"); })()`);
    assert(ro, "FileName should be read-only");
    // filter + raw values
    await setVal("#exif-filter", "orientation");
    await sleep(150);
    const shown = await ev(`[...document.querySelectorAll("tr[data-tag]")].map((r) => r.dataset.tag)`);
    assert(shown.length >= 1 && shown.every((t) => /orientation/i.test(t)), "filter: " + J(shown));
    const fmtVal = await ev(`document.querySelector('tr[data-tag="EXIF:IFD0:Orientation"] .val').textContent.trim()`);
    await click("#exif-raw");
    await sleep(100);
    const rawVal = await ev(`document.querySelector('tr[data-tag="EXIF:IFD0:Orientation"] .val').textContent.trim()`);
    assert(fmtVal === "Rotate 90 CW" && rawVal === "6", `raw toggle ${fmtVal} / ${rawVal}`);
    await click("#exif-raw");
    await setVal("#exif-filter", "");
    // binary thumbnail can be extracted
    await ev(`document.querySelector('details[data-group="EXIF"]').open = true`);
    await sleep(150);
    await ev(`document.querySelector('tr[data-tag="EXIF:IFD1:ThumbnailImage"] button[aria-label="Extract"]').click()`);
    await sleep(2500);
    const thumb = newest(outDay(), /_ThumbnailImage.*\.(jpg|png)$/i);
    assert(thumb && statSync(thumb).size > 500, "thumbnail not extracted");
  },

  async "exiftool: edit, add, remove, validate, save copy, verify"() {
    await open("exif-viewer");
    const jpg = join(WORK, "Edit me – Café & [1].jpg");
    copyFileSync(join(FIX, "metadata", "Urlaub 2024 – Café & Strand.jpg"), jpg);
    const origHash = sha(jpg);
    await drop([jpg]);
    await waitFor(`document.querySelector("#exif-file")?.textContent?.includes("Edit me")`, 20000);
    await waitFor(`document.querySelectorAll("tr.editable").length > 5`, 20000);
    // invalid date is rejected before anything is written
    await ev(`document.querySelector('tr[data-tag="EXIF:ExifIFD:DateTimeOriginal"] [data-editbtn]').click()`);
    await sleep(100);
    await setVal('[data-edit="EXIF:ExifIFD:DateTimeOriginal"]', "15.07.2024 18:30");
    await click('[data-apply="EXIF:ExifIFD:DateTimeOriginal"]');
    await sleep(100);
    assert((await ev(`document.querySelector('tr[data-tag="EXIF:ExifIFD:DateTimeOriginal"] .err')?.textContent ?? ""`)).includes("YYYY:MM:DD"), "invalid date accepted");
    await setVal('[data-edit="EXIF:ExifIFD:DateTimeOriginal"]', "2023:12:24 20:15:00");
    await click('[data-apply="EXIF:ExifIFD:DateTimeOriginal"]');
    // edit Artist with special characters, remove the serial number and the IPTC keywords
    await ev(`document.querySelector('tr[data-tag="EXIF:IFD0:Artist"] [data-editbtn]').click()`);
    await sleep(100);
    await setVal('[data-edit="EXIF:IFD0:Artist"]', "Jörg Müller & Co <Test> ✓");
    await click('[data-apply="EXIF:IFD0:Artist"]');
    await ev(`document.querySelector('tr[data-tag="EXIF:ExifIFD:SerialNumber"] [data-del]').click()`);
    await ev(`document.querySelector('tr[data-tag="IPTC:Keywords"] [data-del]').click()`);
    // list tag: one item per line
    await ev(`document.querySelector('tr[data-tag="XMP:XMP-dc:Subject"] [data-editbtn]').click()`);
    await sleep(100);
    await setVal('[data-edit="XMP:XMP-dc:Subject"]', "Strand\nMeer, blau\nSonne");
    await click('[data-apply="XMP:XMP-dc:Subject"]');
    // add new tags: multi-line description and a Unicode copyright
    await setVal("#exif-add-tag", "XMP-dc:Description");
    await setVal("#exif-add-value", "Zeile eins\nZeile zwei – „Grüße“ 東京");
    await click("#exif-add");
    await ev(`document.querySelector('tr[data-tag="EXIF:IFD0:Copyright"] [data-editbtn]').click()`);
    await sleep(100);
    await setVal('[data-edit="EXIF:IFD0:Copyright"]', "© 2025 Anna Ä");
    await click('[data-apply="EXIF:IFD0:Copyright"]');
    // a bad tag name is refused
    await setVal("#exif-add-tag", "Not A Tag!");
    await setVal("#exif-add-value", "x");
    await click("#exif-add");
    assert((await ev(`document.querySelector("#exif-add-err")?.textContent ?? ""`)).includes("not a valid tag name"), "bad tag name accepted");
    await setVal("#exif-add-tag", "");
    const pend = await ev(`document.querySelectorAll("#exif-pending .pline").length`);
    assert(pend === 7, "pending changes " + pend);
    await click("#exif-save");
    await waitFor(`!!document.querySelector("#exif-result")`, 30000);
    const res = await ev(`document.querySelector("#exif-result").innerText`);
    assert(!/✗/.test(res) && /Saved and re-read/.test(res), "save result: " + res);
    const out = newest(outDay(), /^Edit me – Café & \[1\]-edited.*\.jpg$/);
    assert(out, "edited copy not found");
    assert(sha(jpg) === origHash, "the original was modified");
    // independent verification with the ExifTool CLI
    const m = exif(out);
    assert(m["IFD0:Artist"] === "Jörg Müller & Co <Test> ✓", "Artist: " + m["IFD0:Artist"]);
    assert(m["IFD0:Copyright"] === "© 2025 Anna Ä", "Copyright: " + m["IFD0:Copyright"]);
    assert(m["ExifIFD:DateTimeOriginal"] === "2023:12:24 20:15:00", "date: " + m["ExifIFD:DateTimeOriginal"]);
    assert(!("ExifIFD:SerialNumber" in m) && !("IPTC:Keywords" in m), "removed tags still present");
    assert(J(m["XMP-dc:Subject"]) === J(["Strand", "Meer, blau", "Sonne"]), "list: " + J(m["XMP-dc:Subject"]));
    assert(m["XMP-dc:Description"] === "Zeile eins\nZeile zwei – „Grüße“ 東京", "multi-line: " + J(m["XMP-dc:Description"]));
    assert(m["IFD0:Make"] === "KitTestCam" && m["GPS:GPSLatitude"], "unrelated metadata was not preserved");
    // the viewer now shows the saved copy
    assert((await ev(`document.querySelector("#exif-file").textContent`)).includes("-edited"), "viewer didn't reload the saved copy");
  },

  async "exiftool: invalid write, remove all, overwrite with backup, corrupt file"() {
    await open("exif-viewer");
    const jpg = join(WORK, "Strip – Ü & [2].jpg");
    copyFileSync(join(FIX, "metadata", "Urlaub 2024 – Café & Strand.jpg"), jpg);
    await drop([jpg]);
    await waitFor(`document.querySelector("#exif-file")?.textContent?.includes("Strip")`, 20000);
    await waitFor(`document.querySelectorAll("tr.editable").length > 5`, 20000);
    // a tag ExifTool doesn't know: write fails cleanly, no leftover copy
    const outFiles = () => readdirSync(outDay()).filter((n) => n !== "Kit review"); // with the Recycle Bin off, removed leftovers wait in "Kit review"
    const before = outFiles().length;
    await setVal("#exif-add-tag", "XMP-dc:NoSuchTagKit");
    await setVal("#exif-add-value", "x");
    await click("#exif-add");
    await click("#exif-save");
    await waitFor(`!!document.querySelector("#exif-result")`, 30000);
    const r1 = await ev(`document.querySelector("#exif-result").innerText`);
    assert(/not defined|Nothing was changed/i.test(r1), "unknown tag not reported: " + r1);
    assert(outFiles().length === before, "a failed write left a file behind");
    await ev(`[...document.querySelectorAll("#exif-pending button")].find((b) => b.textContent === "Discard").click()`);
    // remove all metadata into a copy
    await click("#exif-strip");
    await click("#exif-strip-yes");
    await waitFor(`document.querySelector("#exif-result")?.innerText.includes("no-metadata")`, 30000);
    const stripped = newest(outDay(), /^Strip – Ü & \[2\]-no-metadata.*\.jpg$/);
    assert(stripped, "stripped copy missing");
    const s = exif(stripped);
    const left = Object.keys(s).filter((t) => t !== "SourceFile" && !/^(ExifTool|System|File|Composite):/.test(t));
    assert(left.length === 0, "metadata left after Remove all: " + J(left));
    const pix = py(`from PIL import Image,ImageChops\nimport sys\na=Image.open(sys.argv[1]);b=Image.open(sys.argv[2])\nprint(ImageChops.difference(a.convert("RGB"),b.convert("RGB")).getbbox())`, jpg, stripped);
    assert(pix === "None", "image pixels changed by Remove all");
    // overwrite the original explicitly: ExifTool keeps NAME_original
    await drop([jpg]);
    await waitFor(`document.querySelector("#exif-file")?.textContent?.startsWith("Strip") && !document.querySelector("#exif-file").textContent.includes("no-metadata")`, 20000);
    await waitFor(`document.querySelectorAll("tr.editable").length > 5`, 20000);
    await ev(`document.querySelector('tr[data-tag="EXIF:IFD0:Model"] [data-editbtn]').click()`);
    await sleep(100);
    await setVal('[data-edit="EXIF:IFD0:Model"]', "Overwritten Model");
    await click('[data-apply="EXIF:IFD0:Model"]');
    await click("#exif-overwrite");
    await click("#exif-save");
    await waitFor(`/Saved and re-read: Strip – Ü & \\[2\\]\\.jpg/.test(document.querySelector("#exif-result")?.innerText ?? "") || /✗/.test(document.querySelector("#exif-result")?.innerText ?? "")`, 30000);
    assert(exif(jpg)["IFD0:Model"] === "Overwritten Model", "original not updated");
    assert(existsSync(jpg + "_original") && exif(jpg + "_original")["IFD0:Model"] === "Model X", "no _original backup");
    await ev(`(() => { const c = document.querySelector("#exif-overwrite"); if (c?.checked) c.click(); return true; })()`);
    // corrupt file: a meaningful message, no crash
    const bad = join(WORK, "kaputt ö.jpg");
    writeFileSync(bad, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10]), Buffer.from("Exif\0\0garbage-garbage-garbage")]));
    await drop([bad]);
    await waitFor(`document.querySelector("#exif-file")?.textContent?.includes("kaputt") || !!document.querySelector("#exif-error")`, 20000);
    const errText = await ev(`(document.querySelector("#exif-error")?.textContent ?? "") + (document.querySelector(".warn")?.textContent ?? "")`);
    assert(errText.length > 5, "no message for a corrupt file");
  },

  async "exiftool: no leftover processes or argument files"() {
    await sleep(500);
    const tasks = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
    const etProcs = tasks.split(/\r?\n/).filter((l) => /^"(exiftool|perl)\.exe"/i.test(l));
    assert(etProcs.length === 0, "ExifTool processes still running: " + J(etProcs));
    const tmp = join(tmpdir(), "kit-tools");
    const args = existsSync(tmp) ? readdirSync(tmp).filter((f) => f.startsWith("kit-exiftool-")) : [];
    assert(args.length === 0, "argument files left behind: " + J(args));
  },
};

let pass = 0, fail = 0;
try {
  for (const [name, fn] of Object.entries({ ...tests, ...tests2 })) {
    if (filter && !name.includes(filter)) continue;
    try {
      await fn();
      console.log("PASS", name);
      pass++;
    } catch (e) {
      console.log("FAIL", name, "-", e.message);
      fail++;
    }
  }
} finally {
  await restoreSettings(k, prev);
  k.close();
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
