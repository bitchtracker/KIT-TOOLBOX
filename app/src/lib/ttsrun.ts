// Text to Speech runner (Phase 4D, 4.5): synthesizes with Piper (aiExec) or Windows voices (Rust), then joins,
// times and exports with the bundled ffmpeg. Pure planning lives in tts.ts.
import { invoke } from "@tauri-apps/api/core";
import { AiError, parseBackendError } from "./ai";
import { aiExec } from "./aitransport";
import { ensureModel } from "./aimodels.svelte";
import { PIPER_ENGINE_ID, PIPER_EXE } from "./aimodels/tts.models";
import { cancelProcess, defaultOutputRoot, makeDir, makeOutputDir, newProcId, readFile, removeFile, runProcess, tempDir, uniquePath, writeText } from "./backend";
import { settings } from "./state.svelte";
import {
  concatList, exportArgs, filterArgs, lengthScale, pauseAfter, pieceFilter, piperInput, placeCues, planTempo, previewSample, silenceArgs, splitText, wavInfo,
  type ConcatItem, type SpeechCue, type TtsFormat, type WavInfo,
} from "./tts";

export interface WinVoice { id: string; name: string; language: string; female: boolean }
export const winVoices = () => invoke<WinVoice[]>("tts_win_voices");

export interface Voice {
  engine: "piper" | "windows";
  /** Piper: model id of the voice and its file base name; Windows: voice id */
  id: string;
  file?: string;
}

export interface SynthJob {
  voice: Voice;
  /** 0.5–2 */
  speed: number;
  /** semitones */
  pitch: number;
  signal: AbortSignal;
  onProgress(fraction: number, status: string): void;
}

export interface TextJob extends SynthJob { text: string }
export interface SrtJob extends SynthJob { cues: SpeechCue[]; maxSpeedup: number }
export interface ExportOpts { format: TtsFormat; bitrate: string; stem: string }
export interface SynthResult { path: string; seconds: number; warnings: string[] }

const cancelled = () => new AiError("cancelled", "Cancelled.");
const check = (s: AbortSignal) => { if (s.aborted) throw cancelled(); };

async function mkTemp(): Promise<{ dir: string; path(name: string): string; files: string[] }> {
  const root = await tempDir();
  const dir = `${root.replace(/[\\/]+$/, "")}\\kit-tts-${Date.now().toString(36)}`;
  await makeDir(dir);
  const files: string[] = [];
  return { dir, files, path: (n) => { const p = `${dir}\\${n}`; files.push(p); return p; } };
}
const cleanup = async (files: string[], dir: string) => {
  for (const f of files) await removeFile(f).catch(() => {});
  await removeFile(dir).catch(() => {});
};

