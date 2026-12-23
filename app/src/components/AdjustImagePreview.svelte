<script lang="ts">
  // Live before/after preview for Image Adjust: runs the same filters + encoder as the export (debounced).
  import { onDestroy, untrack } from "svelte";
  import CompareImages from "./CompareImages.svelte";
  import { cancelProcess, fileSize, newProcId, removeFile, runProcess, tempDir, uniquePath } from "../lib/backend";
  import { encodeImage, sameFmt, QUALITY } from "../lib/tools/images";
  import { adjustFilters, adjustFormat } from "../lib/imageadjust";
  import { fmtBytes, probe } from "../lib/media";
  import { imageFileUrl, type ImageUrl } from "../lib/previewfile";
  import type { InFile } from "../lib/types";

  let { files, opts }: { files: InFile[]; opts: Record<string, any> } = $props();

  let idx = $state(0);
  const file = $derived(files[Math.min(idx, files.length - 1)]);
  let before = $state.raw<ImageUrl | null>(null);
  let after = $state.raw<ImageUrl | null>(null);
  let afterSize = $state(0);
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
  onDestroy(() => {
    gen++;
    clearTimeout(timer);
    cancelRunning();
    before?.revoke();
    after?.revoke();
  });
  $effect(() => {
    if (idx >= files.length) idx = Math.max(0, files.length - 1);
  });
  const fileKey = $derived(file?.path);
  // A different file: drop the previous file's result so it is never shown against the new original.
  $effect(() => {
    void fileKey;
    untrack(() => {
      after?.revoke();
      after = null;
      afterSize = 0;
      err = "";
    });
  });
  $effect(() => {
    const f = file;
    void opts.look; void opts.brightness; void opts.contrast; void opts.saturation;
    void opts.sharpen; void opts.blur; void opts.border; void opts.borderColor; void opts.radius;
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
      const vf = adjustFilters(opts, p.dispW, p.dispH);
      if (!vf.length) {
        after?.revoke();
        after = null;
        afterSize = 0;
        return;
      }
      const fmt = adjustFormat(sameFmt(f), Number(opts.radius));
      const enc = encodeImage(fmt, QUALITY.high);
      const out = await uniquePath(await tempDir(), `kit-preview-adjust.${fmt}`);
      mine.push(out);
      id = newProcId("pvadj");
      pid = id;
      const r = await runProcess("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", "-i", f.path, "-filter_complex", `[0:v:0]${[...vf, ...enc.pre].join(",")}`, ...enc.args, "-frames:v", "1", "-update", "1", "-map_metadata", "-1", out], { id });
      if (my !== gen) return;
      if (pid === id) pid = "";
      if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "Could not render the preview.");
      afterSize = await fileSize(out);
      const a = await imageFileUrl(out);
      if (my !== gen) { a.revoke(); return; }
      after?.revoke();
      after = a;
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
    return `${before.width} × ${before.height} px · Output ${fmtBytes(afterSize)} (${change})`;
  });
  const note = $derived(!loading && after ? "Exact output size from applying these settings to this image." : "");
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
  {#if before && after}
    <CompareImages before={before.url} after={after.url} beforeW={before.width} afterW={after.width} {stats} {note} {loading} error={err} />
  {:else if err}
    <small class="err" role="alert">{err}</small>
  {:else if !loading}
    <small class="hint">Pick a look or move a slider to see the result here.</small>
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
  .hint { color: var(--muted); }
</style>
