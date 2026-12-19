// Ad-hoc: open a tool, drop a file into it, screenshot. Usage: node scripts/shot-tool.mjs <tool-id> <file> <out.png>
import { connect } from "./cdp.mjs";
const [id, file, out] = process.argv.slice(2);
const k = await connect();
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await k.evaluate(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
await sleep(80);
await k.evaluate(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
await sleep(300);
if (file) {
  await k.evaluate(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${J(file)}] } })); return true; })()`);
  await sleep(1200);
}
await k.screenshot(out);
console.log(out);
k.close();
