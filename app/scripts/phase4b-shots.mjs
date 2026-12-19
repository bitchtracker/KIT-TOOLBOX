// Review screenshots for Phase 4B (no screen capture). Saves into test/shots/phase4b/.
// Usage: node scripts/phase4b-shots.mjs   (needs `tauri dev` with remote debugging on 9333)
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FX = join(ROOT, "test", "fixtures");
const SHOTS = join(ROOT, "test", "shots", "phase4b");
mkdirSync(SHOTS, { recursive: true });
const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const saved = await ev(`localStorage.getItem("kit.settings.v1")`);
async function shot(name) { await k.screenshot(join(SHOTS, name)); console.log("saved", name); }
async function waitFor(expr, ms = 60000, what = expr) {
  const t0 = Date.now();
  for (;;) {
    if (await ev(expr)) return;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(200);
  }
}
async function openWith(id, file) {
  await ev(`(async () => {
    const s = window.__kit.state;
    s.nav.view = "home";
    s.openTool(${J(id)});
    const t = window.__kit.toolById(${J(id)});
    const st = s.toolState(t);
    st.files = [];
    st.opts = s.defaultsFor(t);
    st.jobId = "";
    const files = await window.__kit.backend.expandPaths([${J(file)}]);
    s.addFiles(t, files);
    return true;
  })()`);
}
async function clearTool(id) {
  await ev(`(() => {
    const t = window.__kit.toolById(${J(id)});
    const st = window.__kit.state.toolState(t);
    st.files = [];
    st.opts = window.__kit.state.defaultsFor(t);
    return true;
  })()`);
}

try {
  // 1. Settings → Video: detected encoders (scroll the Video section into view)
  await ev(`(() => { window.__kit.state.nav.view = "settings"; return true; })()`);
  await waitFor(`!!document.querySelector("#video-encoder")`, 15000, "video encoder setting");
  await waitFor(`!document.querySelector("#redetect-encoders")?.disabled`, 40000, "encoder detection");
  await ev(`document.querySelector("#video-encoder")?.closest("section")?.scrollIntoView({ block: "center" })`);
  await sleep(300);
  await shot("01-settings-video-encoder.png");

  // 2. Compress Video: live before/after sample + size estimate
  await openWith("compress-video", join(FX, "video1.mp4"));
  await waitFor(`!!document.querySelector(".vcmp .stats") && !document.querySelector(".vcmp .stats").textContent.includes("updating")`, 90000, "compress video preview");
  await sleep(400);
  await shot("02-compress-video-preview.png");

  // 3. Same tool in Target size mode (predicted quality)
  await ev(`(() => { const st = window.__kit.state.toolState(window.__kit.toolById("compress-video")); st.opts.mode = "size"; return true; })()`);
  await waitFor(`(document.querySelector(".vcmp .stats")?.textContent ?? "").includes("predicted quality")`, 90000, "target-size preview");
  await sleep(300);
  await shot("03-compress-video-target-size-preview.png");
  await clearTool("compress-video");

  // 4. Compress Images: split compare + exact output size
  await openWith("compress-images", join(FX, "photo-rotated.jpg"));
  await waitFor(`!!document.querySelector(".cmp-preview .stats") && !document.querySelector(".cmp-preview .stats").textContent.includes("updating")`, 60000, "image preview");
  await sleep(300);
  await shot("04-compress-images-preview.png");
  await clearTool("compress-images");

  // 5. Image Adjust: preview after a look change
  await openWith("adjust-image", join(FX, "photo-rotated.jpg"));
  await waitFor(`!!document.querySelector(".prev .hint")`, 15000, "adjust hint");
  await ev(`(() => { const st = window.__kit.state.toolState(window.__kit.toolById("adjust-image")); st.opts.look = "sepia"; return true; })()`);
  await waitFor(`!!document.querySelector(".cmp-preview .stats") && !document.querySelector(".cmp-preview .stats").textContent.includes("updating")`, 45000, "adjust preview");
  await sleep(300);
  await shot("05-adjust-image-preview.png");
  await clearTool("adjust-image");

  // 6. Compress PDF: page before/after + estimated total
  await openWith("compress-pdf", join(FX, "doc.pdf"));
  await waitFor(`!!document.querySelector(".cmp-preview .stats") && !document.querySelector(".cmp-preview .stats").textContent.includes("updating")`, 60000, "pdf preview");
  await sleep(300);
  await shot("06-compress-pdf-preview.png");
  await clearTool("compress-pdf");

  // 7. Stabilize Video: synced sample compare
  await openWith("stabilize-video", join(FX, "p2b media", "Wackel Video (shaky).mp4"));
  await waitFor(`!!document.querySelector(".vcmp .stats") && !document.querySelector(".vcmp .stats").textContent.includes("updating")`, 120000, "stabilize preview");
  await sleep(400);
  await shot("07-stabilize-video-preview.png");
  await clearTool("stabilize-video");

  // 8. Song Identifier: Link tab with a checked link (metadata only, no recognition call)
  await ev(`(() => { window.__kit.state.openTool("song-identifier"); return true; })()`);
  await sleep(300);
  await ev(`document.querySelector("#songid-tab-link")?.click()`);
  await sleep(200);
  await ev(`(() => {
    const inp = document.querySelector("#songid-link-url");
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(inp, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await ev(`document.querySelector("#songid-link-check")?.click()`);
  await waitFor(`!!document.querySelector("#songid-link-meta") || !!document.querySelector("#songid-link-error")`, 45000, "link metadata");
  await sleep(400);
  await shot("08-song-identifier-link.png");
  await ev(`document.querySelector("#songid-link-reset")?.click()`);
  await sleep(150);
} finally {
  await ev(`(() => {
    const v = ${J(saved)};
    if (v === null) localStorage.removeItem("kit.settings.v1");
    else localStorage.setItem("kit.settings.v1", v);
    const s = window.__kit.state.settings;
    if (v) Object.assign(s, JSON.parse(v));
    window.__kit.state.nav.view = "home";
    return true;
  })()`);
  await sleep(100);
  await ev(`window.__kit.state.saveSettings()`);
  k.close();
}
