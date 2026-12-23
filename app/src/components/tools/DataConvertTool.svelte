<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readText, stemOf } from "../../lib/backend";
  import { copyText, saveAndShow } from "../../lib/toolkit";
  import { toast } from "../../lib/state.svelte";
  import type { ConvOptions, ConvResult, DataFormat } from "../../lib/dataconv";

  // The parsers (yaml, smol-toml, fast-xml-parser) load on first use so the main bundle stays small.
  type DataConv = typeof import("../../lib/dataconv");
  let dc = $state.raw<DataConv | null>(null);
  let loadError = $state("");
  import("../../lib/dataconv").then((m) => (dc = m)).catch((e) => (loadError = `Couldn't load the converter: ${e}`));

  const FORMATS: DataFormat[] = ["json", "yaml", "xml", "toml"];
  const FORMAT_LABEL: Record<DataFormat, string> = { json: "JSON", yaml: "YAML", xml: "XML", toml: "TOML" };
  const FORMAT_EXT: Record<DataFormat, string> = { json: "json", yaml: "yaml", xml: "xml", toml: "toml" };

  let input = $state("");
  let name = $state("data");
  let from = $state<DataFormat | "auto">("auto");
  let to = $state<DataFormat>("yaml");
  let indent = $state<0 | 2 | 4>(2);
  let sortKeys = $state(false);
  let xmlAttributes = $state(true);
  let rootName = $state("root");
  let xmlDeclaration = $state(true);

  const opts = $derived<ConvOptions>({ indent, sortKeys, xmlAttributes, rootName, xmlDeclaration });
  const result = $derived<ConvResult>(dc ? dc.convertData(input, from, to, opts) : { out: "", error: loadError, detected: null, warnings: [] });
  const usesXml = $derived(to === "xml" || result.detected === "xml");

  async function load() {
    try {
      const p = await open({ multiple: false, filters: [{ name: "Data files", extensions: ["json", "yaml", "yml", "xml", "toml"] }] });
      if (typeof p !== "string") return;
      input = await readText(p);
      name = stemOf(baseName(p));
      const f = dc?.formatFromPath(p) ?? null;
      from = f ?? "auto";
      if (f && f === to) to = f === "json" ? "yaml" : "json";
    } catch (e) {
      toast(`Couldn't open the file: ${e}`);
    }
  }
  function swap() {
    if (!result.out) return;
    const src = result.detected;
    input = result.out;
    from = to;
    if (src) to = src;
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <label class="fmt">From
        <select id="dc-from" bind:value={from}>
          <option value="auto">Auto-detect{from === "auto" && result.detected ? ` (${FORMAT_LABEL[result.detected]})` : ""}</option>
          {#each FORMATS as f}<option value={f}>{FORMAT_LABEL[f]}</option>{/each}
        </select>
      </label>
      <button class="icon" title="Swap: use the result as input" aria-label="Swap" disabled={!result.out} onclick={swap}><Icon name="convert" /></button>
      <div class="seg" id="dc-to">
        {#each FORMATS as f}<button class:on={to === f} data-fmt={f} onclick={() => (to = f)}>{FORMAT_LABEL[f]}</button>{/each}
      </div>
      <button onclick={load}><Icon name="file" />Open file</button>
    </div>
    <div class="flex">
      <button disabled={!result.out} onclick={() => copyText(result.out)}><Icon name="copy" />Copy</button>
      <button class="primary" disabled={!result.out} onclick={() => saveAndShow(`${name}.${FORMAT_EXT[to]}`, result.out)}>Save .{FORMAT_EXT[to]}</button>
    </div>
  </div>
  <div class="inline-opts">
    <label>Indent
      <select id="dc-indent" bind:value={indent}>
        <option value={2}>2 spaces</option><option value={4}>4 spaces</option>
        {#if to === "json"}<option value={0}>Minified</option>{/if}
      </select>
    </label>
    <label><input type="checkbox" bind:checked={sortKeys} /> Sort keys</label>
    {#if usesXml}
      <label title="XML attributes become keys with an @_ prefix (and @_ keys become attributes again)"><input type="checkbox" bind:checked={xmlAttributes} /> Attributes as <code>@_</code> keys</label>
    {/if}
    {#if to === "xml"}
      <label>Root element <input type="text" bind:value={rootName} placeholder="root" style="width: 110px" /></label>
      <label><input type="checkbox" bind:checked={xmlDeclaration} /> XML declaration</label>
    {/if}
  </div>
  {#if result.error}<p class="err" id="dc-error">✗ {result.error}</p>{/if}
  {#each result.warnings as w}<p class="warn" id="dc-warning">⚠ {w}</p>{/each}
  <div class="panes">
    <section class="col">
      <small>Input{result.detected ? ` · ${FORMAT_LABEL[result.detected]}` : ""}</small>
      <textarea id="dc-input" bind:value={input} spellcheck="false" placeholder={'{"name": "Kit", "tools": ["convert", "format"]}'}></textarea>
    </section>
    <section class="col">
      <small>{FORMAT_LABEL[to]}</small>
      <textarea id="dc-output" readonly value={result.out} spellcheck="false"></textarea>
    </section>
  </div>
</div>

<style>
  .fmt { display: flex; gap: 6px; align-items: center; color: var(--muted); font-size: var(--sm); }
  code { font-family: var(--mono); font-size: 12px; }
</style>
