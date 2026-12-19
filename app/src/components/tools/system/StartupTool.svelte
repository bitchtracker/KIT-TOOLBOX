<script lang="ts">
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { commandExe, groupStartup, startupList, startupSet, type StartupItem } from "../../../lib/system";

  let items = $state<StartupItem[]>([]);
  let loading = $state(true);
  let busy = $state<string>("");
  let error = $state("");

  async function load() {
    loading = true;
    error = "";
    try {
      items = await startupList();
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    load();
  });
  const groups = $derived(groupStartup(items));

  async function toggle(it: StartupItem) {
    busy = it.id;
    error = "";
    try {
      await startupSet(it.id, !it.enabled);
      toast(it.enabled ? `“${it.name}” disabled — moved to Kit's backup, nothing deleted` : `“${it.name}” enabled again`);
      await load();
    } catch (e) {
      error = String(e);
    } finally {
      busy = "";
    }
  }
  const isMachine = (it: StartupItem) => it.scope === "machine";
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button class="primary" id="su-refresh" onclick={load} disabled={loading}>{loading ? "Reading…" : "Refresh"}</button>
    </div>
    <small>{items.length} item{items.length === 1 ? "" : "s"} · {items.filter((i) => i.enabled).length} enabled</small>
  </div>
  {#if error}<p class="err">{error}</p>{/if}
  {#each groups as g}
    <section class="panel stack">
      <b>{g.location} <small>({g.items.length})</small></b>
      {#each g.items as it (it.id)}
        <div class="line" data-startup-id={it.id} style="align-items: flex-start">
          <div class="grow" style="min-width: 0">
            <b>{it.name}</b> {#if it.kind === "registry" && commandExe(it.command)}<small>· {commandExe(it.command)}</small>{/if}
            <div class="sub cut mono" title={it.command}>{it.command}</div>
            {#if isMachine(it)}<small class="warn">All-users item — changing it needs administrator rights</small>{/if}
          </div>
          <button
            role="switch"
            aria-label={`Enable ${it.name}`}
            aria-checked={it.enabled}
            class="switch"
            disabled={busy === it.id}
            title={it.enabled ? "Disable" : "Enable"}
            onclick={() => toggle(it)}
          ></button>
        </div>
      {:else}
        <small>Nothing found here.</small>
      {/each}
    </section>
  {:else}
    {#if !loading && !error}<small>No startup items found.</small>{/if}
  {/each}
  <small>Lists programs, startup-folder shortcuts and Task Scheduler logon/boot tasks. Disabling never deletes anything: registry entries are moved into Kit's own backup key (<span class="mono">HKCU\Software\Kit\StartupBackup</span>), startup shortcuts are moved to a <span class="mono">KitDisabled</span> subfolder next to them. Switch them back on here at any time.</small>
</div>
