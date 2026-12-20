<script lang="ts">
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { mouseGet, mouseSet, type MouseInfo } from "../../../lib/system";

  let m = $state<MouseInfo>({ speed: 10, accel: true, scroll_lines: 3, swap: false });
  let pageScroll = $state(false);
  let loading = $state(true);
  let error = $state("");
  let busy = $state(false);

  async function load() {
    loading = true;
    try {
      m = await mouseGet();
      pageScroll = m.scroll_lines === 4294967295;
      error = "";
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    load();
  });

  async function set(patch: Partial<MouseInfo>, msg?: string) {
    busy = true;
    error = "";
    try {
      m = await mouseSet({ ...patch, ...(patch.scroll_lines === undefined && pageScroll ? { scroll_lines: 4294967295 } : {}) });
      pageScroll = m.scroll_lines === 4294967295;
      if (msg) toast(msg);
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
    }
  }
  async function reset() {
    pageScroll = false;
    await set({ speed: 10, accel: true, scroll_lines: 3, swap: false }, "Mouse settings reset to the Windows defaults");
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button class="primary" onclick={load} disabled={loading}>{loading ? "Reading…" : "Refresh"}</button>
      <button class="outline" id="mo-reset" onclick={reset} disabled={busy || loading}>Reset to Windows defaults</button>
    </div>
    <small>Changes apply immediately and stay after a reboot</small>
  </div>
  {#if error}<p class="err">{error}</p>{/if}

  <section class="panel stack">
    <div class="between">
      <span>Pointer speed</span>
      <div class="flex" style="width: 60%">
        <input type="range" min="1" max="20" step="1" value={m.speed} onchange={(e) => set({ speed: Number((e.target as HTMLInputElement).value) })} disabled={busy || loading} aria-label="Pointer speed" style="flex: 1" />
        <span class="mono" style="width: 34px; text-align: right" data-mouse-speed>{m.speed}</span>
      </div>
    </div>
    <div class="between">
      <div>Enhance pointer precision <div class="sub">Mouse acceleration: faster movement moves the pointer further</div></div>
      <button role="switch" aria-label="Enhance pointer precision" aria-checked={m.accel} class="switch" disabled={busy || loading} onclick={() => set({ accel: !m.accel })}></button>
    </div>
    <div class="between">
      <div>Scroll lines per wheel notch <div class="sub">How far one turn of the mouse wheel scrolls</div></div>
      <div class="flex">
        <label class="inline-opts"><input type="checkbox" bind:checked={pageScroll} onchange={() => set({ scroll_lines: pageScroll ? 4294967295 : 3 })} disabled={busy || loading} /> One whole screen</label>
        <input type="number" min="1" max="50" value={pageScroll ? 3 : m.scroll_lines} disabled={pageScroll || busy || loading} aria-label="Scroll lines" class="ctl-input" style="width: 70px"
          onchange={(e) => set({ scroll_lines: Math.max(1, Math.min(50, Number((e.target as HTMLInputElement).value) || 3)) })} />
      </div>
    </div>
    <div class="between">
      <div>Swap primary and secondary buttons <div class="sub">For left-handed use</div></div>
      <button role="switch" aria-label="Swap mouse buttons" aria-checked={m.swap} class="switch" disabled={busy || loading} onclick={() => set({ swap: !m.swap })}></button>
    </div>
  </section>
  <small>These are the same controls as Windows Settings → Bluetooth &amp; devices → Mouse (and the classic Mouse Properties → Pointer Options). Changes are saved to your user profile by Windows itself.</small>
</div>

<style>
  input[type="range"] {
    accent-color: var(--accent);
    height: 18px;
  }
</style>
