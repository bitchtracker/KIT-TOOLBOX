<script lang="ts">
  import { ask } from "@tauri-apps/plugin-dialog";
  import ToolHeader from "../../ToolHeader.svelte";
  import { fmtBytes } from "../../../lib/media";
  import { toast } from "../../../lib/state.svelte";
  import { ejectDrive, ejectList, type ExtDrive } from "../../../lib/system";

  let drives = $state<ExtDrive[]>([]);
  let loading = $state(true);
  let busy = $state("");
  let error = $state("");
  let done = $state<ExtDrive[]>([]);

  async function load() {
    loading = true;
    try {
      drives = await ejectList();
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

  async function eject(d: ExtDrive) {
    const ok = await ask(`Safely eject “${d.letter}: ${d.label || "Removable drive"}”?\n\nSave and close anything that is open on the drive first.`, {
      title: "Eject drive",
      kind: "warning",
    });
    if (!ok) return;
    busy = d.letter;
    error = "";
    try {
      await ejectDrive(d.letter);
      done = [...done, d];
      drives = drives.filter((x) => x.letter !== d.letter);
      toast(`Ejected ${d.letter}: — you can unplug it now`);
    } catch (e) {
      error = String(e);
    } finally {
      busy = "";
    }
  }
  async function ejectAll() {
    const ok = await ask(`Safely eject all ${drives.length} drives (${drives.map((d) => d.letter + ":").join(", ")})?\n\nSave and close anything that is open on them first.`, {
      title: "Eject all drives",
      kind: "warning",
    });
    if (!ok) return;
    error = "";
    for (const d of [...drives]) {
      try {
        await ejectDrive(d.letter);
        done = [...done, d];
        drives = drives.filter((x) => x.letter !== d.letter);
      } catch (e) {
        error = `${d.letter}: ${String(e)}`;
      }
    }
    toast("Eject finished");
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button class="primary" onclick={load} disabled={loading}>{loading ? "Looking…" : "Refresh"}</button>
      {#if drives.length > 1}<button class="outline" id="ej-all" onclick={ejectAll} disabled={!!busy}>Eject all</button>{/if}
    </div>
    <small>{drives.length} removable/external drive{drives.length === 1 ? "" : "s"}</small>
  </div>
  {#if error}<p class="err">{error}</p>{/if}
  {#each drives as d (d.letter)}
    <section class="panel">
      <div class="between">
        <div>
          <b>{d.letter}: {d.label || "(no name)"}</b> <small>{d.fs}</small>
          <div class="sub">{d.drive_type === "removable" ? "Removable" : "External"} · {d.bus} · {fmtBytes(d.free)} free of {fmtBytes(d.total)}</div>
        </div>
        <button class="primary" data-eject={d.letter} disabled={busy === d.letter} onclick={() => eject(d)}>{busy === d.letter ? "Ejecting…" : "Eject"}</button>
      </div>
    </section>
  {:else}
    {#if !loading && !error}<small>No USB sticks, memory cards or external drives are connected.</small>{/if}
  {/each}
  {#if done.length}
    <section class="panel stack">
      <b>Ejected</b>
      {#each done as d}<small>✓ {d.letter}: {d.label || "drive"} — safe to unplug</small>{/each}
    </section>
  {/if}
  <small>Uses Windows' “Safely Remove Hardware” mechanism (flushes the drive and tells Windows to eject the whole device). If a program is still using a drive, close it and try again.</small>
</div>
