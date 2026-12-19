<script lang="ts">
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { monitorsList, monitorSet, type DdcMonitor } from "../../../lib/system";

  interface Row extends DdcMonitor {
    b?: number;
    c?: number;
  }
  let rows = $state<Row[]>([]);
  let loading = $state(true);
  let error = $state("");
  let busy = $state("");

  async function load() {
    loading = true;
    try {
      const list = await monitorsList();
      rows = list.map((m) => ({ ...m, b: m.brightness?.current, c: m.contrast?.current }));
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

  async function apply(m: Row, code: 0x10 | 0x12) {
    const val = code === 0x10 ? m.b : m.c;
    if (val == null) return;
    busy = `${m.index}-${code}`;
    try {
      const res = await monitorSet(m.index, code, Math.round(val));
      const info = code === 0x10 ? res.brightness : res.contrast;
      if (info) {
        if (code === 0x10) m.b = info.current;
        else m.c = info.current;
      }
    } catch (e) {
      error = String(e);
    } finally {
      busy = "";
    }
  }
  const bothMissing = (m: Row) => !m.brightness && !m.contrast;
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button class="primary" onclick={load} disabled={loading}>{loading ? "Looking…" : "Refresh"}</button>
    </div>
    <small>{rows.length} monitor{rows.length === 1 ? "" : "s"} found</small>
  </div>
  {#if error}<p class="err">{error}</p>{/if}
  {#each rows as m (m.index)}
    <section class="panel stack" data-monitor-index={m.index}>
      <b>{m.name || `Monitor ${m.index + 1}`} <small>· {m.device || "—"}</small></b>
      {#if m.brightness && m.b != null}
        <div class="between">
          <span>Brightness</span>
          <div class="flex" style="width: 70%">
            <input type="range" min="0" max={m.brightness.max} step="1" bind:value={m.b} onchange={() => apply(m, 0x10)} disabled={busy.startsWith(m.index + "-")} aria-label="Brightness" style="flex: 1" />
            <span class="mono" style="width: 42px; text-align: right">{Math.round(m.b)}</span>
          </div>
        </div>
      {/if}
      {#if m.contrast && m.c != null}
        <div class="between">
          <span>Contrast</span>
          <div class="flex" style="width: 70%">
            <input type="range" min="0" max={m.contrast.max} step="1" bind:value={m.c} onchange={() => apply(m, 0x12)} disabled={busy.startsWith(m.index + "-")} aria-label="Contrast" style="flex: 1" />
            <span class="mono" style="width: 42px; text-align: right">{Math.round(m.c)}</span>
          </div>
        </div>
      {/if}
      {#if bothMissing(m)}
        <small class="warn">This monitor doesn't answer DDC/CI requests. External monitors usually support it (look for “DDC/CI” in the monitor menu); laptop panels and some adapters do not.</small>
      {/if}
    </section>
  {:else}
    {#if !loading && !error}<small>No monitors found.</small>{/if}
  {/each}
  <small>Uses the DDC/CI protocol over the video cable to read and set an external monitor's own brightness and contrast — the same control as the buttons on the monitor. The value may need a second to take effect.</small>
</div>

<style>
  input[type="range"] {
    accent-color: var(--accent);
    height: 18px;
  }
</style>
