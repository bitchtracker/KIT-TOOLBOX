<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import type * as pdfjs from "pdfjs-dist";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import PdfPage from "../PdfPage.svelte";
  import { baseName, extOf, reveal, stemOf } from "../../lib/backend";
  import { toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";
  import { loadPdfJs } from "../../lib/tools/pdf";
  import { fillForm, listFields, savePdfBytes, type FieldInfo } from "../../lib/tools/pdfedit";

  let path = $state("");
  let doc = $state<pdfjs.PDFDocumentProxy | null>(null);
  let fields = $state<FieldInfo[]>([]);
  let values = $state<Record<string, string | boolean>>({});
  let flatten = $state(true);
  let page = $state(1);
  let busy = $state(false);
  let xfa = $state(false);

  async function load(p: string) {
    if (extOf(p) !== "pdf") return;
    try {
      doc?.destroy();
      doc = await loadPdfJs(p);
      path = p;
      page = 1;
      fields = await listFields(p);
      values = Object.fromEntries(fields.map((f) => [f.name, f.value]));
      xfa = !!(await doc.getMetadata().then((m: any) => m?.info?.IsXFAPresent).catch(() => false));
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  async function browse() {
    const sel = await open({ multiple: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (typeof sel === "string") load(sel);
  }
  $effect(() => onDrop((p) => load(p[0])));
  // readable label from field names like "form1[0].Person.FirstName"
  const label = (n: string) => n.replace(/\[\d+\]/g, "").split(".").pop()!.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");

  async function save() {
    busy = true;
    try {
      const out = await savePdfBytes(`${stemOf(baseName(path))}-filled.pdf`, await fillForm(path, $state.snapshot(values), flatten));
      toast(flatten ? "Saved. The answers are now part of the page and can't be changed." : "Saved. Fields stay editable.");
      await reveal(out);
      doc = await loadPdfJs(out);
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
    busy = false;
  }
</script>

<ToolHeader />
<div class="pad ttool">
  {#if doc}
    <div class="bar">
      <div class="flex"><button onclick={browse}><Icon name="file" />Open other</button><small>{fields.length} field{fields.length === 1 ? "" : "s"}</small></div>
      <div class="flex">
        <label class="inline-opts" title="Turns the answers into normal page content so nobody can edit them"><input type="checkbox" bind:checked={flatten} /> Flatten (lock answers)</label>
        <button id="form-save" class="primary" disabled={busy || !fields.length} onclick={save}>Save filled PDF</button>
      </div>
    </div>
    {#if xfa}<p class="warn">⚠ This is an XFA form (Adobe LiveCycle). Only its standard fields can be filled here.</p>{/if}
    {#if !fields.length}<p class="warn">This PDF has no fillable fields. To write on it anyway, use Sign PDF ("Type" a text) or Annotate.</p>{/if}
    <div class="cols">
      <div class="panel side">
        {#each fields as f}
          <div class="opt" class:ro={f.readOnly}>
            <small title={f.name}>{label(f.name)}{f.readOnly ? " (read-only)" : ""}</small>
            {#if f.type === "text"}
              {#if f.multiline}<textarea class="short" style="height: 70px" bind:value={values[f.name] as string} disabled={f.readOnly}></textarea>
              {:else}<div class="field"><input data-field={f.name} bind:value={values[f.name] as string} disabled={f.readOnly} /></div>{/if}
            {:else if f.type === "checkbox"}
              <label class="inline-opts"><input type="checkbox" data-field={f.name} bind:checked={values[f.name] as boolean} disabled={f.readOnly} /> {values[f.name] ? "Checked" : "Not checked"}</label>
            {:else if f.type === "dropdown" || f.type === "list" || f.type === "radio"}
              <select data-field={f.name} bind:value={values[f.name] as string} disabled={f.readOnly}><option value="">—</option>{#each f.options as o}<option>{o}</option>{/each}</select>
            {:else}
              <small>(unsupported field type)</small>
            {/if}
          </div>
        {/each}
      </div>
      <div class="grow">
        <div class="flex" style="justify-content: center; margin-bottom: 8px"><button disabled={page <= 1} onclick={() => page--}>◀</button><small>Page {page} / {doc.numPages}</small><button disabled={page >= doc.numPages} onclick={() => page++}>▶</button></div>
        <PdfPage {doc} {page} />
      </div>
    </div>
  {:else}
    <button class="drop" onclick={browse}><Icon name="up" />Drop a PDF form here or click to browse<small>Fill in fields, then optionally flatten so answers can't be changed</small></button>
  {/if}
</div>

<style>
  .cols { display: flex; gap: var(--l); align-items: flex-start; }
  .side { width: 340px; flex: none; gap: var(--m); max-height: calc(100vh - 230px); overflow: auto; }
  .opt { display: grid; gap: 4px; }
  .opt.ro { opacity: 0.6; }
  select { height: 34px; background: var(--base); color: var(--ink); border: 1px solid var(--edge); border-radius: 6px; padding: 0 8px; }
</style>
