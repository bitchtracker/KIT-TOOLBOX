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
    await open("annotate-image");
    await drop([join(FIX, "text.png")]);
    await waitFor(`!!document.querySelector(".ttool canvas")`);
    const m = await ev(`(() => { const seg = document.querySelector(".seg.tools"); const bs = [...seg.querySelectorAll("button")]; const sr = seg.getBoundingClientRect(); const last = bs.at(-1).getBoundingClientRect(); const first = bs[0].getBoundingClientRect();
      const hit = document.elementFromPoint(sr.right - 6, last.top + last.height / 2);
      return { segRight: sr.right, lastRight: last.right, lastW: last.width, firstW: first.width, segLeft: sr.left, firstLeft: first.left, hit: hit === bs.at(-1), dpr: devicePixelRatio, pad: getComputedStyle(bs.at(-1)).paddingRight }; })()`);
    assert(m.hit, "the area near the right edge isn't part of the last button (visible box ≠ clickable area)");
    assert(Math.abs(m.segRight - m.lastRight - 3) < 1.5, "last button doesn't reach the box edge: " + J(m));
    assert(m.pad === "22px", "right padding " + m.pad);
    assert(Math.abs(m.firstLeft - m.segLeft - 3) < 1.5, "left edge changed");
  },

  async "annotate: arrow, movable text, undo, export"() {
    await open("annotate-image");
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

  async "redact: real blur + match background, burned into the export"() {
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
im.save(r"${src}")`);
    await open("redact-image");
    await drop([src]);
    await waitFor(`!!document.querySelector(".ttool canvas") && document.querySelector(".ttool canvas").width === 1200`);
    const cr = await rect(".ttool canvas");
    const s = cr.w / 1200;
    const at = (x, y) => [cr.x + x * s, cr.y + y * s];
    // Match background over the black text (white bg) and over the white text (dark bg)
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
import statistics as st
def var(v): return st.pvariance([p[0] for p in v])
mean=lambda v,i: sum(p[i] for p in v)/len(v)
outside_same=all(px[x,y]==orig[x,y] for y in range(0,500,5) for x in range(0,1200,5) if not ((30<=x<=402 and 55<=y<=257) or (628<=x<=982 and 53<=y<=257) or (60<=x<=540 and 300<=y<=500)))
print(json.dumps(dict(white=all(p==(255,255,255,255) for p in w), grey=all(p==(51,51,51,255) for p in g),
  blurVar=var(blur), origVar=var(ob), meanR=(mean(blur,0),mean(ob,0)), meanG=(mean(blur,1),mean(ob,1)), alpha=min(p[3] for p in blur), outside=outside_same)))`, saved, src).split("\n").pop());
    assert(r.white && r.grey, "match-background areas aren't solid, opaque background colour: " + J(r));
    assert(r.alpha === 255, "blurred area is not opaque");
    assert(r.blurVar < r.origVar * 0.05, `blur too weak (variance ${r.blurVar.toFixed(0)} vs ${r.origVar.toFixed(0)})`);
    assert(Math.abs(r.meanR[0] - r.meanR[1]) < 8 && Math.abs(r.meanG[0] - r.meanG[1]) < 8, "blur changed the colours (grey overlay?) " + J(r));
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
    const before = readdirSync(outDay()).length;
    await setVal("#exif-add-tag", "XMP-dc:NoSuchTagKit");
    await setVal("#exif-add-value", "x");
    await click("#exif-add");
    await click("#exif-save");
    await waitFor(`!!document.querySelector("#exif-result")`, 30000);
    const r1 = await ev(`document.querySelector("#exif-result").innerText`);
    assert(/not defined|Nothing was changed/i.test(r1), "unknown tag not reported: " + r1);
    assert(readdirSync(outDay()).length === before, "a failed write left a file behind");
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
