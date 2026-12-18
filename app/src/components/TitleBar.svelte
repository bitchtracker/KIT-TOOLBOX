<script lang="ts">
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import Icon from "./Icon.svelte";
  import { ui } from "../lib/state.svelte";
  import { jobs } from "../lib/jobs.svelte";
  import { elapsed, rec, stopRecording } from "../lib/recorder.svelte";

  const win = getCurrentWindow();
  let maximized = $state(false);
  const running = $derived(jobs.filter((j) => j.status === "running").length);
  let now = $state(Date.now());
  $effect(() => {
    if (rec.status !== "recording") return;
    const t = setInterval(() => (now = Date.now()), 500);
    return () => clearInterval(t);
  });

  $effect(() => {
    win.isMaximized().then((m) => (maximized = m));
    const un = win.onResized(() => win.isMaximized().then((m) => (maximized = m)));
    return () => {
      un.then((f) => f());
    };
  });
</script>

<header data-tauri-drag-region>
  <Icon name="logo" />
  <strong data-tauri-drag-region>Kit</strong>
  <span class="grow" data-tauri-drag-region></span>
  {#if rec.status === "recording"}
    <button class="rec" id="rec-indicator" title="Stop and save the recording" onclick={stopRecording}><span class="recdot"></span>REC {elapsed(now)} · Stop</button>
  {/if}
  <button onclick={() => (ui.jobs = !ui.jobs)} title="Jobs">
    <Icon name="jobs" />Jobs
    {#if running}<span class="dot"></span>{running}{/if}
  </button>
  <span class="divider"></span>
  <button class="icon win" aria-label="Minimize" title="Minimize" onclick={() => win.minimize()}><Icon name="min" /></button>
  <button class="icon win" aria-label={maximized ? "Restore" : "Maximize"} title={maximized ? "Restore" : "Maximize"} onclick={() => win.toggleMaximize()}
    ><Icon name={maximized ? "restore" : "max"} /></button
  >
  <button class="icon win close" aria-label="Close" title="Close" onclick={() => win.close()}><Icon name="x" /></button>
</header>

<style>
  .rec { color: var(--rose); border: 1px solid color-mix(in srgb, var(--rose) 50%, transparent); height: 26px; font-variant-numeric: tabular-nums; }
  .recdot { width: 8px; height: 8px; border-radius: 50%; background: var(--rose); display: inline-block; margin-right: 6px; animation: blink 1.2s infinite; }
  @keyframes blink { 50% { opacity: 0.25; } }
</style>
