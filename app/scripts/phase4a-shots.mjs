// Review screenshots for Phase 4A (no screen capture). Saves into test/shots/phase4a/.
// Usage: node scripts/phase4a-shots.mjs   (needs `tauri dev` with remote debugging on 9333)
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SHOTS = join(ROOT, "test", "shots", "phase4a");
mkdirSync(SHOTS, { recursive: true });
const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const saved = await ev(`localStorage.getItem("kit.settings.v1")`);
async function shot(name) { await k.screenshot(join(SHOTS, name)); console.log("saved", name); }

try {
  // 1. Home cards with the shared network pill (optional and required examples)
  await ev(`(() => { const k = window.__kit; const s = k.state.settings; s.favorites = []; s.recent = []; s.toolOptions = {}; k.state.nav.view = "home"; k.state.nav.cat = "All"; k.state.nav.query = "web"; return true; })()`);
  await sleep(300);
  await shot("01-home-network-pill.png");

  // 2. Empty palette: Favorites + Recents sections, stars and globe icons
  await ev(`(() => { const k = window.__kit; const s = k.state.settings; s.favorites = ["screenshot", "compress-video", "color-tools"]; s.recent = ["compress-video", "screenshot", "color-tools", "json-formatter"]; s.toolOptions = {}; k.state.nav.query = ""; k.state.ui.palette = true; return true; })()`);
  await sleep(300);
  await shot("02-palette-favorites-recents.png");

  // 3. Typo-tolerant palette search / old tool name
  await ev(`(() => { const inp = document.querySelector("dialog[open] input"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(inp, "comprss vidoe"); inp.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await sleep(300);
  await shot("03-palette-typo-search.png");
  await ev(`window.__kit.state.ui.palette = false`);

  // 4. Screenshot: an existing image opened for annotation (shared MarkupEditor)
  await ev(`(() => { window.__kit.state.openTool("screenshot"); return true; })()`);
  await sleep(300);
  await ev(`window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${J(join(ROOT, "test", "fixtures", "photo-rotated.jpg"))}] } }))`);
  await sleep(900);
  await shot("04-screenshot-annotate-existing-image.png");

  // 5. Color Tools: screen eyedropper + history
  await ev(`(() => { window.__kit.state.openTool("color-tools"); return true; })()`);
  await sleep(400);
  await shot("05-color-tools-eyedropper.png");

  // 6. Compress Video: Quality / Target size mode
  await ev(`(() => { const k = window.__kit; k.state.openTool("compress-video"); const st = k.state.toolState(k.toolById("compress-video")); st.opts.mode = "size"; return true; })()`);
  await sleep(400);
  await shot("06-compress-video-target-size.png");

  // 7. Keybinds page (the global hotkey recorder moved here in Phase 5B)
  await ev(`(() => { window.__kit.state.nav.view = "keybinds"; return true; })()`);
  await sleep(500);
  await ev(`document.querySelector('[data-kb="hotkey.palette"]')?.scrollIntoView({ block: "center" })`);
  await sleep(200);
  await shot("07-settings-global-hotkey.png");

  // 8. Offline notice on a required tool
  await ev(`(() => { window.__kit.state.openTool("download-video"); return true; })()`);
  await sleep(300);
  await ev(`window.dispatchEvent(new Event("offline"))`);
  await sleep(250);
  await shot("08-offline-required-tool.png");
  await ev(`window.dispatchEvent(new Event("online"))`);
} finally {
  await ev(`(() => { const v = ${J(saved)}; if (v === null) localStorage.removeItem("kit.settings.v1"); else localStorage.setItem("kit.settings.v1", v); const s = window.__kit.state.settings; if (v) Object.assign(s, JSON.parse(v)); window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(100);
  await ev(`window.__kit.state.saveSettings()`);
  k.close();
}
