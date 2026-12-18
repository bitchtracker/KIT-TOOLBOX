// Screenshots of the Phase 2 screens for a visual check. Usage: node scripts/p2-shots.mjs <outdir>
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = process.argv[2] ?? join(ROOT, "test", "shots-p2");
mkdirSync(OUT, { recursive: true });
const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const set = (sel, v) => ev(`(() => { const el = document.querySelector(${J(sel)}); const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${J(v)}); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
async function shot(id, name, prep) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(300);
  if (prep) await prep();
  await sleep(250);
  const p = join(OUT, `${name}.png`);
  await k.screenshot(p);
  console.log(p);
}
await ev(`(() => { window.__kit.state.nav.view = "home"; window.__kit.state.nav.cat = "Developer"; return true; })()`);
await sleep(300);
await k.screenshot(join(OUT, "00-home-developer.png"));
console.log(join(OUT, "00-home-developer.png"));
await shot("watermark-video", "01-watermark-video", async () => {
  await ev(`(() => { const t = window.__kit.toolById("watermark-video"); const st = window.__kit.state.toolStates[t.id]; return true; })()`);
});
await shot("regex-tester", "02-regex");
await shot("text-diff", "03-diff", async () => { await set("#diff-a", "Kit is a file toolbox.\nIt runs offline.\nAll tools are free."); await set("#diff-b", "Kit is a free file toolbox.\nIt runs offline.\nAll tools are open source."); });
await shot("password-generator", "04-password");
await shot("clean-links", "05-clean-links", async () => set("#cl-input", "https://www.amazon.de/Tolles-Produkt/dp/B0ABCDEFGH/ref=sr_1_1?keywords=x&qid=1 https://youtu.be/abc123?si=XYZ&t=42"));
await shot("unicode-inspector", "06-unicode");
await shot("timestamp", "07-timestamp");
await shot("jwt-decoder", "08-jwt");
k.close();
