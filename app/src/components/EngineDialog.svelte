<script lang="ts">
  // First-use download of an engine that is not in the installer (yt-dlp): what it is, how big, where from, where it is kept.
  import { formatBytes } from "../lib/aimodels";
  import { ON_DEMAND, cancelEngineDialog, downloadEngineNow, engineDialog as d, eng } from "../lib/engines.svelte";

  let dlg: HTMLDialogElement;
  $effect(() => {
    if (d.open && !dlg.open) dlg.showModal();
    else if (!d.open && dlg.open) dlg.close();
  });
  const info = $derived(d.id ? ON_DEMAND[d.id] : undefined);
  const name = $derived(eng.rows.find((r) => r.id === d.id)?.name ?? d.id ?? "");
  const pct = $derived(d.total > 0 ? Math.min(100, (d.done / d.total) * 100) : 0);
  const STEPS: Record<string, string> = { looking: "Looking up the latest version…", downloading: "Downloading", verifying: "Checking the checksum…", extracting: "Unpacking…", testing: "Testing…", ready: "Switching on…" };
</script>

<dialog bind:this={dlg} id="engine-dialog" oncancel={(e) => { e.preventDefault(); void cancelEngineDialog(); }}>
  {#if d.id && info}
    <div class="stack">
      <h2>Download {name}</h2>
      <p>{info.why} It is a free program that is not part of Kit's installer, to keep the installer small. Kit downloads it once, checks it, and works offline with it afterwards.</p>
      <div class="line"><span class="grow">Download size</span><b>{info.size}</b></div>
      <div class="line"><span class="grow">From</span><small>github.com/yt-dlp/yt-dlp (official release)</small></div>
      <div class="line"><span class="grow">Kept in</span><small class="cut">{d.where}</small></div>
      {#if d.phase === "working"}
        <progress max="100" value={d.step === "downloading" ? pct : undefined}></progress>
        <small id="engine-step">{STEPS[d.step] ?? d.step}{d.step === "downloading" && d.done ? ` ${formatBytes(d.done)}${d.total ? ` of ${formatBytes(d.total)}` : ""}` : ""}</small>
      {:else if d.phase === "unverified"}
        <p class="err" id="engine-unverified">The publisher lists no checksum for this download, so Kit cannot check that it is genuine. Only continue if you trust the source above.</p>
      {:else if d.phase === "error"}
        <p class="err" id="engine-error">{d.error}</p>
      {/if}
      <div class="flex end">
        <button class="outline" id="engine-cancel" onclick={cancelEngineDialog}>Cancel</button>
        {#if d.phase !== "working"}
          <button class="primary" id="engine-download" onclick={() => downloadEngineNow(d.phase === "unverified")}>{d.phase === "error" ? "Try again" : d.phase === "unverified" ? "Install anyway" : "Download"}</button>
        {/if}
      </div>
    </div>
  {/if}
</dialog>

<style>
  .end {
    justify-content: flex-end;
  }
  .err {
    color: var(--rose);
  }
  progress {
    width: 100%;
  }
</style>
