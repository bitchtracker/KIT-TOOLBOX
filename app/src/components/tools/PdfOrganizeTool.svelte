<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, extOf, reveal, stemOf } from "../../lib/backend";
  import { toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";
  import { loadPdfJs } from "../../lib/tools/pdf";
  import { buildPdf, renderPage, savePdfBytes } from "../../lib/tools/pdfedit";

  interface P { id: number; src: number; index: number; rotate: number; thumb: string; sel: boolean }
  let sources = $state<string[]>([]);
  let pages = $state<P[]>([]);
  let loading = $state("");
  let busy = $state(false);
  let seq = 0;
  let last = -1;

  async function add(paths: string[]) {
    for (const path of paths.filter((p) => extOf(p) === "pdf")) {
      loading = `Reading ${baseName(path)}…`;
      try {
        const doc = await loadPdfJs(path);
        const src = sources.length;
        sources = [...sources, path];
        for (let n = 1; n <= doc.numPages; n++) {
          loading = `Reading ${baseName(path)}… page ${n} of ${doc.numPages}`;
          const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
          const c = await renderPage(doc, n, 150 / Math.max(vp.width, vp.height));
          pages.push({ id: seq++, src, index: n - 1, rotate: 0, thumb: c.toDataURL("image/jpeg", 0.75), sel: false });
        }
        await doc.destroy();
      } catch (e) {
        toast(String(e instanceof Error ? e.message : e));
      }
    }
    loading = "";
  }
  async function browse() {
    const sel = await open({ multiple: true, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (sel) add(Array.isArray(sel) ? sel : [sel]);
  }
  $effect(() => onDrop((p) => add(p)));

  const selected = $derived(pages.filter((p) => p.sel));
  function pick(i: number, e: MouseEvent) {
    if (e.shiftKey && last >= 0) {
      const [a, b] = [Math.min(last, i), Math.max(last, i)];
      pages.forEach((p, j) => (p.sel = j >= a && j <= b));
    } else if (e.ctrlKey) pages[i].sel = !pages[i].sel;
    else pages.forEach((p, j) => (p.sel = j === i ? !p.sel || selected.length > 1 : false));
    last = i;
  }
  const targets = () => (selected.length ? selected : pages);
  function rotate(d: number) {
    for (const p of targets()) p.rotate = (p.rotate + d + 360) % 360;
  }
  function remove() {
    if (!selected.length) return;
    pages = pages.filter((p) => !p.sel);
  }
  function duplicate() {
    const out: P[] = [];
    for (const p of pages) {
      out.push(p);
      if (p.sel) out.push({ ...p, id: seq++, sel: false });
    }
    pages = out;
  }
  function moveSel(where: "start" | "end" | -1 | 1) {
    if (!selected.length) return;
    if (where === "start" || where === "end") {
      const s = pages.filter((p) => p.sel), r = pages.filter((p) => !p.sel);
      pages = where === "start" ? [...s, ...r] : [...r, ...s];
      return;
    }
    const arr = [...pages];
    const idx = arr.map((p, i) => (p.sel ? i : -1)).filter((i) => i >= 0);
    for (const i of where === -1 ? idx : idx.reverse()) {
      const j = i + where;
      if (j < 0 || j >= arr.length || arr[j].sel) continue;
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    pages = arr;
  }

  // pointer-based drag to reorder (HTML5 drag & drop is disabled by Tauri's file-drop handling)
  let drag = $state<{ from: number; over: number; active: boolean; x0: number; y0: number } | null>(null);
  function down(i: number, e: PointerEvent) {
    if (e.button !== 0) return;
    drag = { from: i, over: i, active: false, x0: e.clientX, y0: e.clientY };
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    if (!drag.active && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6) drag.active = true;
    if (!drag.active) return;
    const el = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest("[data-idx]") as HTMLElement | null;
    if (el) drag.over = Number(el.dataset.idx);
  }
  function up() {
    if (drag?.active && drag.over !== drag.from) {
      const arr = [...pages];
      const [m] = arr.splice(drag.from, 1);
      // the drop marker sits before the hovered page; after removing the dragged item, indices above it shift by one
      arr.splice(drag.over > drag.from ? drag.over - 1 : drag.over, 0, m);
      pages = arr;
    }
    setTimeout(() => (drag = null));
  }

  const nameFor = (suffix: string) => `${sources.length === 1 ? stemOf(baseName(sources[0])) : "Combined"}${suffix}.pdf`;
  async function save(onlySelected: boolean) {
    const list = onlySelected ? selected : pages;
    if (!list.length) return;
    busy = true;
    try {
      const bytes = await buildPdf($state.snapshot(sources), list.map((p) => ({ src: p.src, index: p.index, rotate: p.rotate })));
      const path = await savePdfBytes(nameFor(onlySelected ? "-extract" : "-organized"), bytes);
      toast(`Saved ${baseName(path)} (${list.length} pages)`);
      await reveal(path);
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
    busy = false;
  }
</script>

<svelte:window onpointermove={move} onpointerup={up} />
<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button onclick={browse}><Icon name="file" />Add PDF</button>
      {#if pages.length}
        <button onclick={() => rotate(-90)} title="Rotate left"><Icon name="rotate" />Left</button>
        <button onclick={() => rotate(90)} title="Rotate right">Right</button>
        <button disabled={!selected.length} onclick={() => moveSel(-1)} title="Move earlier">◀</button>
        <button disabled={!selected.length} onclick={() => moveSel(1)} title="Move later">▶</button>
        <button disabled={!selected.length} onclick={() => moveSel("start")}>To start</button>
        <button disabled={!selected.length} onclick={() => moveSel("end")}>To end</button>
        <button disabled={!selected.length} onclick={duplicate}>Duplicate</button>
        <button disabled={!selected.length} onclick={remove}><Icon name="x" />Delete</button>
      {/if}
    </div>
    <div class="flex">
      <button disabled={busy || !selected.length} onclick={() => save(true)}>Extract {selected.length || ""} selected</button>
      <button id="org-save" class="primary" disabled={busy || !pages.length} onclick={() => save(false)}>Save PDF</button>
    </div>
  </div>
  {#if loading}<small>{loading}</small>{/if}
  {#if pages.length}
    <small>{pages.length} pages{selected.length ? ` · ${selected.length} selected` : ""} · click to select (Ctrl/Shift for more), drag to reorder. Rotate/delete apply to the selection, or to all pages if none is selected.</small>
    <div class="grid" class:dragging={drag?.active}>
      {#each pages as p, i (p.id)}
        <button class="pg" class:sel={p.sel} class:over={drag?.active && drag.over === i && drag.from !== i} data-idx={i}
          onpointerdown={(e) => down(i, e)} onclick={(e) => { if (!drag?.active) pick(i, e); }}>
          <div class="frame"><img src={p.thumb} alt={`Page ${i + 1}`} style={`transform: rotate(${p.rotate}deg)`} draggable="false" /></div>
          <small>{i + 1}{sources.length > 1 ? ` · ${String.fromCharCode(65 + p.src)}${p.index + 1}` : ""}</small>
        </button>
      {/each}
    </div>
    {#if sources.length > 1}<small>{sources.map((s, i) => `${String.fromCharCode(65 + i)} = ${baseName(s)}`).join(" · ")}</small>{/if}
  {:else if !loading}
    <button class="drop" onclick={browse}><Icon name="up" />Drop PDFs here or click to browse<small>Reorder, rotate, delete, duplicate or extract pages. Add several PDFs to combine them.</small></button>
  {/if}
</div>

<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); gap: var(--m); user-select: none; }
  .grid.dragging { cursor: grabbing; }
  .pg { display: grid; gap: 6px; justify-items: center; padding: 8px; border-radius: var(--r); border: 1px solid transparent; background: transparent; height: auto; }
  .pg:hover { background: var(--hover); }
  .pg.sel { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
  .pg.over { box-shadow: -3px 0 0 var(--accent); }
  .frame { width: 116px; height: 150px; display: grid; place-items: center; }
  .frame img { max-width: 116px; max-height: 150px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5); transition: transform 0.15s; background: #fff; }
</style>
