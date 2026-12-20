// Phase 4D section 4.5 Text to Speech, against `tauri dev` (CDP 9333):
//   Windows voice synthesis (WAV valid, ffprobe duration), preview, DOCX/TXT/SRT input, SRT timing, cancel, hand-off to Replace Audio,
//   and one REAL Piper run (engine zip + one voice download, ~85 MB, only when not installed already).
// Run: flock /tmp/kit-cdp.lock node scripts/ai-tts-test.mjs
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out");
const SHOTS = join(ROOT, "test", "shots", "phase4d");
const FIX = join(OUT, "tts-fixtures");
const BIN = join(ROOT, "src-tauri", "bin");
for (const d of [OUT, SHOTS, FIX]) mkdirSync(d, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };

const probe = (p) => JSON.parse(execFileSync(join(BIN, "ffprobe.exe"), ["-v", "error", "-show_entries", "format=duration,format_name:stream=codec_name,sample_rate,channels", "-of", "json", p]).toString());
const dur = (p) => Number(probe(p).format.duration);

// fixtures
const srtPath = join(FIX, "timed.srt");
writeFileSync(srtPath, "1\n00:00:01,000 --> 00:00:03,500\nHello, this is the first subtitle.\n\n2\n00:00:05,000 --> 00:00:07,500\nAnd this is the second one.\n\n3\n00:00:10,000 --> 00:00:12,000\nThe end.\n");
const txtPath = join(FIX, "note.txt");
writeFileSync(txtPath, "Kit reads text aloud. This is a short test.\n\nA second paragraph follows here.");
mkdirSync(join(FIX, "docx", "word"), { recursive: true });
writeFileSync(join(FIX, "docx", "word", "document.xml"), '<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Word document text &amp; more.</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph.</w:t></w:r></w:p></w:body></w:document>');
writeFileSync(join(FIX, "docx", "[Content_Types].xml"), '<?xml version="1.0"?><Types xmlns="x"/>');
const docxPath = join(FIX, "doc.docx");
try { execFileSync(join(BIN, "7z.exe"), ["a", "-tzip", "-y", docxPath, "word", "[Content_Types].xml"], { cwd: join(FIX, "docx"), stdio: "ignore" }); } catch (e) { console.log("7z failed", e.message); }

const k = await connect();
const ev = k.evaluate;
for (let i = 0; i < 240 && !(await ev("!!window.__kit?.state").catch(() => false)); i++) await sleep(1000);
const prev = await useTestSettings(k, OUT);
const saved = await ev(`JSON.stringify({ o: window.__kit.state.settings.toolOptions["text-to-speech"] ?? null, e: window.__kit.state.settings.ai.engines.tts })`);
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); for (;;) { try { const v = await ev(expr); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(150); } };
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const setVal = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const drop = (p) => ev(`window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${JSON.stringify(p)}] } }))`);
const resultPath = () => ev(`document.querySelector("#tts-result")?.dataset.path ?? ""`);
const resultSecs = async () => Number(await ev(`document.querySelector("#tts-result")?.dataset.seconds ?? 0`));
const runAndWait = async (ms = 90000) => { await click("#tts-start"); return waitFor(`!!document.querySelector("#tts-result") || !!document.querySelector("#tts-error")`, ms); };
const downloadIfAsked = async () => {
  for (let i = 0; i < 3; i++) {
    if (await waitFor(`document.querySelector("#model-dialog")?.open && /Piper/.test(document.querySelector("#model-dialog").innerText) && document.querySelector("#model-download")`, 4000)) {
      console.log("  first-use dialog:", (await ev(`document.querySelector("#model-dialog").innerText.replace(/\\s+/g, " ").slice(0, 260)`)));
      await click("#model-download");
      await waitFor(`!document.querySelector("#model-dialog").open`, 240000);
    }
  }
};

