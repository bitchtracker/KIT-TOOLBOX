<script lang="ts">
  // Live preview for Compress Video: encodes a short sample with the same encoder/filters/settings,
  // shows before/after with synced playback and estimates the full size from the sample bitrate.
  import { onDestroy } from "svelte";
  import VideoCompare from "./VideoCompare.svelte";
  import { cancelProcess, fileSize, newProcId, removeFile, runProcess, tempDir, uniquePath } from "../lib/backend";
  import { probe, fmtBytes, fmtTime } from "../lib/media";
  import { chooseEncoder, cpuEncoder } from "../lib/encoder.svelte";
  import { bitrateCodecArgs, qualityCodecArgs } from "../lib/videoencode";
  import { compressCrf, maxResFilter, sampleWindow, targetSizePlan, estimateFromSample } from "../lib/videoplan";
  import { videoFileUrl } from "../lib/previewfile";
  import type { InFile } from "../lib/types";

  let { files, opts }: { files: InFile[]; opts: Record<string, any> } = $props();

  let idx = $state(0);
  const file = $derived(files[Math.min(idx, files.length - 1)]);
  let meta = $state<{ duration: number; fps: number; dispW: number; dispH: number } | null>(null);
  let sampleLen = $state(5);
  let sampleStart = $state(0);
  let before = $state("");
  let after = $state("");
  let stats = $state("");
  let note = $state("");
  let loading = $state(false);
  let err = $state("");

  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pid = "";
  let beforeRevoke: (() => void) | null = null;
  let afterRevoke: (() => void) | null = null;

  function cancelRunning() {
    if (pid) {
      void cancelProcess(pid);
      pid = "";
    }
  }
  onDestroy(() => {
    gen++;
    clearTimeout(timer);
    cancelRunning();
    beforeRevoke?.();
    afterRevoke?.();
  });
  $effect(() => {
    if (idx >= files.length) idx = Math.max(0, files.length - 1);
  });

  // Reset the sample window when the file changes. Drop the previous file's metadata and result first, so
  // the render effect waits for fresh metadata instead of using the old duration and sample window.
  $effect(() => {
    const f = file;
    if (!f) return;
    meta = null;
    beforeRevoke?.();
    afterRevoke?.();
    beforeRevoke = afterRevoke = null;
    before = "";
    after = "";
    stats = "";
    note = "";
    err = "";
    let live = true;
    probe(f.path)
      .then((p) => {
        if (!live) return;
        meta = { duration: p.duration, fps: p.fps, dispW: p.dispW, dispH: p.dispH };
        const len = Math.min(5, Math.max(0.5, p.duration));
        sampleLen = Math.round(len * 10) / 10;
        sampleStart = sampleWindow(p.duration, sampleLen).start;
      })
      .catch((e) => { if (live) err = e instanceof Error ? e.message : String(e); });
    return () => { live = false; };
  });

  $effect(() => {
    const f = file;
    void opts.mode; void opts.quality; void opts.codec; void opts.maxres; void opts.noaudio;
    void opts.target; void opts.custom; void opts.audio; void opts.encoder;
    void sampleStart; void sampleLen; void meta;
    if (!f || !meta) return;
    const my = ++gen;
    clearTimeout(timer);
    cancelRunning();
    timer = setTimeout(() => void render(my, f), 400);
    return () => {
      clearTimeout(timer);
      cancelRunning();
    };
  });

  async function render(my: number, f: InFile) {
    loading = true;
    err = "";
    const mine: string[] = [];
    let id = "";
    try {
      const dur = meta!.duration;
      if (!(dur > 0)) throw new Error("Could not read the video's length.");
      const len = Math.max(0.2, Math.min(sampleLen, dur));
      const start = Math.max(0, Math.min(sampleStart, dur - len));
      const dir = await tempDir();
      const beforePath = await uniquePath(dir, "kit-preview-before.mp4");
      mine.push(beforePath);
      id = newProcId("pvvid");
      pid = id;
      const rb = await runProcess("ffmpeg", [
        "-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", start.toFixed(3), "-t", len.toFixed(3), "-i", f.path,
        "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "14", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", beforePath,
      ], { id });
      if (my !== gen) return;
      if (rb.code !== 0) throw new Error(rb.stderr.trim().split("\n").pop() || "Could not prepare the preview sample.");

      const afterPath = await uniquePath(dir, "kit-preview-after.mp4");
      mine.push(afterPath);
      const mode = opts.mode === "size" ? "size" : "quality";
      let encArgs: (enc: ReturnType<typeof cpuEncoder>) => string[];
      let wantedCodec: "h264" | "hevc" = "h264";
      let said = "";
      let extraNote = "";
      if (mode === "size") {
        const mb = opts.target === "custom" ? Number(opts.custom) : Number(opts.target);
        const audioK = opts.audio === "none" ? 0 : parseInt(opts.audio);
        const plan = targetSizePlan(mb, dur, audioK, meta!.dispW, meta!.dispH);
        wantedCodec = "h264";
        encArgs = (e) => bitrateCodecArgs(e, plan.videoK, "medium");
        said = `Target ${mb} MB · predicted quality: ${plan.cap ? `${plan.cap}p` : "original resolution"}, video ~${plan.videoK} kb/s${audioK ? `, audio ${audioK} kb/s` : ", no audio"}`;
        extraNote = "Target size mode uses the same bitrate as the full encode; the preview shows the predicted quality.";
      } else {
        const h265 = opts.codec === "h265";
        wantedCodec = h265 ? "hevc" : "h264";
        const crf = compressCrf(opts.quality as string, h265);
        const scale = maxResFilter(meta!.dispW, meta!.dispH, Number(opts.maxres));
        const vf = scale ? ["-vf", scale] : [];
        encArgs = (e) => [...vf, ...qualityCodecArgs(e, crf, "medium")];
      }
      const chosen = await chooseEncoder(opts.encoder, wantedCodec);
      let used = chosen;
      const build = (e: ReturnType<typeof cpuEncoder>) => [
        "-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", start.toFixed(3), "-t", len.toFixed(3), "-i", f.path,
        "-map", "0:v:0", ...encArgs(e),
        ...(mode === "size"
          ? (opts.audio === "none" ? ["-an"] : ["-map", "0:a:0?", "-c:a", "aac", "-b:a", `${opts.audio}`])
          : (opts.noaudio ? ["-an"] : ["-map", "0:a:0?", "-c:a", "aac", "-b:a", opts.quality === "small" ? "96k" : "128k"])),
        "-movflags", "+faststart", afterPath,
      ];
      let ra = await runProcess("ffmpeg", build(used), { id });
      if (my !== gen) return;
      if (ra.code !== 0 && chosen.gpu) {
        // GPU preview failed: retry on CPU and say so.
        const cpu = cpuEncoder(chosen.codec);
        used = cpu;
        ra = await runProcess("ffmpeg", build(cpu), { id });
        if (my !== gen) return;
        extraNote = `GPU preview failed (${chosen.label}); this preview was encoded on CPU.`;
      }
      if (pid === id) pid = "";
      if (ra.code !== 0) throw new Error(ra.stderr.trim().split("\n").pop() || "Could not encode the preview sample.");

      const afterBytes = await fileSize(afterPath);
      const whole = len >= dur - 0.1;
      const est = whole ? { bytes: afterBytes, low: afterBytes, high: afterBytes } : estimateFromSample(afterBytes, len, dur);
      const pct = f.size > 0 ? Math.round((1 - est.bytes / f.size) * 100) : 0;
      const change = pct >= 0 ? `${pct}% smaller than the original` : `${Math.abs(pct)}% larger than the original`;
      stats = mode === "size"
        ? `${said} · Encoder: ${used.label}`
        : `${whole ? "Output size" : "Estimated size"}: ${fmtBytes(est.bytes)}${whole ? "" : ` (${fmtBytes(est.low)}–${fmtBytes(est.high)}, ±15%)`} · ${change} · Encoder: ${used.label}`;
      note = mode === "size"
        ? extraNote || "Target size mode uses the same bitrate as the full encode; the preview shows the predicted quality."
        : `${extraNote ? `${extraNote} ` : ""}Estimate from a ${len.toFixed(1)} s sample at ${fmtTime(start)} (sample bitrate × full length); the real result is usually within ±15%.`;
      const b = await videoFileUrl(beforePath);
      const a = await videoFileUrl(afterPath);
      if (my !== gen) { b.revoke(); a.revoke(); return; }
      beforeRevoke?.();
      afterRevoke?.();
      beforeRevoke = b.revoke;
      afterRevoke = a.revoke;
      before = b.url;
      after = a.url;
    } catch (e) {
      if (my === gen) err = e instanceof Error ? e.message : String(e);
    } finally {
      if (my === gen) loading = false;
      if (pid === id) pid = "";
      for (const t of mine) await removeFile(t).catch(() => {});
    }
  }

  function setStart(v: number) {
    const dur = meta?.duration ?? 0;
    const max = Math.max(0, dur - Math.max(0.2, Math.min(sampleLen, dur || 0.2)));
    sampleStart = Math.max(0, Math.min(max, v));
  }
  function setLen(v: number) {
    const dur = meta?.duration ?? 0;
    sampleLen = Math.max(0.5, Math.min(Math.max(0.5, dur), v));
    if (sampleStart > Math.max(0, dur - sampleLen)) sampleStart = Math.max(0, dur - sampleLen);
  }
