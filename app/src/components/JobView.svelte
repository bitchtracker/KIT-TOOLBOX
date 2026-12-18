<script lang="ts">
  import Icon from "./Icon.svelte";
  import { baseName, openPath, reveal } from "../lib/backend";
  import { cancelJob } from "../lib/jobs.svelte";
  import { fmtBytes } from "../lib/media";
  import { toast } from "../lib/state.svelte";
  import type { Job } from "../lib/types";

  let { job, onNew }: { job: Job; onNew: () => void } = $props();

  const running = $derived(job.status === "running");
  const pct = $derived(Math.round(job.progress * 100));
  const saved = $derived(job.inBytes > 0 && job.outBytes > 0 && job.outBytes < job.inBytes ? job.inBytes - job.outBytes : 0);
  const failed = $derived(job.files.filter((f) => f.status === "failed"));
  const heading = $derived(
    running ? `${job.toolName}…`
    : job.status === "done" ? (failed.length ? `Finished with ${failed.length} problem${failed.length > 1 ? "s" : ""}` : "Finished")
    : job.status === "cancelled" ? "Cancelled" : "Something went wrong",
  );

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    toast("Copied to clipboard");
  }
  const elapsed = $derived(job.endedAt ? Math.max(1, Math.round((job.endedAt - job.startedAt) / 1000)) : 0);
</script>

<div class="scroll pad">
  <div class="stack">
    <div class="panel">
      <div class="between">
        <h2>{heading}</h2>
        {#if running}<span>{pct}%</span>
        {:else if saved}<b>{fmtBytes(saved)} saved · {Math.round((saved / job.inBytes) * 100)}%</b>
        {:else if job.status === "done"}<Icon name="check" />{/if}
      </div>
      {#if running}
        <progress max="100" value={pct}></progress>
        <small class="cut status">{job.statusText}</small>
      {:else}
        <small>
          {[
            job.outputs.length ? `${job.outputs.length} result${job.outputs.length > 1 ? "s" : ""}` : "",
            job.outBytes ? fmtBytes(job.outBytes) : "",
            elapsed ? (elapsed < 60 ? `${elapsed} s` : `${Math.floor(elapsed / 60)} min ${elapsed % 60} s`) : "",
          ].filter(Boolean).join(" · ")}
        </small>
        {#if job.error}<p class="error">{job.error}</p>{/if}
      {/if}
    </div>

    {#if job.files.length && (running || failed.length || job.files.length > 1)}
      <div>
        {#each job.files as f}
          <div class="line">
            <Icon name={f.status === "failed" ? "alert" : f.status === "done" ? "check" : "file"} />
            <div class="grow cut">
              {f.name}
              {#if f.status === "running" || (running && f.status === "queued")}<progress max="100" value={Math.round(f.progress * 100)}></progress>{/if}
              {#if f.error}<small class="error block">{f.error}</small>{/if}
            </div>
            <small>{f.size ? fmtBytes(f.size) : ""}</small>
            {#if running}<small class="pctcell">{f.status === "running" ? `${Math.round(f.progress * 100)}%` : f.status === "done" ? "Done" : f.status === "queued" ? "Waiting" : ""}</small>{/if}
          </div>
        {/each}
      </div>
    {/if}

    {#if job.outputs.length}
      <div>
        <h2 class="sec">Results</h2>
        {#each job.outputs as o}
          <div class="line">
            <Icon name="file" />
            <span class="grow cut" title={o}>{baseName(o)}</span>
            <button onclick={() => openPath(o).catch((e) => toast(String(e)))}>Open</button>
            <button onclick={() => reveal(o).catch((e) => toast(String(e)))}>Show in folder</button>
          </div>
        {/each}
      </div>
    {/if}

    {#each job.notes as n}<small class="block">{n}</small>{/each}

    {#each job.texts as t}
      <div class="panel textout">
        <div class="between"><b class="cut">{t.title}</b><button onclick={() => copy(t.text)}><Icon name="copy" />Copy</button></div>
        <pre>{t.text}</pre>
      </div>
    {/each}
  </div>
</div>
<footer>
  <div class="flex grow"><Icon name="folder" /><span class="cut" title={job.outDir}>{job.outDir}</span></div>
  <div class="flex">
    {#if running}
      <button class="outline" onclick={() => cancelJob(job.id)}>Cancel</button>
    {:else}
      <button onclick={onNew}>New job</button>
      {#if job.outDir && job.outputs.length}
        <button class="primary" onclick={() => reveal(job.outputs[0]).catch((e) => toast(String(e)))}><Icon name="folder" />Open folder</button>
      {/if}
    {/if}
  </div>
</footer>

<style>
  .status {
    display: block;
    margin-top: var(--s);
  }
  .error {
    color: var(--rose);
    margin-top: var(--s);
    white-space: pre-wrap;
  }
  .block {
    display: block;
  }
  .sec {
    margin: var(--s) 0;
  }
  .pctcell {
    width: 64px;
    text-align: right;
  }
  .textout pre {
    margin: var(--m) 0 0;
    max-height: 340px;
    overflow: auto;
    font: 13px/1.55 var(--mono);
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--ink);
  }
</style>
