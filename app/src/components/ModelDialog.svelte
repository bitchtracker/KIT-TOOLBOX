<script lang="ts">
  import { formatBytes } from "../lib/aimodels";
  import { cancelDialog, modelDialog as d, models, startDownload } from "../lib/aimodels.svelte";

  let dlg: HTMLDialogElement;
  $effect(() => {
    if (d.open && !dlg.open) dlg.showModal();
    else if (!d.open && dlg.open) dlg.close();
  });
  const pct = $derived(d.total > 0 ? Math.min(100, (d.done / d.total) * 100) : 0);
</script>

<dialog bind:this={dlg} id="model-dialog" oncancel={(e) => { e.preventDefault(); void cancelDialog(); }}>
  {#if d.def}
    <div class="stack">
      <h2>Download a model</h2>
      <p>This tool needs a model that is not part of Kit. It is downloaded once and runs on your PC.</p>
      <div class="line"><span class="grow">Model</span><b>{d.def.name}</b></div>
      <div class="line"><span class="grow">Download size</span><b>{formatBytes(d.def.bytes)}</b></div>
      <div class="line"><span class="grow">Licence</span><small>{d.def.license}{d.def.commercialOk ? "" : " (non-commercial)"}</small></div>
      <div class="line"><span class="grow">Stored in</span><small class="cut">{models.root}\{d.def.id}</small></div>
      {#if d.def.note}<small>{d.def.note}</small>{/if}
      {#if d.phase === "downloading"}
        <progress max="100" value={pct}></progress>
        <small>{d.file}: {formatBytes(d.done)}{d.total ? ` of ${formatBytes(d.total)}` : ""}</small>
      {:else if d.phase === "error"}
        <p class="err" id="model-error">{d.error}</p>
      {/if}
      <div class="flex end">
        <button class="outline" id="model-cancel" onclick={cancelDialog}>Cancel</button>
        {#if d.phase !== "downloading"}
          <button class="primary" id="model-download" onclick={startDownload}>{d.phase === "error" ? "Try again" : "Download"}</button>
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
