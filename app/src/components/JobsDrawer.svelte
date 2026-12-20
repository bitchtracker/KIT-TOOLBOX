<script lang="ts">
  import { toast } from "../lib/state.svelte";
  import Icon from "./Icon.svelte";
  import { cancelJob, clearFinished, jobs } from "../lib/jobs.svelte";
  import { reveal } from "../lib/backend";
  import { openTool, toolStates, ui } from "../lib/state.svelte";
  import type { Job } from "../lib/types";

  let dlg: HTMLDialogElement;
  const ordered = $derived([...jobs].reverse());

  $effect(() => {
    dlg.showModal();
  });
  function close() {
    ui.jobs = false;
  }
  function show(j: Job) {
    close();
    if (toolStates[j.toolId]) toolStates[j.toolId].jobId = j.id;
    openTool(j.toolId);
  }
</script>

<dialog class="drawer" bind:this={dlg} onclose={close} onpointerdown={(e) => {
  const r = dlg.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
}}>
  <div class="between">
    <h2>Jobs</h2>
    <div class="flex">
      {#if jobs.some((j) => j.status !== "running")}<button onclick={clearFinished}>Clear finished</button>{/if}
      <button class="icon" aria-label="Close" onclick={close}><Icon name="x" /></button>
    </div>
  </div>
  {#each ordered as j (j.id)}
    <div class="line">
      <Icon name={j.status === "running" ? "play" : j.status === "done" ? "check" : j.status === "failed" ? "alert" : "x"} />
      <button class="grow job" onclick={() => show(j)}>
        <span class="cut"><b>{j.toolName}</b>&ensp;<small>{j.files.length} file{j.files.length === 1 ? "" : "s"}</small></span>
        {#if j.status === "running"}<progress max="100" value={Math.round(j.progress * 100)}></progress>
        {:else}<small class="sub">{j.status === "done" ? "Finished" : j.status === "failed" ? (j.error ?? "Failed") : "Cancelled"}</small>{/if}
      </button>
      {#if j.status === "running"}
        <button onclick={() => cancelJob(j.id)}>Cancel</button>
      {:else if j.outputs.length}
        <button class="icon" aria-label="Show in folder" title="Show in folder" onclick={() => reveal(j.outputs[0]).catch((e) => toast(String(e)))}><Icon name="folder" /></button>
      {/if}
    </div>
  {:else}
    <p class="empty"><small>No jobs yet. Jobs keep running while you use other tools.</small></p>
  {/each}
</dialog>

<style>
  .job {
    display: block;
    height: auto;
    min-width: 0;
    overflow: hidden;
    text-align: left;
    padding: 0 var(--s);
  }
  .job .cut {
    display: block;
  }
  .empty {
    padding: var(--l) 0 var(--s);
  }
</style>
