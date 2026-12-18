<script lang="ts" module>
  // Draw / move / resize rectangles over an area. Coordinates are normalized 0..1 of the overlay.
  export interface LBox { x: number; y: number; w: number; h: number; img?: string; ratio?: number; label?: string }
</script>

<script lang="ts">
  let {
    boxes = $bindable(),
    draw = true,
    single = false,
    style = "redact",
    onchange,
  }: { boxes: LBox[]; draw?: boolean; single?: boolean; style?: "redact" | "crop" | "stamp"; onchange?: () => void } = $props();

  let el: HTMLDivElement;
  let op: { kind: "new" | "move" | "resize"; i: number; corner: string; sx: number; sy: number; orig: LBox } | null = null;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const pos = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };

  function downBg(e: PointerEvent) {
    if (!draw || e.button !== 0) return;
    const p = pos(e);
    const b: LBox = { x: p.x, y: p.y, w: 0, h: 0 };
    if (single) boxes = [b];
    else boxes = [...boxes, b];
    op = { kind: "new", i: boxes.length - 1, corner: "se", sx: p.x, sy: p.y, orig: { ...b } };
    el.setPointerCapture(e.pointerId);
  }
  function downBox(e: PointerEvent, i: number, corner = "") {
    if (e.button !== 0) return;
    e.stopPropagation();
    const p = pos(e);
    op = { kind: corner ? "resize" : "move", i, corner, sx: p.x, sy: p.y, orig: { ...boxes[i] } };
    el.setPointerCapture(e.pointerId);
  }
  function moveP(e: PointerEvent) {
    if (!op) return;
    const p = pos(e);
    const o = op.orig;
    const b = boxes[op.i];
    if (op.kind === "new") {
      b.x = Math.min(op.sx, p.x);
      b.y = Math.min(op.sy, p.y);
      b.w = Math.abs(p.x - op.sx);
      b.h = Math.abs(p.y - op.sy);
    } else if (op.kind === "move") {
      b.x = clamp(Math.min(1 - o.w, o.x + p.x - op.sx));
      b.y = clamp(Math.min(1 - o.h, o.y + p.y - op.sy));
    } else {
      let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
      if (op.corner.includes("w")) x0 = Math.min(p.x, x1 - 0.01);
      if (op.corner.includes("e")) x1 = Math.max(p.x, x0 + 0.01);
      if (op.corner.includes("n")) y0 = Math.min(p.y, y1 - 0.01);
      if (op.corner.includes("s")) y1 = Math.max(p.y, y0 + 0.01);
      b.x = x0; b.y = y0; b.w = x1 - x0; b.h = y1 - y0;
      if (o.ratio) {
        // keep the image's aspect: ratio = width/height in pixels of the overlay
        const r = el.getBoundingClientRect();
        b.h = (b.w * r.width) / o.ratio / r.height;
        if (op.corner.includes("n")) b.y = y1 - b.h;
      }
    }
  }
  function upP() {
    if (!op) return;
    const b = boxes[op.i];
    if (op.kind === "new" && (b.w < 0.005 || b.h < 0.005)) boxes = boxes.filter((_, j) => j !== op!.i);
    op = null;
    onchange?.();
  }
  const pct = (v: number) => `${(v * 100).toFixed(3)}%`;
</script>

<div class="layer" class:draw bind:this={el} onpointerdown={downBg} onpointermove={moveP} onpointerup={upP} role="application" aria-label="Drawing area">
  {#if style === "crop" && boxes[0]}
    {@const b = boxes[0]}
    <div class="shade" style={`left:0;top:0;width:100%;height:${pct(b.y)}`}></div>
    <div class="shade" style={`left:0;top:${pct(b.y + b.h)};width:100%;bottom:0`}></div>
    <div class="shade" style={`left:0;top:${pct(b.y)};width:${pct(b.x)};height:${pct(b.h)}`}></div>
    <div class="shade" style={`left:${pct(b.x + b.w)};top:${pct(b.y)};right:0;height:${pct(b.h)}`}></div>
  {/if}
  {#each boxes as b, i}
    <div class={`box ${style}`} style={`left:${pct(b.x)};top:${pct(b.y)};width:${pct(b.w)};height:${pct(b.h)}`} onpointerdown={(e) => downBox(e, i)} role="presentation">
      {#if b.img}<img src={b.img} alt="" draggable="false" />{/if}
      {#if b.label}<span class="label">{b.label}</span>{/if}
      {#each single ? ["nw", "ne", "sw", "se"] : ["se"] as c}
        <span class={`h ${c}`} onpointerdown={(e) => downBox(e, i, c)} role="presentation"></span>
      {/each}
      {#if !single}<button class="del" aria-label="Remove" onpointerdown={(e) => e.stopPropagation()} onclick={() => { boxes = boxes.filter((_, j) => j !== i); onchange?.(); }}>×</button>{/if}
    </div>
  {/each}
</div>

<style>
  .layer { position: absolute; inset: 0; }
  .layer.draw { cursor: crosshair; }
  .shade { position: absolute; background: rgba(0, 0, 0, 0.55); pointer-events: none; }
  .box { position: absolute; cursor: move; }
  .box.redact { background: rgba(0, 0, 0, 0.85); outline: 1px solid var(--rose); }
  .box.crop { outline: 2px solid var(--accent); }
  .box.stamp { outline: 1px dashed var(--accent); }
  .box img { width: 100%; height: 100%; display: block; pointer-events: none; }
  .h { position: absolute; width: 12px; height: 12px; background: var(--accent); border: 2px solid #111; border-radius: 3px; }
  .h.nw { left: -6px; top: -6px; cursor: nwse-resize; }
  .h.ne { right: -6px; top: -6px; cursor: nesw-resize; }
  .h.sw { left: -6px; bottom: -6px; cursor: nesw-resize; }
  .h.se { right: -6px; bottom: -6px; cursor: nwse-resize; }
  .del { position: absolute; right: -10px; top: -10px; width: 20px; height: 20px; min-width: 0; padding: 0; border-radius: 50%; background: #111; color: #fff; border: 1px solid var(--edge); font-size: 13px; line-height: 1; display: none; }
  .box:hover .del { display: block; }
  .label { position: absolute; left: 0; top: -20px; font-size: 11px; color: var(--heading); background: var(--panel); border: 1px solid var(--edge); border-radius: 4px; padding: 0 4px; white-space: nowrap; display: none; z-index: 2; }
  .box:hover .label { display: block; }
</style>
