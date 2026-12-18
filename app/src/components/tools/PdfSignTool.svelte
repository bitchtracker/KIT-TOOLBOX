<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import type * as pdfjs from "pdfjs-dist";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import PdfPage from "../PdfPage.svelte";
  import BoxLayer, { type LBox } from "../BoxLayer.svelte";
  import { baseName, extOf, reveal, stemOf } from "../../lib/backend";
  import { loadImagePath } from "../../lib/imaging";
  import { toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";
  import { loadPdfJs } from "../../lib/tools/pdf";
  import { savePdfBytes, stampPdf, trimmedPng } from "../../lib/tools/pdfedit";

  interface Sig { url: string; png: Uint8Array; w: number; h: number }
  type Placed = LBox & { sig: number };
  const STORE = "kit.signatures.v1";

  let path = $state("");
  let doc = $state<pdfjs.PDFDocumentProxy | null>(null);
  let page = $state(1);
  let placed = $state<Record<number, Placed[]>>({});
  let sigs = $state<Sig[]>([]);
  let active = $state(-1);
  let tab = $state<"draw" | "type" | "image">("draw");
  let typed = $state("");
  let font = $state("Segoe Script");
  let ink = $state("#1a2a6c");
  let remember = $state(false);
  let busy = $state(false);
  let pad: HTMLCanvasElement | undefined = $state();
  let drawing = false;
  let empty = $state(true);

  const toBytes = (url: string) => Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0));
  $effect(() => {
    try {
      const saved: string[] = JSON.parse(localStorage.getItem(STORE) ?? "[]");
      Promise.all(saved.map(async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        return { url, png: toBytes(url), w: img.width, h: img.height };
      })).then((s) => { if (!sigs.length) { sigs = s; remember = s.length > 0; } });
    } catch { /* ignore */ }
  });
  function persist() {
    if (remember) localStorage.setItem(STORE, JSON.stringify(sigs.map((s) => s.url)));
    else localStorage.removeItem(STORE);
  }

  async function load(p: string) {
    if (extOf(p) !== "pdf") return;
    try {
      doc?.destroy();
      doc = await loadPdfJs(p);
      path = p;
      page = 1;
      placed = {};
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  async function browse() {
    const sel = await open({ multiple: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (typeof sel === "string") load(sel);
  }
  $effect(() => onDrop((p) => load(p[0])));

  // --- signature pad ---
  function padPos(e: PointerEvent) {
    const r = pad!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * pad!.width, ((e.clientY - r.top) / r.height) * pad!.height];
  }
  let lastPt: number[] = [];
  function padDown(e: PointerEvent) {
    drawing = true;
    lastPt = padPos(e);
    pad!.setPointerCapture(e.pointerId);
  }
  function padMove(e: PointerEvent) {
    if (!drawing) return;
    const ctx = pad!.getContext("2d")!;
    const p = padPos(e);
    const speed = Math.hypot(p[0] - lastPt[0], p[1] - lastPt[1]);
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(2.2, 5 - speed / 12); // a little thinner when fast, like a real pen
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(lastPt[0], lastPt[1]);
    ctx.lineTo(p[0], p[1]);
    ctx.stroke();
    lastPt = p;
    empty = false;
  }
  function clearPad() {
    pad?.getContext("2d")!.clearRect(0, 0, pad.width, pad.height);
    empty = true;
  }
  async function addSig(c: HTMLCanvasElement) {
    const t = await trimmedPng(c);
    if (!t) return toast("Nothing to add yet.");
    sigs = [...sigs, { url: t.url, png: t.png, w: t.w, h: t.h }];
    active = sigs.length - 1;
    persist();
    toast("Signature ready. Click on the page to place it.");
  }
  async function addTyped() {
    if (!typed.trim()) return;
    const c = document.createElement("canvas");
    c.width = 1400;
    c.height = 360;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = ink;
    ctx.font = `200px "${font}", cursive`;
    ctx.textBaseline = "middle";
    ctx.fillText(typed, 20, 180, 1360);
    await addSig(c);
  }
  async function addImage() {
    const sel = await open({ multiple: false, filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "heic"] }] });
    if (typeof sel !== "string") return;
    const img = await loadImagePath(sel);
    const c = document.createElement("canvas");
    const s = Math.min(1, 1400 / img.width);
    c.width = img.width * s;
    c.height = img.height * s;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    // make paper white transparent so a photo/scan of a signature sits cleanly on the page
    const d = ctx.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < d.data.length; i += 4) {
      const l = (d.data[i] + d.data[i + 1] + d.data[i + 2]) / 3;
      if (l > 200) d.data[i + 3] = 0;
      else if (l > 150) d.data[i + 3] = Math.round(((200 - l) / 50) * d.data[i + 3]);
    }
    ctx.putImageData(d, 0, 0);
    await addSig(c);
  }
  function today() {
    const c = document.createElement("canvas");
    c.width = 900;
    c.height = 140;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#111";
    ctx.font = `96px "Segoe UI", sans-serif`;
    ctx.textBaseline = "middle";
    ctx.fillText(new Date().toLocaleDateString(), 10, 70);
    addSig(c);
  }
  function removeSig(i: number) {
    sigs = sigs.filter((_, j) => j !== i);
    for (const k of Object.keys(placed)) placed[+k] = placed[+k].filter((p) => p.sig !== i).map((p) => ({ ...p, sig: p.sig > i ? p.sig - 1 : p.sig }));
    active = -1;
    persist();
  }

  // --- placing ---
  let pageSize = $state({ w: 1, h: 1 });
  function place(e: MouseEvent) {
    if (active < 0 || !sigs[active]) return;
    if ((e.target as HTMLElement).closest(".box")) return; // clicking/dragging a placed signature
    const t = e.currentTarget as HTMLElement;
    const r = t.getBoundingClientRect();
    const s = sigs[active];
    const w = 0.28;
    const ratio = s.w / s.h; // pixel aspect
    const h = (w * r.width) / ratio / r.height;
    const x = Math.min(1 - w, Math.max(0, (e.clientX - r.left) / r.width - w / 2));
    const y = Math.min(1 - h, Math.max(0, (e.clientY - r.top) / r.height - h / 2));
    placed[page] = [...(placed[page] ?? []), { x, y, w, h, img: s.url, ratio, sig: active }];
  }
  const count = $derived(Object.values(placed).reduce((a, l) => a + l.length, 0));

  async function save() {
    if (!count) return;
    busy = true;
    try {
      const stamps = Object.entries(placed).flatMap(([pg, list]) => list.map((b) => ({ page: +pg, x: b.x, y: b.y, w: b.w, h: b.h, png: sigs[b.sig].png })));
      const out = await savePdfBytes(`${stemOf(baseName(path))}-signed.pdf`, await stampPdf(path, stamps));
      toast(`Signed: ${baseName(out)}`);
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
      </div>
      <button id="sign-save" class="primary" disabled={busy || !count} onclick={save}>Save signed PDF</button>
    </div>
    <div class="cols">
      <div class="grow">
        <PdfPage {doc} {page} onsize={(w, h) => (pageSize = { w, h })}>
          {#snippet overlay()}
            <div class="place" class:armed={active >= 0} onclick={place} role="presentation">
              <BoxLayer bind:boxes={() => placed[page] ?? [], (v) => (placed[page] = v as Placed[])} draw={false} style="stamp" />
            </div>
          {/snippet}
        </PdfPage>
      </div>
      <aside class="panel side">
        <h2>Signatures</h2>
        <div class="seg">
          <button class:on={tab === "draw"} onclick={() => (tab = "draw")}>Draw</button>
          <button class:on={tab === "type"} onclick={() => (tab = "type")}>Type</button>
          <button class:on={tab === "image"} onclick={() => (tab = "image")}>Image</button>
        </div>
        {#if tab === "draw"}
          <canvas class="padc" bind:this={pad} width="700" height="240" onpointerdown={padDown} onpointermove={padMove} onpointerup={() => (drawing = false)}></canvas>
          <div class="flex"><input type="color" bind:value={ink} aria-label="Ink color" /><button onclick={clearPad}>Clear</button><button class="grow" disabled={empty} onclick={() => pad && addSig(pad)}>Use</button></div>
        {:else if tab === "type"}
          <div class="field"><input bind:value={typed} placeholder="Your name" /></div>
          <div class="flex"><select bind:value={font}><option>Segoe Script</option><option>Ink Free</option><option>Lucida Handwriting</option><option>Brush Script MT</option></select><input type="color" bind:value={ink} aria-label="Ink color" /></div>
          <div class="preview" style={`font-family: "${font}", cursive; color: ${ink}`}>{typed || "Your name"}</div>
          <button disabled={!typed.trim()} onclick={addTyped}>Use</button>
        {:else}
          <button onclick={addImage}>Choose a photo or scan…</button>
          <small>White paper is made transparent automatically.</small>
        {/if}
        <button onclick={today}>Add today's date</button>
        {#if sigs.length}
          <small>Click one, then click on the page to place it. Drag to move, corner to resize.</small>
          <div class="sigs">
            {#each sigs as s, i}
              <div class="sig" class:on={active === i}>
                <button class="pick" onclick={() => (active = active === i ? -1 : i)}><img src={s.url} alt="Signature" /></button>
                <button class="icon" aria-label="Delete signature" onclick={() => removeSig(i)}><Icon name="x" /></button>
              </div>
            {/each}
          </div>
          <label class="inline-opts"><input type="checkbox" bind:checked={remember} onchange={persist} /> Remember on this PC</label>
        {/if}
        <small>{count} placed</small>
      </aside>
    </div>
  {:else}
    <button class="drop" onclick={browse}><Icon name="up" />Drop a PDF here or click to browse<small>Draw, type or import your signature and place it anywhere</small></button>
  {/if}
</div>

<style>
  .cols { display: flex; gap: var(--l); align-items: flex-start; }
  .side { width: 300px; flex: none; gap: var(--m); position: sticky; top: 0; }
  .padc { width: 100%; aspect-ratio: 700 / 240; background: #fff; border-radius: var(--r); touch-action: none; cursor: crosshair; }
  .preview { background: #fff; border-radius: var(--r); padding: 8px 12px; font-size: 30px; min-height: 56px; overflow: hidden; white-space: nowrap; }
  .sigs { display: grid; gap: 6px; }
  .sig { display: flex; align-items: center; gap: 4px; border: 1px solid var(--edge); border-radius: var(--r); padding: 4px; background: #fff; }
  .sig.on { outline: 2px solid var(--accent); }
  .sig .pick { flex: 1; height: 54px; background: transparent; border: 0; padding: 0; }
  .sig img { max-height: 50px; max-width: 100%; }
  .sig .icon { color: #333; }
  .place { position: absolute; inset: 0; }
  .place.armed { cursor: copy; }
  select { flex: 1; min-width: 0; height: 32px; background: var(--base); color: var(--ink); border: 1px solid var(--edge); border-radius: 6px; padding: 0 8px; }
  input[type="color"] { flex: none; width: 40px; height: 32px; padding: 2px; background: var(--base); border: 1px solid var(--edge); border-radius: 6px; }
</style>
