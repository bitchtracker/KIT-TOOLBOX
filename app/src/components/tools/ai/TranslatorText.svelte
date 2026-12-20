<script lang="ts">
  import { onDestroy } from "svelte";
  import Icon from "../../Icon.svelte";
  import { AiError } from "../../../lib/ai";
  import { CONFIRM_CHARS, baseLang, countChars, deeplErrorText, langName, splitPlain } from "../../../lib/deepl";
  import { copyText } from "../../../lib/toolkit";
  import { choice, fmtNum, langs, persistChoice, refreshUsage, requestOpts, client, targetFor } from "./translatorState.svelte";

  let text = $state("");
  let out = $state("");
  let detected = $state("");
  let busy = $state(false);
  let err = $state("");
  let note = $state("");
  let waiting = $state(false);
  let ac: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gen = 0;

  const chars = $derived(countChars(text));
  const big = $derived(chars > CONFIRM_CHARS);

  async function run() {
    const t = text;
    if (!t.trim()) return;
    ac?.abort();
    const mine = ++gen;
    ac = new AbortController();
    busy = true;
    err = "";
    note = "";
    try {
      const r = await client().translate(splitPlain(t), { ...requestOpts(), signal: ac.signal, onRetry: (a, ms) => (note = `DeepL is busy. Trying again in ${ms / 1000} s (attempt ${a + 1})…`) });
      if (mine !== gen) return;
      out = r.texts.join("\n");
      detected = r.detected.find(Boolean) ?? "";
      void refreshUsage();
    } catch (e) {
      if (mine !== gen || (e instanceof AiError && e.code === "cancelled")) return;
      err = deeplErrorText(e);
    } finally {
      if (mine === gen) {
        busy = false;
        note = "";
      }
    }
  }

  // live translate: wait for a pause in typing; never on empty text; large text waits for a click
  $effect(() => {
    const t = text;
    void JSON.stringify(requestOpts());
    clearTimeout(timer);
    if (!t.trim()) {
      gen++;
      ac?.abort();
      out = "";
      detected = "";
      err = "";
      busy = false;
      return;
    }
    if (!choice.live || countChars(t) > CONFIRM_CHARS) return;
    waiting = true;
    timer = setTimeout(() => {
      waiting = false;
      void run();
    }, 700);
    return () => {
      clearTimeout(timer);
      waiting = false;
    };
  });
  onDestroy(() => {
    clearTimeout(timer);
    ac?.abort();
  });

  function swap() {
    const from = choice.source || detected;
    if (!from) return;
    const newTarget = targetFor(from);
    const newSource = baseLang(choice.target);
    const keep = out;
    choice.glossaryId = "";
    choice.target = newTarget;
    choice.source = langs.source.some((l) => l.code === newSource) ? newSource : "";
    persistChoice();
    text = keep;
    out = "";
  }
</script>

<div class="tr-panes" id="tr-text">
  <div class="pane">
    <div class="between">
      <strong>{choice.source ? langName(choice.source, langs.source) : detected ? `${langName(detected, langs.source)} (detected)` : "Detect language"}</strong>
      <small data-chars>{fmtNum(chars)} characters</small>
    </div>
    <textarea id="tr-in" bind:value={text} placeholder="Type or paste text to translate…" spellcheck="false"></textarea>
  </div>
  <div class="pane">
    <div class="between">
      <strong>{langs.target.find((l) => l.code === choice.target)?.name ?? choice.target}</strong>
      <small>{#if busy}<span id="tr-busy">Translating…</span>{:else if waiting}Waiting for you to stop typing…{/if}</small>
    </div>
    <textarea id="tr-out" readonly value={out} placeholder="The translation appears here." spellcheck="false"></textarea>
  </div>
</div>
{#if note}<small class="warn" id="tr-note">{note}</small>{/if}
{#if err}<div class="err" id="tr-err" role="alert">{err}</div>{/if}
{#if big}
  <div class="flex confirm" id="tr-confirm">
    <Icon name="alert" /><span>This text has <b>{fmtNum(chars)}</b> characters. DeepL counts every one against your plan, so Kit waits for you.</span>
    <button class="primary" id="tr-go-big" disabled={busy} onclick={run}>Translate {fmtNum(chars)} characters</button>
  </div>
{/if}
<div class="bar">
  <div class="flex">
    <button class="switch" id="tr-live" role="switch" aria-checked={choice.live} aria-label="Live translate" onclick={() => { choice.live = !choice.live; persistChoice(); }}></button>
    <span>Translate as I type</span>
  </div>
  <div class="flex">
    <button id="tr-swap" onclick={swap} disabled={!out || (!choice.source && !detected)} title="Swap the languages and use the translation as the new text"><Icon name="convert" />Swap</button>
    <button id="tr-copy" onclick={() => copyText(out)} disabled={!out}><Icon name="copy" />Copy translation</button>
    <button onclick={() => { text = ""; }} disabled={!text}>Clear</button>
    {#if !choice.live && !big}<button class="primary" id="tr-go" onclick={run} disabled={busy || !text.trim()}>Translate</button>{/if}
  </div>
</div>

<style>
  .tr-panes { display: grid; grid-template-columns: 1fr 1fr; gap: var(--l); }
  .pane { display: flex; flex-direction: column; gap: var(--s); min-width: 0; }
  .pane textarea { flex: none; height: 300px; }
  .confirm { flex-wrap: wrap; padding: var(--s) var(--m); border: 1px solid color-mix(in srgb, var(--sand) 40%, var(--line)); border-radius: var(--r); color: var(--sand); }
</style>