try {
  await ev(`(() => { const s = window.__kit.state; s.settings.ai.engines.tts = "windows"; s.openTool("text-to-speech"); return 1; })()`);
  check("Tool opens", await waitFor(`!!document.querySelector("#tts-root")`));
  check("Windows voices are listed", await waitFor(`document.querySelectorAll("#tts-voice option").length > 0`), await ev(`document.querySelector("#tts-voice-note")?.innerText`));
  const nVoices = await ev(`document.querySelectorAll("#tts-voice option").length`);
  console.log("  Windows voices:", nVoices, await ev(`[...document.querySelectorAll("#tts-voice option")].map(o => o.textContent).slice(0, 4)`));

  // ---- Windows: typed text → WAV
  await ev(`document.querySelector("#tts-fmt-wav").click()`);
  await setVal("#tts-text", "Hello from Kit. This sentence is spoken by a built in Windows voice. And this is the third one.");
  let t0 = Date.now();
  await runAndWait();
  let p = await resultPath();
  check("Windows voice: result produced", !!p && p.endsWith(".wav"), await ev(`document.querySelector("#tts-error")?.innerText`));
  if (p) {
    const b = readFileSync(p);
    const info = probe(p);
    const d = Number(info.format.duration);
    check("Windows WAV is valid RIFF/WAVE, PCM, duration > 0", b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE" && info.format.format_name === "wav" && d > 1, JSON.stringify(info));
    console.log(`  windows text: ${d.toFixed(2)} s in ${Date.now() - t0} ms, ${statSync(p).size} bytes, ${JSON.stringify(info.streams[0])}`);
    check("Reported duration matches the file", Math.abs(d - (await resultSecs())) < 0.4, `${d} vs ${await resultSecs()}`);
  }

  // speed changes the length
  await setVal("#tts-speed", "2");
  await runAndWait();
  const fast = await resultPath();
  check("Speed 2× makes it clearly shorter", !!fast && dur(fast) < dur(p) * 0.75, `${fast && dur(fast)} vs ${p && dur(p)}`);
  await setVal("#tts-speed", "1");

  // pitch keeps the length
  await setVal("#tts-pitch", "4");
  await runAndWait();
  const hi = await resultPath();
  check("Pitch +4 keeps the length (±8%)", !!hi && Math.abs(dur(hi) - dur(p)) < dur(p) * 0.08, `${hi && dur(hi)} vs ${dur(p)}`);
  await setVal("#tts-pitch", "0");

  // MP3 / M4A export
  for (const [f, codec] of [["mp3", "mp3"], ["m4a", "aac"]]) {
    await click(`#tts-fmt-${f}`);
    await runAndWait();
    const q = await resultPath();
    check(`Export ${f.toUpperCase()}`, !!q && q.endsWith("." + f) && probe(q).streams[0].codec_name === codec && dur(q) > 1, q);
  }
  await click("#tts-fmt-wav");

  // preview
  await click("#tts-preview");
  check("Preview produces a short sample that plays", await waitFor(`!!document.querySelector("#tts-preview-audio")?.src && document.querySelector("#tts-preview-audio").readyState >= 1`, 30000));
  const pd = await ev(`document.querySelector("#tts-preview-audio").duration`);
  check("Preview is short (0.3–15 s)", pd > 0.3 && pd < 15, String(pd));
  await waitFor(`!document.querySelector("#tts-progress")`);

  // ---- files
  await drop(txtPath);
  check("TXT file loads", await waitFor(`document.querySelector("#tts-text")?.value.includes("second paragraph")`));
  await drop(docxPath);
  check("DOCX text is extracted", await waitFor(`document.querySelector("#tts-text")?.value.includes("Word document text & more.") && document.querySelector("#tts-text").value.includes("Second paragraph.")`), await ev(`document.querySelector("#tts-text")?.value`));
  await runAndWait();
  const dp = await resultPath();
  check("DOCX → audio", !!dp && dur(dp) > 1.5 && /doc \(speech\)/.test(dp), dp);

  // ---- SRT timing (Windows)
  await drop(srtPath);
  check("SRT loads with cue info", await waitFor(`/3 cues, last ends at 0:12/.test(document.querySelector("#tts-srt")?.innerText ?? "")`));
  await runAndWait();
  const sp = await resultPath();
  const sd = sp ? dur(sp) : 0;
  check("SRT (Windows voice): length within 0.3 s of the last cue end (12 s)", !!sp && Math.abs(sd - 12) < 0.3, `${sd}`);
  console.log(`  srt windows: ${sd.toFixed(2)} s, warnings: ${await ev(`document.querySelector("#tts-warnings")?.innerText ?? "none"`)}`);
  // slot too short → warning and the output grows beyond the last cue end
  writeFileSync(join(FIX, "tight.srt"), "1\n00:00:00,000 --> 00:00:00,800\nThis sentence is far too long for such a very short subtitle slot.\n\n2\n00:00:01,000 --> 00:00:03,000\nOkay.\n");
  await drop(join(FIX, "tight.srt"));
  await waitFor(`/2 cues/.test(document.querySelector("#tts-srt")?.innerText ?? "")`);
  await runAndWait();
  check("Cue that cannot fit is reported", await waitFor(`/Cue 1/.test(document.querySelector("#tts-warnings")?.innerText ?? "")`, 5000), await ev(`document.querySelector("#tts-error")?.innerText ?? ""`));
  await drop(srtPath);
  await waitFor(`/3 cues/.test(document.querySelector("#tts-srt")?.innerText ?? "")`);

  // ---- hand-off
  await runAndWait();
  const vo = await resultPath();
  await click("#tts-voiceover");
  check("Use as voice-over opens Replace Audio with the audio set", await waitFor(`window.__kit.state.nav.toolId === "replace-audio" && window.__kit.state.toolStates["replace-audio"]?.opts.audio === ${JSON.stringify(vo)}`), await ev(`JSON.stringify(window.__kit.state.toolStates["replace-audio"]?.opts)`));
  await ev(`window.__kit.state.openTool("text-to-speech")`);
  await waitFor(`!!document.querySelector("#tts-root")`);

  // ---- cancel
  await waitFor(`!!document.querySelector("#tts-text")`);
  await setVal("#tts-text", Array.from({ length: 150 }, (_, i) => `This is sentence number ${i + 1} of a very long text that keeps the voice busy.`).join("\n"));
  await click("#tts-start");
  await waitFor(`!!document.querySelector("#tts-cancel")`);
  await sleep(1200);
  const prog = await ev(`document.querySelector("#tts-progress")?.value ?? -1`);
  await click("#tts-cancel");
  check("Cancel stops a long job (no result, 'Cancelled.')", await waitFor(`!document.querySelector("#tts-cancel") && document.querySelector("#tts-error")?.innerText === "Cancelled." && !document.querySelector("#tts-result")`, 15000) && prog > 0 && prog < 0.9, `progress at cancel ${prog}`);
  await k.screenshot(join(SHOTS, "tts-windows.png"));

  // ---- Piper (real)
  await ev(`(() => { window.__kit.state.settings.ai.engines.tts = "piper"; return 1; })()`);
  await setVal("#tts-text", "Hello from Kit. This sentence is spoken by Piper, a local neural voice. It runs completely offline.");
  await click("#tts-fmt-mp3");
  await click("#tts-start");
  await downloadIfAsked();
  t0 = Date.now();
  await waitFor(`!!document.querySelector("#tts-result") || !!document.querySelector("#tts-error")`, 120000);
  const pp = await resultPath();
  check("Piper: result produced", !!pp, await ev(`document.querySelector("#tts-error")?.innerText`));
  if (pp) {
    const d = dur(pp);
    check("Piper MP3 is valid, duration > 2 s", probe(pp).streams[0].codec_name === "mp3" && d > 2, `${d}`);
    console.log(`  piper text: ${d.toFixed(2)} s audio, ${statSync(pp).size} bytes, run after install ${(Date.now() - t0) / 1000} s`);
  }
  // Piper preview + SRT
  await click("#tts-preview");
  check("Piper preview plays", await waitFor(`document.querySelector("#tts-preview-audio")?.readyState >= 1`, 60000));
  await drop(srtPath);
  await waitFor(`/3 cues/.test(document.querySelector("#tts-srt")?.innerText ?? "")`);
  await click("#tts-fmt-wav");
  t0 = Date.now();
  await runAndWait(120000);
  const ps = await resultPath();
  const psd = ps ? dur(ps) : 0;
  check("SRT (Piper): length within 0.3 s of the last cue end (12 s)", !!ps && Math.abs(psd - 12) < 0.3, `${psd} ${await ev(`document.querySelector("#tts-error")?.innerText ?? ""`)}`);
  console.log(`  srt piper: ${psd.toFixed(2)} s in ${(Date.now() - t0) / 1000} s`);
  await waitFor(`!!document.querySelector("#tts-result")`);
  await k.screenshot(join(SHOTS, "text-to-speech-top.png"));
  await ev(`document.querySelector("#tts-result")?.scrollIntoView({ block: "end" })`);
  await sleep(300);
  await k.screenshot(join(SHOTS, "text-to-speech.png"));
} catch (e) {
  console.log("ERROR", e.stack ?? e);
  results.push(false);
} finally {
  await ev(`(() => { const s = window.__kit.state; const v = JSON.parse(${JSON.stringify(saved)}); if (v.o) s.settings.toolOptions["text-to-speech"] = v.o; else delete s.settings.toolOptions["text-to-speech"]; s.settings.ai.engines.tts = v.e; s.saveSettings(); return 1; })()`).catch(() => {});
  await restoreSettings(k, prev);
  k.close();
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
