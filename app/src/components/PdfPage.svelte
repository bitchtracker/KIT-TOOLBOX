<script lang="ts">
  // Shows one PDF page (as displayed) at a size that fits the container, with an overlay slot for boxes.
  import type * as pdfjs from "pdfjs-dist";
  import type { Snippet } from "svelte";
  import { renderPage } from "../lib/tools/pdfedit";

  let { doc, page, maxH = 0, overlay, onsize }: { doc: pdfjs.PDFDocumentProxy; page: number; maxH?: number; overlay?: Snippet<[{ w: number; h: number }]>; onsize?: (w: number, h: number) => void } = $props();
  let box: HTMLDivElement;
  let img = $state("");
  let size = $state({ w: 0, h: 0 });
  let token = 0;

  async function draw() {
    const my = ++token;
    const pg = await doc.getPage(page);
    const vp = pg.getViewport({ scale: 1 });
    const availW = Math.max(200, box?.clientWidth ?? 800);
    const availH = maxH || Math.max(300, window.innerHeight - 260);
    const fit = Math.min(availW / vp.width, availH / vp.height);
    const c = await renderPage(doc, page, fit * (window.devicePixelRatio || 1));
    if (my !== token) return;
    img = c.toDataURL("image/png");
    size = { w: Math.round(vp.width * fit), h: Math.round(vp.height * fit) };
    onsize?.(size.w, size.h);
  }
  $effect(() => {
    void doc;
    void page;
    draw();
  });
</script>

<svelte:window onresize={() => draw()} />
<div class="viewer" bind:this={box}>
  {#if img}
    <div class="page" style={`width:${size.w}px;height:${size.h}px`}>
      <img src={img} alt={`Page ${page}`} draggable="false" />
      {#if overlay}{@render overlay(size)}{/if}
    </div>
  {/if}
</div>

<style>
  .viewer { width: 100%; display: flex; justify-content: center; }
  .page { position: relative; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.5); background: #fff; user-select: none; touch-action: none; }
  .page img { width: 100%; height: 100%; display: block; }
</style>
