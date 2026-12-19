<script lang="ts">
  import { onDestroy } from "svelte";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import ToolHeader from "../../ToolHeader.svelte";
  import { fmtBytes } from "../../../lib/media";
  import { toast } from "../../../lib/state.svelte";
  import { diskList, diskSpeedCancel, diskSpeedTest, fmtRate, type DiskInfo, type DiskSpeedResult } from "../../../lib/system";

  let drives = $state<DiskInfo[]>([]);
  let letter = $state("");
  let sizeMb = $state(128);
  let running = $state(false);
  let phase = $state("");
  let frac = $state(0);
  let live = $state(0);
  let result = $state<DiskSpeedResult | null>(null);
  let error = $state("");
  let runId = "";

  $effect(() => {
    diskList()
      .then((d) => {
        drives = d.filter((x) => x.kind === "fixed" || x.kind === "removable");
        if (!letter && drives.length) letter = (drives.find((x) => x.letter === "C") ?? drives[0]).letter;
      })
      .catch(() => {});
  });

  let unlisten: UnlistenFn | null = null;
  listen<{ phase: string; frac: number; mb_s: number }>("sys-diskspeed", (e) => {
    phase = e.payload.phase;
    frac = e.payload.frac;
    live = e.payload.mb_s;
  }).then((u) => (unlisten = u));
  onDestroy(() => unlisten?.());

  const chosen = $derived(drives.find((d) => d.letter === letter));

  async function run() {
    if (!chosen) return;
    if (chosen.free < sizeMb * 1024 * 1024 * 1.05) {
      error = `Not enough free space on ${chosen.letter}: (needs about ${fmtBytes(sizeMb * 1024 * 1024)}).`;
      return;
    }
    running = true;
    error = "";
    result = null;
    phase = "starting";
    frac = 0;
    live = 0;
    runId = "ds-" + Date.now().toString(36);
    try {
      result = await diskSpeedTest(runId, chosen.root, { size_mb: sizeMb, block_kb: 1024, rand_ops: 2000 });
      if (result.cancelled) toast("Test cancelled — the temporary file was removed");
    } catch (e) {
      error = String(e);
    } finally {
      running = false;
    }
  }
  async function cancel() {
    if (runId) await diskSpeedCancel(runId).catch(() => {});
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <b>Measure how fast a drive really reads and writes</b>
    <div class="flex">
      {#each drives as d}
        <button class="outline" class:on={letter === d.letter} disabled={running} onclick={() => (letter = d.letter)}>
          {d.letter}: <small>{d.label || d.fs} · {fmtBytes(d.free)} free</small>
        </button>
      {/each}
    </div>
    <div class="flex">
      <label class="inline-opts">Test size
        <select bind:value={sizeMb} disabled={running}>
          <option value={32}>32 MB (quick)</option>
          <option value={128}>128 MB</option>
          <option value={256}>256 MB</option>
          <option value={512}>512 MB</option>
          <option value={1024}>1 GB</option>
        </select>
      </label>
      {#if running}
        <button class="outline" onclick={cancel}>Cancel</button>
      {:else}
        <button class="primary" id="ds-run" disabled={!chosen} onclick={run} style="min-width: 150px">Run test</button>
      {/if}
    </div>
    {#if running}
      <div>
        <small>{phase} · {Math.round(frac * 100)}%{phase === "random write" || phase === "random read" ? ` · ${live.toFixed(0)} IOPS` : ` · ${fmtRate(live)}`}</small>
        <div class="bar-bg"><div class="bar-fg" style="width: {(frac * 100).toFixed(1)}%"></div></div>
      </div>
    {/if}
    {#if error}<p class="err">{error}</p>{/if}
    <small>Kit writes a temporary file to the drive (without the Windows cache), reads it back, then runs 2,000 random 4 KB reads and writes. The file is deleted afterwards. Results vary with drive load and with SLC/DRAM caches.</small>
  </section>

  {#if result}
    <section class="panel stack">
      <b>{result.dir} · {result.size_mb} MB sequential, {result.block_kb} KB blocks{result.cancelled ? " (cancelled, partial)" : ""}</b>
      <div class="stats">
        <div class="stat"><b data-stat="write">{fmtRate(result.write_mb_s)}</b><small>Sequential write</small></div>
        <div class="stat"><b data-stat="read">{fmtRate(result.read_mb_s)}</b><small>Sequential read</small></div>
        <div class="stat"><b data-stat="rand-write">{result.rand_write_iops.toFixed(0)} IOPS</b><small>Random 4K write ({((result.rand_write_iops * 4) / 1024).toFixed(1)} MB/s)</small></div>
        <div class="stat"><b data-stat="rand-read">{result.rand_read_iops.toFixed(0)} IOPS</b><small>Random 4K read ({((result.rand_read_iops * 4) / 1024).toFixed(1)} MB/s)</small></div>
      </div>
    </section>
  {/if}
</div>

<style>
  .bar-bg {
    height: 5px;
    background: var(--line);
    border-radius: 3px;
    overflow: hidden;
    margin-top: 4px;
  }
  .bar-fg {
    height: 100%;
    background: var(--accent);
    transition: width 120ms;
  }
</style>
