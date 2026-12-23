<script lang="ts">
  // Remove Background: local segmentation model (ONNX Runtime Web), batch, new backgrounds, edge refinement, manual brush.
  import { onMount } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../../Icon.svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import CompareImages from "../../CompareImages.svelte";
  import { baseName, expandPaths, extOf, reveal, stemOf } from "../../../lib/backend";
  import { loadImagePath, saveCanvas } from "../../../lib/imaging";
  import { IMAGE_EXT } from "../../../lib/media";
  import { settings, toast } from "../../../lib/state.svelte";
  import { webgpuAvailable } from "../../../lib/onnx";
  import { MODELS, formatBytes } from "../../../lib/aimodels";
  import { installedPath, models as installed, refreshModels } from "../../../lib/aimodels.svelte";
  import { onDrop } from "../../../lib/toolkit";
  import { EDIT_ERASE, EDIT_KEEP, REFINE_DEFAULTS, outName, paintLine, refineMask, type Refine } from "../../../lib/removebg";
  import { compose, segment, type Background, type Segmentation, type Src } from "../../../lib/removebgrun";

  type Status = "idle" | "working" | "ready" | "saved" | "failed";
  interface Item { id: number; path: string; name: string; status: Status; error: string; w: number; h: number; edits: Uint8Array | null; out: string; model: string }

  const modelDefs = MODELS.filter((m) => m.task === "removebg");
  // the big model by default; the small one when there is no GPU to run it on (a CPU takes far too long at 1024 px)
  let model = $state("isnet-general");
  const def = $derived(modelDefs.find((m) => m.id === model)!);

  let items = $state<Item[]>([]);
  let sel = $state(-1);
  let nextId = 1;
  // heavy per-item data lives outside the reactive state
  const imgs = new Map<number, HTMLImageElement>();
  const segs = new Map<number, Segmentation>();
  const small = new Map<number, HTMLCanvasElement>(); // image at working size (fast brush preview)

  let bgKind = $state<"transparent" | "color" | "blur" | "image">("transparent");
  let bgColor = $state("#ffffff");
  let bgBlur = $state(8);
  let bgImagePath = $state("");
  let bgImg: HTMLImageElement | null = null;
  let fmt = $state<"png" | "webp" | "jpg">("png");
  let refine = $state<Refine>({ ...REFINE_DEFAULTS });
  let view = $state<"compare" | "brush">("compare");
  let tool = $state<"keep" | "erase">("erase");
  let brush = $state(24);

  let busy = $state(false);
  let batch = $state<{ done: number; total: number } | null>(null);
  let cancel = false;
  let info = $state("");
  let beforeUrl = $state("");
  let afterUrl = $state("");
  let beforeW = $state(0);
  let loading = $state(false);
  let err = $state("");

  const cur = $derived(items[sel] ?? null);
  const hasSeg = $derived(cur ? (cur.status === "ready" || cur.status === "saved") && cur.model === model : false);
  const bg = $derived<Background>(
    bgKind === "color" ? { kind: "color", color: bgColor } : bgKind === "blur" ? { kind: "blur", amount: bgBlur } : bgKind === "image" && bgImg ? { kind: "image", img: bgImg } : { kind: "transparent" },
  );
  const outFmt = $derived(bgKind === "transparent" && fmt === "jpg" ? "png" : fmt);

  // ------------------------------------------------------------------ files
  async function add(paths: string[]) {
    const entries = await expandPaths(paths);
    const have = new Set(items.map((i) => i.path.toLowerCase()));
    const fresh = entries.filter((e) => IMAGE_EXT.includes(extOf(e.path)) && !have.has(e.path.toLowerCase()));
    if (!fresh.length) {
      if (entries.length) toast("No supported images in there.");
      return;
    }
    for (const e of fresh) items.push({ id: nextId++, path: e.path, name: baseName(e.path), status: "idle", error: "", w: 0, h: 0, edits: null, out: "", model: "" });
    if (sel < 0) await select(0);
  }

  async function pick() {
    const r = await open({ multiple: true, filters: [{ name: "Images", extensions: IMAGE_EXT }] });
    if (Array.isArray(r) && r.length) await add(r);
  }

  function remove(i: number) {
    const it = items[i];
    imgs.delete(it.id); segs.delete(it.id); small.delete(it.id);
    items.splice(i, 1);
    if (!items.length) { sel = -1; clearPreview(); } else if (sel >= items.length || i < sel) void select(Math.min(Math.max(0, i < sel ? sel - 1 : sel), items.length - 1));
    else if (i === sel) void select(sel);
  }

  function clearAll() { items = []; imgs.clear(); segs.clear(); small.clear(); sel = -1; clearPreview(); }

  async function imageOf(it: Item): Promise<HTMLImageElement> {
    let img = imgs.get(it.id);
    if (!img) {
      img = await loadImagePath(it.path);
      imgs.set(it.id, img);
      it.w = img.naturalWidth;
      it.h = img.naturalHeight;
    }
    return img;
  }

  const running = new Map<string, Promise<Segmentation>>();

  /** Run the model for one image (cached per model; concurrent calls share one run). */
  function ensureSeg(it: Item): Promise<Segmentation> {
    const m = model;
    const have = segs.get(it.id);
    if (have && it.model === m) return Promise.resolve(have);
    const key = `${it.id}:${m}`;
    let p = running.get(key);
    if (!p) {
      p = (async () => {
        it.status = "working";
        it.error = "";
        try {
          const img = await imageOf(it);
          const s = await segment(img, m, settings.ai.gpu);
          if (m !== model) throw new Error("cancelled"); // the model was switched meanwhile: this result is stale
          segs.set(it.id, s);
          it.model = m;
          if (it.edits && it.edits.length !== s.w * s.h) it.edits = null;
          const sm = document.createElement("canvas");
          sm.width = s.w; sm.height = s.h;
          sm.getContext("2d")!.drawImage(img, 0, 0, s.w, s.h);
          small.set(it.id, sm);
          it.status = "ready";
          info = `${s.ms} ms on ${s.ep === "webgpu" ? "the GPU (WebGPU)" : "the CPU (WASM)"}${s.fallback ? ` · ${s.fallback}` : ""}`;
          return s;
        } catch (e) {
          it.status = e instanceof Error && e.message === "cancelled" ? "idle" : "failed";
          if (it.status === "failed") it.error = e instanceof Error ? e.message : String(e);
          throw e;
        } finally {
          running.delete(key);
        }
      })();
      running.set(key, p);
    }
    return p;
  }

  // ------------------------------------------------------------------ preview
  function clearPreview() {
    if (beforeUrl) URL.revokeObjectURL(beforeUrl);
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    beforeUrl = afterUrl = "";
    info = "";
    err = "";
  }

  async function select(i: number) {
    sel = i;
    clearPreview();
    const it = items[i];
    if (!it) return;
    loading = true;
    try {
      const img = await imageOf(it);
      const blob = await new Promise<Blob | null>((r) => {
        const c = document.createElement("canvas");
        const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        c.toBlob(r, "image/png");
      });
      if (sel !== i) return;
      beforeUrl = blob ? URL.createObjectURL(blob) : "";
      beforeW = img.naturalWidth;
      await ensureSeg(it);
      if (sel === i) await renderPreview();
    } catch (e) {
      if (!(e instanceof Error && e.message === "cancelled")) err = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let canvasEl = $state<HTMLCanvasElement | undefined>();
  let overlay: Uint8Array | null = null;

  function workBg(): Background {
    return bg;
  }

  /** Re-render the "after" picture (debounced; the brush canvas redraws immediately). */
  function renderPreview(delay = 0): Promise<void> {
    clearTimeout(timer);
    return new Promise((resolve) => {
      timer = setTimeout(async () => {
        const it = cur;
        const s = it && segs.get(it.id);
        const sm = it && small.get(it.id);
        if (!it || !s || !sm || it.model !== model) return resolve();
        const c = compose(sm, s, refine, it.edits, workBg(), s.w, s.h);
        if (view === "brush") drawBrush(c, it, s);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
        if (blob && cur === it) {
          const old = afterUrl;
          afterUrl = URL.createObjectURL(blob);
          if (old) URL.revokeObjectURL(old);
        }
        resolve();
      }, delay);
    });
  }

  function drawBrush(result: HTMLCanvasElement, it: Item, s: Segmentation) {
    if (!canvasEl) return;
    canvasEl.width = s.w; canvasEl.height = s.h;
    const x = canvasEl.getContext("2d")!;
    x.drawImage(result, 0, 0);
    if (it.edits) {
      const id = x.getImageData(0, 0, s.w, s.h);
      for (let i = 0; i < it.edits.length; i++) {
        const e = it.edits[i];
        if (!e) continue;
        const o = i * 4;
        const [r, g, b] = e === EDIT_KEEP ? [60, 220, 120] : [240, 70, 90];
        id.data[o] = id.data[o] * 0.65 + r * 0.35; id.data[o + 1] = id.data[o + 1] * 0.65 + g * 0.35; id.data[o + 2] = id.data[o + 2] * 0.65 + b * 0.35;
        id.data[o + 3] = Math.max(id.data[o + 3], 90);
      }
      x.putImageData(id, 0, 0);
    }
  }

  // re-render whenever an option that changes the picture changes
  $effect(() => {
    void [refine.grow, refine.feather, refine.hardness, bgKind, bgColor, bgBlur, bgImg, view, hasSeg, sel];
    if (hasSeg) void renderPreview(120);
  });

  // ------------------------------------------------------------------ brush
  let painting: { x: number; y: number } | null = null;
  function at(e: PointerEvent) {
    const r = canvasEl!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * canvasEl!.width, y: ((e.clientY - r.top) / r.height) * canvasEl!.height };
  }
  function paint(e: PointerEvent, from: { x: number; y: number }) {
    const it = cur, s = it && segs.get(it.id);
    if (!it || !s) return;
    it.edits ??= new Uint8Array(s.w * s.h);
    const p = at(e);
    const r = (brush / 100) * Math.max(s.w, s.h) * 0.08 + 1;
    paintLine(it.edits, s.w, s.h, from.x, from.y, p.x, p.y, r, e.shiftKey ? 0 : tool === "keep" ? EDIT_KEEP : EDIT_ERASE);
    painting = p;
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; void renderPreview(); });
  }
  let raf = 0;
  function down(e: PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    painting = at(e);
    paint(e, painting);
  }
  function move(e: PointerEvent) { if (painting) paint(e, painting); }
  function up() { painting = null; }
  function clearBrush() { if (cur) { cur.edits = null; void renderPreview(); } }

  // ------------------------------------------------------------------ export
  async function exportItem(it: Item): Promise<string> {
    const s = await ensureSeg(it);
    const img = await imageOf(it);
    const c = compose(img as Src, s, refine, it.edits, bg);
    const path = await saveCanvas(c, outName(stemOf(it.path), bgKind === "transparent" ? "nobg" : "newbg"), outFmt);
    it.out = path;
    it.status = "saved";
    return path;
  }

  async function saveOne() {
    if (!cur || busy) return;
    busy = true;
    try {
      const p = await exportItem(cur);
      toast(`Saved ${baseName(p)}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally { busy = false; }
  }

  async function saveAll() {
    if (busy || !items.length) return;
    busy = true; cancel = false;
    batch = { done: 0, total: items.length };
    let ok = 0, failed = 0;
    for (const it of items) {
      if (cancel) break;
      try { await exportItem(it); ok++; } catch (e) {
        failed++;
        if (e instanceof Error && e.message === "cancelled") break;
      } finally {
        if (it !== cur) { imgs.delete(it.id); segs.delete(it.id); small.delete(it.id); } // a big batch must not keep every decoded photo and mask
      }
      batch = { done: batch.done + 1, total: batch.total };
    }
    batch = null; busy = false;
    toast(cancel ? `Stopped after ${ok} image${ok === 1 ? "" : "s"}` : `Saved ${ok} image${ok === 1 ? "" : "s"}${failed ? `, ${failed} failed` : ""}`);
    if (cur) void renderPreview();
  }

  async function pickBgImage() {
    const r = await open({ multiple: false, filters: [{ name: "Images", extensions: IMAGE_EXT }] });
    if (typeof r !== "string") return;
    bgImg = await loadImagePath(r);
    bgImagePath = r;
  }

  async function modelChanged() {
    segs.clear(); small.clear();
    for (const it of items) { it.status = "idle"; it.model = ""; }
    if (cur) await select(sel);
  }

  onMount(() => {
    void refreshModels();
    void webgpuAvailable().then((ok) => { if ((!ok || settings.ai.gpu === "cpu") && !items.length) model = "u2netp"; });
    const w = window as unknown as { __kitRemoveBg?: unknown };
    if (import.meta.env.DEV) {
      w.__kitRemoveBg = {
        state: () => ({ items: items.map((i) => ({ ...i, edits: i.edits ? i.edits.reduce((n, v) => n + (v ? 1 : 0), 0) : 0 })), sel, info, model, bgKind, view, hasSeg }),
        setBgImage: async (p: string) => { bgImg = await loadImagePath(p); bgImagePath = p; },
        mask: () => { const it = cur, s = it && segs.get(it.id); return s ? { w: s.w, h: s.h, m: refineMask(s.mask, s.w, s.h, refine, it!.edits) } : null; },
      };
    }
    return () => { clearPreview(); clearTimeout(timer); if (import.meta.env.DEV) delete w.__kitRemoveBg; };
  });
  $effect(() => onDrop((p) => void add(p)));
</script>

<ToolHeader />
<div class="pad ttool rb">
  <div class="bar">
    <div class="flex">
      <button id="rb-add" onclick={pick}><Icon name="file" />Add images</button>
      {#if items.length}<button onclick={clearAll} disabled={busy}>Clear</button>{/if}
    </div>
    <div class="flex">
      {#if batch}
        <small id="rb-progress">{batch.done} of {batch.total}</small>
        <button id="rb-cancel" class="outline" onclick={() => (cancel = true)}>Stop</button>
      {:else}
        <button id="rb-save" disabled={busy || !cur || !hasSeg} onclick={saveOne}><Icon name="Download" />Save this one</button>
        <button id="rb-save-all" class="primary" disabled={busy || items.length < 1} onclick={saveAll}>{items.length > 1 ? `Save all ${items.length}` : "Save"}</button>
      {/if}
    </div>
  </div>

  {#if !items.length}
    <button class="drop" id="rb-drop" onclick={pick}><Icon name="Images" /><span>Drop images here or click to add</span><small>PNG, JPG, WebP, HEIC… Your pictures never leave this PC.</small></button>
  {:else}
    <div class="layout">
      <section class="main">
        <div class="files" role="listbox" aria-label="Images">
          {#each items as it, i (it.id)}
            <div class="file" class:on={i === sel} role="option" aria-selected={i === sel} data-status={it.status}>
              <button class="name" title={it.path} onclick={() => select(i)}>
                <span class="st" class:ok={it.status === "saved"} class:bad={it.status === "failed"}>{it.status === "working" ? "…" : it.status === "saved" ? "✓" : it.status === "failed" ? "!" : ""}</span>{it.name}
              </button>
              {#if it.out}<button class="icon" aria-label="Show in folder" title="Show in folder" onclick={() => reveal(it.out)}><Icon name="folder" /></button>{/if}
              <button class="icon" aria-label="Remove" title="Remove from the list" disabled={busy} onclick={() => remove(i)}><Icon name="x" /></button>
            </div>
          {/each}
        </div>

        {#if cur}
          <div class="between">
            <div class="seg" role="group" aria-label="View">
              <button id="rb-view-compare" class:on={view === "compare"} onclick={() => (view = "compare")}>Before / after</button>
              <button id="rb-view-brush" class:on={view === "brush"} disabled={!hasSeg} onclick={() => (view = "brush")}>Touch up</button>
            </div>
            {#if view === "brush"}
              <div class="flex">
                <div class="seg" role="group" aria-label="Brush">
                  <button id="rb-keep" class:on={tool === "keep"} onclick={() => (tool = "keep")} title="Paint back parts of the subject">Keep</button>
                  <button id="rb-erase" class:on={tool === "erase"} onclick={() => (tool = "erase")} title="Paint away parts of the background">Erase</button>
                </div>
                <label class="inline-opts">Size <input id="rb-brush" type="range" min="1" max="100" bind:value={brush} /></label>
                <button onclick={clearBrush} disabled={!cur.edits}>Reset brush</button>
              </div>
            {/if}
          </div>
          {#if cur.status === "failed"}<p class="err" role="alert">{cur.error}</p>{/if}
          {#if err}<p class="err" role="alert">{err}</p>{/if}
          {#if view === "compare"}
            <CompareImages before={beforeUrl} after={afterUrl} {beforeW} transparent={bgKind === "transparent"} stats={info} loading={loading || cur.status === "working"} />
          {:else}
            <div class="brushbox">
              <canvas id="rb-canvas" bind:this={canvasEl} onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up}></canvas>
            </div>
            <small>Paint with the mouse: <b>Keep</b> brings parts of the subject back, <b>Erase</b> removes leftovers. Hold Shift to rub out a stroke.</small>
          {/if}
        {/if}
      </section>

      <aside class="panel stack opts">
        <label class="f">Model
          <select id="rb-model" bind:value={model} onchange={modelChanged} disabled={busy}>
            {#each modelDefs as m}<option value={m.id}>{m.name} · {formatBytes(m.bytes)}{installedPath(m.id) ? "" : " · downloads on first use"}</option>{/each}
          </select>
          <small>{def.note} {def.license}.</small>
        </label>

        <div class="f">Output
          <div class="seg" role="group" aria-label="Background">
            <button id="rb-bg-transparent" class:on={bgKind === "transparent"} onclick={() => (bgKind = "transparent")}>Transparent</button>
            <button id="rb-bg-color" class:on={bgKind === "color"} onclick={() => (bgKind = "color")}>Colour</button>
            <button id="rb-bg-blur" class:on={bgKind === "blur"} onclick={() => (bgKind = "blur")}>Blur</button>
            <button id="rb-bg-image" class:on={bgKind === "image"} onclick={() => (bgKind = "image")}>Image</button>
          </div>
          {#if bgKind === "color"}<label class="inline-opts">Colour <input id="rb-color" type="color" bind:value={bgColor} /></label>{/if}
          {#if bgKind === "blur"}<label class="inline-opts">Blur <input id="rb-blur" type="range" min="1" max="30" bind:value={bgBlur} /></label>{/if}
          {#if bgKind === "image"}
            <div class="flex"><button id="rb-bgpick" onclick={pickBgImage}>Choose picture…</button><small class="cut">{bgImagePath ? baseName(bgImagePath) : "none yet"}</small></div>
          {/if}
          <label class="inline-opts">Save as
            <select id="rb-fmt" bind:value={fmt}>
              <option value="png">PNG</option><option value="webp">WebP</option>
              {#if bgKind !== "transparent"}<option value="jpg">JPG</option>{/if}
            </select>
          </label>
        </div>

        <div class="f">Edges
          <label class="inline-opts">Shrink ← → Grow <input id="rb-grow" type="range" min="-10" max="10" step="0.5" bind:value={refine.grow} /><b>{refine.grow}</b></label>
          <label class="inline-opts">Feather <input id="rb-feather" type="range" min="0" max="12" step="0.5" bind:value={refine.feather} /><b>{refine.feather}</b></label>
          <label class="inline-opts">Hardness <input id="rb-hard" type="range" min="0" max="1" step="0.05" bind:value={refine.hardness} /><b>{refine.hardness}</b></label>
          <button onclick={() => (refine = { ...REFINE_DEFAULTS })}>Reset edges</button>
        </div>
        <small>The original files are never changed. Results go to your output folder as “name-nobg”.</small>
      </aside>
    </div>
  {/if}
</div>

<style>
  .layout { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: var(--m); align-items: start; }
  .main { display: grid; gap: var(--s); min-width: 0; }
  .opts { gap: var(--m); min-width: 0; overflow: hidden; }
  .opts :global(.seg) { display: flex; }
  .opts :global(.seg button) { flex: 1 1 auto; padding: 0 8px; }
  .f :global(label.inline-opts) { white-space: nowrap; }
  .opts :global(select) { width: 100%; }
  .f { display: grid; gap: 6px; color: var(--muted); font-size: var(--sm); }
  .f small { color: var(--muted); line-height: 1.4; }
  .files { display: flex; flex-wrap: wrap; gap: 6px; max-height: 96px; overflow: auto; }
  .file { display: flex; align-items: center; border: 1px solid var(--edge); border-radius: 6px; background: var(--panel); max-width: 260px; }
  .file.on { border-color: var(--accent); }
  .file .name { height: 28px; padding: 0 8px; background: none; border: 0; color: var(--ink); max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--sm); }
  .file .icon { width: 24px; height: 28px; }
  .st { display: inline-block; min-width: 12px; margin-right: 4px; color: var(--muted); }
  .st.ok { color: var(--accent); }
  .st.bad { color: var(--rose); }
  .brushbox { border: 1px solid var(--edge); border-radius: 6px; padding: 6px; display: flex; justify-content: center; background: repeating-conic-gradient(#2a2a2a 0 25%, #222 0 50%) 0 0 / 16px 16px; }
  .brushbox canvas { max-width: 100%; max-height: 520px; cursor: crosshair; touch-action: none; }
  b { color: var(--heading); font-weight: 500; min-width: 28px; text-align: right; }
  .cut { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
  input[type="range"] { accent-color: var(--accent); flex: 1; min-width: 80px; }
  .inline-opts { flex-wrap: nowrap; }
  .bar { flex-wrap: wrap; }
</style>
