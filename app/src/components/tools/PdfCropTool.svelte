<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import type * as pdfjs from "pdfjs-dist";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import PdfPage from "../PdfPage.svelte";
  import BoxLayer, { type LBox } from "../BoxLayer.svelte";
  import { baseName, extOf, reveal, stemOf } from "../../lib/backend";
  import { toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";
  import { loadPdfJs } from "../../lib/tools/pdf";
  import { contentBox, cropPdf, savePdfBytes } from "../../lib/tools/pdfedit";

  let path = $state("");
  let doc = $state<pdfjs.PDFDocumentProxy | null>(null);
  let page = $state(1);
  let boxes = $state<LBox[]>([]);
  let scope = $state<"all" | "this" | "odd" | "even">("all");
  let busy = $state(false);
  let dims = $state({ w: 0, h: 0 }); // page size in points (as displayed)

  async function load(p: string) {
    if (extOf(p) !== "pdf") return;
    try {
      doc?.destroy();
      doc = await loadPdfJs(p);
      path = p;
      page = 1;
      boxes = [{ x: 0.05, y: 0.05, w: 0.9, h: 0.9 }];
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  async function browse() {
    const sel = await open({ multiple: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (typeof sel === "string") load(sel);
  }
  $effect(() => onDrop((p) => load(p[0])));
  $effect(() => {
    if (doc) doc.getPage(page).then((pg) => { const vp = pg.getViewport({ scale: 1 }); dims = { w: vp.width, h: vp.height }; });
  });

  async function auto() {
    if (!doc) return;
    const b = await contentBox(doc, page);
    if (b) boxes = [b];
    else toast("This page looks blank.");
  }
  const mm = (pt: number) => Math.round((pt / 72) * 25.4);
  const pages = $derived.by(() => {
    if (!doc) return [];
    const all = Array.from({ length: doc.numPages }, (_, i) => i + 1);
    return scope === "this" ? [page] : scope === "odd" ? all.filter((n) => n % 2) : scope === "even" ? all.filter((n) => !(n % 2)) : all;
  });

  async function save() {
    if (!doc || !boxes[0]) return;
    busy = true;
    try {
      const b = boxes[0];
      const bytes = await cropPdf(path, { x: b.x, y: b.y, w: b.w, h: b.h }, pages);
      const out = await savePdfBytes(`${stemOf(baseName(path))}-cropped.pdf`, bytes);
      toast(`Cropped ${pages.length} page${pages.length === 1 ? "" : "s"}`);
      await reveal(out);
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
    busy = false;
  }
</script>

<ToolHeader />
<div class="pad ttool">
  {#if doc}
    <div class="bar">
      <div class="flex">
        <button onclick={browse}><Icon name="file" />Open other</button>
        <button disabled={page <= 1} onclick={() => page--}>◀</button><small>Page {page} / {doc.numPages}</small><button disabled={page >= doc.numPages} onclick={() => page++}>▶</button>
        <button onclick={auto} title="Fit the box to the page content">Fit to content</button>
        <button onclick={() => (boxes = [{ x: 0, y: 0, w: 1, h: 1 }])}>Reset</button>
      </div>
      <div class="flex">
        <div class="seg">
          <button class:on={scope === "all"} onclick={() => (scope = "all")}>All pages</button>
          <button class:on={scope === "this"} onclick={() => (scope = "this")}>This page</button>
          <button class:on={scope === "odd"} onclick={() => (scope = "odd")}>Odd</button>
          <button class:on={scope === "even"} onclick={() => (scope = "even")}>Even</button>
        </div>
        <button id="crop-save" class="primary" disabled={busy || !boxes[0]} onclick={save}>Crop {pages.length} page{pages.length === 1 ? "" : "s"}</button>
      </div>
    </div>
    {#if boxes[0]}<small>Drag the box or its corners. New size: {mm(boxes[0].w * dims.w)} × {mm(boxes[0].h * dims.h)} mm (was {mm(dims.w)} × {mm(dims.h)} mm). Content outside is hidden, not deleted.</small>{/if}
    <PdfPage {doc} {page}>
      {#snippet overlay()}<BoxLayer bind:boxes single style="crop" />{/snippet}
    </PdfPage>
  {:else}
    <button class="drop" onclick={browse}><Icon name="up" />Drop a PDF here or click to browse<small>Trim margins or cut pages down to an area</small></button>
  {/if}
</div>
