<script lang="ts">
  import { hit } from "../lib/keys.svelte";
  import { invoke } from "@tauri-apps/api/core";

  const COLORS = [
    ["Red", "#ff0000"],
    ["Green", "#00ff00"],
    ["Blue", "#0000ff"],
    ["White", "#ffffff"],
    ["Black", "#000000"],
    ["Cyan", "#00ffff"],
    ["Magenta", "#ff00ff"],
    ["Yellow", "#ffff00"],
    ["Gray", "#808080"],
    ["Gradient", "linear-gradient(90deg, #000, #fff)"],
  ];
  let i = $state(0);
  let flash = $state(false);

  async function close() {
    try {
      await invoke("pixel_test_close");
    } catch {
      window.close();
    }
  }
  function next() {
    i = (i + 1) % COLORS.length;
  }
  function prev() {
    i = (i - 1 + COLORS.length) % COLORS.length;
  }
  function onKey(e: KeyboardEvent) {
    if (hit(e, "pixel.close")) close();
    else if (hit(e, "pixel.next") || hit(e, "pixel.nextSpace") || hit(e, "pixel.nextEnter")) next();
    else if (hit(e, "pixel.prev") || hit(e, "pixel.prevBack")) prev();
    else if (hit(e, "pixel.flash")) flash = !flash;
  }
  $effect(() => {
    const t = setInterval(() => (flash = !flash), 700);
    return () => clearInterval(t);
  });
</script>

<svelte:window onkeydown={onKey} />

<div id="pixel" style="background: {COLORS[i][1]}" onmousedown={(e) => (e.button === 2 ? prev() : next())} oncontextmenu={(e) => e.preventDefault()}>
  <div class="hud" class:hide={flash}>
    {COLORS[i][0]} · {i + 1}/{COLORS.length} — click / → next, ← back, Esc close
  </div>
</div>

<style>
  #pixel {
    position: fixed;
    inset: 0;
    cursor: default;
    user-select: none;
  }
  .hud {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 12px;
    text-align: center;
    color: #888;
    font: 12px/1.4 "Segoe UI", sans-serif;
    mix-blend-mode: difference;
    transition: opacity 120ms;
  }
  .hud.hide {
    opacity: 0;
  }
</style>
