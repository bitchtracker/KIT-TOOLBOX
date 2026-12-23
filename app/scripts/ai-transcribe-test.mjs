// Phase 4D 4.1 Transcribe against `tauri dev` (CDP 9333): a REAL whisper.cpp run (CPU engine pack + whisper-tiny, downloaded on first use),
// valid SRT/VTT/JSON, click-to-play, cancel, hand-offs, and the cloud engine against a loopback mock (no real key, no real provider).
// Run: flock /tmp/kit-cdp.lock node scripts/ai-transcribe-test.mjs
import { connect, requireOnline, requireTestModels, restoreSettings, useTestSettings } from "./cdp.mjs";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out");
const SHOTS = join(ROOT, "test", "shots", "phase4d");
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const clear = '(() => { const t = window.__kitTranscribeStore; t.items.splice(0); t.sel = 0; return 1; })()';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };

// ---- fixtures: Windows built-in speech (System.Speech), small
const speech = join(OUT, "tr-speech.wav");
if (!existsSync(speech)) {
  execFileSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Speech; $s=New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${speech}', (New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono))); $s.Speak('Hello and welcome. This is a short test of the transcription tool. The quick brown fox jumps over the lazy dog.'); $s.Dispose()`]);
}

let k;
for (let i = 0; ; i++) { // the dev window reloads while other people edit; wait until the app is up
  try { k = await connect(); if (await k.evaluate(`!!window.__kit?.state && !!window.__kit.ai?.models`)) break; k.close(); } catch {}
  if (i > 60) throw new Error("Kit dev window is not ready");
  await sleep(2000);
}
const ev = k.evaluate;
requireOnline("ai-transcribe-test"); // downloads real models
await requireTestModels(k); // deletes and installs models: never in the real model folder
const prev = await useTestSettings(k, OUT);
const saved = await ev(`JSON.stringify({ ai: window.__kit.state.settings.ai, to: window.__kit.state.settings.toolOptions })`);
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); for (;;) { try { const v = await ev(expr); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(150); } };
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const setSel = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const drop = (paths) => ev(`window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${JSON.stringify(paths)} } }))`);
const items = () => ev(`window.__kitTranscribe.items()`);
const M = "window.__kit.ai.models";
const tool = "window.__kit.state";
const fwd = (p) => p.replace(/\\/g, "\\\\");
const ff = (args) => ev(`window.__kit.backend.runCapture("ffmpeg", ${JSON.stringify(args)}).then(r => r.code)`);
let mock;
try {
  // fixtures needing ffmpeg: a short video with the speech, a 10-minute audio for the cancel test
  const video = join(OUT, "tr-speech.mp4"), long = join(OUT, "tr-long5.wav");
  if (!existsSync(video)) await ff(["-y", "-f", "lavfi", "-i", "color=c=navy:s=320x180:d=10", "-i", speech, "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", video]);
  if (!existsSync(long)) await ff(["-y", "-stream_loop", "29", "-i", speech, "-c", "copy", long]);

  await ev(`(() => { const s = ${tool}.settings; s.ai.engines.transcribe = "local"; s.ai.gpu = "auto"; delete s.toolOptions.transcribe; return 1; })()`);
  // start from a clean slate so the first-use dialog must appear
  await ev(`(async () => { await ${M}.refreshModels(); for (const id of ["whisper-cpp-cpu", "whisper-tiny"]) if (${M}.installedPath(id)) await ${M}.deleteModel(id); return 1; })()`);
  await ev(`${tool}.openTool("transcribe")`);
  await ev(`(() => { const t = window.__kitTranscribeStore; if (t) { t.items.splice(0); t.sel = 0; t.running = false; } return 1; })()`);
  check("Transcribe opens, drop zone shown", await waitFor(`!!document.querySelector("#tr-drop")`));
  check("Badge says AI + offline (local engine)", await ev(`/AI/.test(document.querySelector(".top")?.innerText ?? "")`));
  await k.screenshot(join(SHOTS, "transcribe-empty.png"));

  await drop([join(OUT, "tr-nothing.txt"), speech]);
  check("Audio file added, non-audio ignored", await waitFor(`document.querySelectorAll("[data-file]").length === 1`) && (await items())[0].name === "tr-speech.wav");

  await click("#tr-record2");
  check("Record panel offers the microphone picker", await waitFor(`!!document.querySelector("#tr-mic") || /No microphone/.test(document.body.innerText)`));
  await click("#tr-record2");

  await setSel("#tr-model", "whisper-tiny");
  await setSel("#tr-lang", "en");
  for (const f of ["VTT", "JSON"]) await ev(`[...document.querySelectorAll(".opts .inline-opts")].find(l => l.innerText.trim() === "${f}").querySelector("input").click()`);
  check("Model list shows sizes", await ev(`[...document.querySelector("#tr-model").options].some(o => /tiny · 74\\.1 MB/.test(o.text)) && [...document.querySelector("#tr-model").options].some(o => /large-v3 · 2\\.9 GB/.test(o.text))`));
  await click("#tr-start");
  check("First-use dialog appears for the engine pack", await waitFor(`(() => { const d = document.querySelector("#model-dialog"); return d?.open && /whisper\\.cpp engine \\(CPU\\)/.test(d.innerText) && /MIT/.test(d.innerText); })()`));
  // cancel once: the run is cancelled, nothing installed
  await click("#model-cancel");
  check("Cancelling the dialog cancels the file", await waitFor(`document.querySelector("[data-file]")?.dataset.status === "cancelled"`));
  await click("#tr-start");
  await waitFor(`document.querySelector("#model-download")`);
  await click("#model-download");
  check("Model dialog follows for whisper-tiny", await waitFor(`(() => { const d = document.querySelector("#model-dialog"); return d?.open && /Whisper tiny/.test(d.innerText) && !!document.querySelector("#model-download"); })()`, 60000));
  await click("#model-download");
  const t0 = Date.now();
  check("Real run finishes", await waitFor(`document.querySelector("[data-file]")?.dataset.status === "done"`, 120000), JSON.stringify((await items())[0]?.error));
  console.log(`      (download + transcription: ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  const it = (await items())[0];
  const text = it.transcript.segments.map((s) => s.text).join(" ").toLowerCase();
  console.log("      transcript:", text);
  check("Transcript has the spoken words", /welcome/.test(text) && /fox/.test(text) && /brown/.test(text), text);
  check("Words with timestamps present", it.transcript.segments.some((s) => s.words?.length > 2));
  console.log("      saved:", Object.keys(it.saved).join(","), "formats checked:", await ev(`[...document.querySelectorAll(".opts input[type=checkbox]")].map(i => i.checked)`));
  const srt = readFileSync(it.saved.srt.path, "utf8");
  const blocks = srt.trim().split(/\r?\n\r?\n/);
  check("SRT valid (numbered blocks, HH:MM:SS,mmm timing, text)", blocks.length === it.transcript.segments.length && blocks.every((b, i) => { const [n, t, ...x] = b.split(/\r?\n/); return Number(n) === i + 1 && /^\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}$/.test(t) && x.join("").length > 0; }), srt);
  check("VTT valid", readFileSync(it.saved.vtt.path, "utf8").startsWith("WEBVTT\r\n\r\n00:00:00."));
  const js = JSON.parse(readFileSync(it.saved.json.path, "utf8"));
  check("JSON has language and word timestamps", js.language === "en" && js.segments[0].words.length > 0 && typeof js.segments[0].words[0].start === "number");
  check("TXT saved in the output folder", /test[\\/]out/.test(it.saved.txt.path) && /fox/i.test(readFileSync(it.saved.txt.path, "utf8")));

  // editor: click-to-play
  check("Editor lists the segments", await ev(`document.querySelectorAll("#tr-segs .seg-row").length`) === it.transcript.segments.length);
  await waitFor(`document.querySelector("#tr-media")`);
  const last = it.transcript.segments.length - 1;
  await ev(`document.querySelector('[data-seg="${last}"] .ts').click()`);
  await sleep(700);
  const ct = await ev(`document.querySelector("#tr-media").currentTime`);
  check("Clicking a timestamp seeks the player there", Math.abs(ct - it.transcript.segments[last].start) < 1.5 && ct > 0, `${ct} vs ${it.transcript.segments[last].start}`);
  check("The playing segment is highlighted", await waitFor(`document.querySelector(".seg-row.on")`, 3000));
  await ev(`document.querySelector("#tr-media").pause()`);
  await k.screenshot(join(SHOTS, "transcribe.png"));

  // editing text bumps the file written by the next hand-off
  await ev(`(() => { const i = document.querySelector('[data-seg="0"] input'); i.value = "EDITED first line"; i.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
  check("Audio-only file has no Burn button", !(await ev(`!!document.querySelector("#tr-burn")`)));

  // video: hand-offs
  await drop([video]);
  await waitFor(`document.querySelectorAll("[data-file]").length === 2`);
  await click("#tr-start");
  check("Second file (video) transcribes with the installed model, no dialog", await waitFor(`[...document.querySelectorAll("[data-file]")].every(e => e.dataset.status === "done")`, 60000) && !(await ev(`document.querySelector("#model-dialog").open`)));
  check("Video shows Burn into video", await waitFor(`!!document.querySelector("#tr-burn")`));
  await click("#tr-burn");
  check("Burn into video opens Burn In Subtitles with the SRT set", await waitFor(`${tool}.nav.toolId === "burn-subtitles" && /\\.srt$/i.test(${tool}.toolStates["burn-subtitles"]?.opts.subs ?? "") && ${tool}.toolStates["burn-subtitles"].files.length === 1`));
  await ev(`${tool}.openTool("transcribe")`);
  await waitFor(`document.querySelector("#tr-start")`);
  const hasTranslator = await ev(`!!window.__kit.toolById("translator")`);
  if (hasTranslator) {
    await click("#tr-translate-subs");
    check("Translate subtitles hands the SRT to Translator", await waitFor(`${tool}.nav.toolId === "translator"`));
  } else console.log("SKIP  Translator tool not registered yet (hand-off target missing)");

  // cancel a long run
  await ev(`${tool}.openTool("transcribe")`);
  await waitFor(`document.querySelector("#tr-start") || document.querySelector("#tr-drop")`);
  await ev(`${clear}`);
  await drop([long]);
  await waitFor(`document.querySelectorAll("[data-file]").length === 1`);
  await click("#tr-start");
  check("Progress is reported from whisper's output", await waitFor(`(() => { const w = document.querySelector(".file .bar div"); return w && parseFloat(w.style.width) > 0; })()`, 40000));
  await click("#tr-cancel");
  check("Cancel stops the run", await waitFor(`document.querySelector("[data-file]")?.dataset.status === "cancelled" && !!document.querySelector("#tr-start")`, 15000));
  await sleep(500);
  check("No whisper-cli process left behind", !execFileSync("tasklist", ["/FI", "IMAGENAME eq whisper-cli.exe", "/NH"]).toString().includes("whisper-cli"));

  // cloud engine against a loopback mock (never a real provider or key)
  const seen = [];
  mock = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    seen.push({ url: req.url, auth: req.headers.authorization, ctype: req.headers["content-type"], body: Buffer.concat(chunks).toString("latin1") });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ language: "english", duration: 10, text: "Mock cloud transcript", segments: [{ start: 0, end: 2.5, text: " Mock cloud transcript" }] }));
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${mock.address().port}/v1`;
  const probe = await ev(`(async () => { const c = window.__kit.ai.client; await c.refreshKey("cloud-openai"); await c.refreshKey("cloud-groq"); return { openai: c.keys["cloud-openai"], groq: c.keys["cloud-groq"] }; })()`);
  const pid = !probe.openai ? "openai" : !probe.groq ? "groq" : null;
  if (!pid) console.log("SKIP  cloud test: both test key slots are in use by real keys");
  else {
    const KEY = `cloud-${pid}`;
    await ev(`(async () => { const s = ${tool}.settings; s.ai.engines.transcribe = "cloud"; s.ai.cloud.provider = "${pid}"; await window.__kit.ai.client.saveKey("${KEY}", "sk-mock-transcribe"); window.__kitTranscribe?.setCloudBase; return 1; })()`);
    await ev(`${tool}.openTool("home")`.replace('openTool("home")', 'nav.view = "home"'));
    await ev(`${tool}.openTool("transcribe")`);
    await waitFor(`window.__kitTranscribe`);
    await ev(`window.__kitTranscribe.setCloudBase(${JSON.stringify(base)})`);
    check("Cloud engine note names the provider", await waitFor(`/Cloud engine/.test(document.querySelector("#tr-cloud-note")?.innerText ?? "")`));
    check("Badge switches to Internet for the cloud engine", await ev(`/Internet|Online|Network/i.test(document.querySelector(".top")?.innerText ?? "")`));
    await ev(`${clear}`);
    await drop([speech]);
    await waitFor(`document.querySelectorAll("[data-file]").length === 1`);
    await click("#tr-start");
    check("Cloud result arrives", await waitFor(`document.querySelector("[data-file]")?.dataset.status === "done"`, 30000), JSON.stringify((await items())[0]?.error));
    const q = seen[0];
    check("Posted to /audio/transcriptions with the bearer key and the file", q?.url === "/v1/audio/transcriptions" && q.auth === "Bearer sk-mock-transcribe" && /multipart\/form-data/.test(q.ctype) && /name="model"\r\n\r\n(whisper-1|whisper-large-v3-turbo)/.test(q.body) && /name="file"; filename=/.test(q.body) && /name="language"\r\n\r\nen/.test(q.body), JSON.stringify({ ...q, body: q?.body.slice(0, 300) }));
    check("Segments from the cloud answer shown", (await items())[0]?.transcript?.segments[0]?.text === "Mock cloud transcript");
    await ev(`(async () => { await window.__kit.ai.client.removeKey("${KEY}"); ${tool}.settings.ai.cloud.provider = "google"; return 1; })()`);
    await ev(`${tool}.nav.view = "home"`); await ev(`${tool}.openTool("transcribe")`);
    check("Provider without speech-to-text is explained", await waitFor(`/no speech-to-text service/.test(document.querySelector("#tr-cloud-note")?.innerText ?? "")`));
  }
} catch (e) {
  results.push(false);
  console.log("FAIL  exception", e?.stack ?? e);
} finally {
  mock?.close();
  await ev(`(() => { const o = JSON.parse(${JSON.stringify(saved)}); Object.assign(${tool}.settings.ai, o.ai); ${tool}.settings.ai.engines = o.ai.engines; ${tool}.settings.toolOptions = o.to; ${tool}.saveSettings(); ${tool}.nav.view = "home"; return 1; })()`).catch(() => {});
  await restoreSettings(k, prev).catch(() => {});
  k.close();
}
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
