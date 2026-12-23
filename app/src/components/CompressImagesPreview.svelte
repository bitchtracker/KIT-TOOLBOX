<script lang="ts">
  // Live before/after preview for Compress Images: encodes the real image with the current settings (debounced).
  import { onDestroy, untrack } from "svelte";
  import CompareImages from "./CompareImages.svelte";
  import { cancelProcess, extOf, fileSize, newProcId, optimizePng, removeFile, runProcess, tempDir, uniquePath } from "../lib/backend";
  import { encodeImage, sameFmt, QUALITY } from "../lib/tools/images";
  import { fmtBytes, probe } from "../lib/media";
  import { imageFileUrl, type ImageUrl } from "../lib/previewfile";
  import { afterSide } from "../lib/previewside";
  import type { InFile } from "../lib/types";

  let { files, opts }: { files: InFile[]; opts: Record<string, any> } = $props();

  let idx = $state(0);
  const file = $derived(files[Math.min(idx, files.length - 1)]);
  let before = $state.raw<ImageUrl | null>(null);
  let after = $state.raw<ImageUrl | null>(null);
  let afterSize = $state(0);
  let keptOriginal = $state(false);
  let loading = $state(false);
  let err = $state("");
  let beforePath = "";

  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pid = "";

  function cancelRunning() {
    if (pid) {
      void cancelProcess(pid);
      pid = "";
    }
  }
  function revokeAfter() {
    after?.revoke();
    after = null;
  }
  onDestroy(() => {
    gen++;
    clearTimeout(timer);
    cancelRunning();
    before?.revoke();
    revokeAfter();
  });
  $effect(() => {
    if (idx >= files.length) idx = Math.max(0, files.length - 1);
  });

  const fileKey = $derived(file?.path);
  // A different file: drop the previous file's result so it is never shown against the new original.
  $effect(() => {
    void fileKey;
    untrack(() => {
      revokeAfter();
      afterSize = 0;
      keptOriginal = false;
      err = "";
    });
  });

  $effect(() => {
    const f = file;
    void opts.quality;
    void opts.format;
    void opts.maxdim;
    void opts.lossyPng;
    if (!f) return;
    const my = ++gen;
    clearTimeout(timer);
    cancelRunning();
    timer = setTimeout(() => void render(my, f), 300);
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
      if (beforePath !== f.path) {
        const b = await imageFileUrl(f.path);
        if (my !== gen) { b.revoke(); return; }
        before?.revoke();
        before = b;
        beforePath = f.path;
      }
      const p = await probe(f.path);
      const fmt = opts.format === "same" ? sameFmt(f) : (opts.format as string);
      const q = QUALITY[opts.quality as string] ?? 78;
      const m = Number(opts.maxdim);
      const vf = m ? [`scale='min(${m},iw)':'min(${m},ih)':force_original_aspect_ratio=decrease:flags=lanczos`] : [];
      const dir = await tempDir();
      const out = await uniquePath(dir, `kit-preview.${fmt === "jpg" ? "jpg" : fmt}`);
      mine.push(out);
      id = newProcId("pvimg");
      pid = id;
      if (fmt === "png") {
        let src = f.path;
        if (vf.length || opts.lossyPng) {
          src = await uniquePath(dir, "kit-preview-src.png");
          mine.push(src);
          const pal = opts.lossyPng ? ["split[_a][_b];[_a]palettegen=max_colors=256:reserve_transparent=1[_p];[_b][_p]paletteuse=dither=sierra2_4a"] : [];
          const r = await runProcess("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-i", f.path, "-filter_complex", `[0:v:0]${[...vf, ...pal].join(",") || "null"}`, "-c:v", "png", "-frames:v", "1", "-update", "1", src], { id });
          if (my !== gen) return;
          if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "Could not render the preview.");
        }
        await optimizePng(src, out, opts.quality === "high" ? 2 : 4, true);
        if (my !== gen) return;
      } else {
        const enc = encodeImage(fmt, q);
        const chain = [...vf, ...enc.pre].join(",");
        const r = await runProcess("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-i", f.path, ...(chain ? ["-filter_complex", `[0:v:0]${chain}`] : ["-map", "0:v:0"]), ...enc.args, "-frames:v", "1", "-update", "1", "-map_metadata", "-1", out], { id });
        if (my !== gen) return;
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "Could not render the preview.");
      }
      if (my !== gen) return;
      if (pid === id) pid = "";
      const produced = await fileSize(out).catch(() => 0);
      const normExt = (e: string) => (e === "jpeg" || e === "jfif" ? "jpg" : e === "tif" ? "tiff" : e);
      keptOriginal = produced >= f.size && normExt(extOf(f.name)) === fmt && !m;
      afterSize = keptOriginal ? f.size : produced;
      const a = keptOriginal ? null : await imageFileUrl(out);
      if (my !== gen) { a?.revoke(); return; }
      revokeAfter();
      after = a;
      void p;
    } catch (e) {
      if (my === gen) err = e instanceof Error ? e.message : String(e);
    } finally {
      if (my === gen) loading = false;
      if (pid === id) pid = "";
      for (const t of mine) await removeFile(t).catch(() => {});
    }
  }

  const stats = $derived.by(() => {
    if (!file || !afterSize || !before) return "";
    const pct = file.size > 0 ? Math.round((1 - afterSize / file.size) * 100) : 0;
    const change = pct >= 0 ? `${pct}% smaller` : `${Math.abs(pct)}% larger`;
    return `${before.width} × ${before.height} px · Output ${fmtBytes(afterSize)} (${change})${keptOriginal ? " — original kept" : ""}`;
  });
  const shown = $derived(afterSide(before, after, keptOriginal));
  const note = $derived(keptOriginal ? "The tool would keep the original image because the result isn't smaller." : "Exact output size from encoding this image with the current settings.");
</script>

<div class="prev">
  <div class="between">
    <h2>Preview</h2>
    {#if files.length > 1}
      <div class="flex nav">
        <button class="icon" aria-label="Previous image" disabled={idx === 0} onclick={() => idx--}>‹</button>
        <small class="cut" title={file?.name}>{idx + 1} / {files.length} · {file?.name}</small>
        <button class="icon" aria-label="Next image" disabled={idx >= files.length - 1} onclick={() => idx++}>›</button>
      </div>
    {/if}
  </div>
  {#if before && shown}
    <CompareImages before={before.url} after={shown.url} beforeW={before.width} afterW={shown.width} {stats} {note} {loading} error={err} />
  {:else if err}
    <small class="err" role="alert">{err}</small>
  {:else}
    <small>Rendering preview…</small>
  {/if}
</div>

<style>
  .prev { display: flex; flex-direction: column; gap: var(--s); margin-top: var(--m); min-width: 0; }
  .prev > .between h2 { margin: 0; }
  .nav { gap: 4px; min-width: 0; max-width: 70%; }
  .nav small { min-width: 0; }
  .err { color: var(--rose); }
</style>
