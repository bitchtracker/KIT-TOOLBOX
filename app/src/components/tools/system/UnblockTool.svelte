<script lang="ts">
  import { open, ask } from "@tauri-apps/plugin-dialog";
  import ToolHeader from "../../ToolHeader.svelte";
  import { onDrop } from "../../../lib/toolkit";
  import { toast } from "../../../lib/state.svelte";
  import { parseZone, zoneList, zoneUnblock, type ZoneItem } from "../../../lib/system";

  let chosen = $state<string[]>([]);
  /** single entries the user removed from the list (e.g. a marked file found inside a chosen folder) */
  let ignored = $state<string[]>([]);
  let items = $state<ZoneItem[]>([]);
  let loading = $state(false);
  let busy = $state(false);
  let error = $state("");
  let lastResult = $state("");

  $effect(() => onDrop((paths) => add(paths)));

  async function add(paths: string[]) {
    const next = [...new Set([...chosen, ...paths])];
    chosen = next;
    // adding a path again brings back entries that were removed from the list earlier
    const under = (p: string) => paths.some((n) => p === n || p.startsWith(n.replace(/[\\/]+$/, "") + "\\"));
    ignored = ignored.filter((p) => !under(p));
    await refresh();
  }
  async function refresh() {
    if (!chosen.length) {
      items = [];
      return;
    }
    loading = true;
    error = "";
    try {
      items = (await zoneList(chosen)).filter((it) => !ignored.includes(it.path));
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }
  async function pickFiles() {
    const r = await open({ multiple: true });
    if (Array.isArray(r)) await add(r);
    else if (typeof r === "string") await add([r]);
  }
  async function pickFolder() {
    const r = await open({ directory: true });
    if (typeof r === "string") await add([r]);
  }
  async function unblock() {
    if (!items.length) return;
    const ok = await ask(`Remove the “downloaded from the internet” mark from ${items.length} file${items.length === 1 ? "" : "s"}?`, {
      title: "Unblock Downloaded File",
      kind: "warning",
    });
    if (!ok) return;
    busy = true;
    error = "";
    try {
      // only the listed entries (an entry removed from the list stays untouched)
      const res = await zoneUnblock(items.map((it) => it.path));
      lastResult = `Removed the mark from ${res.removed} file${res.removed === 1 ? "" : "s"}${res.failed.length ? ` · ${res.failed.length} could not be changed` : ""}.`;
      toast(lastResult);
      await refresh();
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
    }
  }
  function clear() {
    chosen = [];
    ignored = [];
    items = [];
    lastResult = "";
  }
  function removePath(p: string) {
    if (chosen.includes(p)) chosen = chosen.filter((x) => x !== p);
    else ignored = [...ignored, p]; // a file found inside a chosen folder
    void refresh();
  }
  function info(raw: string | null) {
    return parseZone(raw ?? "");
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button class="primary" onclick={pickFiles} disabled={loading}>Choose files…</button>
      <button class="outline" onclick={pickFolder} disabled={loading}>Choose folder…</button>
      {#if items.length}<button class="outline" id="ub-unblock" disabled={busy} onclick={unblock}>{busy ? "Unblocking…" : `Unblock ${items.length} file${items.length === 1 ? "" : "s"}`}</button>{/if}
      {#if chosen.length}<button class="outline" onclick={clear}>Clear</button>{/if}
    </div>
    <small>Or drop files and folders here</small>
  </div>
  {#if error}<p class="err">{error}</p>{/if}
  {#if lastResult}<p class="good">{lastResult}</p>{/if}

  {#if chosen.length && !items.length && !loading}
    <section class="panel stack">
      <small>None of these files has the “downloaded from the internet” mark (Zone.Identifier) any more.</small>
    </section>
  {/if}

  <section class="panel stack">
    {#each items as it (it.path)}
      {@const z = info(it.raw)}
      <div class="line" data-zone-path={it.path} style="align-items: flex-start">
        <div class="grow" style="min-width: 0">
          <b>{it.dir ? "📁" : "📄"} {it.path.split(/[\\/]/).pop()}</b> <small>· {z.zoneName || "Unknown zone"}</small>
          <div class="sub cut mono" title={it.path}>{it.path}</div>
          {#if z.hostUrl}<div class="sub">Downloaded from: <span class="mono cut">{z.hostUrl}</span></div>{/if}
          {#if z.referrerUrl && z.referrerUrl !== z.hostUrl}<div class="sub">Came via: <span class="mono cut">{z.referrerUrl}</span></div>{/if}
        </div>
        <button class="outline" onclick={() => removePath(it.path)}>Remove from list</button>
      </div>
    {/each}
  </section>

  <small>Windows adds a hidden “Zone.Identifier” stream to files downloaded from the internet (the same data older Windows versions showed under Properties → Unblock). Removing it clears the source URL and stops SmartScreen/Office “Protected View” warnings for that file. The file's contents are not touched. Folders are searched for marked files inside them.</small>
</div>
