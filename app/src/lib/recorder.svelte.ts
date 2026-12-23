// Global screen/audio recorder (one recording at a time). Lives outside the tool screens so a
// recording keeps running, and stays stoppable, while you use other tools.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { baseName, cancelProcess, fileSize, makeOutputDir, newProcId, procWrite, removeFile, runCapture, runProcess, tempDir, uniquePath } from "./backend";
import { settings, toast } from "./state.svelte";
import { chooseEncoder, cpuEncoder } from "./encoder.svelte";
import { qualityCodecArgs } from "./videoencode";
import { remuxSucceeded } from "./recordflow";

export interface ScreenArea { x: number; y: number; w: number; h: number } // physical pixels on the virtual desktop; w=0 → all screens

export const rec = $state<{
  kind: "" | "screen" | "audio";
  status: "idle" | "countdown" | "recording" | "finishing";
  startedAt: number;
  countdown: number;
  level: number; // momentary loudness (LUFS) for the audio meter
  procId: string;
  lastOutput: string;
  error: string;
  encoder: string;
}>({ kind: "", status: "idle", startedAt: 0, countdown: 0, level: -70, procId: "", lastOutput: "", error: "", encoder: "" });

let stopRequested = false;

const gdigrabArgs = (a: ScreenArea, fps: number, cursor: boolean) => [
  "-f", "gdigrab", "-framerate", String(fps), "-draw_mouse", cursor ? "1" : "0",
  ...(a.w ? ["-offset_x", String(a.x), "-offset_y", String(a.y), "-video_size", `${a.w}x${a.h}`] : []),
  "-i", "desktop",
];

async function finish(tmp: string, outName: string, remuxTo: string) {
  rec.status = "finishing";
  const dir = await makeOutputDir(settings.outputRoot);
  const out = await uniquePath(dir, outName);
  // the recording is written as MKV (survives a hard stop); make the final file
  const r = await runCapture("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", tmp, "-c", "copy", ...(remuxTo === "mp4" ? ["-movflags", "+faststart"] : []), out]);
  const ok = remuxSucceeded(r.code, await fileSize(out));
  // the raw file is the only copy until the final file is verified; on failure it stays, and the user is told where
  if (ok) await removeFile(tmp);
  rec.status = "idle";
  rec.kind = "";
  if (!ok) {
    rec.error = `The recording could not be saved. The unprocessed recording is kept at ${tmp}`;
    toast(rec.error);
    return;
  }
  rec.lastOutput = out;
  toast(`Saved ${baseName(out)}`);
}

export async function startScreenRecording(o: { area: ScreenArea; fps: number; cursor: boolean; mic: string; countdown: number; hideKit: boolean }) {
  await startScreenRecordingWith(o, false);
}

async function startScreenRecordingWith(o: { area: ScreenArea; fps: number; cursor: boolean; mic: string; countdown: number; hideKit: boolean }, forceCpu: boolean) {
  if (rec.status !== "idle") return;
  rec.kind = "screen";
  rec.error = "";
  rec.lastOutput = "";
  rec.encoder = "";
  stopRequested = false;
  for (rec.countdown = o.countdown, rec.status = "countdown"; rec.countdown > 0; rec.countdown--) {
    await new Promise((r) => setTimeout(r, 1000));
    if (stopRequested) { rec.status = "idle"; rec.kind = ""; return; }
  }
  const chosen = forceCpu ? cpuEncoder("h264") : await chooseEncoder("settings", "h264");
  if (o.hideKit) await getCurrentWindow().minimize();
  const tmp = await uniquePath(await tempDir(), "kit-recording.mkv");
  const id = newProcId("rec");
  rec.procId = id;
  rec.status = "recording";
  rec.startedAt = Date.now();
  rec.encoder = chosen.label;
  const args = [
    // (ffmpeg 9 rejects -thread_queue_size on these inputs; a small dshow buffer keeps the mic in sync)
    "-hide_banner", "-y", ...gdigrabArgs(o.area, o.fps, o.cursor),
    ...(o.mic ? ["-f", "dshow", "-audio_buffer_size", "50", "-i", `audio=${o.mic}`] : []),
    "-map", "0:v", ...(o.mic ? ["-map", "1:a", "-c:a", "aac", "-b:a", "160k"] : []),
    "-vf", "crop=trunc(iw/2)*2:trunc(ih/2)*2", ...qualityCodecArgs(chosen, 23, "ultrafast"),
    tmp,
  ];
  const res = await runProcess("ffmpeg", args, { id, stdin: true });
  if (o.hideKit) { const w = getCurrentWindow(); await w.unminimize(); await w.setFocus(); }
  if (!(await fileSize(tmp))) {
    if (chosen.gpu && !stopRequested) {
      rec.status = "idle";
      rec.kind = "";
      rec.encoder = "";
      toast(`GPU recording failed (${chosen.label}); retrying on CPU.`);
      await startScreenRecordingWith({ ...o, countdown: 0 }, true);
      return;
    }
    rec.status = "idle";
    rec.kind = "";
    rec.error = /audio=|dshow/i.test(res.stderr) ? "The microphone could not be opened." : res.stderr.split("\n").filter(Boolean).slice(-2).join(" ") || "Recording failed.";
    toast(rec.error);
    return;
  }
  const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-");
  await finish(tmp, `Screen recording ${stamp}.mp4`, "mp4");
}

export async function startAudioRecording(o: { mic: string; format: "mp3" | "m4a" | "wav" | "flac" }) {
  if (rec.status !== "idle") return;
  rec.kind = "audio";
  rec.error = "";
  rec.lastOutput = "";
  stopRequested = false;
  const enc: Record<string, string[]> = {
    mp3: ["-c:a", "libmp3lame", "-q:a", "2"], m4a: ["-c:a", "aac", "-b:a", "192k"], wav: ["-c:a", "pcm_s16le"], flac: ["-c:a", "flac"],
  };
  const tmp = await uniquePath(await tempDir(), "kit-recording.mka");
  const id = newProcId("rec");
  rec.procId = id;
  rec.status = "recording";
  rec.startedAt = Date.now();
  rec.level = -70;
  const res = await runProcess("ffmpeg", [
    "-hide_banner", "-y", "-f", "dshow", "-audio_buffer_size", "50", "-i", `audio=${o.mic}`,
    // ebur128 prints momentary loudness ~10×/s; we use it for the level meter
    "-af", "ebur128=framelog=info", ...enc[o.format], tmp,
  ], {
    id, stdin: true,
    onLine: (l) => {
      const m = / M:\s*(-?[\d.]+|-inf)/.exec(l);
      if (m) rec.level = m[1] === "-inf" ? -70 : Math.max(-70, Number(m[1]));
    },
  });
  if (!(await fileSize(tmp))) {
    rec.status = "idle";
    rec.kind = "";
    rec.error = /audio=|dshow|Could not/i.test(res.stderr) ? "The microphone could not be opened (is it used by another app, or blocked in Windows privacy settings?)." : "Recording failed.";
    toast(rec.error);
    return;
  }
  const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-");
  await finish(tmp, `Recording ${stamp}.${o.format}`, o.format);
}

/** Stop cleanly ("q" lets ffmpeg finalize the file); fall back to killing it. */
export async function stopRecording() {
  stopRequested = true;
  if (rec.status !== "recording") return;
  const id = rec.procId;
  try {
    await procWrite(id, "q");
  } catch {
    /* already gone */
  }
  setTimeout(() => { if (rec.procId === id && rec.status === "recording") cancelProcess(id); }, 5000);
}

export const elapsed = (now: number) => {
  const s = Math.max(0, Math.floor((now - rec.startedAt) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
