<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "../../Icon.svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import TranslatorText from "./TranslatorText.svelte";
  import TranslatorFiles from "./TranslatorFiles.svelte";
  import TranslatorGlossaries from "./TranslatorGlossaries.svelte";
  import { baseLang, glossaryFits, langName } from "../../../lib/deepl";
  import { nav, settings } from "../../../lib/state.svelte";
  import { onDrop } from "../../../lib/toolkit";
  import { checkKey, choice, fmtNum, hasKey, langs, loadLanguages, persistChoice, refreshGlossaries, refreshUsage, supportsFormality, targetFor, usage } from "./translatorState.svelte";
  import type { ToolDef } from "../../../lib/types";

  let { tool }: { tool: ToolDef } = $props();

  type Tab = "text" | "files" | "glossaries";
  let tab = $state<Tab>("text");
  let checked = $state(false);
  let dropped = $state<{ paths: string[]; n: number }>({ paths: [], n: 0 });

  onMount(() => {
    void checkKey().finally(() => (checked = true));
  });

  $effect(() => {
    if (!hasKey()) return;
    void refreshUsage();
    void loadLanguages();
    void refreshGlossaries();
  });

  // hand-offs ("Translate subtitles" from Transcribe) arrive as kit-drop events
  $effect(() =>
    onDrop((paths) => {
      tab = "files";
      dropped = { paths, n: dropped.n + 1 };
    }),
  );
  $effect(() => {
    const h = (e: Event) => {
      const o = (e as CustomEvent<{ opts?: Record<string, unknown> }>).detail?.opts;
      if (typeof o?.target === "string") choice.target = targetFor(o.target);
    };
    window.addEventListener("kit-drop", h);
    return () => window.removeEventListener("kit-drop", h);
  });

  const fits = $derived(choice.glossaries.filter((g) => g.ready && glossaryFits(g, choice.target, choice.source ? baseLang(choice.source) : undefined)));
  const glossary = $derived(choice.glossaries.find((g) => g.id === choice.glossaryId));
  $effect(() => {
    if (choice.glossaryId && !fits.some((g) => g.id === choice.glossaryId)) choice.glossaryId = "";
  });

  const pct = $derived(usage.limit > 0 ? Math.min(100, (usage.used / usage.limit) * 100) : 0);
  const plan = $derived(settings.ai.deeplPlan === "pro" ? "Pro" : "Free");

  function openSettings() {
    nav.view = "settings";
    setTimeout(() => document.getElementById("settings-ai")?.scrollIntoView({ block: "start" }), 120);
  }
</script>

<ToolHeader />
<div class="pad ttool" data-translator>
  {#if !checked}
    <small>Checking for a DeepL key…</small>
  {:else if !hasKey()}
    <section class="panel stack" id="tr-nokey">
      <div class="flex"><Icon name="key" size={20} /><strong>Add your DeepL key to start</strong></div>
      <p>The Translator uses DeepL with your own API key. DeepL Free gives 500,000 characters a month at no cost. Add the key in Settings → AI; it is stored in Windows Credential Manager and never shown again.</p>
      <div class="flex"><button class="primary" id="tr-open-settings" onclick={openSettings}><Icon name="Settings" />Open Settings → AI</button></div>
    </section>
  {:else}
    <section class="panel stack usage" id="tr-usage">
      <div class="between">
        <span class="flex"><b>DeepL {plan}</b>
          {#if usage.loaded}<span data-usage>{fmtNum(usage.used)} of {fmtNum(usage.limit)} characters used this period</span>
          {:else if usage.error}<span class="err" id="tr-usage-err" role="alert">{usage.error}</span>
          {:else}<small>Checking usage…</small>{/if}
        </span>
        <span class="flex"><button class="outline" onclick={refreshUsage} title="Refresh the usage">Refresh</button><button class="outline" onclick={openSettings}><Icon name="Settings" />Key &amp; plan</button></span>
      </div>
      {#if usage.loaded}<progress max="100" value={pct} aria-label="Characters used this period" class:warn={pct > 90}></progress>{/if}
    </section>

    <section class="panel stack" id="tr-options">
      <div class="inline-opts opts">
        <label>From
          <select id="tr-source" bind:value={choice.source} disabled={!!glossary}>
            <option value="">Detect language</option>
            {#each langs.source as l (l.code)}<option value={l.code}>{l.name}</option>{/each}
          </select>
        </label>
        <label>To
          <select id="tr-target" bind:value={choice.target} onchange={persistChoice}>
            {#each langs.target as l (l.code)}<option value={l.code}>{l.name}</option>{/each}
          </select>
        </label>
        {#if supportsFormality()}
          <span class="flex" id="tr-formality">Formality
            <span class="seg" role="radiogroup" aria-label="Formality">
              <button class:on={choice.formality === "default"} onclick={() => (choice.formality = "default")}>Default</button>
              <button class:on={choice.formality === "more"} onclick={() => (choice.formality = "more")}>Formal</button>
              <button class:on={choice.formality === "less"} onclick={() => (choice.formality = "less")}>Informal</button>
            </span>
          </span>
        {/if}
        <label>Glossary
          <select id="tr-glossary" bind:value={choice.glossaryId}>
            <option value="">None</option>
            {#each fits as g (g.id)}<option value={g.id}>{g.name} ({g.source}→{g.target})</option>{/each}
          </select>
        </label>
      </div>
      {#if glossary}<small id="tr-glossary-note">The glossary fixes the source language to {langName(glossary.source, langs.source)}.</small>{/if}
    </section>

    <div class="seg" role="tablist" aria-label="Translator mode">
      <button role="tab" id="tr-tab-text" class:on={tab === "text"} onclick={() => (tab = "text")}>Text</button>
      <button role="tab" id="tr-tab-files" class:on={tab === "files"} onclick={() => (tab = "files")}>Files</button>
      <button role="tab" id="tr-tab-glossaries" class:on={tab === "glossaries"} onclick={() => (tab = "glossaries")}>Glossaries</button>
    </div>
    <div class="tab" hidden={tab !== "text"}><TranslatorText /></div>
    <div class="tab" hidden={tab !== "files"}><TranslatorFiles {dropped} /></div>
    <div class="tab" hidden={tab !== "glossaries"}><TranslatorGlossaries /></div>
  {/if}
</div>

<style>
  .tab { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--m); }
  .tab[hidden] { display: none; }
  .opts { align-items: flex-end; }
  .opts label { flex-direction: column; align-items: flex-start; gap: 4px; }
  .opts select { min-width: 190px; }
  progress { width: 100%; height: 6px; }
  progress.warn { accent-color: var(--sand); }
  .usage .between { flex-wrap: wrap; gap: var(--s); }
</style>
