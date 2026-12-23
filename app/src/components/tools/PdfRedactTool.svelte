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
  import { REDACT_PRESETS, findText, redactPdf, savePdfBytes } from "../../lib/tools/pdfedit";

  let path = $state("");
  let doc = $state<pdfjs.PDFDocumentProxy | null>(null);
  let page = $state(1);
  let boxes = $state<Record<number, LBox[]>>({});
  let query = $state("");
  let useRegex = $state(false);
  let busy = $state(false);
  let progress = $state(0);
  let found = $state("");

  async function load(p: string) {
    if (extOf(p) !== "pdf") return;
    try {
      doc?.destroy();
      doc = await loadPdfJs(p);
      path = p;
      page = 1;
      boxes = {};
      found = "";
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  async function browse() {
    const sel = await open({ multiple: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (typeof sel === "string") load(sel);
  }
  $effect(() => onDrop((p) => load(p[0])));

  async function mark(q: string | RegExp, what: string) {
    if (!doc) return;
    const hits = await findText(doc, q);
    for (const h of hits) boxes[h.page] = [...(boxes[h.page] ?? []), { x: h.x, y: h.y, w: h.w, h: h.h, label: h.text.length > 24 ? h.text.slice(0, 22) + "…" : h.text }];
    const pagesHit = new Set(hits.map((h) => h.page)).size;
    found = hits.length ? `${hits.length} × ${what} on ${pagesHit} page${pagesHit === 1 ? "" : "s"}. Boxes are estimated from the text layout, so check each one and drag the edges if needed` : `No ${what} found. Nothing was marked, so check the document yourself (scanned pages have no text, draw boxes by hand there).`;
    if (hits.length && !boxes[page]?.length) page = hits[0].page;
  }
  function search() {
    if (!query.trim()) return;
    try {
      mark(useRegex ? new RegExp(query, "gi") : query, `"${query}"`);
    } catch {
      toast("Invalid regular expression");
    }
  }
  const total = $derived(Object.values(boxes).reduce((a, l) => a + l.length, 0));
  const pagesWith = $derived(Object.entries(boxes).filter(([, l]) => l.length).length);

  async function save() {
    busy = true;
    progress = 0;
    try {
      const all = Object.entries(boxes).flatMap(([pg, l]) => l.map((b) => ({ page: +pg, x: b.x, y: b.y, w: b.w, h: b.h })));
      const r = await redactPdf(path, all, 200, (f) => (progress = f));
      const out = await savePdfBytes(`${stemOf(baseName(path))}-redacted.pdf`, r.bytes);
      toast(`Redacted ${r.pages} page${r.pages === 1 ? "" : "s"}. The hidden text is gone from the file.`);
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
        {#if boxes[page]?.length}<button onclick={() => (boxes[page] = [])}>Clear page</button>{/if}
      </div>
      <button id="redact-save" class="primary" disabled={busy || !total} onclick={save}>{busy ? `Redacting… ${Math.round(progress * 100)}%` : `Redact ${total} area${total === 1 ? "" : "s"}`}</button>
    </div>
    <div class="bar">
      <div class="flex">
        <div class="field" style="width: 260px"><input id="redact-q" bind:value={query} placeholder="Find text to black out" onkeydown={(e) => e.key === "Enter" && search()} /></div>
        <label class="inline-opts"><input type="checkbox" bind:checked={useRegex} /> Regex</label>
        <button id="redact-find" onclick={search} disabled={!query.trim()}>Mark all</button>
        {#each Object.entries(REDACT_PRESETS) as [k, p]}<button onclick={() => mark(p.re, p.label.toLowerCase())} data-preset={k}>{p.label}</button>{/each}
      </div>
    </div>
    <small>{found ? found + " · " : ""}Draw boxes with the mouse. On saving, pages with boxes become images with the areas painted black, so the text underneath is really gone. Other pages stay unchanged. {pagesWith ? `${pagesWith} page${pagesWith === 1 ? "" : "s"} affected.` : ""}</small>
    <PdfPage {doc} {page}>
      {#snippet overlay()}<BoxLayer bind:boxes={() => boxes[page] ?? [], (v) => (boxes[page] = v)} style="redact" />{/snippet}
    </PdfPage>
  {:else}
    <button class="drop" onclick={browse}><Icon name="up" />Drop a PDF here or click to browse<small>Black out names, numbers or whole areas. The text underneath is truly removed, not just covered.</small></button>
  {/if}
</div>
