// Phase 2C test: screenshot, screen + audio recording, web page → PDF, coordinate picker,
// driven through the real UI. Needs `tauri dev` with --remote-debugging-port=9333.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const BIN = join(ROOT, "src-tauri", "bin");
const OUT = join(ROOT, "test", "out");
const filter = process.argv[2];
const J = JSON.stringify;
const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
const prevRoot = await useTestSettings(k, OUT);
async function open(id) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(400);
}
async function waitFor(expr, ms = 20000) {
  for (let t = 0; t < ms; t += 150) { if (await ev(expr)) return; await sleep(150); }
  throw new Error("timeout: " + expr);
}
const click = (sel) => ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error(${J("no " + sel)}); el.click(); return true; })()`);
const clickText = (t) => ev(`(() => { const b = [...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === ${J(t)}); if (!b) throw new Error(${J("no button " + t)}); b.click(); return true; })()`);
const set = (sel, v) => ev(`(() => { const el = document.querySelector(${J(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${J(v)}); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
const probe = (p) => JSON.parse(execFileSync(join(BIN, "ffprobe.exe"), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", p]).toString());
// newest file in today's output folder matching a pattern
// Captures contain whatever is on the user's screen / microphone: delete them right after checking.
const captured = [];
const forget = (f) => { if (f) { captured.push(f); } return f; };
const newest = (re) => execFileSync("powershell", ["-NoProfile", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-ChildItem -LiteralPath '${OUT}' -Recurse -File | Where-Object { $_.Name -match '${re}' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName`]).toString().trim();

const tests = {
  async screenshot() {
    await open("screenshot");
    const t0 = Date.now();
    await click("#shot-go");
    await waitFor(`!!document.querySelector("#shot-save")`);
    const size = await ev(`document.querySelector("main .stage img")?.naturalWidth + "x" + document.querySelector("main .stage img")?.naturalHeight`);
    const focused = await ev(`document.hasFocus()`);
    await click("#shot-save");
    await sleep(800);
    const f = forget(newest("^Screenshot .*\\.png$"));
    const p = probe(f).streams[0];
    assert(f && `${p.width}x${p.height}` === size && p.width >= 800, `${f} ${p.width}x${p.height} vs ${size}`);
    console.log(`      captured ${size} in ${Date.now() - t0} ms, Kit restored afterwards: ${focused}`);
  },
  async "record-screen"() {
    await open("record-screen");
    await clickText("None"); // no countdown
    await ev(`(() => { [...document.querySelectorAll("main label")].find((l) => /Minimize Kit/.test(l.textContent)).querySelector("input").click(); return true; })()`); // keep Kit visible for the test
    await click("#rec-start");
    await waitFor(`!!document.querySelector("#rec-indicator")`);
    await sleep(3200);
    await click("#rec-indicator"); // stop from the title bar
    await waitFor(`!!document.querySelector("#rec-last")`, 30000);
    const f = forget(newest("^Screen recording .*\\.mp4$"));
    const j = probe(f);
    const d = Number(j.format.duration);
    assert(j.streams[0].codec_name === "h264" && d > 2 && d < 6 && j.streams[0].width % 2 === 0, `${f}: ${j.streams[0].codec_name} ${d}s ${j.streams[0].width}x${j.streams[0].height}`);
    console.log(`      ${j.streams[0].width}x${j.streams[0].height}, ${d.toFixed(1)} s, ${(Number(j.format.size) / 1e6).toFixed(1)} MB`);
  },
  async "record-screen-with-mic"() {
    await open("record-screen");
    const mics = await ev(`[...document.querySelectorAll("main select option")].map((o) => o.value).filter(Boolean)`);
    if (!mics.length) return console.log("      (no microphone, skipped)");
    await ev(`(() => { const s = [...document.querySelectorAll("main select")].find((s) => [...s.options].some((o) => o.text === "No sound")); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, ${J("__MIC__")}.replace("__MIC__", s.options[1].value)); s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await click("#rec-start");
    await waitFor(`!!document.querySelector("#rec-indicator")`);
    await sleep(3000);
    await click("#rec-indicator");
    await waitFor(`!!document.querySelector("#rec-last")`, 30000);
    const f = forget(newest("^Screen recording .*\\.mp4$"));
    const j = probe(f);
    const types = j.streams.map((s) => s.codec_type).join("+");
    assert(types === "video+audio" && Number(j.format.duration) > 2, `${f}: ${types} ${j.format.duration}s`);
    console.log(`      video+audio, ${Number(j.format.duration).toFixed(1)} s`);
  },
  async "record-audio"() {
    await open("record-audio");
    await sleep(1500);
    const mics = await ev(`[...document.querySelectorAll("#rec-mic option")].map((o) => o.value)`);
    if (!mics.length) {
      const warned = await ev(`document.querySelector("main").innerText.includes("No microphone found")`);
      assert(warned, "no mic and no explanation");
      console.log("      (no microphone on this PC: the tool explains that instead of failing)");
      return;
    }
    await click("#rec-start");
    await waitFor(`!!document.querySelector("#rec-stop")`);
    await sleep(2500);
    await click("#rec-stop");
    await waitFor(`!!document.querySelector("#rec-last")`, 20000);
    const f = forget(newest("^Recording .*\\.mp3$"));
    const d = Number(probe(f).format.duration);
    assert(d > 1.5 && d < 4.5, `${f} ${d}s`);
    console.log(`      mic "${mics[0]}", ${d.toFixed(1)} s`);
  },
  async "webpage-to-pdf"() {
    await open("webpage-to-pdf");
    await set("#wp-url", "example.com");
    await click("#wp-go");
    await waitFor(`!document.querySelector("#wp-go").disabled && document.querySelector("#wp-go").textContent.includes("Save")`, 60000);
    const f = newest("^example\\.com.*\\.pdf$");
    const t = execFileSync("python", ["-X", "utf8", "-W", "ignore", "-c", `import fitz; print(fitz.open(r'''${f}''')[0].get_text())`]).toString();
    assert(existsSync(f) && /documentation examples/.test(t), `${f}: ${t.slice(0, 80)}`);
  },
  async "coordinate-picker"() {
    await open("coordinate-picker");
    await set("#geo-manual", "52°31′12″N 13°24′18″E");
    await clickText("Go");
    await waitFor(`!!document.querySelector('[data-geo="Decimal"]')`);
    const dec = await ev(`document.querySelector('[data-geo="Decimal"]').textContent`);
    assert(dec === "52.520000, 13.405000", dec);
    await sleep(2500);
    const addr = await ev(`document.querySelector("main aside").innerText`);
    console.log(`      ${dec} → ${/Berlin/.test(addr) ? "address found (Berlin)" : "no address (offline?)"}`);
  },
};

process.on("exit", () => { for (const f of captured) rmSync(f, { force: true }); });
let pass = 0, fail = 0;
for (const [name, fn] of Object.entries(tests)) {
  if (filter && !name.includes(filter)) continue;
  try { await fn(); pass++; console.log(`PASS  ${name}`); } catch (e) { fail++; console.log(`FAIL  ${name}\n      ${String(e.message).slice(0, 600)}`); }
}
await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
await restoreSettings(k, prevRoot);
console.log(`\n${pass} passed, ${fail} failed`);
k.close();
process.exit(fail ? 1 : 0);
