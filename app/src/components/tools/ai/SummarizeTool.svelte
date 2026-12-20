<script lang="ts">
  import { onDestroy } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../../Icon.svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import AiStatus from "./AiStatus.svelte";
  import { estimateTokens, parseBackendError, type AiError } from "../../../lib/ai";
  import { contextFor, textProvider } from "../../../lib/aiclient.svelte";
  import { baseName, makeOutputDir, reveal, stemOf, uniquePath, writeText } from "../../../lib/backend";
  import { DOC_EXT, docPlainText } from "../../../lib/doctext";
  import { loadDocument } from "../../../lib/doctextload";
  import { FORMATS, LANGUAGES, LENGTHS, planSummary, runSummary, type SumFormat, type SumLength, type SumProgress } from "../../../lib/summarize";
  import { settings, toast } from "../../../lib/state.svelte";
  import { copyText, onDrop } from "../../../lib/toolkit";

  const KEY = "kit.summarize.v1";
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<{ length: SumLength; format: SumFormat; language: string }>;
    } catch {
      return {};
    }
  })();

  let text = $state("");
  let source = $state("");
  let length = $state<SumLength>(saved.length ?? "medium");
  let format = $state<SumFormat>(saved.format ?? "paragraph");
  let language = $state(saved.language ?? "");
  let busy = $state(false);
  let loading = $state("");
  let prog = $state<SumProgress | null>(null);
  let output = $state("");
  let stopped = $state(false);
  let truncated = $state(false);
  let error = $state<AiError | null>(null);
  let info = $state("");
  let ctxShown = $state(0);
  let ac: AbortController | null = null;
  let startedAt = 0;

  $effect(() => {
    localStorage.setItem(KEY, JSON.stringify({ length, format, language }));
  });

  const engine = $derived(settings.ai.engines.summarize === "cloud" ? "cloud" : "llm");
  const tokens = $derived(estimateTokens(text));
  const words = $derived((text.match(/\S+/g) ?? []).length);
  /** known without asking the server: a fixed context setting or a cloud model */
  const ctxKnown = $derived(ctxShown || (engine === "cloud" ? 32_000 : settings.ai.llm.ctx));
  const plan = $derived(ctxKnown && text.trim() ? planSummary(text, ctxKnown, { length, format, language }) : null);

  async function loadPath(p: string) {
    if (busy) return;
    const ext = p.split(".").pop()?.toLowerCase() ?? "";
    if (!DOC_EXT.includes(ext)) {
      toast(`${baseName(p)}: Summarize reads TXT, MD, DOCX, PDF, SRT and VTT files.`);
      return;
    }
    loading = `Reading ${baseName(p)}…`;
    try {
      const d = await loadDocument(p, (i, n) => (loading = `Reading ${baseName(p)}: page ${i} of ${n}…`));
      text = docPlainText(d);
      source = d.name;
      info = d.kind === "pdf" ? `${d.sections.length} pages with text` : "";
      output = "";
      error = null;
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      loading = "";
    }
  }
  async function pick() {
    const p = await open({ multiple: false, filters: [{ name: "Documents", extensions: DOC_EXT }] });
    if (typeof p === "string") await loadPath(p);
  }
  $effect(() => onDrop((paths) => paths[0] && void loadPath(paths[0])));

  async function run() {
    if (busy || !text.trim()) return;
    error = null;
    output = "";
    stopped = false;
    truncated = false;
    let tp;
    try {
      tp = textProvider(engine);
    } catch (e) {
      error = parseBackendError(e);
      return;
    }
    busy = true;
    ac = new AbortController();
    startedAt = Date.now();
    prog = { done: 0, total: 1, label: "Contacting the model…" };
    try {
      const ctx = await contextFor(engine);
      ctxShown = ctx;
      const r = await runSummary(tp.provider, tp.model, text, ctx, { length, format, language }, { signal: ac.signal, onProgress: (p) => (prog = p), onToken: (t) => (output += t) });
      output = r.text;
      truncated = r.truncated;
      info = r.parts > 1 ? `Summarized in ${r.parts} parts${r.rounds ? ` and ${r.rounds} extra round${r.rounds > 1 ? "s" : ""}` : ""}, then combined (${r.calls} requests, ${((Date.now() - startedAt) / 1000).toFixed(1)} s).` : `${((Date.now() - startedAt) / 1000).toFixed(1)} s`;
    } catch (e) {
      const err = parseBackendError(e);
      if (err.code === "cancelled") stopped = true;
      else error = err;
    } finally {
      busy = false;
      ac = null;
      prog = null;
    }
  }
  const stop = () => ac?.abort();
  onDestroy(stop);

  async function save(ext: "txt" | "md") {
    try {
      const dir = await makeOutputDir(settings.outputRoot);
      const p = await uniquePath(dir, `${source ? stemOf(source) : "Summary"} summary.${ext}`);
      await writeText(p, output);
      toast(`Saved ${baseName(p)}`);
      void reveal(p);
    } catch (e) {
      toast(`Could not save: ${e}`);
    }
  }
