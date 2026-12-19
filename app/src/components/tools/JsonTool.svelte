<script lang="ts">
  import { open, save } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { readText, writeText } from "../../lib/backend";
  import { toast } from "../../lib/state.svelte";

  const KEY = "kit.json.input";
  let input = $state(localStorage.getItem(KEY) ?? "");
  let output = $state("");
  let error = $state("");
  let indent = $state("2");
  let sortKeys = $state(false);

  $effect(() => {
    localStorage.setItem(KEY, input);
  });

  function sorted(v: any): any {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
    return v;
  }

  function locate(msg: string): string {
    // V8: "... at position 123 (line 4 column 7)" or "... at position 123"
    const lc = /line (\d+) column (\d+)/.exec(msg);
    if (lc) return ` (line ${lc[1]}, column ${lc[2]})`;
    const pos = /position (\d+)/.exec(msg);
    if (pos) {
      const before = input.slice(0, Number(pos[1]));
      const line = before.split("\n").length;
      const col = before.length - before.lastIndexOf("\n");
      return ` (line ${line}, column ${col})`;
    }
    return "";
  }

  function parse() {
    error = "";
    try {
      const v = JSON.parse(input);
      return { ok: true as const, v: sortKeys ? sorted(v) : v };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const clean = msg.replace(/^JSON\.parse: /, "").replace(/\s*\(line \d+ column \d+\)/, "").replace(/ at position \d+/, "");
      error = clean + locate(msg);
      output = "";
      return { ok: false as const };
    }
  }

  function pretty() {
    const r = parse();
    if (r.ok) output = JSON.stringify(r.v, null, indent === "tab" ? "\t" : Number(indent));
  }
  function minify() {
    const r = parse();
    if (r.ok) output = JSON.stringify(r.v);
  }
  function validate() {
    const r = parse();
    if (r.ok) {
      output = "";
      toast("Valid JSON");
    }
  }
  async function copy() {
    await navigator.clipboard.writeText(output);
    toast("Copied to clipboard");
  }
  async function openFile() {
    try {
      const p = await open({ filters: [{ name: "JSON", extensions: ["json", "txt", "geojson", "jsonc"] }] });
      if (typeof p === "string") {
        input = await readText(p);
        pretty();
      }
    } catch (e) {
      toast(`Could not open the file: ${e}`);
    }
  }
  async function saveFile() {
    const p = await save({ defaultPath: "formatted.json", filters: [{ name: "JSON", extensions: ["json"] }] });
    if (p) {
      await writeText(p, output);
      toast("Saved");
    }
  }
</script>

<ToolHeader />
<div class="pad col grow text-tool">
  <div class="between bar">
    <div class="flex">
      <button class="primary small" onclick={pretty}>Format</button>
      <button class="outline" onclick={minify}>Minify</button>
      <button class="outline" onclick={validate}>Validate</button>
      <div class="seg" title="Indent">
        {#each [["2", "2"], ["4", "4"], ["tab", "Tab"]] as [v, l]}<button class:on={indent === v} onclick={() => ((indent = v), output && pretty())}>{l}</button>{/each}
      </div>
      <span class="flex sk">Sort keys <button role="switch" aria-label="Sort keys" aria-checked={sortKeys} class="switch" onclick={() => (sortKeys = !sortKeys)}></button></span>
    </div>
    <div class="flex">
      <button onclick={openFile}>Open file…</button>
      <button disabled={!output} onclick={saveFile}>Save…</button>
      <button disabled={!output} onclick={copy}><Icon name="copy" />Copy</button>
    </div>
  </div>
  {#if error}<p class="err">✗ {error}</p>{/if}
  <div class="panes">
    <section>
      <small>Input</small>
      <textarea bind:value={input} spellcheck="false" placeholder="Paste JSON here"></textarea>
    </section>
    <section>
      <small>Output</small>
      <textarea readonly value={output} spellcheck="false"></textarea>
    </section>
  </div>
</div>

<style>
  .text-tool {
    flex: 1;
    min-height: 0;
    gap: var(--m);
    padding-top: 0;
  }
  .bar {
    flex-wrap: wrap;
    gap: var(--s);
  }
  .primary.small {
    height: 34px;
    min-width: 90px;
  }
  .err {
    color: var(--rose);
    font-family: var(--mono);
    font-size: 13px;
  }
  .sk {
    color: var(--muted);
    font-size: var(--sm);
    margin-left: var(--s);
  }
  .seg button {
    padding: 0 var(--m);
  }
</style>