async function ffmpeg(args: string[], signal: AbortSignal) {
  check(signal);
  const id = newProcId("ffmpeg");
  const stop = () => void cancelProcess(id);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const r = await runProcess("ffmpeg", args, { id });
    if (r.cancelled) throw cancelled();
    if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.stderr.trim().split("\n").slice(-3).join(" ")}`);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Synthesize each piece into its own WAV (in order). */
async function synthPieces(job: SynthJob, texts: string[], wav: (i: number) => string, from: number, span: number): Promise<void> {
  const { voice, signal } = job;
  const report = (done: number) => job.onProgress(from + span * (done / texts.length), `Speaking ${Math.min(done + 1, texts.length)} of ${texts.length}…`);
  report(0);
  if (voice.engine === "windows") {
    const rate = Math.max(0.5, Math.min(6, job.speed));
    for (let i = 0; i < texts.length; i++) {
      check(signal);
      const id = newProcId("tts");
      const stop = () => void invoke("tts_cancel", { id });
      signal.addEventListener("abort", stop, { once: true });
      try {
        await invoke("tts_win_synth", { id, voice: voice.id, rate, text: texts[i], out: wav(i) });
      } catch (e) {
        throw parseBackendError(e);
      } finally {
        signal.removeEventListener("abort", stop);
      }
      report(i + 1);
    }
    return;
  }
  const engine = await ensureModel(PIPER_ENGINE_ID);
  if (!engine) throw cancelled();
  const dir = await ensureModel(voice.id);
  if (!dir) throw cancelled();
  let done = 0;
  const r = await aiExec({
    model: PIPER_ENGINE_ID,
    exe: PIPER_EXE,
    args: ["--model", `${dir}\\${voice.file}.onnx`, "--json-input", "--length_scale", String(lengthScale(job.speed)), "--sentence_silence", "0.15"],
    stdin: piperInput(texts.map((text, i) => ({ text, out: wav(i) }))),
    signal,
    onLine: (line, stream) => { if (stream === "out" && /\.wav\s*$/i.test(line)) report(++done); },
  });
  if (r.cancelled) throw cancelled();
  if (r.code !== 0) throw new Error(`Piper failed: ${r.stderr.trim().split("\n").slice(-3).join(" ") || `exit code ${r.code}`}`);
  if (done < texts.length) throw new Error("Piper produced fewer pieces than expected.");
}

async function info(path: string): Promise<WavInfo> {
  return wavInfo(await readFile(path));
}

async function finish(t: Awaited<ReturnType<typeof mkTemp>>, items: ConcatItem[], o: { job: SynthJob; filter?: string; padTo?: number; exp: ExportOpts | "wav-temp" }): Promise<string> {
  const list = t.path("list.txt");
  await writeText(list, concatList(items));
  if (o.exp === "wav-temp") {
    const out = t.path("out.wav");
    await ffmpeg(exportArgs({ list, output: out, format: "wav", bitrate: "", filter: o.filter, padTo: o.padTo }), o.job.signal);
    return out;
  }
  const root = await makeOutputDir(settings.outputRoot || (await defaultOutputRoot()));
  const out = await uniquePath(root, `${o.exp.stem}.${o.exp.format}`);
  await ffmpeg(exportArgs({ list, output: out, format: o.exp.format, bitrate: o.exp.bitrate, filter: o.filter, padTo: o.padTo }), o.job.signal);
  return out;
}

/** Whole text → one audio file (or a temporary WAV when `exp` is "wav-temp", used by the preview). */
export async function speakText(job: TextJob, exp: ExportOpts | "wav-temp"): Promise<SynthResult> {
  const chunks = splitText(job.text);
  if (!chunks.length) throw new Error("There is no text to speak.");
  const t = await mkTemp();
  try {
    await synthPieces(job, chunks.map((c) => c.text), (i) => t.path(`c${i}.wav`), 0, 0.85);
    const fmt = await info(t.files[0]);
    const sil = t.path("silence.wav");
    await ffmpeg(silenceArgs(fmt.rate, fmt.channels, 0.5, sil), job.signal);
    const items: ConcatItem[] = [];
    let total = 0;
    for (let i = 0; i < chunks.length; i++) {
      items.push({ file: `${t.dir}\\c${i}.wav` });
      total += (await info(`${t.dir}\\c${i}.wav`)).seconds;
      const gap = pauseAfter(chunks[i]);
      if (i < chunks.length - 1) { items.push({ silence: sil, seconds: gap }); total += gap; }
    }
    job.onProgress(0.9, "Saving…");
    const path = await finish(t, items, { job, filter: pieceFilter({ semitones: job.pitch, rate: fmt.rate }), exp });
    job.onProgress(1, "Done");
    return { path, seconds: total, warnings: [] };
  } finally {
    await cleanup(t.files, t.dir);
  }
}

/** Preview: the first sentences only, as a temporary WAV (read the bytes, then delete it with `dispose`). */
export async function preview(job: TextJob): Promise<{ bytes: Uint8Array<ArrayBuffer>; seconds: number }> {
  const sample = previewSample(job.text);
  if (!sample) throw new Error("There is no text to speak.");
  const t = await mkTemp();
  try {
    await synthPieces(job, [sample], (i) => t.path(`p${i}.wav`), 0, 0.9);
    const fmt = await info(t.files[0]);
    const af = pieceFilter({ semitones: job.pitch, rate: fmt.rate });
    let src = t.files[0];
    if (af) {
      src = t.path("pitched.wav");
      await ffmpeg(filterArgs(t.files[0], src, af), job.signal);
    }
    const bytes = await readFile(src);
    return { bytes, seconds: wavInfo(bytes).seconds };
  } finally {
    await cleanup(t.files, t.dir);
  }
}

/** Subtitle cues → one audio file whose cues start at their subtitle times. */
export async function speakSrt(job: SrtJob, exp: ExportOpts): Promise<SynthResult> {
  if (!job.cues.length) throw new Error("The subtitle file has no text to speak.");
  const t = await mkTemp();
  try {
    const n = job.cues.length;
    await synthPieces(job, job.cues.map((c) => c.text), (i) => t.path(`c${i}.wav`), 0, 0.7);
    const fmt = await info(t.files[0]);
    const natural: number[] = [];
    for (let i = 0; i < n; i++) natural.push((await info(`${t.dir}\\c${i}.wav`)).seconds);
    const { tempo, warnings } = planTempo(job.cues, natural, job.maxSpeedup);
    const durations: number[] = [];
    const files: string[] = [];
    for (let i = 0; i < n; i++) {
      check(job.signal);
      job.onProgress(0.7 + 0.2 * (i / n), `Fitting cue ${i + 1} of ${n}…`);
      const af = pieceFilter({ semitones: job.pitch, rate: fmt.rate, tempo: tempo[i] });
      const src = `${t.dir}\\c${i}.wav`;
      if (!af) { files.push(src); durations.push(natural[i]); continue; }
      const dst = t.path(`f${i}.wav`);
      await ffmpeg(filterArgs(src, dst, af), job.signal);
      files.push(dst);
      durations.push((await info(dst)).seconds);
    }
    const { places, total } = placeCues(job.cues, durations);
    const longest = Math.max(0.1, ...places.map((p) => p.gapBefore));
    const sil = t.path("silence.wav");
    await ffmpeg(silenceArgs(fmt.rate, fmt.channels, longest + 0.1, sil), job.signal);
    const items: ConcatItem[] = [];
    places.forEach((p, i) => { items.push({ silence: sil, seconds: p.gapBefore }, { file: files[i] }); });
    job.onProgress(0.92, "Saving…");
    const path = await finish(t, items, { job, padTo: total, exp });
    job.onProgress(1, "Done");
    return { path, seconds: total, warnings };
  } finally {
    await cleanup(t.files, t.dir);
  }
}
