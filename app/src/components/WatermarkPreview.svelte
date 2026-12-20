<script lang="ts">
  import { hitStep } from "../lib/keys.svelte";
  // Live preview for Watermark Images: shows the chosen image with the watermark exactly as it will be saved
  // (same renderer as the export, see lib/watermark.ts). Drag the watermark anywhere; the position is kept as
  // resolution-independent fractions (opts.fx / opts.fy), so every image in the batch gets the same relative spot.
  import { loadImagePath } from "../lib/imaging";
  import { fractionsFor, placeWatermark, PRESETS, renderWatermarkLayer, type WatermarkOpts } from "../lib/watermark";
  import type { InFile } from "../lib/types";

  let { files, opts }: { files: InFile[]; opts: Record<string, any> } = $props();

  let idx = $state(0);
  let img = $state.raw<HTMLImageElement | null>(null);
  let logo = $state.raw<HTMLImageElement | null>(null);
  let err = $state("");
  let drawErr = $state("");
  let loading = $state(false);
  let canvas: HTMLCanvasElement | undefined = $state();
  let box = { x: 0, y: 0, w: 0, h: 0 }; // watermark box in image pixels (for hit-testing)
  let drag: { dx: number; dy: number } | null = null;
  let dragging = $state(false);
  let hover = $state(false);

  const cache = new Map<string, Promise<HTMLImageElement>>();
  const load = (p: string) => {
    if (!cache.has(p)) cache.set(p, loadImagePath(p));
    return cache.get(p)!;
  };

  const file = $derived(files[Math.min(idx, files.length - 1)]);
  $effect(() => {
    if (idx >= files.length) idx = Math.max(0, files.length - 1);
  });
  $effect(() => {
    const f = file;
    if (!f) return;
    let live = true;
    loading = true;
    load(f.path)
      .then((i) => { if (live) { img = i; err = ""; } })
      .catch((e) => { if (live) { img = null; err = String(e instanceof Error ? e.message : e); cache.delete(f.path); } })
      .finally(() => { if (live) loading = false; });
    return () => { live = false; };
  });
  $effect(() => {
    const p = opts.kind === "image" ? String(opts.image || "") : "";
    if (!p) { logo = null; return; }
    let live = true;
    load(p)
      .then((i) => { if (live) logo = i; })
      .catch(() => { if (live) { logo = null; cache.delete(p); } });
    return () => { live = false; };
  });

  const wo = $derived<WatermarkOpts>({
    kind: opts.kind, text: String(opts.text ?? ""), color: String(opts.color ?? "#ffffff"), size: opts.size,
    opacity: Number(opts.opacity), fx: Number(opts.fx ?? 1), fy: Number(opts.fy ?? 1),
  });

  function draw() {
    if (!canvas || !img) return;
    const W = img.naturalWidth, H = img.naturalHeight;
    // backing store: fit into ~900×560 CSS px at the screen's pixel density, never larger than the image
    const dpr = window.devicePixelRatio || 1;
    const s = Math.min(1, (900 * dpr) / W, (560 * dpr) / H);
    canvas.width = Math.max(1, Math.round(W * s));
    canvas.height = Math.max(1, Math.round(H * s));
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    box = { x: 0, y: 0, w: 0, h: 0 };
    const hasMark = wo.kind === "image" ? !!logo : wo.text.trim().length > 0;
    if (!hasMark) return;
    // full-resolution layer, scaled down: the preview is a downsized copy of the real output
    const layer = renderWatermarkLayer(wo, W, H, logo ?? undefined);
    const { x, y } = placeWatermark(W, H, layer.width, layer.height, wo.fx, wo.fy);
    box = { x, y, w: layer.width, h: layer.height };
    ctx.drawImage(layer, x * s, y * s, layer.width * s, layer.height * s);
    if (hover || dragging) {
      ctx.save();
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.lineWidth = 1 * dpr;
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.strokeRect(x * s - 0.5, y * s - 0.5, layer.width * s + 1, layer.height * s + 1);
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.lineDashOffset = 5 * dpr;
      ctx.strokeRect(x * s - 0.5, y * s - 0.5, layer.width * s + 1, layer.height * s + 1);
      ctx.restore();
    }
  }
  $effect(() => {
    void wo; void img; void logo; void canvas; void hover; void dragging;
    try {
      draw();
      drawErr = "";
    } catch (e) {
      drawErr = String(e instanceof Error ? e.message : e);
    }
  });

  function imgPt(e: PointerEvent) {
    const r = canvas!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * img!.naturalWidth, y: ((e.clientY - r.top) / r.height) * img!.naturalHeight };
  }
  const inside = (p: { x: number; y: number }) => box.w > 0 && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
  function setPos(x: number, y: number) {
    const f = fractionsFor(img!.naturalWidth, img!.naturalHeight, box.w, box.h, x, y);
    opts.fx = Math.round(f.fx * 10000) / 10000;
    opts.fy = Math.round(f.fy * 10000) / 10000;
  }
  function down(e: PointerEvent) {
    if (!img || !box.w || e.button !== 0) return;
    const p = imgPt(e);
    // grab the watermark where it was clicked; a click elsewhere moves its centre to the pointer
    drag = inside(p) ? { dx: p.x - box.x, dy: p.y - box.y } : { dx: box.w / 2, dy: box.h / 2 };
    dragging = true;
    setPos(p.x - drag.dx, p.y - drag.dy);
    canvas!.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function move(e: PointerEvent) {
    if (!img) return;
    const p = imgPt(e);
    if (drag) setPos(p.x - drag.dx, p.y - drag.dy);
    else hover = inside(p);
  }
  function up() {
    drag = null;
    dragging = false;
  }
  function nudge(e: KeyboardEvent) {
    if (!img || !box.w) return;
    const dirs: [string, number, number][] = [["watermark.left", -1, 0], ["watermark.right", 1, 0], ["watermark.up", 0, -1], ["watermark.down", 0, 1]];
    let k: number[] | undefined;
    for (const [id, dx, dy] of dirs) {
      const m = hitStep(e, id);
      if (m) { const d = (m === "big" ? 10 : 1) * Math.max(1, Math.round(img.naturalWidth / 400)); k = [dx * d, dy * d]; break; }
    }
    if (!k) return;
    e.preventDefault();
    setPos(box.x + k[0], box.y + k[1]);
  }
  const near = (a: number, b: number) => Math.abs(a - b) < 0.001;
</script>

<div class="wm-preview">
  <div class="between head">
    <h2>Preview</h2>
    {#if files.length > 1}
      <div class="flex nav">
        <button class="icon" aria-label="Previous image" disabled={idx === 0} onclick={() => idx--}>‹</button>
        <small class="cut" title={file?.name}>{idx + 1} / {files.length} · {file?.name}</small>
        <button class="icon" aria-label="Next image" disabled={idx >= files.length - 1} onclick={() => idx++}>›</button>
      </div>
    {/if}
  </div>
  {#if err || drawErr}<small class="err">{err || drawErr}</small>{/if}
  {#if img}
    <div class="stage">
      <canvas bind:this={canvas} class:grab={hover} class:grabbing={dragging} tabindex="0" aria-label="Watermark preview: drag the watermark to move it, arrow keys nudge it"
        onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} onpointerleave={() => { if (!drag) hover = false; }} onkeydown={nudge}></canvas>
    </div>
    <div class="between foot">
      <small>{img.naturalWidth} × {img.naturalHeight} px · drag to place, arrow keys to nudge</small>
      <div class="grid3" role="group" aria-label="Snap to position">
        {#each PRESETS as p}
          <button class="snap" class:on={near(wo.fx, p.fx) && near(wo.fy, p.fy)} title={p.label} aria-label={p.label} onclick={() => { opts.fx = p.fx; opts.fy = p.fy; }}><span></span></button>
        {/each}
      </div>
    </div>
  {:else if loading}
    <small>Loading preview…</small>
  {/if}
</div>

<style>
  .wm-preview { display: flex; flex-direction: column; gap: var(--s); margin-top: var(--m); }
  .head h2 { margin: 0; }
  .nav { gap: 4px; min-width: 0; max-width: 70%; }
  .nav small { min-width: 0; }
  .stage { display: flex; justify-content: center; background: repeating-conic-gradient(#2a2a2a 0 25%, #222 0 50%) 0 0 / 16px 16px; border: 1px solid var(--edge); border-radius: 6px; padding: 6px; }
  canvas { display: block; max-width: 100%; max-height: 560px; cursor: crosshair; touch-action: none; outline: none; }
  canvas.grab { cursor: grab; }
  canvas.grabbing { cursor: grabbing; }
  canvas:focus-visible { box-shadow: 0 0 0 2px var(--accent); }
  .err { color: var(--rose); }
  .grid3 { display: grid; grid-template-columns: repeat(3, 18px); gap: 3px; flex: none; }
  .snap { width: 18px; height: 18px; min-width: 0; padding: 0; border-radius: 4px; display: grid; place-items: center; }
  .snap span { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); }
  .snap.on { border-color: var(--accent); }
  .snap.on span { background: var(--accent); }
</style>
