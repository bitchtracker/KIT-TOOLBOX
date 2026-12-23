<script lang="ts">
  // Live preview for Stabilize Video: analyses a short sample once (cached per file/settings) and shows
  // the untouched vs stabilized sample with synced playback.
  import { onDestroy } from "svelte";
  import VideoCompare from "./VideoCompare.svelte";
  import { cancelProcess, fileSize, newProcId, removeFile, runProcess, tempDir, uniquePath } from "../lib/backend";
  import { probe, fmtTime, filterPath } from "../lib/media";
  import { chooseEncoder, cpuEncoder } from "../lib/encoder.svelte";
  import { qualityCodecArgs } from "../lib/videoencode";
  import { sampleWindow } from "../lib/videoplan";
  import { videoFileUrl } from "../lib/previewfile";
  import type { InFile } from "../lib/types";

  let { files, opts }: { files: InFile[]; opts: Record<string, any> } = $props();

  let idx = $state(0);
  const file = $derived(files[Math.min(idx, files.length - 1)]);
  let meta = $state<{ duration: number; fps: number } | null>(null);
  let before = $state("");
  let after = $state("");
  let stats = $state("");
  let note = $state("");
  let stage = $state("");
  let loading = $state(false);
  let err = $state("");

  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pid = "";
  let beforeRevoke: (() => void) | null = null;
  let afterRevoke: (() => void) | null = null;

  const analysisCache = new Map<string, { trf: string; promise: Promise<string> }>();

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
    for (const v of analysisCache.values()) void removeFile(v.trf).catch(() => {});
    analysisCache.clear();
  });
  $effect(() => {
    if (idx >= files.length) idx = Math.max(0, files.length - 1);
  });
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
      .then((p) => { if (live) meta = { duration: p.duration, fps: p.fps }; })
      .catch((e) => { if (live) err = e instanceof Error ? e.message : String(e); });
    return () => { live = false; };
  });
  $effect(() => {
    const f = file;
    void opts.strength; void opts.edges; void opts.encoder; void meta;
    if (!f || !meta) return;
    const my = ++gen;
    clearTimeout(timer);
    cancelRunning();
    timer = setTimeout(() => void render(my, f), 300);
    return () => {
      clearTimeout(timer);
      cancelRunning();
    };
  });

  const strengths: Record<string, [number, number]> = { low: [4, 10], medium: [6, 20], high: [9, 40] };

  async function analysis(f: InFile, shaky: number, start: number, len: number, my: number): Promise<string> {
    const key = `${f.path}|${shaky}|${start.toFixed(2)}|${len.toFixed(2)}`;
    const hit = analysisCache.get(key);
    if (hit) return hit.promise;
    const trf = await uniquePath(await tempDir(), "kit-preview-motion.trf");
    const id = newProcId("pvstab");
    pid = id;
    const promise = (async () => {
      try {
        const r = await runProcess("ffmpeg", [
          "-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", start.toFixed(3), "-t", len.toFixed(3), "-i", f.path,
          "-map", "0:v:0", "-vf", `vidstabdetect=shakiness=${shaky}:accuracy=15:result=${filterPath(trf)}`, "-f", "null", "NUL",
        ], { id });
        if (pid === id) pid = "";
        if (r.cancelled) throw new Error("Cancelled");
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "Motion analysis failed.");
        return trf;
      } catch (e) {
        analysisCache.delete(key);
        await removeFile(trf).catch(() => {});
        throw e;
      }
    })();
    analysisCache.set(key, { trf, promise });
    void my;
    return promise;
  }

  async function render(my: number, f: InFile) {
    loading = true;
    err = "";
    const mine: string[] = [];
    try {
      if (!(meta!.duration > 0)) throw new Error("Could not read the video's length.");
      const w = sampleWindow(meta!.duration, 5);
      const start = w.start, len = w.length;
      const [shaky, smooth] = strengths[opts.strength as string] ?? [6, 20];
      const zoom = opts.edges === "zoom" ? "optzoom=1:zoomspeed=0.2" : "optzoom=0:crop=black";
      const dir = await tempDir();
      const beforePath = await uniquePath(dir, "kit-preview-before.mp4");
      mine.push(beforePath);
      stage = "Preparing the sample…";
      let id = newProcId("pvstab");
      pid = id;
      const rb = await runProcess("ffmpeg", [
        "-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", start.toFixed(3), "-t", len.toFixed(3), "-i", f.path,
        "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "14", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", beforePath,
      ], { id });
      if (my !== gen) return;
      if (pid === id) pid = "";
      if (rb.code !== 0) throw new Error(rb.stderr.trim().split("\n").pop() || "Could not prepare the sample.");
      stage = "Analysing motion…";
      const trf = await analysis(f, shaky, start, len, my);
      if (my !== gen) return;
      stage = "Rendering the stabilized preview…";
      const afterPath = await uniquePath(dir, "kit-preview-after.mp4");
      mine.push(afterPath);
      const chosen = await chooseEncoder(opts.encoder, "h264");
      const build = (e: ReturnType<typeof cpuEncoder>) => [
        "-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", start.toFixed(3), "-t", len.toFixed(3), "-i", f.path,
        "-map", "0:v:0", "-vf", `vidstabtransform=input=${filterPath(trf)}:smoothing=${smooth}:${zoom},unsharp=5:5:0.8:3:3:0.4`,
        ...qualityCodecArgs(e, 20), "-map", "0:a:0?", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", afterPath,
      ];
      id = newProcId("pvstab");
      pid = id;
      let used = chosen;
      let ra = await runProcess("ffmpeg", build(used), { id });
      if (my !== gen) return;
      if (ra.code !== 0 && chosen.gpu) {
        const cpu = cpuEncoder(chosen.codec);
        used = cpu;
        ra = await runProcess("ffmpeg", build(cpu), { id });
        if (my !== gen) return;
      }
      if (pid === id) pid = "";
      if (ra.code !== 0) throw new Error(ra.stderr.trim().split("\n").pop() || "Could not render the stabilized sample.");
      const bytes = await fileSize(afterPath);
      stats = `Sample ${len.toFixed(1)} s from ${fmtTime(start)} · smoothing ${smooth} · Encoder: ${used.label} · preview ${Math.round(bytes / 1024)} KB`;
      note = "Analysis runs on this short sample and is cached for this file; the export analyses the whole clip.";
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
      if (my === gen) { loading = false; stage = ""; }
      for (const t of mine) await removeFile(t).catch(() => {});
    }
  }
</script>

<div class="prev">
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
  {#if loading && stage}<small class="stage" id="stab-stage">{stage}</small>{/if}
  {#if before && after}
    <VideoCompare before={before} after={after} fps={meta?.fps || 30} duration={5} {stats} {note} {loading} error={err} />
  {:else if err}
    <small class="err" role="alert">{err}</small>
  {:else}
    <small>{stage || "Preparing preview…"}</small>
  {/if}
</div>

<style>
  .prev { display: flex; flex-direction: column; gap: var(--s); margin-top: var(--m); min-width: 0; }
  .prev > .between h2 { margin: 0; }
  .nav { gap: 4px; min-width: 0; max-width: 70%; }
  .nav small { min-width: 0; }
  .stage { color: var(--sand); }
  .err { color: var(--rose); }
</style>
