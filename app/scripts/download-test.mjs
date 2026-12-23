// Real download test through the UI (needs internet). Downloads a 19-second public video twice:
// once as 720p MP4 and once as audio-only MP3. Results go to test/out.
import { join, resolve } from "node:path";
import { connect, requireOnline } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out");
const URL_ = "https://www.youtube.com/watch?v=jNQXAC9IVRw";

requireOnline("download-test"); // downloads from real video sites
const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (expr, ms = 15000) => {
  for (let t = 0; t < ms; t += 100) {
    if (await ev(expr)) return;
    await sleep(100);
  }
  const dump = await ev(`JSON.stringify({ view: window.__kit.state.nav.view, tool: window.__kit.state.nav.toolId, main: document.querySelector("main")?.innerText.slice(0, 300) })`);
  throw new Error(`timeout waiting for ${expr}\n  page: ${dump}`);
};
const clickButton = (label) =>
  ev(`(() => { const b = [...document.querySelectorAll("main button")].find(b => b.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);

// Remember the real output folder (falling back to the default if it's not a valid absolute path).
const prev = await ev(`(async () => {
  const s = window.__kit.state.settings;
  const valid = /^[A-Za-z]:[\\\\/]/.test(s.outputRoot) && !/[\\\\/]test[\\\\/]out$/.test(s.outputRoot);
  const p = valid ? s.outputRoot : await window.__kit.backend.defaultOutputRoot();
  s.outputRoot = ${JSON.stringify(OUT)};
  return p;
})()`);
const restore = () => ev(`(() => { window.__kit.state.settings.outputRoot = ${JSON.stringify(prev)}; window.__kit.state.saveSettings(); return true; })()`);

let ok = true;
try {
  for (const quality of ["720p", "Audio only"]) {
    await ev(`(() => { const st = window.__kit.state; st.nav.view = "home"; if (st.toolStates["download-video"]) st.toolStates["download-video"].jobId = ""; return true; })()`);
    await sleep(150);
    await ev(`(() => { window.__kit.state.openTool("download-video"); return true; })()`);
    await waitFor(`!!document.querySelector("#url")`);
    await ev(`(() => { const el = document.querySelector("#url"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, ${JSON.stringify(URL_)}); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
    await waitFor(`[...document.querySelectorAll("main button")].some(b => b.textContent.trim() === "Check link" && !b.disabled)`);
    await clickButton("Check link");
    await waitFor(`!!document.querySelector("main .panel.flex h2") || !!document.querySelector("main .err")`, 60000);
    console.log("info:", await ev(`(document.querySelector("main .panel.flex h2")?.textContent ?? "") + " | " + (document.querySelector("main .panel.flex small")?.textContent ?? "") + (document.querySelector("main .err")?.textContent ?? "")`));
    await clickButton(quality);
    await sleep(100);
    if (quality === "720p") await k.screenshot(join(ROOT, "test", "download.png"));
    const before = await ev(`window.__kit.jobs.length`);
    await clickButton("Download");
    await waitFor(`window.__kit.jobs.length > ${before}`);
    await waitFor(`window.__kit.jobs.at(-1).status !== "running"`, 180000);
    const j = await ev(`JSON.parse(JSON.stringify(window.__kit.jobs.at(-1)))`);
    console.log(quality, "→", j.status, j.error ?? "", j.outputs);
    if (j.status !== "done" || !j.outputs.length) ok = false;
  }
} catch (e) {
  ok = false;
  console.log("ERROR", e.message);
} finally {
  await restore();
  k.close();
}
process.exit(ok ? 0 : 1);
