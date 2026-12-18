<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readText, stemOf } from "../../lib/backend";
  import { copyText, saveAndShow } from "../../lib/toolkit";
  import { KINDS, extract, groupsToCsv, groupsToText, type Kind } from "../../lib/extractor";

  let input = $state("");
  let name = $state("extracted");
  let err = $state("");
  let kinds = $state<Kind[]>(["email", "url", "ipv4", "ipv6", "phone", "date"]);
  let unique = $state(true);
  let sort = $state(false);
  let maskCards = $state(true);

  const groups = $derived.by(() => {
    try {
      return extract(input, kinds, { unique, sort, maskCards });
    } catch {
      return [];
    }
  });
  const total = $derived(groups.reduce((n, g) => n + g.values.length, 0));
  const text = $derived(groupsToText(groups));

  function toggle(k: Kind, on: boolean) {
    kinds = on ? [...kinds, k] : kinds.filter((x) => x !== k);
  }
  async function load() {
    err = "";
    try {
      const p = await open({ multiple: false });
      if (typeof p !== "string") return;
      input = await readText(p);
      name = stemOf(baseName(p)) + "-extracted";
    } catch (e) {
      err = String(e);
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button onclick={load}><Icon name="file" />Open file</button>
      <button onclick={() => (kinds = KINDS.map((k) => k.id))}>All</button>
      <button onclick={() => (kinds = [])}>None</button>
    </div>
    <div class="flex">
      <button disabled={!total} onclick={() => copyText(text)}><Icon name="copy" />Copy all</button>
      <button disabled={!total} onclick={() => saveAndShow(`${name}.csv`, "\uFEFF" + groupsToCsv(groups))}>Save .csv</button>
      <button class="primary" disabled={!total} onclick={() => saveAndShow(`${name}.txt`, text)}>Save .txt</button>
    </div>
  </div>
  <div class="inline-opts">
    {#each KINDS as k}
      <label><input type="checkbox" data-kind={k.id} checked={kinds.includes(k.id)} onchange={(e) => toggle(k.id, e.currentTarget.checked)} /> {k.label}</label>
    {/each}
  </div>
  <div class="inline-opts">
    <label><input id="ex-unique" type="checkbox" bind:checked={unique} /> Unique only</label>
    <label><input id="ex-sort" type="checkbox" bind:checked={sort} /> Sort</label>
    <label><input type="checkbox" bind:checked={maskCards} /> Mask card numbers</label>
    <span id="ex-count">{total} found</span>
  </div>
  {#if err}<p class="err">✗ {err}</p>{/if}
  <div class="panes">
    <section class="col"><small>Text</small><textarea id="ex-input" bind:value={input} spellcheck="false" placeholder="Paste any text, log or HTML…"></textarea></section>
    <section class="col">
      <small>Found</small>
      <div id="ex-output" class="pre results">
        {#if !input.trim()}
          <span class="muted">Results appear here.</span>
        {:else if !total}
          <span class="muted">Nothing found for the selected kinds.</span>
        {/if}
        {#each groups as g}
          {#if g.values.length}
            <div class="grp" data-kind={g.kind}>
              <div class="gh"><b>{g.label}</b> <small>{g.values.length}</small>
                <button class="icon" aria-label={`Copy ${g.label}`} onclick={() => copyText(g.values.join("\n"))}><Icon name="copy" /></button>
              </div>
              {#each g.values as v}<div class="v">{v}</div>{/each}
            </div>
          {/if}
        {/each}
      </div>
    </section>
  </div>
</div>

<style>
  .results { flex: 1; min-height: 0; margin: 0; white-space: normal; }
  .v { word-break: break-all; white-space: pre-wrap; }
  .grp + .grp { margin-top: var(--l); }
  .gh { display: flex; align-items: center; gap: var(--s); color: var(--heading); font-family: var(--font); }
  .gh small { color: var(--muted); }
  .muted { color: var(--muted); }
</style>
