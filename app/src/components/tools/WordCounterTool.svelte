<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import { readText } from "../../lib/backend";
  import { copyText } from "../../lib/toolkit";
  import { toast } from "../../lib/state.svelte";

  let text = $state("");
  const STOP = new Set("the a an and or of to in is it that for on with as was at by be this are from but not have has had you i he she they we his her its their our your my me them do does did so if then than there here what which who when where why how all any can will would should could just also into about over more most no yes up out der die das und ist ein eine zu den von mit sich des auf für im dem nicht es als auch an er sie wir ich".split(" "));

  const s = $derived.by(() => {
    const t = text;
    const words = t.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu) ?? [];
    const sentences = t.split(/[.!?…]+(?:\s|$)/u).filter((x) => /[\p{L}\p{N}]/u.test(x)).length;
    const paragraphs = t.split(/\n\s*\n/).filter((x) => x.trim()).length;
    const lines = t ? t.split(/\r?\n/).length : 0;
    const chars = [...t].length;
    const noSpace = [...t.replace(/\s/g, "")].length;
    const freq = new Map<string, number>();
    for (const w of words) {
      const k = w.toLowerCase();
      if (k.length < 3 || STOP.has(k) || /^\d+$/.test(k)) continue;
      freq.set(k, (freq.get(k) ?? 0) + 1);
    }
    const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    const avg = words.length ? words.reduce((a, w) => a + [...w].length, 0) / words.length : 0;
    return { words: words.length, chars, noSpace, sentences, paragraphs, lines, top, avg };
  });
  const mins = (wpm: number) => {
    const m = s.words / wpm;
    return m < 1 ? `${Math.max(0, Math.round(m * 60))} s` : `${Math.floor(m)} min ${Math.round((m % 1) * 60)} s`;
  };

  async function load() {
    try {
      const p = await open({ multiple: false, filters: [{ name: "Text", extensions: ["txt", "md", "csv", "html", "srt", "log", "json", "xml"] }] });
      if (typeof p === "string") text = await readText(p);
    } catch (e) {
      toast(`Could not open the file: ${e}`);
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex"><button onclick={load}><Icon name="file" />Open text file</button><button disabled={!text} onclick={() => (text = "")}>Clear</button></div>
    <button disabled={!text} onclick={() => copyText(`${s.words} words, ${s.chars} characters`)}><Icon name="copy" />Copy counts</button>
  </div>
  <div class="stats">
    <div class="stat"><b data-k="words">{s.words.toLocaleString()}</b><small>Words</small></div>
    <div class="stat"><b data-k="chars">{s.chars.toLocaleString()}</b><small>Characters</small></div>
    <div class="stat"><b>{s.noSpace.toLocaleString()}</b><small>Without spaces</small></div>
    <div class="stat"><b data-k="sentences">{s.sentences}</b><small>Sentences</small></div>
    <div class="stat"><b>{s.paragraphs}</b><small>Paragraphs</small></div>
    <div class="stat"><b>{s.lines}</b><small>Lines</small></div>
    <div class="stat"><b>{mins(238)}</b><small>Reading time</small></div>
    <div class="stat"><b>{mins(150)}</b><small>Speaking time</small></div>
  </div>
  <textarea bind:value={text} placeholder="Type or paste text…" spellcheck="false" style="min-height: 220px"></textarea>
  {#if s.top.length}
    <div class="panel">
      <h2>Most used words <small>&ensp;avg. word length {s.avg.toFixed(1)}</small></h2>
      <div class="inline-opts">{#each s.top as [w, n]}<span><span class="mono">{w}</span> × {n}</span>{/each}</div>
    </div>
  {/if}
</div>
