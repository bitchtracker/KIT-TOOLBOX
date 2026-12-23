<script lang="ts">
  import { onDestroy } from "svelte";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import { open, ask } from "@tauri-apps/plugin-dialog";
  import ToolHeader from "../../ToolHeader.svelte";
  import { fmtBytes } from "../../../lib/media";
  import { openPath, recycle, recycleBinEnabled, reveal } from "../../../lib/backend";
  import { toast } from "../../../lib/state.svelte";
  import { diskList, squarify, storageCancel, storagePathParts, storageScan, type DiskInfo, type StorageNode, type StorageResult } from "../../../lib/system";

  let drives = $state<DiskInfo[]>([]);
  let root = $state("");
  let scanning = $state(false);
  let progress = $state({ scanned: 0, bytes: 0 });
  let result = $state<StorageResult | null>(null);
  let stack = $state<StorageNode[]>([]);
  let error = $state("");
  let binOn = $state(true);
  let runId = "";

  const S = 1000;
  const H = 480;
  const COLORS = ["#a9d4b8", "#dfbd8d", "#9cc8df", "#e3a9a2", "#c5d58b", "#9a9ac8", "#7fb0a6", "#b6a58f"];

  $effect(() => {
    diskList().then((d) => (drives = d)).catch(() => {});
  });

  let unlisten: UnlistenFn | null = null;
  listen<{ scanned: number; bytes: number }>("sys-storage", (e) => (progress = e.payload)).then((u) => (unlisten = u));
  onDestroy(() => unlisten?.());

  async function pick() {
    const dir = await open({ directory: true, defaultPath: root || undefined });
    if (typeof dir === "string") root = dir;
  }
  async function scan(r?: string) {
    const target = r ?? root.trim();
    if (!target) return;
    root = target;
    scanning = true;
    error = "";
    result = null;
    stack = [];
    progress = { scanned: 0, bytes: 0 };
    runId = "st-" + Date.now().toString(36);
    try {
      const res = await storageScan(runId, target, 60000);
      if (res.cancelled) toast("Scan cancelled — showing what was found so far");
      result = res;
      stack = [res.root];
      binOn = await recycleBinEnabled(target).catch(() => true);
    } catch (e) {
      error = String(e);
    } finally {
      scanning = false;
    }
  }
  async function cancel() {
    if (runId) await storageCancel(runId).catch(() => {});
  }
  const current = $derived(stack[stack.length - 1] ?? null);
  const kids = $derived(current ? [...current.children].sort((a, b) => b.size - a.size) : []);
  const rects = $derived(squarify(kids.map((n) => ({ value: n.size, node: n })), 0, 0, S, H));
  const maxSize = $derived(kids.length ? Math.max(1, kids[0].size) : 1);

  function enter(n: StorageNode) {
    if (n.other) return;
    if (n.dir) stack = [...stack, n];
    else reveal(n.path).catch((e) => toast(String(e)));
  }
  function goTo(i: number) {
    stack = stack.slice(0, i + 1);
  }
  async function remove(n: StorageNode) {
    const what = n.dir ? `the folder “${n.name}” and everything in it` : `“${n.name}”`;
    if (!binOn) {
      toast("The Recycle Bin is off for this drive, so Kit will not delete this item. Turn the Recycle Bin on or delete it in Explorer.");
      return;
    }
    const ok = await ask(`Move ${what} (${fmtBytes(n.size)}) to the Recycle Bin?`, { title: "Storage Explorer", kind: "warning" });
    if (!ok) return;
    try {
      await recycle([n.path]);
      toast(`Moved ${n.name} to the Recycle Bin`);
      if (result) await scan();
    } catch (e) {
      toast(String(e));
    }
  }
  function pct(n: number) {
    return current && current.size > 0 ? ((n / current.size) * 100).toFixed(1) + "%" : "";
  }
  function color(i: number) {
    return COLORS[i % COLORS.length];
  }
  function openFolder(n: StorageNode) {
    openPath(n.path).catch((e) => toast(String(e)));
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      {#each drives as d}
        <button class="outline" class:on={root === d.root} onclick={() => (root = d.root)} disabled={scanning}>{d.letter}: <small>{d.label || d.fs}</small></button>
      {/each}
    </div>
    <div class="flex">
      <div class="field grow" style="width: 320px"><input bind:value={root} placeholder="Folder to scan, e.g. C:\Users\you" spellcheck="false" /></div>
      <button class="outline" onclick={pick} disabled={scanning}>Choose folder…</button>
      {#if scanning}
        <button class="outline" onclick={cancel}>Cancel</button>
      {:else}
        <button class="primary" id="se-scan" onclick={() => scan()} disabled={!root.trim()}>Scan</button>
      {/if}
    </div>
  </div>
  {#if scanning}
    <section class="panel stack">
      <b>Scanning…</b>
      <small>{progress.scanned.toLocaleString()} files, {fmtBytes(progress.bytes)} so far</small>
    </section>
  {/if}
  {#if error}<p class="err">{error}</p>{/if}

  {#if current}
    <div class="flex" style="flex-wrap: wrap">
      {#each stack as n, i}
        <button class="outline" class:on={i === stack.length - 1} onclick={() => goTo(i)}>{n.name || storagePathParts(n.path).pop()}</button>
        {#if i < stack.length - 1}<span class="sub">›</span>{/if}
      {/each}
      <span class="grow"></span>
      <small>{fmtBytes(current.size)} · {current.children.length} item{current.children.length === 1 ? "" : "s"}</small>
      {#if result?.cancelled}<small class="warn">· partial (cancelled)</small>{/if}
    </div>
    {#if result?.truncated}
      <p class="warn" data-testid="storage-truncated">The scan found {result.omitted_nodes.toLocaleString()} more entries than fit in this view. Small items are grouped as “N more items”, and some folders show their size but no contents. Sizes are complete.</p>
    {/if}
    {#if current.collapsed}
      <p class="warn" data-testid="storage-collapsed">The contents of this folder were not loaded because the scan was too large. Scan this folder on its own to see inside it.</p>
    {/if}

    {#if kids.length}
      <svg viewBox="0 0 {S} {H}" class="treemap" role="img" aria-label="Folder sizes">
        {#each rects as r, i}
          <g onmousedown={() => enter(r.node)} style:cursor={r.node.other ? "default" : "pointer"}>
            <rect x={r.x} y={r.y} width={Math.max(0, r.w - 2)} height={Math.max(0, r.h - 2)} rx="3" fill={color(i)} fill-opacity={r.node.dir ? 0.85 : 0.55} />
            {#if r.w > 70 && r.h > 28}
              <text x={r.x + 6} y={r.y + 16} font-size="12" fill="#101011" font-weight="600">{r.node.name.length > 22 ? r.node.name.slice(0, 21) + "…" : r.node.name}</text>
            {/if}
            {#if r.w > 70 && r.h > 44}
              <text x={r.x + 6} y={r.y + 31} font-size="11" fill="#101011" opacity="0.75">{fmtBytes(r.node.size)}</text>
            {/if}
          </g>
        {/each}
      </svg>
    {/if}

    <table class="data">
      <thead><tr><th>Name</th><th>Size</th><th>Share</th><th></th></tr></thead>
      <tbody>
        {#each kids as n}
          <tr>
            <td>
              <button class="linkish" onclick={() => enter(n)} title={n.path}>{n.other ? "…" : n.dir ? "📁" : "📄"} {n.name}</button>
            </td>
            <td class="mono">{fmtBytes(n.size)}</td>
            <td>
              <div class="bar-bg"><div class="bar-fg" style="width: {Math.max(1, (n.size / maxSize) * 100)}%"></div></div>
              <small>{pct(n.size)}</small>
            </td>
            <td>
              <div class="flex">
                {#if !n.other}
                  <button class="outline" onclick={() => openFolder(n)} title="Open in Explorer">Open</button>
                  {#if n.dir}<button class="outline" onclick={() => enter(n)}>Browse</button>{/if}
                  <button class="outline" onclick={() => remove(n)}>Delete</button>
                {/if}
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
    {#if result}<small>Scanned in {(result.elapsed_ms / 1000).toFixed(1)} s · {result.file_count.toLocaleString()} files, {result.dir_count.toLocaleString()} folders{result.errors ? ` · ${result.errors} unreadable` : ""}. Click a tile to drill down; big files open in Explorer. Deleting uses the Recycle Bin{binOn ? "" : " — but it is off for this drive, so deletion is permanent"}.</small>{/if}
  {:else if !scanning}
    <section class="panel stack">
      <b>Find out what fills your drive</b>
      <small>Pick a drive above or a folder, then press Scan. Big folders are shown as tiles (larger = more space) and in a list. Click through to drill down, open a folder in Explorer, or move things to the Recycle Bin.</small>
    </section>
  {/if}
</div>

<style>
  .treemap {
    width: 100%;
    height: auto;
    border-radius: var(--r);
    background: var(--panel);
    border: 1px solid var(--edge);
  }
  .linkish {
    background: none;
    border: 0;
    padding: 0;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
    font: inherit;
  }
  .linkish:hover {
    color: var(--accent);
  }
  .bar-bg {
    height: 5px;
    background: var(--line);
    border-radius: 3px;
    overflow: hidden;
    width: 120px;
    display: inline-block;
    margin-right: 6px;
    vertical-align: middle;
  }
  .bar-fg {
    height: 100%;
    background: var(--accent);
  }
</style>
