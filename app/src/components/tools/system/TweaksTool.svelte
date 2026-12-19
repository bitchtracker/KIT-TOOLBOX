<script lang="ts">
  import { ask } from "@tauri-apps/plugin-dialog";
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { explorerRestart, tweaksList, tweaksSet, tweaksUndo, type TweakInfo } from "../../../lib/system";

  let tweaks = $state<TweakInfo[]>([]);
  let loading = $state(true);
  let error = $state("");
  let busy = $state("");
  let needRestart = $state(false);

  async function load() {
    loading = true;
    try {
      tweaks = await tweaksList();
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

  async function toggle(t: TweakInfo) {
    busy = t.id;
    error = "";
    try {
      tweaks = await tweaksSet(t.id, !t.state);
      needRestart = true;
      toast(`“${t.name}” ${!t.state ? "on" : "off"}`);
    } catch (e) {
      error = String(e);
    } finally {
      busy = "";
    }
  }
  async function undo(t: TweakInfo) {
    busy = t.id;
    error = "";
    try {
      tweaks = await tweaksUndo(t.id);
      needRestart = true;
      toast(`“${t.name}” restored to its original setting`);
    } catch (e) {
      error = String(e);
    } finally {
      busy = "";
    }
  }
  async function restart() {
    const ok = await ask("Restart Windows Explorer now? Open File Explorer windows will close for a moment; your other programs stay open.", {
      title: "Restart Explorer",
      kind: "info",
    });
    if (!ok) return;
    try {
      await explorerRestart();
      needRestart = false;
      toast("Explorer restarted");
    } catch (e) {
      error = String(e);
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button class="primary" onclick={load} disabled={loading}>{loading ? "Reading…" : "Refresh"}</button>
      {#if needRestart}
        <button class="outline" id="tw-restart" onclick={restart}>Restart Explorer to apply</button>
      {/if}
    </div>
    <small>Changes are reversible — each has Undo</small>
  </div>
  {#if error}<p class="err">{error}</p>{/if}
  <section class="panel stack">
    {#each tweaks as t (t.id)}
      <div class="line" data-tweak-id={t.id} style="align-items: flex-start">
        <div class="grow" style="min-width: 0">
          <b>{t.name}</b>
          <div class="sub">{t.desc}</div>
        </div>
        {#if t.changed}<button class="outline" onclick={() => undo(t)} disabled={busy === t.id}>Undo</button>{/if}
        <button role="switch" aria-label={t.name} aria-checked={t.state} class="switch" disabled={busy === t.id} onclick={() => toggle(t)}></button>
      </div>
    {/each}
  </section>
  <small>Each switch changes one well-known Windows setting under your user account (no administrator needed). Kit remembers the original value the first time you flip a switch, so “Undo” puts back exactly what was there before. Some tweaks need Windows Explorer to restart before you see the change (turning them back off needs the same). No system settings are changed until you flip a switch yourself.</small>
</div>
