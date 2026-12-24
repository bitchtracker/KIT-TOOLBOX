// Phase 4B checks: GPU encoder setting/detection, per-tool encoder override and progress note,
// live previews for Compress Video, Compress Images, Image Adjust, Compress PDF and Stabilize Video,
// and the video size estimate within ±15 % on a typical clip.
// Needs `tauri dev` with --remote-debugging-port=9333.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out");
const FX = join(ROOT, "test", "fixtures");
const FF = join(ROOT, "src-tauri", "bin", "ffmpeg.exe");
const FFPROBE = join(ROOT, "src-tauri", "bin", "ffprobe.exe");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
mkdirSync(OUT, { recursive: true });

// typical 45 s clip for the estimate check (no audio)
const TYPICAL = join(OUT, "phase4b-typical.mp4");
if (!existsSync(TYPICAL)) execFileSync(FF, ["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=960x540:r=30:d=45", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", TYPICAL]);

const k = await connect();
const ev = k.evaluate;
const prev = await useTestSettings(k, OUT);
const results = [];
let detected = [];

async function waitFor(expr, ms = 45000, what = expr) {
  const t0 = Date.now();
  for (;;) {
    const v = await ev(expr);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(150);
  }
}
async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log(`FAIL ${name}: ${e.message}`);
    await k.screenshot(join(OUT, `phase4b-fail-${name.replace(/[^a-z0-9]+/gi, "-")}.png`)).catch(() => {});
  }
}
async function openWith(id, file) {
  await ev(`(async () => { const s = window.__kit.state; s.nav.view = "home"; s.openTool(${J(id)}); const t = window.__kit.toolById(${J(id)}); const st = s.toolState(t); st.files = []; st.opts = s.defaultsFor(t); st.jobId = ""; const files = await window.__kit.backend.expandPaths([${J(file)}]); s.addFiles(t, files); return true; })()`);
}
async function runJob(id, file, over) {
  return ev(`(async () => {
    const k = window.__kit;
    const t = k.toolById(${J(id)});
    const files = await k.backend.expandPaths([${J(file)}]);
    const opts = { ...k.state.defaultsFor(t), ...${J(over ?? {})} };
    const job = k.startJob(t, files, opts);
    while (job.status === "running") await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 500)); // the output size is added just after the status flips
    return JSON.parse(JSON.stringify(job));
  })()`);
}
async function clearTool(id) {
  await ev(`(() => { const t = window.__kit.toolById(${J(id)}); const st = window.__kit.state.toolState(t); st.files = []; st.opts = window.__kit.state.defaultsFor(t); return true; })()`);
}

