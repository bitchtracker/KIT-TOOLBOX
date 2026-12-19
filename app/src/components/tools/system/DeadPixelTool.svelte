<script lang="ts">
  import { availableMonitors, type Monitor } from "@tauri-apps/api/window";
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { pixelTestClose, pixelTestOpen } from "../../../lib/system";

  let monitors = $state<Monitor[]>([]);
  let error = $state("");

  async function load() {
    try {
      monitors = await availableMonitors();
      error = "";
    } catch (e) {
      error = String(e);
    }
  }
  $effect(() => {
    load();
  });

  async function open(index: number | null) {
    try {
      await pixelTestOpen(index);
    } catch (e) {
      error = String(e);
    }
  }
  async function close() {
    try {
      await pixelTestClose();
      toast("Test window closed");
    } catch (e) {
      error = String(e);
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <b>Check a screen for dead or stuck pixels</b>
    <small>Opens a fullscreen window in solid colours. Click or press → / Space to go to the next colour, ← to go back, and <b>Esc</b> to close it. Look carefully for dots that don't change colour.</small>
    <div class="flex">
      <button class="primary" id="dp-main" onclick={() => open(null)}>Start on the main screen</button>
      <button class="outline" onclick={close}>Close test window</button>
    </div>
    {#if error}<p class="err">{error}</p>{/if}
  </section>
  <section class="panel stack">
    <b>Monitors ({monitors.length})</b>
    {#each monitors as m, i}
      <div class="line">
        <span class="grow">{m.name || `Monitor ${i + 1}`} <small>{m.size.width} × {m.size.height} at ({m.position.x}, {m.position.y})</small></span>
        <button class="outline" data-monitor={i} onclick={() => open(i)}>Test this monitor</button>
      </div>
    {:else}
      <small>No monitors reported.</small>
    {/each}
  </section>
</div>
