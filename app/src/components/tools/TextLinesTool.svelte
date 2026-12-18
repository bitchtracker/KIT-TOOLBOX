<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText, saveAndShow, randomInt } from "../../lib/toolkit";
  import { defaultOptions, processLines, type SortMode } from "../../lib/textlines";

  let input = $state("");
  const o = $state(defaultOptions());
  let seed = $state(0); // bump to reshuffle

  const SORTS: { id: SortMode; label: string }[] = [
    { id: "none", label: "No sort" },
    { id: "az", label: "A → Z" },
    { id: "za", label: "Z → A" },
    { id: "natural", label: "Natural 1-2-10" },
    { id: "length", label: "By length" },
  ];

  const result = $derived.by(() => {
    void seed;
    try {
      return processLines(input, { ...o }, randomInt);
    } catch (e) {
      return { output: "", linesIn: 0, linesOut: 0, duplicates: 0, error: String(e) };
    }
  });
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="seg" style="flex-wrap: wrap">
      {#each SORTS as s}<button class:on={o.sort === s.id} data-sort={s.id} onclick={() => (o.sort = s.id)}>{s.label}</button>{/each}
    </div>
    <div class="flex">
      <button disabled={!result.output} onclick={() => (input = result.output)}>Use as input</button>
      <button disabled={!result.output} onclick={() => copyText(result.output)}><Icon name="copy" />Copy</button>
      <button class="primary" disabled={!result.output} onclick={() => saveAndShow("lines.txt", result.output)}>Save .txt</button>
    </div>
  </div>
  <div class="inline-opts">
    <label><input id="tl-trim" type="checkbox" bind:checked={o.trim} /> Trim</label>
    <label><input id="tl-empty" type="checkbox" bind:checked={o.removeEmpty} /> Remove empty</label>
    <label><input id="tl-dedupe" type="checkbox" bind:checked={o.dedupe} /> Remove duplicates</label>
    {#if o.dedupe}<label><input type="checkbox" bind:checked={o.dedupeIgnoreCase} /> Ignore case</label>{/if}
    <label><input id="tl-reverse" type="checkbox" bind:checked={o.reverse} /> Reverse</label>
    <label><input id="tl-shuffle" type="checkbox" bind:checked={o.shuffle} /> Shuffle</label>
    {#if o.shuffle}<button onclick={() => seed++}>Reshuffle</button>{/if}
    <label><input id="tl-number" type="checkbox" bind:checked={o.number} /> Number lines</label>
  </div>
  <div class="inline-opts">
    <label>Prefix <input id="tl-prefix" type="text" bind:value={o.prefix} spellcheck="false" /></label>
    <label>Suffix <input id="tl-suffix" type="text" bind:value={o.suffix} spellcheck="false" /></label>
    <label><input type="checkbox" bind:checked={o.split} /> Split at</label>
    <input type="text" class="sep" bind:value={o.splitSep} disabled={!o.split} aria-label="Split separator" spellcheck="false" />
    <label><input id="tl-join" type="checkbox" bind:checked={o.join} /> Join with</label>
    <input type="text" class="sep" bind:value={o.joinSep} disabled={!o.join} aria-label="Join separator" spellcheck="false" />
    <small>\n = new line, \t = tab</small>
  </div>
  <div class="inline-opts">
    <label>Find <input id="tl-find" type="text" bind:value={o.find} spellcheck="false" /></label>
    <label>Replace <input id="tl-replace" type="text" bind:value={o.replace} spellcheck="false" /></label>
    <label><input type="checkbox" bind:checked={o.regex} /> Regex</label>
    <label><input type="checkbox" bind:checked={o.findCase} /> Match case</label>
    <select bind:value={o.filterMode} aria-label="Filter lines">
      <option value="none">All lines</option>
      <option value="keep">Keep lines containing</option>
      <option value="remove">Remove lines containing</option>
    </select>
    <input id="tl-filter" type="text" bind:value={o.filterText} disabled={o.filterMode === "none"} aria-label="Filter text" spellcheck="false" />
  </div>
  {#if result.error}<p class="err">✗ {result.error}</p>{/if}
  <div class="panes">
    <section class="col"><small>Input · {result.linesIn} lines</small><textarea id="tl-input" bind:value={input} spellcheck="false" placeholder="One item per line…"></textarea></section>
    <section class="col">
      <small id="tl-stats">Result · {result.linesOut} lines{o.dedupe ? ` · ${result.duplicates} duplicates removed` : ""}</small>
      <textarea id="tl-output" readonly value={result.output} spellcheck="false"></textarea>
    </section>
  </div>
</div>

<style>
  .inline-opts input.sep { width: 56px; }
</style>
