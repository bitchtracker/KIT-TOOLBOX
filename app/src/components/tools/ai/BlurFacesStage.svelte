<script lang="ts">
  // A picture with face boxes on top: click a box to switch it on/off, drag on empty space to add a box by hand.
  import type { Box, StageBox } from "../../../lib/faces";
  import { CATS } from "../../../lib/autoblur";
  const colour = (c?: string) => CATS.find((x) => x.id === c)?.colour;

  let { src, w, h, boxes, shape, interactive = true, ontoggle, onadd }: {
    src: string; w: number; h: number; boxes: StageBox[]; shape: "rect" | "ellipse"; interactive?: boolean;
    ontoggle?: (id: string) => void; onadd?: (b: Box) => void;
  } = $props();

  let svg = $state<SVGSVGElement | undefined>();
  let drag = $state<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  function pt(e: PointerEvent) {
    const r = svg!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * w, y: ((e.clientY - r.top) / r.height) * h };
  }
  function down(e: PointerEvent) {
    if (!interactive || (e.target as Element).closest("[data-box]")) return;
    svg!.setPointerCapture(e.pointerId);
    const p = pt(e);
    drag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  }
  function move(e: PointerEvent) {
    if (drag) { const p = pt(e); drag = { ...drag, x1: p.x, y1: p.y }; }
  }
  function up() {
    if (!drag) return;
    const b = { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) };
    drag = null;
    if (b.w >= Math.max(10, w / 100) && b.h >= Math.max(10, h / 100)) onadd?.(b);
  }
  const stroke = $derived(Math.max(2, Math.round(Math.max(w, h) / 450)));
</script>

<div class="stage">
  <img {src} alt="" draggable="false" />
  <svg bind:this={svg} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="presentation"
    onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={() => (drag = null)} class:add={interactive}>
    {#each boxes as b (b.id)}
      <g data-box={b.id} data-cat={b.cat ?? "face"} style={!b.manual && colour(b.cat) ? `--c:${colour(b.cat)}` : ""} class:off={!b.on} class:manual={b.manual} onclick={() => interactive && ontoggle?.(b.id)} role="button" tabindex="-1" onkeydown={() => {}}>
        {#if shape === "ellipse" && (b.cat ?? "face") === "face"}
          <ellipse cx={b.box.x + b.box.w / 2} cy={b.box.y + b.box.h / 2} rx={b.box.w / 2} ry={b.box.h / 2} style={`stroke-width:${stroke}px`} />
        {:else}
          <rect x={b.box.x} y={b.box.y} width={b.box.w} height={b.box.h} style={`stroke-width:${stroke}px`} />
        {/if}
        <text x={b.box.x + stroke * 2} y={b.box.y - stroke * 2} style={`font-size:${Math.max(12, Math.round(Math.max(w, h) / 55))}px`}>{b.on ? "" : "off · "}{b.label}</text>
      </g>
    {/each}
    {#if drag}
      <rect class="draw" x={Math.min(drag.x0, drag.x1)} y={Math.min(drag.y0, drag.y1)} width={Math.abs(drag.x1 - drag.x0)} height={Math.abs(drag.y1 - drag.y0)} style={`stroke-width:${stroke}px`} />
    {/if}
  </svg>
</div>

<style>
  .stage { position: relative; display: inline-block; max-width: 100%; line-height: 0; border: 1px solid var(--edge); border-radius: 6px; overflow: hidden; background: #111; }
  .stage img { display: block; max-width: 100%; max-height: 520px; width: auto; height: auto; user-select: none; }
  svg { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }
  svg.add { cursor: crosshair; }
  g { cursor: pointer; }
  g rect, g ellipse { fill: color-mix(in srgb, var(--c, var(--accent)) 16%, transparent); stroke: var(--c, var(--accent)); vector-effect: non-scaling-stroke; stroke-width: 2px !important; }
  g.manual rect, g.manual ellipse { stroke: var(--sky, #6cb6ff); fill: color-mix(in srgb, var(--sky, #6cb6ff) 16%, transparent); }
  g.off rect, g.off ellipse { fill: transparent; stroke: #bbb; stroke-dasharray: 6 4; }
  g text { fill: #fff; paint-order: stroke; stroke: rgba(0, 0, 0, 0.7); stroke-width: 3px; font-family: inherit; pointer-events: none; }
  .draw { fill: color-mix(in srgb, var(--accent) 12%, transparent); stroke: var(--accent); stroke-dasharray: 5 3; vector-effect: non-scaling-stroke; stroke-width: 2px !important; }
</style>