</script>

<div class="vprev">
  <div class="between">
    <h2>Preview</h2>
    {#if files.length > 1}
      <div class="flex nav">
        <button class="icon" aria-label="Previous video" disabled={idx === 0} onclick={() => idx--}>‹</button>
        <small class="cut" title={file?.name}>{idx + 1} / {files.length} · {file?.name}</small>
        <button class="icon" aria-label="Next video" disabled={idx >= files.length - 1} onclick={() => idx++}>›</button>
      </div>
    {/if}
  </div>
  {#if meta}
    <div class="flex sample-row">
      <label class="inline-opts">Sample starts at
        <input id="pvv-start" type="number" min="0" max={Math.max(0, meta.duration - 0.2)} step="0.5" value={sampleStart}
          onchange={(e) => setStart(Number((e.currentTarget as HTMLInputElement).value))} /> s</label>
      <label class="inline-opts">Length
        <input id="pvv-len" type="number" min="0.5" max={Math.max(0.5, meta.duration)} step="0.5" value={sampleLen}
          onchange={(e) => setLen(Number((e.currentTarget as HTMLInputElement).value))} /> s</label>
      <small>of {fmtTime(meta.duration)} · defaults: 5 s from 40% in</small>
    </div>
  {/if}
  {#if before && after}
    <VideoCompare before={before} after={after} fps={meta?.fps || 30} duration={Math.min(sampleLen, meta?.duration ?? sampleLen)} {stats} {note} {loading} error={err} />
  {:else if err}
    <small class="err" role="alert">{err}</small>
  {:else}
    <small>Preparing preview sample…</small>
  {/if}
</div>

<style>
  .vprev { display: flex; flex-direction: column; gap: var(--s); margin-top: var(--m); min-width: 0; }
  .vprev > .between h2 { margin: 0; }
  .nav { gap: 4px; min-width: 0; max-width: 70%; }
  .nav small { min-width: 0; }
  .sample-row { gap: var(--m); flex-wrap: wrap; }
  .sample-row input { width: 68px; }
  .sample-row small { color: var(--muted); }
  .err { color: var(--rose); }
</style>
