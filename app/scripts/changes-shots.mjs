// Review screenshots for the Changes.md round (no screen capture involved).
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";
const ROOT = resolve(import.meta.dirname, "..");
const SHOTS = join(ROOT, "test", "shots", "changes");
mkdirSync(SHOTS, { recursive: true });
const WORK = join(ROOT, "test", "out", "changes work ä & [x]");
const FIX = join(ROOT, "test", "fixtures");
const k = await connect();
const ev = k.evaluate, J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(id) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(300);
}
const drop = (p) => ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${J(p)} } })); return true; })()`);
const mouse = (type, x, y, buttons = 1) => k.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });
async function drag(x1, y1, x2, y2) { await mouse("mouseMoved", x1, y1, 0); await mouse("mousePressed", x1, y1); for (let i = 1; i <= 8; i++) await mouse("mouseMoved", x1 + ((x2 - x1) * i) / 8, y1 + ((y2 - y1) * i) / 8); await mouse("mouseReleased", x2, y2, 0); await sleep(150); }

// 1. watermark preview
await open("watermark-image");
await ev(`(() => { const t = window.__kit.toolById("watermark-image"); const st = window.__kit.state.toolStates["watermark-image"]; st.files = []; st.jobId = "";
  Object.assign(st.opts, { kind: "text", text: "© Anna Beispiel", color: "#ffffff", size: "m", opacity: 80, fx: 0.62, fy: 0.35 });
  window.__kit.state.addFiles(t, [{ path: ${J(join(WORK, "IMG_2041 Strand & Meer.png"))}, name: "IMG_2041 Strand & Meer.png", size: 1 }, { path: ${J(join(FIX, "photo-rotated.jpg"))}, name: "photo-rotated.jpg", size: 1 }]); return true; })()`);
await sleep(1200);
await ev(`document.querySelector(".wm-preview").scrollIntoView({ block: "start" })`);
await sleep(200);
await k.screenshot(join(SHOTS, "1-watermark-preview.png"));

// 2. annotate: arrows, text selected
await open("annotate-image");
await drop([join(WORK, "chat screenshot.png")]);
await sleep(1200);
const r = await ev(`(() => { const r = document.querySelector(".ttool canvas").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width }; })()`);
const s = r.w / 1200, at = (x, y) => [r.x + x * s, r.y + y * s];
await drag(...at(700, 420), ...at(980, 300));
await drag(...at(200, 450), ...at(80, 330));
await ev(`document.querySelector('[data-tool="blur"]').click()`);
await drag(...at(30, 55), ...at(420, 150));
await ev(`document.querySelector('[data-tool="match"]').click()`);
await drag(...at(630, 105), ...at(990, 200));
await ev(`document.querySelector('[data-tool="text"]').click()`);
await mouse("mouseMoved", ...at(640, 330), 0); await mouse("mousePressed", ...at(640, 330)); await mouse("mouseReleased", ...at(640, 330), 0);
await sleep(200);
await ev(`(() => { const t = document.getElementById("mk-text"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "Moved text"); t.dispatchEvent(new Event("input", { bubbles: true })); t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); return true; })()`);
await sleep(300);
await k.screenshot(join(SHOTS, "2-annotate.png"));

// 3. metadata editor with pending edits
await open("exif-viewer");
await sleep(800);
await drop([join(FIX, "metadata", "Urlaub 2024 – Café & Strand.jpg")]);
await sleep(2500);
await ev(`document.querySelector('tr[data-tag="EXIF:IFD0:Artist"] [data-editbtn]').click()`);
await sleep(100);
await ev(`(() => { const t = document.querySelector('[data-edit="EXIF:IFD0:Artist"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(t, "Jörg Müller"); t.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector('[data-apply="EXIF:IFD0:Artist"]').click(); return true; })()`);
await ev(`document.querySelector('tr[data-tag="EXIF:ExifIFD:SerialNumber"] [data-del]').click()`);
await sleep(200);
await ev(`document.querySelector(".editbar").scrollIntoView({ block: "start" })`);
await sleep(200);
await k.screenshot(join(SHOTS, "3-metadata-editor.png"));
await open("exif-viewer");
await sleep(500);
await drop([join(FIX, "metadata", "KI Bild [seed 1234] & Grüße.png")]);
await sleep(2500);
await ev(`document.querySelector('[data-group="AI"]').scrollIntoView({ block: "start" })`);
await sleep(200);
await k.screenshot(join(SHOTS, "4-metadata-ai.png"));
await ev(`(() => { window.__kit.state.toolStates["watermark-image"].files = []; window.__kit.state.nav.view = "home"; return true; })()`);
console.log(SHOTS);
k.close();
