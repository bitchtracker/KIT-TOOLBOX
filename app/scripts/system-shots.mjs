// Review screenshots for the Phase 3 system tools (no screen capture, no state changes).
// Usage: node scripts/system-shots.mjs  → test/shots/system/*.png
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SHOTS = join(ROOT, "test", "shots", "system");
mkdirSync(SHOTS, { recursive: true });
const WORK = join(ROOT, "test", "out", "system-shots");
mkdirSync(WORK, { recursive: true });
writeFileSync(join(WORK, "downloaded.zip"), "x");
writeFileSync(join(WORK, "downloaded.zip:Zone.Identifier"), "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/files/downloaded.zip\r\n");

const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(id) {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(80);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(500);
}
const shot = (name) => k.screenshot(join(SHOTS, name));

await open("keep-awake");
await sleep(300);
await shot("01-keep-awake.png");

await open("presentation-mode");
await sleep(300);
await shot("02-presentation-mode.png");

await open("clean-keyboard");
await sleep(300);
await shot("03-clean-keyboard.png");

await open("dead-pixel-test");
await sleep(500);
await shot("04-dead-pixel-test.png");

await open("wifi-passwords");
await sleep(900);
await ev(`(() => { const b = document.querySelector("[data-wifi-qr]"); if (b) b.click(); return true; })()`);
await sleep(800);
await shot("05-wifi-passwords.png");

await open("storage-explorer");
await ev(`(() => { const i = [...document.querySelectorAll("main input")].find((x) => x.placeholder && x.placeholder.startsWith("Folder to scan")); if (i) { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ${J(WORK)}); i.dispatchEvent(new Event("input", { bubbles: true })); } return true; })()`);
await sleep(200);
await ev(`(() => { document.querySelector("#se-scan")?.click(); return true; })()`);
for (let i = 0; i < 60; i++) { if (await ev(`!!document.querySelector("main svg.treemap")`)) break; await sleep(200); }
await sleep(500);
await shot("06-storage-explorer.png");

await open("disk-speed-test");
await sleep(700);
await shot("07-disk-speed-test.png");

await open("network-speed-test");
await sleep(500);
await shot("08-network-speed-test.png");

await open("clipboard-history");
await sleep(500);
await shot("09-clipboard-history.png");

await open("startup-items");
await sleep(900);
await shot("10-startup-items.png");

await open("eject-drives");
await sleep(500);
await shot("11-eject-drives.png");

await open("uninstall-app");
await sleep(900);
await shot("12-uninstall-app.png");

await open("unblock-file");
await ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${J(WORK)}] } })); return true; })()`);
await sleep(700);
await shot("13-unblock-file.png");

await open("windows-tweaks");
await sleep(500);
await shot("14-windows-tweaks.png");

await open("display-control");
await sleep(1200);
await shot("15-display-control.png");

await open("mouse-settings");
await sleep(700);
await shot("16-mouse-settings.png");

await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
k.close();
console.log("Screenshots:", SHOTS);
