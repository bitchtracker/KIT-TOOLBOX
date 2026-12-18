// Screenshots of the Phase 2C screens. Usage: node scripts/p2c-shots.mjs <outdir>
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";

const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
async function shot(id, name, prep, wait = 600) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(400);
  if (prep) await prep();
  await sleep(wait);
  await k.screenshot(join(OUT, `${name}.png`));
  console.log(join(OUT, `${name}.png`));
}
// Screenshot tool: shown in its idle state only. Pressing "Capture" would grab the user's real
// screen into the walkthrough image, so the capture itself is covered by p2c-test (which deletes it).
await shot("screenshot", "01-screenshot");
await shot("record-screen", "02-record-screen");
await shot("record-audio", "03-record-audio", null, 1500);
await shot("webpage-to-pdf", "04-webpage");
await shot("coordinate-picker", "05-coords", async () => {
  await ev(`(() => { const el = document.querySelector("#geo-manual"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "48.137154, 11.576124"); el.dispatchEvent(new Event("input", { bubbles: true })); [...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === "Go").click(); return true; })()`);
}, 3500);
await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
k.close();
