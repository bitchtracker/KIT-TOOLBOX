<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readText, stemOf } from "../../lib/backend";
  import { copyText, saveAndShow } from "../../lib/toolkit";
  import { toast } from "../../lib/state.svelte";
  import {
    detectLang, formatCode, friendlyError, humanBytes, langFromPath, minifyCode, sizeStats, LANGS, MINIFIABLE, SQL_DIALECTS,
    type CodeLang, type SqlDialect,
  } from "../../lib/codefmt";

  let input = $state("");
  let name = $state("code");
  let lang = $state<CodeLang>("javascript");
  let autoLang = $state(true); // follow detection until the user picks a language
  let mode = $state<"format" | "minify">("format");
  let indent = $state<2 | 4 | "tab">(2);
  let width = $state<80 | 100 | 120>(80);
  let singleQuote = $state(false);
  let dialect = $state<SqlDialect>("sql");

  let out = $state("");
  let error = $state("");
  let busy = $state(false);
  let run = 0;

  // auto-detect while the user hasn't chosen a language explicitly
  $effect(() => {
    if (!autoLang) return;
    const d = detectLang(input);
    if (d && d !== lang) lang = d;
  });

  $effect(() => {
    const code = input, l = lang, m = mode;
    const o = { indent, width, singleQuote, dialect };
    const id = ++run;
    if (!code.trim()) {
      out = "";
      error = "";
      busy = false;
      return;
    }
    busy = true;
    const t = setTimeout(async () => {
      try {
        const r = m === "format" ? await formatCode(code, l, o) : await minifyCode(code, l, dialect);
        if (id !== run) return;
        out = r;
        error = "";
      } catch (e) {
        if (id !== run) return;
        out = "";
        error = friendlyError(e);
      } finally {
        if (id === run) busy = false;
      }
    }, 200);
    return () => clearTimeout(t);
  });

  const stats = $derived(mode === "minify" && out ? sizeStats(input, out) : null);
  const ext = $derived(LANGS.find((x) => x.id === lang)?.ext ?? "txt");
  const isJsLike = $derived(lang === "javascript" || lang === "typescript");
  const canMinify = $derived(MINIFIABLE.includes(lang));

  function pickLang(e: Event) {
    lang = (e.currentTarget as HTMLSelectElement).value as CodeLang;
    autoLang = false;
  }
  async function load() {
    try {
      const p = await open({ multiple: false, filters: [{ name: "Code", extensions: ["js", "mjs", "cjs", "jsx", "ts", "tsx", "json", "html", "htm", "css", "scss", "less", "xml", "svg", "yaml", "yml", "md", "sql"] }, { name: "All files", extensions: ["*"] }] });
      if (typeof p !== "string") return;
      input = await readText(p);
      name = stemOf(baseName(p));
      const l = langFromPath(p);
      if (l) {
        lang = l;
        autoLang = false;
      } else autoLang = true;
    } catch (e) {
      toast(`Couldn't open the file: ${e}`);
    }
  }
  const outName = $derived(`${name}${mode === "minify" ? ".min" : ""}.${ext}`);
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <div class="seg" id="cf-mode">
        <button class:on={mode === "format"} data-mode="format" onclick={() => (mode = "format")}>Format</button>
        <button class:on={mode === "minify"} data-mode="minify" onclick={() => (mode = "minify")}>Minify</button>
      </div>
      <select id="cf-lang" value={lang} onchange={pickLang} title="Language">
        {#each LANGS as l}<option value={l.id}>{l.label}</option>{/each}
      </select>
      {#if autoLang && input.trim()}<small class="muted">auto-detected</small>{:else if !autoLang}<button class="link" onclick={() => (autoLang = true)}>Auto-detect</button>{/if}
      <button onclick={load}><Icon name="file" />Open file</button>
    </div>
    <div class="flex">
      <button disabled={!out} onclick={() => (input = out)}>Use as input</button>
      <button disabled={!out} onclick={() => copyText(out)}><Icon name="copy" />Copy</button>
      <button class="primary" disabled={!out} onclick={() => saveAndShow(outName, out)}>Save .{ext}</button>
    </div>
  </div>
  <div class="inline-opts">
    {#if mode === "format"}
      <label>Indent
        <select id="cf-indent" bind:value={indent}><option value={2}>2 spaces</option><option value={4}>4 spaces</option><option value="tab">Tabs</option></select>
      </label>
      {#if lang !== "xml"}
        <label>Print width <select id="cf-width" bind:value={width}><option value={80}>80</option><option value={100}>100</option><option value={120}>120</option></select></label>
      {/if}
      {#if isJsLike}
        <label>Quotes <select id="cf-quotes" bind:value={singleQuote}><option value={false}>"double"</option><option value={true}>'single'</option></select></label>
      {/if}
    {:else if !canMinify}
      <span class="warn">Minify supports JavaScript, JSON, HTML, CSS, XML and SQL.</span>
    {/if}
    {#if lang === "sql"}
      <label>Dialect <select id="cf-dialect" bind:value={dialect}>{#each SQL_DIALECTS as d}<option value={d.id}>{d.label}</option>{/each}</select></label>
    {/if}
    {#if busy}<span>Working…</span>{/if}
    {#if stats}
      <span id="cf-stats" class="good">{humanBytes(stats.before)} → {humanBytes(stats.after)} · {stats.saved}% saved</span>
    {/if}
  </div>
  {#if error}<p class="err" id="cf-error">✗ {error}</p>{/if}
  <div class="panes">
    <section class="col"><small>Input</small><textarea id="cf-input" bind:value={input} spellcheck="false" placeholder="Paste code — the language is detected automatically"></textarea></section>
    <section class="col"><small>{mode === "format" ? "Formatted" : "Minified"}</small><textarea id="cf-output" readonly value={out} spellcheck="false"></textarea></section>
  </div>
</div>

<style>
  .muted { color: var(--muted); }
  .link { background: none; border: none; color: var(--sky); padding: 0 4px; height: auto; font-size: var(--sm); cursor: pointer; }
  .link:hover { text-decoration: underline; }
</style>
