<script lang="ts">
  // "Hermes Agent wants to run Compress Video on 12 files. Allow once / Always while this client stays connected / Deny" (Phase 6E).
  import { answerPrompt, mcp } from "../lib/mcp/runtime.svelte";

  let dlg: HTMLDialogElement;
  const p = $derived(mcp.prompts[0]);
  $effect(() => {
    if (p && !dlg.open) dlg.showModal();
    else if (!p && dlg.open) dlg.close();
  });
</script>

<dialog bind:this={dlg} id="mcp-prompt" oncancel={(e) => { e.preventDefault(); if (p) answerPrompt(p.id, "deny"); }}>
  {#if p}
    <div class="stack">
      <h2>An AI agent wants to use Kit</h2>
      <p id="mcp-prompt-text"><b>{p.client}</b> wants to run <b>{p.tool}</b>{p.files ? ` on ${p.files} file${p.files === 1 ? "" : "s"}` : ""}.</p>
      <small>{p.reason === "batch" ? "This is a big batch, so Kit asks every time." : p.canAlways ? "This is the first call from this connection." : "Kit cannot tell this client from others (it is not a named program on the pipe), so it asks every time."} Results are new files; your originals are never changed. Allowed folders and tools are set in Settings → MCP server.</small>
      {#if mcp.prompts.length > 1}<small>{mcp.prompts.length - 1} more waiting.</small>{/if}
      <div class="flex end">
        <button class="outline" id="mcp-deny" onclick={() => answerPrompt(p.id, "deny")}>Deny</button>
        {#if p.canAlways}<button class="outline" id="mcp-always" onclick={() => answerPrompt(p.id, "always")}>Always while this client stays connected</button>{/if}
        <button class="primary" id="mcp-once" onclick={() => answerPrompt(p.id, "once")}>Allow once</button>
      </div>
    </div>
  {/if}
</dialog>

<style>
  .end {
    justify-content: flex-end;
  }
</style>
