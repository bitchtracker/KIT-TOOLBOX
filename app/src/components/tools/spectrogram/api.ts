// Typed wrappers for the Spectrogram & Waveform commands in src-tauri/src/audioviz.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface Clip { start: number; len: number; ch: number }
export interface OpenInfo {
  frames: number;
  rate: number;
  channels: 1 | 2;
  /** 1 (mono) or 4 (left, right, mid, side) */
  lanes: number;
  peak: number[];
  rms: number[];
  clips: Clip[];
  clip_total: number;
  /** Set when ffmpeg failed part-way: only the first `frames` frames could be decoded. */
  warning: string | null;
}
export interface RangeStats { frames: number; peak: number[]; rms: number[]; clips: number }
export interface VizProgress { id: string; frames: number; clips: number }

/** Decode `track` (0-based among audio tracks) into a session; resolves when the whole file is decoded. */
export const vizOpen = (id: string, path: string, track: number, rate: number, channels: number) =>
  invoke<OpenInfo>("audioviz_open", { id, path, track, rate, channels });
/** Stop decoding, forget the session and delete its temp file. */
export const vizClose = (id: string) => invoke<void>("audioviz_close", { id });

/** Waveform columns over frames [start, end): per column and lane (min, max, rms); rms < 0 = no data yet. */
export async function vizPeaks(id: string, start: number, end: number, cols: number, ms: boolean): Promise<Float32Array> {
  return new Float32Array(await invoke<ArrayBuffer>("audioviz_peaks", { id, start, end, cols, ms }));
}
/** Interleaved 16-bit frames [start, start+count). */
export async function vizRaw(id: string, start: number, count: number): Promise<Int16Array> {
  return new Int16Array(await invoke<ArrayBuffer>("audioviz_raw", { id, start, count }));
}
/** `count` analysis windows of `size` interleaved frames, window k centred on frame start + k·step. */
export async function vizFrames(id: string, start: number, step: number, count: number, size: number): Promise<Int16Array> {
  return new Int16Array(await invoke<ArrayBuffer>("audioviz_frames", { id, start, step, count, size }));
}
export const vizStats = (id: string, start: number, end: number) =>
  invoke<RangeStats>("audioviz_stats", { id, start: Math.max(0, Math.floor(start)), end: Math.max(0, Math.ceil(end)) });

export const onVizProgress = (fn: (p: VizProgress) => void): Promise<UnlistenFn> =>
  listen<VizProgress>("audioviz-progress", (e) => fn(e.payload));