try {
  await test("Settings → Video: detected encoders, Re-detect, CPU only override", async () => {
    await ev(`(() => { window.__kit.state.nav.view = "settings"; return true; })()`);
    await waitFor(`!!document.querySelector("#video-encoder")`, 10000, "Video encoder setting");
    await waitFor(`!document.querySelector("#redetect-encoders")?.disabled`, 30000, "detection finished");
    const opts = await ev(`[...document.querySelectorAll("#video-encoder option")].map(o => o.value)`);
    detected = JSON.parse(await ev(`(async () => JSON.stringify((await import('/src/lib/encoder.svelte.ts')).encoderState.info?.encoders ?? []))()`));
    assert(opts.includes("auto") && opts.includes("cpu"), `choices ${J(opts)}`);
    const text = await ev(`document.querySelector("#video-encoder")?.closest("section")?.innerText ?? ""`);
    if (detected.length) {
      for (const e of detected) assert(opts.includes(e.id), `detected encoder ${e.id} in choices`);
      assert(/Detected:/.test(text) && /NVIDIA|Intel|AMD/.test(text), `detected text: ${text}`);
    } else {
      assert(/No GPU encoder found/.test(text), `CPU-only text: ${text}`);
    }
    const before = await ev(`(async () => (await import('/src/lib/encoder.svelte.ts')).encoderState.info?.tested_at ?? 0)()`);
    await ev(`(() => { document.querySelector("#redetect-encoders").click(); return true; })()`);
    await waitFor(`!document.querySelector("#redetect-encoders")?.disabled`, 30000, "re-detect finished");
    const after = await ev(`(async () => (await import('/src/lib/encoder.svelte.ts')).encoderState.info?.tested_at ?? 0)()`);
    assert(after >= before, "re-detect refreshed results");
    // switch to CPU only
    await ev(`(() => { const s = document.querySelector("#video-encoder"); s.value = "cpu"; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await sleep(150);
    assert(await ev(`window.__kit.state.settings.videoEncoder === "cpu"`), "CPU only saved");
    // Auto again
    await ev(`(() => { const s = document.querySelector("#video-encoder"); s.value = "auto"; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await sleep(100);
    assert(await ev(`window.__kit.state.settings.videoEncoder === "auto"`), "Auto restored");
  });

  await test("GPU encode is used by Auto and shown in the job", async () => {
    await ev(`(() => { window.__kit.state.settings.videoEncoder = "auto"; window.__kit.state.saveSettings(); return true; })()`);
    const job = await runJob("compress-video", join(FX, "video1.mp4"), {});
    assert(job.status === "done" && job.outputs.length === 1, `job ${job.status} ${job.error}`);
    const note = job.notes.join(" | ");
    if (!detected.length) detected = JSON.parse(await ev(`(async () => JSON.stringify((await import('/src/lib/encoder.svelte.ts')).encoderState.info?.encoders ?? []))()`));
    if (detected.length) assert(/Encoder: NVIDIA NVENC H\.264|Encoder: .*(Quick Sync|AMF)/.test(note), `GPU note: ${note}`);
    else assert(/Encoder: CPU \(x264\)/.test(note), `CPU note: ${note}`);
    const p = JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height", "-of", "json", job.outputs[0]], { encoding: "utf8" })).streams[0];
    assert(p.codec_name === "h264" && p.width === 640 && p.height === 360, `output ${J(p)}`);
  });

  await test("per-tool Encoder override (CPU only) and Settings CPU only", async () => {
    let job = await runJob("compress-video", join(FX, "video1.mp4"), { encoder: "cpu" });
    assert(job.status === "done", `job ${job.status}`);
    assert(/Encoder: CPU \(x264\)/.test(job.notes.join(" | ")), `override note: ${job.notes.join(" | ")}`);
    await ev(`(() => { window.__kit.state.settings.videoEncoder = "cpu"; window.__kit.state.saveSettings(); return true; })()`);
    job = await runJob("compress-video", join(FX, "video1.mp4"), {});
    assert(job.status === "done", `job ${job.status}`);
    assert(/Encoder: CPU \(x264\)/.test(job.notes.join(" | ")), `settings CPU note: ${job.notes.join(" | ")}`);
    await ev(`(() => { window.__kit.state.settings.videoEncoder = "auto"; window.__kit.state.saveSettings(); return true; })()`);
  });

  await test("per-tool Encoder dropdown appears in video tool options", async () => {
    if (!detected.length) {
      console.log("   (no GPU encoder detected; dropdown stays hidden to keep CPU-only UI unchanged)");
      return;
    }
    await openWith("compress-video", join(FX, "video1.mp4"));
    await waitFor(`[...document.querySelectorAll("main label, main .opt")].some(x => /Encoder/.test(x.textContent ?? ""))`, 10000, "encoder option");
    const opts = await ev(`(() => { const s = [...document.querySelectorAll("main select")].find(x => x.closest("label")?.textContent?.includes("Encoder")); return s ? [...s.options].map(o => o.value) : []; })()`);
    assert(opts.includes("settings") && opts.includes("cpu") && opts.some((v) => detected.some((e) => e.id === v)), `override choices ${J(opts)}`);
    await clearTool("compress-video");
  });

  await test("Compress Video preview: split compare, synced videos, estimate + target-size quality", async () => {
    await openWith("compress-video", join(FX, "video1.mp4"));
    await waitFor(`!!document.querySelector(".vcmp") && !!document.querySelector(".vcmp .stats") && !document.querySelector(".vcmp .stats").textContent.includes("updating")`, 60000, "compress preview");
    await waitFor(`[...document.querySelectorAll(".vcmp video")].length === 2 && [...document.querySelectorAll(".vcmp video")].every(v => v.readyState >= 1)`, 30000, "preview videos");
    const stats = await ev(`document.querySelector(".vcmp .stats")?.textContent ?? ""`);
    assert(/Output size|Estimated size/.test(stats) && /Encoder:/.test(stats), `stats ${stats}`);
    assert(await ev(`!!document.querySelector("#vcmp-play") && !!document.querySelector("#vcmp-fwd") && !!document.querySelector(".vcmp .divider")`), "playback + frame controls + divider");
    await ev(`(() => { const s = window.__kit.state.toolState(window.__kit.toolById("compress-video")); s.opts.mode = "size"; return true; })()`);
    await waitFor(`document.querySelector(".vcmp .stats")?.textContent.includes("Target") && document.querySelector(".vcmp .stats")?.textContent.includes("predicted quality")`, 60000, "target-size preview");
    const stats2 = await ev(`document.querySelector(".vcmp .stats")?.textContent ?? ""`);
    assert(/predicted quality/.test(stats2) && /Encoder:/.test(stats2), `target stats ${stats2}`);
    await k.screenshot(join(OUT, "phase4b-preview-video.png"));
    await clearTool("compress-video");
  });

  await test("Compress Images preview: split/side/100% + exact size", async () => {
    await openWith("compress-images", join(FX, "photo-rotated.jpg"));
    await waitFor(`!!document.querySelector(".cmp-preview .stats") && !document.querySelector(".cmp-preview .stats").textContent.includes("updating")`, 60000, "image preview");
    const stats = await ev(`document.querySelector(".cmp-preview .stats")?.textContent ?? ""`);
    assert(/1200 × 1600/.test(stats) && /Output /.test(stats) && /smaller/.test(stats), `stats ${stats}`);
    assert(await ev(`!!document.querySelector(".cmp-preview .divider")`), "split divider");
    await ev(`(() => { [...document.querySelectorAll(".cmp-preview .seg button")].find(b => /Side by side/.test(b.textContent))?.click(); return true; })()`);
    await waitFor(`!!document.querySelector(".cmp-preview .side")`, 5000, "side-by-side");
    await ev(`(() => { [...document.querySelectorAll(".cmp-preview button")].find(b => b.textContent.trim() === "100%")?.click(); return true; })()`);
    await waitFor(`!!document.querySelector(".cmp-preview .viewport.zoomed")`, 5000, "100% zoom");
    await k.screenshot(join(OUT, "phase4b-preview-images.png"));
    await clearTool("compress-images");
  });

  await test("Image Adjust preview: hint until changed, then exact size", async () => {
    await openWith("adjust-image", join(FX, "photo-rotated.jpg"));
    await waitFor(`!!document.querySelector(".prev .hint")`, 15000, "adjust hint");
    await ev(`(() => { const st = window.__kit.state.toolState(window.__kit.toolById("adjust-image")); st.opts.look = "sepia"; return true; })()`);
    await waitFor(`!!document.querySelector(".cmp-preview .stats") && !document.querySelector(".cmp-preview .stats").textContent.includes("updating")`, 45000, "adjust preview");
    const stats = await ev(`document.querySelector(".cmp-preview .stats")?.textContent ?? ""`);
    assert(/Output /.test(stats), `stats ${stats}`);
    await k.screenshot(join(OUT, "phase4b-preview-adjust.png"));
    await clearTool("adjust-image");
  });

  await test("Compress PDF preview: page 1 before/after + estimated total", async () => {
    await openWith("compress-pdf", join(FX, "doc.pdf"));
    await waitFor(`!!document.querySelector("#pvp-page") && !!document.querySelector(".cmp-preview .stats") && !document.querySelector(".cmp-preview .stats").textContent.includes("updating")`, 60000, "pdf preview");
    const stats = await ev(`document.querySelector(".cmp-preview .stats")?.textContent ?? ""`);
    assert(/Estimated total:/.test(stats) && /page 1 of 2/.test(stats), `stats ${stats}`);
    assert(await ev(`!!document.querySelector(".cmp-preview .divider")`), "split divider");
    await k.screenshot(join(OUT, "phase4b-preview-pdf.png"));
    await clearTool("compress-pdf");
  });

  await test("Stabilize Video preview: progress stage, sample compare, cached analysis", async () => {
    await openWith("stabilize-video", join(FX, "p2b media", "Wackel Video (shaky).mp4"));
    await waitFor(`!!document.querySelector(".vcmp .stats") && !document.querySelector(".vcmp .stats").textContent.includes("updating")`, 90000, "stabilize preview");
    const stats = await ev(`document.querySelector(".vcmp .stats")?.textContent ?? ""`);
    assert(/Sample 5\.0 s/.test(stats) && /Encoder:/.test(stats), `stats ${stats}`);
    // changing "moving edges" re-renders using the cached analysis
    const t0 = Date.now();
    await ev(`(() => { const st = window.__kit.state.toolState(window.__kit.toolById("stabilize-video")); st.opts.edges = "black"; return true; })()`);
    await waitFor(`document.querySelector(".vcmp .stats")?.textContent.includes("Encoder:") && !document.querySelector(".vcmp .stats")?.textContent.includes("updating") && !document.querySelector("#stab-stage")`, 60000, "stabilize re-render");
    assert(Date.now() - t0 < 30000, "cached analysis renders quickly");
    await k.screenshot(join(OUT, "phase4b-preview-stabilize.png"));
    await clearTool("stabilize-video");
  });

  await test("video size estimate within ±15 % on a 45 s clip", async () => {
    await openWith("compress-video", TYPICAL);
    await waitFor(`!!document.querySelector(".vcmp .stats") && /Estimated size:/.test(document.querySelector(".vcmp .stats")?.textContent ?? "")`, 90000, "typical preview estimate");
    const stats = await ev(`document.querySelector(".vcmp .stats")?.textContent ?? ""`);
    const m = /Estimated size: ([\d.]+) (KB|MB)/.exec(stats);
    assert(m, `no estimate in ${stats}`);
    const estBytes = Number(m[1]) * (m[2] === "MB" ? 1e6 : 1e3);
    await clearTool("compress-video");
    const job = await runJob("compress-video", TYPICAL, {});
    assert(job.status === "done" && job.outBytes > 0, `job ${job.status} ${job.error}`);
    const ratio = Math.abs(estBytes - job.outBytes) / job.outBytes;
    console.log(`   estimate ${(estBytes / 1e6).toFixed(2)} MB vs actual ${(job.outBytes / 1e6).toFixed(2)} MB (${(ratio * 100).toFixed(1)} %)`);
    assert(ratio <= 0.15, `estimate off by ${(ratio * 100).toFixed(1)}%`);
  });
} finally {
  await restoreSettings(k, prev);
  k.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
for (const f of failed) console.log("FAIL", f.name, "-", f.err);
process.exit(failed.length ? 1 : 0);
