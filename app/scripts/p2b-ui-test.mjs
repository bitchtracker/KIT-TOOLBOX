// Phase 2b UI test: drives every new interactive tool through the real webview.
// Needs `tauri dev` with --remote-debugging-port=9333. YouTube checks need internet.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FX = join(ROOT, "test", "fixtures");
const OUT = join(ROOT, "test", "out");
const BIN = join(ROOT, "src-tauri", "bin");
const J = JSON.stringify;
const only = process.argv[2];
const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prev = await useTestSettings(k, OUT);

async function open(id) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  // start fresh: tools that remember a finished job would show its result instead of the input screen
  await ev(`(() => { const st = window.__kit.state.toolStates[${J(id)}]; if (st) st.jobId = ""; window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(350);
}
async function waitFor(expr, ms = 15000) {
  for (let t = 0; t < ms; t += 150) { if (await ev(expr)) return; await sleep(150); }
  throw new Error("timeout: " + expr);
}
const set = (sel, v) => ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error("no " + ${J(sel)});
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${J(v)}); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
const click = (sel) => ev(`(() => { const el = document.querySelector(${J(sel)}); if (!el) throw new Error("no " + ${J(sel)}); el.click(); return true; })()`);
const text = (sel) => ev(`document.querySelector(${J(sel)})?.innerText ?? document.querySelector(${J(sel)})?.value ?? ""`);
const val = (sel) => ev(`document.querySelector(${J(sel)})?.value ?? ""`);
const drop = (p) => ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${J(p)}] } })); return true; })()`);
const errorToasts = () => ev(`[...document.querySelectorAll(".toast")].map((t) => t.innerText).join(" | ")`);
const assert = (c, m) => { if (!c) throw new Error(m); };
const ffTags = (f) => JSON.parse(execFileSync(join(BIN, "ffprobe.exe"), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", f]).toString());

const tests = {
  "text-lines": async () => {
    await set("#tl-input", "b\na\n\nb\n  c  ");
    for (const id of ["#tl-trim", "#tl-empty", "#tl-dedupe"]) if (!(await ev(`document.querySelector(${J(id)})?.checked`))) await click(id);
    await click('[data-sort="az"]');
    await sleep(100);
    const out = await val("#tl-output");
    assert(out === "a\nb\nc", J(out));
  },
  extractor: async () => {
    await set("#ex-input", "Mail anna@beispiel.de or see https://kit.app/x?y=1 from 10.0.0.1, card 4111 1111 1111 1111.");
    await sleep(150);
    const out = await text("#ex-output");
    assert(/anna@beispiel\.de/.test(out) && /https:\/\/kit\.app\/x\?y=1/.test(out) && /10\.0\.0\.1/.test(out) && !/4111 1111 1111 1111/.test(out), out);
  },
  "number-base": async () => {
    await set("#nb-dec", "255");
    await sleep(100);
    assert(/^ff$/i.test(await val("#nb-hex")) && (await val("#nb-bin")).replace(/\s|_/g, "") === "11111111", `${await val("#nb-hex")} ${await val("#nb-bin")}`);
  },
  "cron-explainer": async () => {
    await set("#cron-input", "*/15 9-17 * * 1-5");
    await sleep(200);
    const d = await text("#cron-desc"), n = await ev(`document.querySelectorAll("#cron-runs li").length`);
    assert(/15/.test(d) && n === 10, `${d} / ${n} runs`);
  },
  "cidr-calculator": async () => {
    await set("#cidr-input", "192.168.1.10/24");
    await sleep(150);
    const b = await text('#cidr-output td[data-row="Broadcast"]');
    assert(/192\.168\.1\.255/.test(b), b);
  },
  "data-converter": async () => {
    await set("#dc-input", '{"name":"Kit","tags":["a","b"],"n":1}');
    await click('[data-fmt="yaml"]');
    await waitFor(`/name: Kit/.test(document.querySelector("#dc-output")?.value ?? "")`, 45000); // first use compiles lazy parser chunks in dev
    await click('[data-fmt="toml"]');
    await waitFor(`/name = "Kit"/.test(document.querySelector("#dc-output")?.value ?? "")`);
  },
  "code-formatter": async () => {
    await set("#cf-input", "const a={b:1,c:[1,2]};function f(x){return x*2}");
    await waitFor(`/const a = \\{ b: 1, c: \\[1, 2\\] \\};/.test(document.querySelector("#cf-output")?.value ?? "")`, 20000);
  },
  "color-tools": async () => {
    await set("#ct-input", "rebeccapurple");
    await sleep(200);
    const hex = await text('#ct-conversions code[data-label="HEX"]'), ratio = await text("#ct-ratio");
    assert(/#663399/i.test(hex) && /\d/.test(ratio), `${hex} / ${ratio}`);
  },
  "exif-viewer": async () => {
    await drop(join(FX, "p2b", "Urlaub Berlin [exif].jpg"));
    // ExifTool-based viewer/editor (Changes.md round): summary rows are keyed by their label
    await waitFor(`!!document.querySelector('#exif-summary td[data-key="Camera / device"]')?.innerText.trim()`, 20000);
    const lat = await text('#exif-gps [data-key="Latitude"]');
    assert(/52\.52/.test(lat) && (await ev(`!!document.querySelector("#exif-privacy")`)), `lat ${lat}`);
  },
  "sqlite-viewer": async () => {
    await drop(join(FX, "p2b", "Kunden & Bestellungen.sqlite"));
    await waitFor(`document.querySelectorAll("#sq-tables button").length >= 2`);
    await waitFor(`document.querySelectorAll("#sq-grid tbody tr").length > 10`);
    await click("#sq-tab-sql");
    await sleep(150);
    await set("#sq-sql", "DELETE FROM sqlite_master");
    await click("#sq-run");
    await waitFor(`/read-only|only/i.test(document.querySelector("#sq-error")?.innerText ?? "")`);
    await set("#sq-sql", "SELECT 6*7 AS answer");
    await click("#sq-run");
    await waitFor(`/42/.test(document.querySelector("#sq-result")?.innerText ?? "")`);
  },
  "tag-editor": async () => {
    await drop(join(FX, "p2b media", "Song – Künstler A.mp3"));
    await waitFor(`document.querySelector("#tag-title")?.value === "Alter Titel"`);
    await set("#tag-title", "Neuer Titel – Grüße");
    await set("#tag-date", "2026");
    await click("#tag-save");
    const job = await ev(`(async () => { for (let i = 0; i < 100; i++) { const j = window.__kit.jobs.at(-1); if (j && j.toolId === "tag-editor" && j.status !== "running") return JSON.parse(JSON.stringify(j)); await new Promise(r => setTimeout(r, 150)); } return null; })()`);
    assert(job?.status === "done" && job.outputs.length === 1, J(job));
    const t = ffTags(job.outputs[0]);
    const tags = Object.fromEntries(Object.entries(t.format.tags ?? {}).map(([a, b]) => [a.toLowerCase(), b]));
    const cover = t.streams.some((s) => s.disposition?.attached_pic);
    assert(tags.title === "Neuer Titel – Grüße" && tags.artist === "Künstler A" && tags.date === "2026" && cover, J({ tags, cover }));
  },
  "youtube-subtitles": async () => {
    await set("#url", "https://www.youtube.com/watch?v=jNQXAC9IVRw");
    await ev(`(() => { const st = window.__kit.state.toolStates["youtube-subtitles"]; st.opts.langs = "en"; st.opts.auto = true; st.opts.sformat = "txt"; return true; })()`);
    await waitFor(`[...document.querySelectorAll("main button")].some((b) => /Get subtitles/.test(b.textContent) && !b.disabled)`);
    await ev(`[...document.querySelectorAll("main button")].find((b) => /Get subtitles/.test(b.textContent)).click(), true`);
    const job = await ev(`(async () => { await new Promise(r => setTimeout(r, 500)); for (let i = 0; i < 400; i++) { const j = window.__kit.jobs.at(-1); if (j && j.toolId === "youtube-subtitles" && j.status !== "running") return JSON.parse(JSON.stringify(j)); await new Promise(r => setTimeout(r, 200)); } return null; })()`);
    assert(job?.status === "done" && job.outputs.some((o) => o.endsWith(".txt") && existsSync(o)), J(job));
  },
  "youtube-thumbnail": async () => {
    await set("#url", "https://www.youtube.com/watch?v=jNQXAC9IVRw");
    await waitFor(`[...document.querySelectorAll("main button")].some((b) => /Get thumbnail/.test(b.textContent) && !b.disabled)`);
    await ev(`[...document.querySelectorAll("main button")].find((b) => /Get thumbnail/.test(b.textContent)).click(), true`);
    const job = await ev(`(async () => { await new Promise(r => setTimeout(r, 500)); for (let i = 0; i < 300; i++) { const j = window.__kit.jobs.at(-1); if (j && j.toolId === "youtube-thumbnail" && j.status !== "running") return JSON.parse(JSON.stringify(j)); await new Promise(r => setTimeout(r, 200)); } return null; })()`);
    assert(job?.status === "done" && job.outputs.some((o) => /\.jpg$/.test(o) && existsSync(o)), J(job));
  },
};

let pass = 0, fail = 0;
try {
  for (const [id, fn] of Object.entries(tests)) {
    if (only && !id.includes(only)) continue;
    const t0 = Date.now();
    try {
      await open(id);
      await fn();
      if (process.env.SHOTS) { await sleep(300); await k.screenshot(join(process.env.SHOTS, `${id}.png`)); }
      const errs = await errorToasts();
      assert(!/error|failed|cannot|undefined/i.test(errs), `error toast: ${errs}`);
      pass++;
      console.log(`PASS ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${id}`);
    } catch (e) {
      fail++;
      console.log(`FAIL ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${id}\n      ${e.message.slice(0, 600)}`);
    }
  }
} finally {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await restoreSettings(k, prev);
  k.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
