<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, dirName, expandPaths, hashFile, listDir, movePath, newProcId, recycle, recycleBinEnabled, reveal, uniquePath, type FileEntry } from "../../lib/backend";
  import { onDrop } from "../../lib/toolkit";
  import { fmtBytes } from "../../lib/media";
  import { settings, toast } from "../../lib/state.svelte";
  import { sizeCandidates } from "../../lib/dupes";

  let folders = $state<string[]>([]);
  let minKb = $state(1);
  let scanning = $state(false);
  let cancel = false;
  let stopped = $state(false); // the last scan was stopped: its results are partial
  let progress = $state({ done: 0, total: 0, phase: "" });
  let groups = $state<{ hash: string; size: number; files: FileEntry[] }[]>([]);
  let selected = $state<Record<string, boolean>>({});
  let keepRule = $state("shortest");
  let confirm = $state(false);
  let scannedCount = $state(0);
  let skippedCount = $state(0);

  async function addFolder() {
    const sel = await open({ directory: true, multiple: true });
    if (!sel) return;
    for (const s of Array.isArray(sel) ? sel : [sel]) if (!folders.includes(s)) folders = [...folders, s];
  }

  // dropped folders are added; dropped files are ignored (we compare whole folders)
  $effect(() => onDrop(async (paths) => {
    for (const p of paths) if (!folders.includes(p) && (await listDir(p).then(() => true, () => false))) folders = [...folders, p];
  }));

  async function scan() {
    scanning = true;
    cancel = false;
    stopped = false;
    groups = [];
    selected = {};
    confirm = false;
    progress = { done: 0, total: 0, phase: "Listing files…" };
    try {
      const all = await expandPaths(folders);
      scannedCount = all.length;
      const candidates = sizeCandidates(all, minKb * 1024);
      progress = { done: 0, total: candidates.length, phase: "Comparing contents…" };
      const byHash = new Map<string, FileEntry[]>();
      let skipped = 0;
      for (const f of candidates) {
        if (cancel) break;
        try {
          const res = await hashFile(newProcId("dup"), f.path, ["sha256"]);
          const h = res["SHA-256"];
          // Never group on a missing hash: an unreadable file must not look identical to another.
          if (!h || !/^[0-9a-f]{64}$/.test(h)) throw new Error("no hash");
          const k = `${f.size}:${h}`;
          const g = byHash.get(k);
          if (g) g.push(f);
          else byHash.set(k, [f]);
        } catch {
          skipped++;
        }
        progress.done++;
      }
      stopped = cancel;
      groups = [...byHash.entries()].filter(([, g]) => g.length > 1).map(([k, g]) => ({ hash: k, size: g[0].size, files: g })).sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1));
      skippedCount = skipped;
      applyRule();
    } catch (e) {
      toast(String(e));
    } finally {
      scanning = false;
    }
  }

  function applyRule() {
    const sel: Record<string, boolean> = {};
    for (const g of groups) {
      const sorted = [...g.files].sort((a, b) =>
        keepRule === "shortest" ? a.path.length - b.path.length || a.path.localeCompare(b.path) : keepRule === "longest" ? b.path.length - a.path.length : a.path.localeCompare(b.path),
      );
      for (const f of sorted.slice(1)) sel[f.path] = true;
    }
    selected = sel;
    confirm = false;
  }

  const chosen = $derived(Object.entries(selected).filter(([, v]) => v).map(([p]) => p));
  const freed = $derived(groups.reduce((a, g) => a + g.files.filter((f) => selected[f.path]).length * g.size, 0));
  const allSelectedGroup = $derived(groups.find((g) => g.files.every((f) => selected[f.path])));
  const wasted = $derived(groups.reduce((a, g) => a + g.size * (g.files.length - 1), 0));

  // Drives whose Recycle Bin is turned off: there we move files to a review folder instead of deleting.
  let binOff = $state<string[]>([]);
  const driveOf = (p: string) => (/^[A-Za-z]:/.test(p) ? p.slice(0, 2).toUpperCase() : p.split("\\").slice(0, 4).join("\\"));
  /** Drives whose Recycle Bin is known to be off: any error is treated as "off" so files go to the review folder. */
  async function binOffDrives(paths: string[]): Promise<Set<string>> {
    const drives = [...new Set(paths.map(driveOf))];
    const off = new Set<string>();
    await Promise.all(drives.map(async (d) => {
      try {
        if (!(await recycleBinEnabled(d + "\\"))) off.add(d);
      } catch {
        off.add(d);
      }
    }));
    return off;
  }
  $effect(() => {
    const drives = [...new Set(chosen.map(driveOf))];
    let alive = true;
    binOffDrives(chosen).then((off) => {
      if (alive) binOff = drives.filter((d) => off.has(d));
    });
    return () => { alive = false; };
  });
  const reviewRoot = () => `${settings.outputRoot}\\Removed duplicates\\${new Date().toISOString().slice(0, 10)}`;

  async function remove() {
    if (stopped) return toast("The scan was stopped, so the list is incomplete. Scan again to remove duplicates.");
    if (allSelectedGroup) return toast("Every copy of a file is selected. Keep at least one.");
    if (!confirm) return (confirm = true);
    try {
      // Always re-check the Recycle Bin right before deleting: the cached list may be stale or still loading.
      const off = await binOffDrives(chosen);
      const toBin = chosen.filter((p) => !off.has(driveOf(p)));
      const toMove = chosen.filter((p) => off.has(driveOf(p)));
      const done = new Set<string>();
      const errors: string[] = [];
      let n = 0;
      let moved = 0;
      const root = reviewRoot();
      if (toBin.length) {
        try {
          n = await recycle(toBin);
          for (const p of toBin) done.add(p);
        } catch (e) {
          errors.push(String(e));
        }
      }
      for (const p of toMove) {
        try {
          // keep the original folder structure so it's clear where each file came from
          const rel = p.replace(/^([A-Za-z]):/, "$1").replace(/^\\\\/, "");
          const to = await uniquePath(`${root}\\${dirName(rel)}`, baseName(p));
          await movePath(p, to);
          moved++;
          done.add(p);
        } catch (e) {
          errors.push(`${baseName(p)}: ${e}`);
        }
      }
      const parts = [n ? `${n} to the Recycle Bin` : "", moved ? `${moved} moved to "Removed duplicates" for review` : "", errors.length ? `${errors.length} failed (${errors[0]})` : ""];
      toast(parts.filter(Boolean).join(", ") || "Nothing was removed");
      if (moved) reveal(root).catch(() => {});
      if (done.size) {
        groups = groups.map((g) => ({ ...g, files: g.files.filter((f) => !done.has(f.path)) })).filter((g) => g.files.length > 1);
        selected = Object.fromEntries(Object.entries(selected).filter(([p]) => !done.has(p)));
      }
    } catch (e) {
      toast(String(e));
    }
    confirm = false;
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button onclick={addFolder}><Icon name="folder" />Add folder</button>
      <div class="inline-opts"><label>Ignore files under <input type="number" min="0" bind:value={minKb} /> KB</label></div>
    </div>
    <div class="flex">
      {#if scanning}<button onclick={() => (cancel = true)}>Stop</button>{/if}
      <button id="dup-scan" class="primary" disabled={!folders.length || scanning} onclick={scan}>{groups.length || scannedCount ? "Scan again" : "Find duplicates"}</button>
    </div>
  </div>
  {#each folders as f, i}
    <div class="line"><Icon name="folder" /><span class="grow cut">{f}</span><button class="icon" aria-label="Remove folder" onclick={() => folders.splice(i, 1)}><Icon name="x" /></button></div>
  {:else}
    <small>Add or drop one or more folders. Files are compared by content (SHA-256), not by name.</small>
  {/each}
  {#if scanning}
    <div class="track"><div style={`width: ${progress.total ? (progress.done / progress.total) * 100 : 5}%`}></div></div>
    <small>{progress.phase} {progress.total ? `${progress.done} / ${progress.total}` : ""}</small>
  {:else if scannedCount}
    <div class="bar">
      <small id="dup-summary">{#if stopped}<span class="warn">Stopped: partial results.</span> {/if}{scannedCount} files {stopped ? "found" : "checked"} · <b>{groups.length}</b> sets of duplicates · {fmtBytes(wasted)} in extra copies{#if skippedCount} · <span class="warn">{skippedCount} unreadable files skipped</span>{/if}</small>
      {#if groups.length}
        <div class="flex">
          <div class="inline-opts"><label>Keep <select bind:value={keepRule} onchange={applyRule}><option value="shortest">shortest path</option><option value="longest">longest path</option><option value="alpha">first A–Z</option></select></label></div>
          <button id="dup-delete" class:danger={confirm} disabled={!chosen.length || stopped} onclick={remove}>{confirm ? `Click again to confirm (${chosen.length} files)` : binOff.length ? `Remove ${chosen.length} files (${fmtBytes(freed)})` : `Move ${chosen.length} to Recycle Bin (${fmtBytes(freed)})`}</button>
        </div>
      {/if}
    </div>
    {#if binOff.length && chosen.length}
      <p class="warn" id="dup-binoff">⚠ The Recycle Bin is turned off for {binOff.join(", ")} (Windows would delete permanently). Kit moves those duplicates to “{settings.outputRoot}\Removed duplicates” instead, so you can check them and delete them yourself.</p>
    {/if}
    {#each groups as g}
      <div class="panel" style="gap: 2px">
        <small>{g.files.length} copies · {fmtBytes(g.size)} each</small>
        {#each g.files as f}
          <div class="line">
            <input type="checkbox" aria-label="Select for removal" bind:checked={selected[f.path]} onchange={() => (confirm = false)} />
            <span class="grow cut mono" class:err={selected[f.path]} title={f.path}>{f.path}</span>
            <button class="icon" aria-label="Show in folder" title="Show in folder" onclick={() => reveal(f.path).catch((e) => toast(String(e)))}><Icon name="open" /></button>
          </div>
        {/each}
      </div>
    {/each}
  {/if}
</div>

<style>
  .track { height: 4px; background: var(--line); border-radius: 2px; overflow: hidden; }
  .track div { height: 100%; background: var(--accent); transition: width 0.2s; }
  button.danger { border-color: var(--rose); color: var(--rose); }
</style>
