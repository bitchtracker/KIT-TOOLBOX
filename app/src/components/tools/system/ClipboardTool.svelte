<script lang="ts">
  import { onDestroy } from "svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import {
    clipboardClear, clipboardCopy, clipboardDelete, clipboardEnable, clipboardImage, clipboardList, clipboardPin, clipboardStatus,
    type ClipEntry,
  } from "../../../lib/system";

  let enabled = $state(false);
  let entries = $state<ClipEntry[]>([]);
  let query = $state("");
  let error = $state("");
  let thumbs = $state<Record<string, string>>({});
  const urls: string[] = [];

  async function refresh() {
    try {
      entries = await clipboardList();
    } catch {}
    for (const e of entries) {
      if (e.kind === "image" && !thumbs[e.id]) {
        clipboardImage(e.id)
          .then((buf) => {
            const url = URL.createObjectURL(new Blob([buf], { type: "image/png" }));
            urls.push(url);
            thumbs[e.id] = url;
          })
          .catch(() => {});
      }
    }
  }
  $effect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const on = await clipboardStatus();
        if (stop) return;
        enabled = on;
        if (on) await refresh();
      } catch {}
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  });
  onDestroy(() => urls.forEach((u) => URL.revokeObjectURL(u)));

  async function toggle() {
    error = "";
    try {
      enabled = await clipboardEnable(!enabled);
      toast(enabled ? "Clipboard history is on — new copies are now saved locally" : "Clipboard history is off (saved entries stay until you clear them)");
      if (enabled) await refresh();
    } catch (e) {
      error = String(e);
    }
  }
  async function copyAgain(e: ClipEntry) {
    try {
      await clipboardCopy(e.id);
      toast("Copied again — press Ctrl+V to paste");
    } catch (err) {
      toast(String(err));
    }
  }
  async function pin(e: ClipEntry) {
    await clipboardPin(e.id, !e.pinned);
    await refresh();
  }
  async function del(e: ClipEntry) {
    await clipboardDelete(e.id);
    await refresh();
  }
  async function clearAll() {
    await clipboardClear();
    toast("Unpinned entries removed (pinned ones are kept)");
    await refresh();
  }
  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const list = q ? entries.filter((e) => (e.text ?? "").toLowerCase().includes(q) || (e.source ?? "").toLowerCase().includes(q)) : entries;
    return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.time - a.time);
  });
  const when = (t: number) => new Date(t).toLocaleString();
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <div class="between">
      <div class="grow">
        <b>{enabled ? "Watching the clipboard" : "Clipboard history is off"}</b>
        <div class="sub wrap">Only while it's switched on. Everything stays on this PC in your AppData folder; nothing is uploaded.</div>
      </div>
      <button role="switch" aria-label="Watch my clipboard" aria-checked={enabled} class="switch" id="clip-toggle" onclick={toggle}></button>
    </div>
    {#if error}<p class="err">{error}</p>{/if}
  </section>

  {#if enabled && entries.length}
    <div class="bar">
      <div class="field grow" style="max-width: 420px"><input bind:value={query} placeholder="Search copied text…" spellcheck="false" /></div>
      <div class="flex">
        <small>{filtered.length} of {entries.length} entries</small>
        <button class="outline" onclick={clearAll}>Clear unpinned</button>
      </div>
    </div>
  {/if}

  {#if enabled && !entries.length}
    <section class="panel stack">
      <small>Nothing copied yet. Copy some text (Ctrl+C) or take a screenshot with Print Screen / Win+Shift+S — it appears here.</small>
    </section>
  {/if}

  {#if filtered.length}
    <section class="panel stack">
      {#each filtered as e (e.id)}
        <div class="line" data-clip-id={e.id} style="align-items: flex-start">
          <div class="grow" style="min-width: 0">
            {#if e.kind === "text"}
              <div class="clip-text">{e.text}</div>
            {:else if thumbs[e.id]}
              <img class="clip-img" src={thumbs[e.id]} alt="Copied image" />
            {:else}
              <small>Image…</small>
            {/if}
            <small>{when(e.time)}{e.source ? ` · ${e.source}` : ""}{e.pinned ? " · pinned" : ""}</small>
          </div>
          <div class="flex" style="flex: none">
            <button class="outline" onclick={() => copyAgain(e)}>Copy</button>
            <button class="outline" onclick={() => pin(e)}>{e.pinned ? "Unpin" : "Pin"}</button>
            <button class="outline" onclick={() => del(e)}>Delete</button>
          </div>
        </div>
      {/each}
    </section>
  {/if}
</div>

<style>
  .clip-text {
    white-space: pre-wrap;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    -webkit-box-orient: vertical;
    word-break: break-word;
    font-size: 13px;
  }
  .clip-img {
    max-width: 220px;
    max-height: 120px;
    border-radius: var(--r);
    border: 1px solid var(--edge);
    display: block;
    margin-bottom: 4px;
  }
</style>
