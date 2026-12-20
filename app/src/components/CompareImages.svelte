<script lang="ts">
  import { hitStep } from "../lib/keys.svelte";
  // Before/after image comparison: split slider (drag the divider) or side-by-side, plus a 100% toggle.
  let {
    before, after, beforeW = 0, afterW = 0, stats = "", note = "", loading = false, error = "", transparent = false,
  }: {
    before: string; after: string; beforeW?: number; afterW?: number; stats?: string; note?: string; loading?: boolean; error?: string;
    /** the after picture has transparent areas: show a checkerboard behind it instead of the before picture */
    transparent?: boolean;
  } = $props();

  let mode = $state<"split" | "side">("split");
  let zoom = $state(false);
  let split = $state(50);
  let frame = $state<HTMLDivElement | undefined>();

  function updateSplit(e: PointerEvent) {
    if (!frame) return;
    const r = frame.getBoundingClientRect();
    split = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
  }
  function down(e: PointerEvent) {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    updateSplit(e);
    e.preventDefault();
  }
  function move(e: PointerEvent) {
    if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) updateSplit(e);
  }
  function key(e: KeyboardEvent) {
    const l = hitStep(e, "compare.left"), r = hitStep(e, "compare.right");
    if (l) split = Math.max(0, split - (l === "big" ? 5 : 1));
    else if (r) split = Math.min(100, split + (r === "big" ? 5 : 1));
    else return;
    e.preventDefault();
  }
</script>

<div class="cmp-preview">
  <div class="between head">
    {#if stats}<small class="stats">{stats}{#if loading} · updating…{/if}</small>{:else if loading}<small class="stats">Rendering preview…</small>{:else}<span></span>{/if}
    <div class="flex tools">
      <div class="seg" role="group" aria-label="Preview layout">
        <button class:on={mode === "split"} onclick={() => (mode = "split")}>Split</button>
        <button class:on={mode === "side"} onclick={() => (mode = "side")}>Side by side</button>
      </div>
      <button class:on={zoom} aria-pressed={zoom} onclick={() => (zoom = !zoom)} title="Show the image at 100% (one image pixel per screen pixel)">100%</button>
    </div>
  </div>
  {#if error}<small class="err" role="alert">{error}</small>{/if}
  {#if before && after}
    <div class="viewport" class:zoomed={zoom}>
      {#if mode === "split"}
        <div class="frame" bind:this={frame} style={zoom ? `width:${beforeW || "auto"}px` : ""}>
          <img src={before} alt="Before" draggable="false" />
          <div class="after" class:checker={transparent} style={`clip-path: inset(0 0 0 ${split}%)`}><img src={after} alt="After" draggable="false" /></div>
          <span class="tag left">Before</span><span class="tag right">After</span>
          <div class="divider" role="slider" tabindex="0" aria-label="Comparison divider" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(split)}
            style={`left:${split}%`} onpointerdown={down} onpointermove={move} onkeydown={key}><span></span></div>
        </div>
      {:else}
        <div class="side">
          <div class="frame" style={zoom ? `width:${beforeW || "auto"}px` : ""}><img src={before} alt="Before" draggable="false" /><span class="tag left">Before</span></div>
          <div class="frame" style={zoom ? `width:${afterW || beforeW || "auto"}px` : ""}><img src={after} alt="After" draggable="false" /><span class="tag right">After</span></div>
        </div>
      {/if}
    </div>
  {:else if loading}
    <small>Loading preview…</small>
  {/if}
  {#if note}<small class="note">{note}</small>{/if}
</div>

<style>
  .cmp-preview { display: flex; flex-direction: column; gap: var(--s); min-width: 0; }
  .head { align-items: flex-start; gap: var(--s); }
  .tools { gap: var(--s); flex-wrap: wrap; }
  .err { color: var(--rose); }
  .stats { color: var(--muted); min-width: 0; }
  .note { color: var(--muted); line-height: 1.45; }
  .viewport { overflow: hidden; border: 1px solid var(--edge); border-radius: 6px; background: repeating-conic-gradient(#2a2a2a 0 25%, #222 0 50%) 0 0 / 16px 16px; padding: 6px; display: flex; justify-content: center; }
  .viewport.zoomed { overflow: auto; justify-content: flex-start; max-height: 560px; }
  .frame { position: relative; display: inline-block; max-width: 100%; vertical-align: top; flex: none; }
  .frame img { display: block; width: 100%; height: auto; user-select: none; }
  .viewport:not(.zoomed) .frame { max-width: 100%; }
  .viewport:not(.zoomed) .frame img { max-width: 100%; max-height: 520px; width: auto; object-fit: contain; }
  .viewport:not(.zoomed) .after img { width: 100%; height: 100%; object-fit: fill; }
  .after { position: absolute; inset: 0; }
  .after.checker { background: repeating-conic-gradient(#2a2a2a 0 25%, #222 0 50%) 0 0 / 16px 16px; }
  .after img { display: block; width: 100%; height: 100%; }
  .side { display: flex; gap: 10px; align-items: flex-start; max-width: 100%; }
  .side .frame { flex: 1 1 0; min-width: 0; }
  .viewport.zoomed .side .frame { flex: none; }
  .tag { position: absolute; top: 6px; padding: 1px 7px; border-radius: 4px; background: rgba(0, 0, 0, 0.66); color: #fff; font-size: var(--micro); pointer-events: none; }
  .tag.left { left: 6px; }
  .tag.right { right: 6px; }
  .divider { position: absolute; top: 0; bottom: 0; width: 24px; margin-left: -12px; cursor: ew-resize; display: flex; align-items: center; justify-content: center; touch-action: none; outline: none; }
  .divider span { width: 2px; height: 100%; background: rgba(255, 255, 255, 0.9); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45); }
  .divider:focus-visible span { background: var(--accent); width: 4px; }
</style>
