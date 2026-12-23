// Blur Faces for video: sampled-frame detection (frames stream from ffmpeg, are detected and deleted one by one),
// still frames for scrubbing, a short rendered preview, and the final render with the chosen encoder.
import { cancelProcess, joinPath, listDir, makeDir, newProcId, readFile, removeFile, runProcess, tempDir, uniquePath, writeText, type ProcResult } from "./backend";
import { chooseEncoder } from "./encoder.svelte";
import { cpuEncoder, type ResolvedEncoder } from "./encodermap";
import { qualityCodecArgs } from "./videoencode";
import { probe } from "./media";
import { buildFaceFilter, type Det, type FaceMode, type Frame, type Track } from "./faces";
import type { FaceDetector } from "./facesrun";

export interface VideoInfo { duration: number; w: number; h: number; fps: number; hasAudio: boolean }

export async function videoInfo(path: string): Promise<VideoInfo> {
  const p = await probe(path);
  if (!p.hasVideo || !p.dispW || !p.dispH) throw new Error("This file has no video.");
  return { duration: p.duration, w: p.dispW, h: p.dispH, fps: p.fps || 30, hasAudio: p.hasAudio };
}

/** Handle for a running job: `stop()` kills the current ffmpeg and makes the loops return. */
export class Stopper {
  stopped = false;
  private proc = "";
  set(id: string) { this.proc = id; }
  stop() {
    this.stopped = true;
    if (this.proc) void cancelProcess(this.proc);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lastLine = (s: string) => s.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ");

/**
 * What looks at one sampled frame: its decoded picture, the JPEG file it came from (for OCR), the time in the clip and the
 * factor from the picture's pixels to the video's. Returns boxes in the video's displayed pixels.
 */
export type FrameDetector = (bmp: ImageBitmap, file: string, t: number, k: number) => Promise<Det[]>;

/** Detect `rate` times per second (a face detector, or a function that runs any set of detectors). Boxes are in the video's displayed pixels. */
export async function detectVideo(path: string, info: VideoInfo, det: FaceDetector | FrameDetector, rate: number, stop: Stopper, onProgress: (f: number) => void): Promise<Frame[]> {
  const dir = joinPath(await tempDir(), `faces-${Date.now().toString(36)}`);
  await makeDir(dir);
  const id = newProcId("ff");
  stop.set(id);
  const args = ["-hide_banner", "-nostdin", "-y", "-i", path, "-an", "-sn", "-vf", `fps=${rate},scale='min(1280,iw)':-2`, "-q:v", "3", joinPath(dir, "f%06d.jpg")];
  let res: ProcResult | null = null;
  const running = runProcess("ffmpeg", args, { id }).then((r) => (res = r));
  const total = Math.max(1, Math.ceil(info.duration * rate));
  const frames: Frame[] = [];
  let next = 1;
  const handle = async (n: number) => {
    const file = joinPath(dir, `f${String(n).padStart(6, "0")}.jpg`);
    const bmp = await createImageBitmap(new Blob([await readFile(file)]));
    try {
      const k = info.w / bmp.width;
      const t = (n - 1) / rate;
      const boxes = typeof det === "function"
        ? await det(bmp, file, t, k)
        : (await det.detect(bmp, 0.3, false)).map((d) => ({ x: d.x * k, y: d.y * k, w: d.w * k, h: d.h * k, score: d.score }));
      frames.push({ t, boxes });
    } finally {
      bmp.close();
      await removeFile(file);
    }
  };
  try {
    for (;;) {
      if (stop.stopped) break;
      // read "finished" before listing: frames written up to the moment ffmpeg exited are then in the list
      const finished = res !== null;
      const names = new Set((await listDir(dir)).map((e) => e.name));
      // a frame is complete once its successor exists (or ffmpeg has finished)
      while (names.has(`f${String(next).padStart(6, "0")}.jpg`) && (finished || names.has(`f${String(next + 1).padStart(6, "0")}.jpg`))) {
        if (stop.stopped) break;
        await handle(next++);
        onProgress(Math.min(1, (next - 1) / total));
      }
      if (finished) break;
      await sleep(80);
    }
    await running;
    if (stop.stopped) throw new Error("cancelled");
    const r = res as ProcResult | null;
    if (r && r.code !== 0 && !frames.length) throw new Error(lastLine(r.stderr) || "ffmpeg could not read this video.");
    return frames;
  } finally {
    await removeFile(dir).catch(() => {});
  }
}

/** One still frame (JPEG bytes as a blob URL) at `t` seconds, at most `maxW` wide. */
export async function stillAt(path: string, t: number, maxW = 1280): Promise<string> {
  const tmp = await uniquePath(await tempDir(), "faces-still.jpg");
  try {
    const r = await runProcess("ffmpeg", ["-hide_banner", "-nostdin", "-y", "-ss", String(Math.max(0, t)), "-i", path, "-frames:v", "1", "-vf", `scale='min(${maxW},iw)':-2`, "-q:v", "3", tmp]);
    if (r.code !== 0) throw new Error(lastLine(r.stderr) || "Could not read a frame.");
    return URL.createObjectURL(new Blob([await readFile(tmp)], { type: "image/jpeg" }));
  } finally {
    await removeFile(tmp).catch(() => {});
  }
}

export interface RenderOpts {
  mode: FaceMode;
  strength: number;
  padding: number;
  /** share of `padding` per category */
  padScale?: Record<string, number>;
  /** encoder choice of the tool ("settings" | "auto" | "cpu" | an id) */
  encoder: string;
  /** render only this part (preview); times are seconds of the source */
  range?: { start: number; duration: number };
}

/** Render with faces hidden. Returns the output path and the encoder used. Throws "cancelled" when stopped. */
export async function renderVideo(path: string, out: string, info: VideoInfo, tracks: Track[], o: RenderOpts, stop: Stopper, onProgress: (f: number) => void): Promise<{ enc: ResolvedEncoder }> {
  const start = o.range?.start ?? 0;
  const duration = o.range ? Math.min(o.range.duration, Math.max(0.1, info.duration - start)) : info.duration;
  const graph = buildFaceFilter(tracks, { W: info.w, H: info.h, fps: info.fps, duration, offset: start, mode: o.mode, strength: o.strength, padding: o.padding, padScale: o.padScale });
  const script = await uniquePath(await tempDir(), "faces-filter.txt");
  await writeText(script, graph);
  const preview = !!o.range;
  const mp4Audio = /\.(mp4|m4v|mov)$/i.test(path) && !preview;
  const attempt = async (enc: ResolvedEncoder) => {
    const id = newProcId("ff");
    stop.set(id);
    const args = [
      "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats",
      ...(o.range ? ["-ss", String(start), "-t", String(duration)] : []),
      "-i", path, "-/filter_complex", script, "-map_metadata", "-1", "-map_chapters", "-1", "-map", "[v]", // no location / device / creation time from the source
      ...(preview || !info.hasAudio ? ["-an"] : ["-map", "0:a?", ...(mp4Audio ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"])]),
      ...qualityCodecArgs(enc, preview ? 28 : 20, preview ? "veryfast" : "medium"), "-t", String(duration), "-movflags", "+faststart", out,
    ];
    const r = await runProcess("ffmpeg", args, {
      id,
      onLine: (line, stream) => {
        const m = stream === "out" ? /^out_time_(?:us|ms)=(\d+)/.exec(line) : null;
        if (m) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
      },
    });
    if (r.cancelled || stop.stopped) throw new Error("cancelled");
    if (r.code !== 0) throw new Error(lastLine(r.stderr) || "ffmpeg failed.");
  };
  try {
    const enc = preview ? cpuEncoder("h264") : await chooseEncoder(o.encoder, "h264");
    if (enc.gpu) {
      try {
        await attempt(enc);
        return { enc };
      } catch (e) {
        if (stop.stopped) throw e;
      }
      const cpu = cpuEncoder("h264");
      await attempt(cpu);
      return { enc: cpu };
    }
    await attempt(enc);
    return { enc };
  } finally {
    await removeFile(script).catch(() => {});
  }
}
