<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../../Icon.svelte";
  import { baseLang, deeplErrorText, parseTsv } from "../../../lib/deepl";
  import { readText } from "../../../lib/backend";
  import { toast } from "../../../lib/state.svelte";
  import { choice, client, fmtNum, langs, refreshGlossaries } from "./translatorState.svelte";

  let name = $state("");
  let source = $state("EN");
  let target = $state("DE");
  let tsv = $state("");
  let busy = $state(false);
  let err = $state("");
  let confirmDel = $state("");
  let viewing = $state<{ id: string; text: string } | null>(null);

  const parsed = $derived(parseTsv(tsv));
  const sames = $derived(baseLang(source) === baseLang(target));
  const can = $derived(!!name.trim() && parsed.entries.length > 0 && !parsed.bad.length && !sames && !busy);

  $effect(() => {
    if (!choice.glossariesLoaded) void refreshGlossaries().then((e) => (err = e));
  });

  async function create() {
    busy = true;
    err = "";
    try {
      const g = await client().createGlossary(name.trim(), source, target, parsed.entries);
      toast(`Glossary “${g.name}” created`);
      name = "";
      tsv = "";
      await refreshGlossaries();
    } catch (e) {
      err = deeplErrorText(e);
    } finally {
      busy = false;
    }
  }

  async function del(id: string) {
    if (confirmDel !== id) {
      confirmDel = id;
      return;
    }
    confirmDel = "";
    try {
      await client().deleteGlossary(id);
      if (viewing?.id === id) viewing = null;
      await refreshGlossaries();
    } catch (e) {
      err = deeplErrorText(e);
    }
  }

  async function view(id: string) {
    if (viewing?.id === id) {
      viewing = null;
      return;
    }
    try {
      viewing = { id, text: await client().glossaryEntries(id) };
    } catch (e) {
      err = deeplErrorText(e);
    }
  }

  async function importFile() {
    const p = await open({ multiple: false, filters: [{ name: "Tab-separated text", extensions: ["tsv", "txt"] }] });
    if (typeof p === "string") tsv = await readText(p);
  }
</script>

<div class="stack" id="tr-glossaries">
  <section class="panel stack">
    <div class="between"><strong>Your DeepL glossaries</strong><button class="outline" onclick={() => refreshGlossaries().then((e) => (err = e))}>Refresh</button></div>
    {#if !choice.glossaries.length}
      <small id="tr-no-glossaries">{choice.glossariesLoaded ? "No glossaries yet. Create one below; pick it in the options above to use it." : "Loading…"}</small>
    {:else}
      <table class="data" id="tr-glossary-list">
        <thead><tr><th>Name</th><th>Languages</th><th>Entries</th><th></th></tr></thead>
        <tbody>
          {#each choice.glossaries as g (g.id)}
            <tr data-name={g.name}>
              <td>{g.name}</td>
              <td class="mono">{g.source} → {g.target}</td>
              <td>{fmtNum(g.entries)}</td>
              <td class="act">
                <span class="flex end">
                  <button class="outline" onclick={() => view(g.id)}>{viewing?.id === g.id ? "Hide" : "View"}</button>
                  <button class="outline" data-del onclick={() => del(g.id)}>{confirmDel === g.id ? "Really delete?" : "Delete"}</button>
                </span>
              </td>
            </tr>
            {#if viewing?.id === g.id}<tr><td colspan="4"><pre class="pre">{viewing.text}</pre></td></tr>{/if}
          {/each}
        </tbody>
      </table>
    {/if}
  </section>

  <section class="panel stack">
    <strong>New glossary</strong>
    <div class="inline-opts">
      <label>Name <input id="tr-g-name" type="text" bind:value={name} placeholder="Product names" /></label>
      <label>From <select id="tr-g-source" bind:value={source}>{#each langs.source as l (l.code)}<option value={l.code}>{l.name}</option>{/each}</select></label>
      <label>To <select id="tr-g-target" bind:value={target}>{#each langs.source as l (l.code)}<option value={l.code}>{l.name}</option>{/each}</select></label>
    </div>
    <textarea id="tr-g-tsv" class="short" bind:value={tsv} spellcheck="false" placeholder={"One entry per line: the source term, a Tab, then its translation.\nKit\tKit\ncloud\tCloud"}></textarea>
    <div class="between">
      <small id="tr-g-count" class:err={parsed.bad.length > 0 || sames}>
        {#if sames}Pick two different languages.{:else if parsed.bad.length}Line {parsed.bad.slice(0, 5).join(", ")} {parsed.bad.length > 5 ? "and more " : ""}needs a source, a Tab and a translation.{:else}{fmtNum(parsed.entries.length)} entries{/if}
      </small>
      <span class="flex"><button onclick={importFile}><Icon name="file" />Import TSV file</button><button class="primary" id="tr-g-create" disabled={!can} onclick={create}>Create glossary</button></span>
    </div>
  </section>
  {#if err}<div class="err" id="tr-g-err" role="alert">{err}</div>{/if}
</div>

<style>
  .act { white-space: nowrap; }
  .end { justify-content: flex-end; }
  .pre { max-height: 180px; overflow: auto; margin: 0; }
</style>
