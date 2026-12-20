<script lang="ts">
  import { hitStep } from "../lib/keys.svelte";
  // Synced before/after video comparison with a split divider, playback and frame stepping.
  let {
    before, after, fps = 30, duration = 0, stats = "", note = "", loading = false, error = "",
  }: {
    before: string; after: string; fps?: number; duration?: number; stats?: string; note?: string; loading?: boolean; error?: string;
  } = $props();

  let vb = $state<HTMLVideoElement | undefined>();
  let va = $state<HTMLVideoElement | undefined>();
  let split = $state(50);
  let playing = $state(false);
  let time = $state(0);
  let dur = $state(0);
  let frame = $state<HTMLDivElement | undefined>();
  let fnum = $derived(fps > 0 ? fps : 30);

  $effect(() => {
    // reset the play position when a new sample arrives
    void after;
    playing = false;
    time = 0;
    dur = 0;
  });

  function syncBefore(t: number) {
    if (vb && Math.abs(vb.currentTime - t) > 0.04) {
      try { vb.currentTime = t; } catch { /* not ready yet */ }
    }
  }
  function onAfterTime() {
    if (!va) return;
    time = va.currentTime;
    syncBefore(va.currentTime);
  }
  function pauseBoth() {
    vb?.pause();
    va?.pause();
    playing = false;
  }
  function playPause() {
    if (!va) return;
    if (playing || !va.paused) {
      pauseBoth();
      return;
    }
    if (va.ended || (dur > 0 && va.currentTime >= dur - 0.05)) seek(0);
    syncBefore(va.currentTime);
    playing = true;
    void va.play().catch(() => (playing = false));
    if (vb) void vb.play().catch(() => {});
  }
  function seek(t: number) {
    const end = dur || duration || va?.duration || 0;
    const n = Math.max(0, Math.min(end > 0 ? end - 0.001 : t, t));
    time = n;
    pauseBoth();
    if (va) va.currentTime = n;
    if (vb) vb.currentTime = n;
  }
  function step(dir: number) {
    if (!va) return;
    const base = va.currentTime;
    seek(base + dir / fnum);
  }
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
  const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;
</script>

<div class="vcmp">
  {#if stats}<small class="stats">{stats}{#if loading} · updating…{/if}</small>{:else if loading}<small class="stats">Rendering preview…</small>{/if}
  {#if error}<small class="err" role="alert">{error}</small>{/if}
  {#if before && after}
    <div class="frame" bind:this={frame}>
      <video bind:this={vb} src={before} muted playsinline preload="auto" onended={() => { if (va) syncBefore(va.currentTime); }}></video>
      <video bind:this={va} src={after} playsinline preload="auto" class="after" style={`clip-path: inset(0 0 0 ${split}%)`}
        onloadedmetadata={(e) => { const d = (e.currentTarget as HTMLVideoElement).duration; if (Number.isFinite(d) && d > 0) dur = d; }}
        ontimeupdate={onAfterTime} onplay={() => (playing = true)} onpause={() => (playing = false)} onended={() => { playing = false; syncBefore(va?.duration ?? 0); }}></video>
      <span class="tag left">Before</span><span class="tag right">After</span>
      <div class="divider" role="slider" tabindex="0" aria-label="Comparison divider" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(split)}
        style={`left:${split}%`} onpointerdown={down} onpointermove={move} onkeydown={key}><span></span></div>
    </div>
    <div class="controls flex">
      <button id="vcmp-play" onclick={playPause} aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"}>{playing ? "Pause" : "Play"}</button>
      <button id="vcmp-back" onclick={() => step(-1)} title="Step back one frame">⏮ 1 frame</button>
      <button id="vcmp-fwd" onclick={() => step(1)} title="Step forward one frame">1 frame ⏭</button>
      <input id="vcmp-seek" type="range" min="0" max={Math.max(0.05, dur || duration)} step="0.01" value={time}
        aria-label="Preview position" oninput={(e) => seek(Number((e.currentTarget as HTMLInputElement).value))} />
      <small class="time">{clock(time)} / {clock(dur || duration)}</small>
    </div>
    <small class="hint">Drag the divider to compare. Playback is synced; the frame buttons step {Math.round(fnum)} fps video one frame.</small>
  {:else if loading}
    <small>Loading preview…</small>
  {/if}
  {#if note}<small class="note">{note}</small>{/if}
</div>

<style>
  .vcmp { display: flex; flex-direction: column; gap: var(--s); min-width: 0; }
  .err { color: var(--rose); }
  .stats { color: var(--muted); }
  .hint, .note { color: var(--muted); line-height: 1.45; }
  .frame { position: relative; display: inline-block; align-self: flex-start; max-width: 100%; border: 1px solid var(--edge); border-radius: 6px; overflow: hidden; background: #000; }
  .frame video { display: block; max-width: 100%; max-height: 480px; min-width: 180px; background: #000; }
  .frame video.after { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
  .tag { position: absolute; top: 6px; z-index: 2; padding: 1px 7px; border-radius: 4px; background: rgba(0, 0, 0, 0.66); color: #fff; font-size: var(--micro); pointer-events: none; }
  .tag.left { left: 6px; }
  .tag.right { right: 6px; }
  .divider { position: absolute; top: 0; bottom: 0; width: 24px; margin-left: -12px; z-index: 3; cursor: ew-resize; display: flex; align-items: center; justify-content: center; touch-action: none; outline: none; }
  .divider span { width: 2px; height: 100%; background: rgba(255, 255, 255, 0.9); box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45); }
  .divider:focus-visible span { background: var(--accent); width: 4px; }
  .controls { gap: var(--s); flex-wrap: wrap; align-items: center; }
  .controls input[type="range"] { flex: 1; min-width: 120px; }
  .time { font-variant-numeric: tabular-nums; }
</style>