</script>

<ToolHeader />
<div class="pad ttool" id="summarize">
  <AiStatus task="summarize" {error} onrecheck={run} />
  <div class="bar">
    <div class="flex">
      <button onclick={pick} disabled={busy}><Icon name="file" />Open a file</button>
      <button disabled={busy || !text} onclick={() => { text = ""; source = ""; output = ""; info = ""; error = null; }}>Clear</button>
      {#if source}<small class="mono" data-source>{source}{info && !output ? ` · ${info}` : ""}</small>{/if}
    </div>
    <small>{words.toLocaleString()} words · about {tokens.toLocaleString()} tokens{#if plan}{" · "}{plan.direct ? "fits one request" : `will be summarized in ${plan.chunks.length} parts, then combined`}{/if}</small>
  </div>
  <textarea id="sum-input" bind:value={text} oninput={() => (source = "")} disabled={busy} placeholder="Paste text here, open a TXT / MD / DOCX / PDF file, or drop one on this window. A transcript from Transcribe opens here too." spellcheck="false" style="min-height: 150px"></textarea>
  {#if loading}<small>{loading}</small>{/if}
  <section class="panel stack">
    <div class="flex opts">
      <div class="opt"><small>Length</small>
        <div class="seg" id="sum-length">{#each LENGTHS as l (l.value)}<button class:on={length === l.value} title={l.desc} onclick={() => (length = l.value)}>{l.label}</button>{/each}</div></div>
      <div class="opt"><small>Format</small>
        <div class="seg" id="sum-format">{#each FORMATS as f (f.value)}<button class:on={format === f.value} onclick={() => (format = f.value)}>{f.label}</button>{/each}</div></div>
      <div class="opt"><small>Language</small>
        <select id="sum-lang" bind:value={language}><option value="">Same as the text</option>{#each LANGUAGES as l (l)}<option value={l}>{l}</option>{/each}</select></div>
    </div>
    <div class="flex">
      {#if busy}
        <button id="sum-stop" class="primary" onclick={stop}>Stop</button>
      {:else}
        <button id="sum-go" class="primary" disabled={!text.trim() || !!loading} onclick={run}><Icon name="sparkle" />Summarize</button>
      {/if}
      {#if prog}
        <progress value={prog.done} max={prog.total} id="sum-progress"></progress><small data-progress>{prog.label} ({prog.done}/{prog.total})</small>
      {/if}
    </div>
  </section>
  {#if output || stopped}
    <section class="panel stack" id="sum-out">
      <div class="bar">
        <h2>Summary {#if stopped}<small class="warn" data-stopped>stopped, partial result</small>{/if}</h2>
        <div class="flex">
          <button disabled={!output} onclick={() => copyText(output)}><Icon name="copy" />Copy</button>
          <button disabled={!output} onclick={() => save("txt")}>Save as TXT</button>
          <button disabled={!output} onclick={() => save("md")}>Save as MD</button>
        </div>
      </div>
      <div class="pre" data-output>{output}</div>
      {#if truncated}<small class="warn">The answer hit the length limit and may end abruptly. Choose “Detailed” or a model with a longer answer limit.</small>{/if}
      {#if info}<small>{info}</small>{/if}
    </section>
  {/if}
</div>

<style>
  .opts { flex-wrap: wrap; gap: var(--l); align-items: flex-end; }
  .opt { display: grid; gap: 4px; flex: none; }
  .opt .seg { flex-wrap: nowrap; width: max-content; }
  progress { width: 220px; }
</style>
