// Screenshots of the Phase 2B editors with real files loaded. Usage: node scripts/p2b-shots.mjs <outdir>
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FX = join(ROOT, "test", "fixtures");
const P2 = (n) => join(FX, "phase2 & more", n);
const OUT = process.argv[2] ?? join(ROOT, "test", "shots-p2b");
mkdirSync(OUT, { recursive: true });
const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const drop = (paths) => ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${J(paths)} } })); return true; })()`);
const clickText = (t) => ev(`(() => { const b = [...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === ${J(t)}); if (!b) throw new Error(${J("no button " + t)}); b.click(); return true; })()`);
async function open(id) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(300);
}
const errors = [];
async function shot(name) {
  await sleep(700);
  const p = join(OUT, `${name}.png`);
  await k.screenshot(p);
  const toast = await ev(`document.querySelector(".toast")?.textContent ?? ""`);
  if (/error|could not|failed/i.test(toast)) errors.push(`${name}: ${toast}`);
  console.log(p);
}
/** fire pointer events on an element at relative positions (0..1) */
const drag = (sel, from, to) => ev(`(() => {
  const el = document.querySelector(${J(sel)}); const r = el.getBoundingClientRect();
  const pt = (f) => ({ clientX: r.left + f[0] * r.width, clientY: r.top + f[1] * r.height, bubbles: true, pointerId: 1, button: 0 });
  el.dispatchEvent(new PointerEvent("pointerdown", pt(${J(from)})));
  for (let i = 1; i <= 5; i++) el.dispatchEvent(new PointerEvent("pointermove", pt([${from[0]} + (${to[0]} - ${from[0]}) * i / 5, ${from[1]} + (${to[1]} - ${from[1]}) * i / 5])));
  el.dispatchEvent(new PointerEvent("pointerup", pt(${J(to)})));
  return true; })()`);

await open("organize-pdf");
await drop([P2("rotated & more.pdf"), join(FX, "doc3.pdf")]);
await sleep(1500);
await ev(`(() => { document.querySelectorAll(".pg")[1].click(); return true; })()`);
await shot("01-organize");

await open("crop-pdf");
await drop([P2("rotated & more.pdf")]);
await sleep(800);
await clickText("Fit to content");
await shot("02-crop");

await open("sign-pdf");
await drop([P2("Anmeldung – Formular.pdf")]);
await sleep(800);
await clickText("Type");
await sleep(100);
await ev(`(() => { const el = document.querySelector("aside input:not([type])") ?? document.querySelector("aside .field input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "Jürgen Groß"); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
await sleep(100);
await clickText("Use");
await sleep(300);
await ev(`(() => { const p = document.querySelector(".place"); const r = p.getBoundingClientRect(); p.dispatchEvent(new MouseEvent("click", { clientX: r.left + r.width * 0.6, clientY: r.top + r.height * 0.4, bubbles: true })); return true; })()`);
await shot("03-sign");

await open("fill-pdf-form");
await drop([P2("Anmeldung – Formular.pdf")]);
await shot("04-form");

await open("redact-pdf");
await drop([P2("Rechnung (privat).pdf")]);
await sleep(800);
await clickText("Email addresses");
await sleep(300);
await clickText("IBANs");
await shot("05-redact");

await open("annotate-image");
await drop([join(FX, "photo-rotated.jpg")]);
await sleep(800);
await drag("main canvas", [0.2, 0.2], [0.5, 0.45]);
await ev(`(() => { document.querySelector('[data-tool="rect"]').click(); return true; })()`);
await drag("main canvas", [0.55, 0.55], [0.85, 0.8]);
await ev(`(() => { document.querySelector('[data-tool="step"]').click(); return true; })()`);
await drag("main canvas", [0.3, 0.7], [0.3, 0.7]);
await shot("06-annotate");

await open("beautify-screenshot");
await drop([join(ROOT, "test", "shots", "01-search.png")]);
await shot("07-beautify");

await open("color-picker");
await shot("08-color");
await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
console.log(errors.length ? "TOAST ERRORS:\n" + errors.join("\n") : "no error toasts");
k.close();
