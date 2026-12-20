// Transcribe: run one file through whisper.cpp (local) or an OpenAI-compatible /audio/transcriptions endpoint (cloud).
import { AiError, cloudProvider, keyName, type AiSettings } from "./ai";
import { aiExec, aiForm } from "./aitransport";
import { ensureModel } from "./aimodels.svelte";
import { modelById } from "./aimodels";
import { ENGINE_CPU, ENGINE_CUDA, ENGINE_EXE } from "./aimodels/transcribe.models";
import { cancelProcess, fileSize, newProcId, readFile, removeFile, runProcess, tempDir, uniquePath } from "./backend";
import { lastLines } from "./media";
import { parseCloudTranscription, parseDetectedLanguage, parseProgress, parseSegmentLine, parseWhisperJson, type Segment, type Transcript } from "./transcribe";

export interface RunOptions {
  engine: "local" | "cloud";
  /** whisper model id from the catalog (local engine) */
  model: string;
  /** ISO code or "auto" */
  language: string;
  translate: boolean;
  /** local engine: use the NVIDIA GPU pack instead of the CPU pack */
  gpuPack: boolean;
  gpu: AiSettings["gpu"];
  cloud: AiSettings["cloud"];
  /** base URL override for the cloud endpoint (tests point it at a loopback mock) */
  cloudBase?: string;
}

export interface RunHooks {
  status(s: string): void;
  /** 0..1 of the whisper pass */
  progress(f: number): void;
  /** segments as whisper prints them, before the final JSON is read */
  segment(s: Segment): void;
  language(code: string): void;
}

/** Cloud providers that offer /audio/transcriptions (Whisper-compatible) with the model they use. */
export const CLOUD_TRANSCRIBERS: Record<string, { model: string; maxBytes: number }> = {
  openai: { model: "whisper-1", maxBytes: 25 * 1024 * 1024 },
  groq: { model: "whisper-large-v3-turbo", maxBytes: 25 * 1024 * 1024 },
};

const cancelled = () => new AiError("cancelled", "Cancelled.");

/** Decode any audio/video to `dest` with ffmpeg; cancellable through `signal`. */
async function decode(src: string, dest: string, codecArgs: string[], signal: AbortSignal) {
  const id = newProcId("tr");
  const abort = () => void cancelProcess(id).catch(() => {});
  signal.addEventListener("abort", abort, { once: true });
  try {
    const r = await runProcess("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", src, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", ...codecArgs, dest], { id });
    if (signal.aborted || r.cancelled) throw cancelled();
    if (r.code !== 0) throw new Error(/does not contain any stream|matches no streams/i.test(r.stderr) ? "This file has no audio track." : `The audio could not be read: ${lastLines(r.stderr)}`);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export async function transcribeFile(path: string, o: RunOptions, h: RunHooks, signal: AbortSignal): Promise<Transcript> {
  return o.engine === "cloud" ? cloudRun(path, o, h, signal) : localRun(path, o, h, signal);
}

async function localRun(path: string, o: RunOptions, h: RunHooks, signal: AbortSignal): Promise<Transcript> {
  const def = modelById(o.model);
  if (!def) throw new Error(`Unknown model: ${o.model}`);
  const useGpu = o.gpuPack && o.gpu === "auto";
  const engineId = useGpu ? ENGINE_CUDA : ENGINE_CPU;
  h.status("Checking the speech engine…");
  if (!(await ensureModel(engineId))) throw cancelled();
  const modelDir = await ensureModel(o.model);
  if (!modelDir) throw cancelled();
  if (signal.aborted) throw cancelled();

  const tmp = await tempDir();
  const wav = await uniquePath(tmp, "kit-transcribe.wav");
  const base = (await uniquePath(tmp, "kit-transcribe-out")).replace(/\.[^.\\]*$/, "");
  const jsonPath = `${base}.json`;
  try {
    h.status("Preparing the audio…");
    await decode(path, wav, ["-c:a", "pcm_s16le"], signal);

    h.status(`Transcribing with ${def.name}…`);
    h.progress(0);
    const threads = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    const args = ["-m", `${modelDir}\\${def.files[0].name}`, "-f", wav, "-l", o.language, "-pp", "-ojf", "-of", base, "-t", String(threads)];
    if (o.translate) args.push("-tr");
    if (!useGpu || o.gpu === "cpu") args.push("-ng");
    const res = await aiExec({
      model: engineId, exe: ENGINE_EXE, args, signal, keepLines: 40,
      onLine: (line) => {
        const p = parseProgress(line);
        if (p !== null) return h.progress(p);
        const lang = parseDetectedLanguage(line);
        if (lang) return h.language(lang.code);
        const seg = parseSegmentLine(line);
        if (seg) h.segment(seg);
      },
    });
    if (res.cancelled || signal.aborted) throw cancelled();
    if (res.code !== 0) throw new Error(`The speech engine stopped with an error: ${lastLines(res.stderr || res.stdout, 4)}`);
    const bytes = await readFile(jsonPath);
    const t = parseWhisperJson(new TextDecoder().decode(bytes));
    if (!t.language && o.language !== "auto") t.language = o.language;
    h.progress(1);
    return t;
  } finally {
    await removeFile(wav).catch(() => {});
    await removeFile(jsonPath).catch(() => {});
  }
}

async function cloudRun(path: string, o: RunOptions, h: RunHooks, signal: AbortSignal): Promise<Transcript> {
  const p = cloudProvider(o.cloud.provider);
  const spec = CLOUD_TRANSCRIBERS[p.id];
  if (!spec) throw new AiError("protocol", `${p.name} has no speech-to-text service Kit can use. Choose OpenAI or Groq in Settings → AI, or switch Transcribe to the local engine.`);
  const tmp = await uniquePath(await tempDir(), "kit-transcribe-upload.mp3");
  try {
    h.status("Preparing the audio…");
    await decode(path, tmp, ["-c:a", "libmp3lame", "-b:a", "48k"], signal);
    const size = await fileSize(tmp);
    if (size > spec.maxBytes) throw new Error(`The audio is ${(size / 1048576).toFixed(0)} MB after compression; ${p.name} accepts at most ${spec.maxBytes / 1048576} MB per file (about 70 minutes). Use the local engine or split the file.`);
    h.status(`Uploading to ${p.name}…`);
    const base = (o.cloudBase ?? p.baseUrl).replace(/\/+$/, "");
    const fields: Record<string, string> = { model: spec.model, response_format: "verbose_json" };
    if (o.language !== "auto" && !o.translate) fields.language = o.language;
    const r = await aiForm({
      url: `${base}/audio/${o.translate ? "translations" : "transcriptions"}`,
      fields, file: { field: "file", path: tmp, mime: "audio/mpeg" },
      key: { key: keyName.cloud(p.id), header: "Authorization", prefix: "Bearer " }, signal,
    });
    if (r.status >= 400) {
      const msg = (() => { try { const j = JSON.parse(r.body) as { error?: { message?: string } | string }; return typeof j.error === "string" ? j.error : j.error?.message; } catch { return undefined; } })();
      throw new AiError(r.status === 401 || r.status === 403 ? "auth" : "http", `${p.name} said: ${msg ?? `HTTP ${r.status}`}`);
    }
    const t = parseCloudTranscription(r.body);
    if (o.translate) t.language = "en";
    return t;
  } finally {
    await removeFile(tmp).catch(() => {});
  }
}
