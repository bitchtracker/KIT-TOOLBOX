<script lang="ts">
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import Icon from "./Icon.svelte";
  import { ui } from "../lib/state.svelte";
  import { jobs } from "../lib/jobs.svelte";

  const win = getCurrentWindow();
  let maximized = $state(false);
  const running = $derived(jobs.filter((j) => j.status === "running").length);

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
