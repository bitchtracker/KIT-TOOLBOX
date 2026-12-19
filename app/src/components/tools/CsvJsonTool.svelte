<script lang="ts">
  import Papa from "papaparse";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readText, stemOf } from "../../lib/backend";
  import { copyText, saveAndShow } from "../../lib/toolkit";
  import { toast } from "../../lib/state.svelte";

  let dir = $state<"csv2json" | "json2csv">("csv2json");
  let input = $state("");
  let name = $state("data");
  let header = $state(true);
  let types = $state(true);
  let delim = $state("");
  let pretty = $state(true);
  let outDelim = $state(",");

  const result = $derived.by((): { out: string; error: string; info: string } => {
    if (!input.trim()) return { out: "", error: "", info: "" };
    if (dir === "csv2json") {
      const r = Papa.parse(input.replace(/^\uFEFF/, ""), { header, dynamicTyping: types, skipEmptyLines: "greedy", delimiter: delim });
      const err = r.errors.find((e) => e.type !== "Delimiter");
      const rows = r.data as unknown[];
      return {
        out: JSON.stringify(rows, null, pretty ? 2 : 0),
        error: err ? `Row ${(err.row ?? 0) + 1}: ${err.message}` : "",
        info: `${rows.length} rows${header && r.meta.fields ? `, ${r.meta.fields.length} columns` : ""} · delimiter ${JSON.stringify(r.meta.delimiter)}`,
      };
    }
    try {
      let data = JSON.parse(input);
      if (!Array.isArray(data)) {
        const arr = Object.values(data ?? {}).find(Array.isArray);
        data = arr ?? [data];
      }
      // flatten nested objects into dotted column names
      const flat = (o: any, p = "", acc: Record<string, unknown> = {}) => {
        for (const [k, v] of Object.entries(o ?? {})) {
          const key = p ? `${p}.${k}` : k;
          if (v && typeof v === "object" && !Array.isArray(v)) flat(v, key, acc);
          else acc[key] = Array.isArray(v) ? JSON.stringify(v) : v;
        }
        return acc;
      };
      const rows = (data as unknown[]).map((r) => (r && typeof r === "object" && !Array.isArray(r) ? flat(r) : Array.isArray(r) ? r : { value: r }));
      const out = Papa.unparse(rows as any, { delimiter: outDelim, header: true, newline: "\r\n" });
      return { out, error: "", info: `${rows.length} rows` };
    } catch (e: any) {
      return { out: "", error: e.message, info: "" };
    }
  });

  async function load() {
    try {
      const p = await open({ multiple: false, filters: [{ name: "CSV / JSON", extensions: ["csv", "tsv", "txt", "json"] }] });
      if (typeof p !== "string") return;
      input = await readText(p);
      name = stemOf(baseName(p));
      dir = /\.json$/i.test(p) ? "json2csv" : "csv2json";
    } catch (e) {
      toast(`Could not open the file: ${e}`);
    }
  }
  const outExt = $derived(dir === "csv2json" ? "json" : "csv");
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <div class="seg">
        <button class:on={dir === "csv2json"} onclick={() => (dir = "csv2json")}>CSV → JSON</button>
        <button class:on={dir === "json2csv"} onclick={() => (dir = "json2csv")}>JSON → CSV</button>
      </div>
      <button onclick={load}><Icon name="file" />Open file</button>
    </div>
    <div class="flex">
      <button disabled={!result.out} onclick={() => copyText(result.out)}><Icon name="copy" />Copy</button>
      <button class="primary" disabled={!result.out} onclick={() => saveAndShow(`${name}.${outExt}`, outExt === "csv" ? "\uFEFF" + result.out : result.out)}>Save .{outExt}</button>
    </div>
  </div>
  <div class="inline-opts">
    {#if dir === "csv2json"}
      <label><input type="checkbox" bind:checked={header} /> First row is the header</label>
      <label><input type="checkbox" bind:checked={types} /> Detect numbers / true / false</label>
      <label>Delimiter <select bind:value={delim}><option value="">Auto</option><option value=",">,</option><option value=";">;</option><option value={"\t"}>Tab</option><option value="|">|</option></select></label>
      <label><input type="checkbox" bind:checked={pretty} /> Pretty</label>
    {:else}
      <label>Delimiter <select bind:value={outDelim}><option value=",">, (comma)</option><option value=";">; (Excel, German)</option><option value={"\t"}>Tab</option></select></label>
      <small>Nested objects become dotted columns (address.city).</small>
    {/if}
    {#if result.info}<span id="csv-info">{result.info}</span>{/if}
  </div>
  {#if result.error}<p class="err">✗ {result.error}</p>{/if}
  <div class="panes">
    <section class="col"><small>{dir === "csv2json" ? "CSV" : "JSON"}</small><textarea id="csv-input" bind:value={input} spellcheck="false" placeholder={dir === "csv2json" ? "name,age\nAnna,31" : '[{"name":"Anna","age":31}]'}></textarea></section>
    <section class="col"><small>{dir === "csv2json" ? "JSON" : "CSV"}</small><textarea id="csv-output" readonly value={result.out} spellcheck="false"></textarea></section>
  </div>
</div>
