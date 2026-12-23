<script lang="ts">
  // Live before/after preview for Compress PDF: renders the chosen page from the original and from a
  // compressed copy (same image settings as the tool), and estimates the total file size from that page.
  import { onDestroy } from "svelte";
  import CompareImages from "./CompareImages.svelte";
  import { cancelProcess, compressPdfImages, fileSize, newProcId, removeFile, runProcess, tempDir, uniquePath } from "../lib/backend";
  import { fmtBytes } from "../lib/media";
  import type { InFile } from "../lib/types";

  let { files, opts }: { files: InFile[]; opts: Record<string, any> } = $props();

  let idx = $state(0);
  const file = $derived(files[Math.min(idx, files.length - 1)]);
  let page = $state(1);
  let pageCount = $state(1);
  let before = $state("");
  let after = $state("");
  let beforeW = $state(0);
  let afterW = $state(0);
  let stats = $state("");
  let note = $state("");
  let loading = $state(false);
  let err = $state("");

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
  });
  $effect(() => {
    if (idx >= files.length) idx = Math.max(0, files.length - 1);
  });
  const fileKey = $derived(file?.path);
  // A different file: drop the previous file's pages and numbers so they are never shown for the new one.
  $effect(() => {
    void fileKey;
    before = "";
    after = "";
    stats = "";
    note = "";
    err = "";
    page = 1;
    pageCount = 1;
  });
  $effect(() => {
    const f = file;
    void opts.level; void page;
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
    const docs: any[] = [];
    try {
      const pdf = await import("../lib/tools/pdf");
      const editor = await import("../lib/tools/pdfedit");
      const doc = await pdf.loadPdfJs(f.path);
      docs.push(doc);
      if (my !== gen) return;
      pageCount = doc.numPages;
      const pg = Math.max(1, Math.min(page, doc.numPages));
      page = pg;
      const scale = Math.min(1.5, 1.1 * (window.devicePixelRatio || 1));
      const bc = await editor.renderPage(doc, pg, scale);
      if (my !== gen) return;
      const beforeUrl = bc.toDataURL("image/png");
      let afterUrl = beforeUrl;
      let estTotal = f.size;
      let detail = "";
      const level = String(opts.level || "balanced");
      if (level !== "lossless") {
        const dir = await tempDir();
        const tmpPage = await uniquePath(dir, "kit-preview-page.pdf");
        mine.push(tmpPage);
        id = newProcId("pvpdf");
        pid = id;
        const r = await runProcess("qpdf", ["--warning-exit-0", "--empty", "--pages", f.path, String(pg), "--", tmpPage], { id });
        if (my !== gen) return;
        if (pid === id) pid = "";
        if (r.code !== 0 && r.code !== 3) throw new Error(r.stderr.trim().split("\n").pop() || "qpdf could not read this PDF.");
        const tmpOut = await uniquePath(dir, "kit-preview-compressed.pdf");
        mine.push(tmpOut);
        const st = await compressPdfImages(tmpPage, tmpOut, level === "strong" ? 50 : 72, level === "strong" ? 1600 : 2400);
        if (my !== gen) return;
        const cdoc = await pdf.loadPdfJs(tmpOut);
        docs.push(cdoc);
        if (my !== gen) return;
        const ac = await editor.renderPage(cdoc, Math.min(pg, cdoc.numPages), scale);
        if (my !== gen) return;
        afterUrl = ac.toDataURL("image/png");
        const saved = Math.max(0, st.bytes_before - st.bytes_after) * doc.numPages;
        estTotal = Math.max(0, f.size - saved);
        detail = st.recompressed
          ? `${st.recompressed} of ${st.images} image${st.images === 1 ? "" : "s"} on this page recompressed`
          : "no images on this page could be recompressed";
      } else {
        detail = "lossless mode only repacks streams; images stay untouched";
      }
      const pct = f.size > 0 ? Math.round((1 - estTotal / f.size) * 100) : 0;
      stats = `Estimated total: ${fmtBytes(estTotal)}${pct >= 0 ? ` (${pct}% smaller)` : ` (${Math.abs(pct)}% larger)`} · page ${pg} of ${doc.numPages} · ${detail}`;
      note = level === "lossless"
        ? "Lossless keeps every image pixel-identical; the estimated total is the original size."
        : "Estimated total scales this page's image savings across all pages; pages with different images compress differently.";
      before = beforeUrl;
      after = afterUrl;
      beforeW = bc.width;
      afterW = bc.width;
    } catch (e) {
      if (my === gen) err = e instanceof Error ? e.message : String(e);
    } finally {
      if (my === gen) loading = false;
      if (pid === id) pid = "";
      for (const d of docs) { try { await d.destroy(); } catch { /* ignore */ } }
      for (const t of mine) await removeFile(t).catch(() => {});
    }
  }

  function setPage(v: number) {
    page = Math.max(1, Math.min(pageCount || 1, Math.round(v) || 1));
  }
</script>

<div class="prev">
  <div class="between">
    <h2>Preview</h2>
    <div class="flex nav">
      {#if files.length > 1}
        <button class="icon" aria-label="Previous PDF" disabled={idx === 0} onclick={() => idx--}>‹</button>
        <small class="cut" title={file?.name}>{idx + 1} / {files.length} · {file?.name}</small>
        <button class="icon" aria-label="Next PDF" disabled={idx >= files.length - 1} onclick={() => idx++}>›</button>
      {/if}
    </div>
  </div>
  <div class="flex pager">
    <button class="icon" aria-label="Previous page" disabled={page <= 1} onclick={() => setPage(page - 1)}>‹</button>
    <label class="inline-opts">Page <input id="pvp-page" type="number" min="1" max={pageCount} value={page}
      onchange={(e) => setPage(Number((e.currentTarget as HTMLInputElement).value))} /> of {pageCount}</label>
    <button class="icon" aria-label="Next page" disabled={page >= pageCount} onclick={() => setPage(page + 1)}>›</button>
  </div>
  {#if before && after}
    <CompareImages {before} {after} {beforeW} {afterW} {stats} {note} {loading} error={err} />
  {:else if err}
    <small class="err" role="alert">{err}</small>
  {:else}
    <small>Rendering preview…</small>
  {/if}
</div>

<style>
  .prev { display: flex; flex-direction: column; gap: var(--s); margin-top: var(--m); min-width: 0; }
  .prev > .between h2 { margin: 0; }
  .nav { gap: 4px; min-width: 0; max-width: 60%; }
  .nav small { min-width: 0; }
  .pager { gap: var(--s); flex-wrap: wrap; }
  .pager input { width: 58px; }
  .err { color: var(--rose); }
</style>
