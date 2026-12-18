<script lang="ts">
  import { diffLines, diffWordsWithSpace, diffChars, createTwoFilesPatch } from "diff";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readText } from "../../lib/backend";
  import { copyText } from "../../lib/toolkit";

  let a = $state("");
  let b = $state("");
  let aName = $state("Original");
  let bName = $state("Changed");
  let mode = $state<"lines" | "words" | "chars">("lines");
  let ignoreWs = $state(false);
  let ignoreCase = $state(false);

  const prep = (t: string) => {
    let x = t.replace(/\r\n/g, "\n");
    if (ignoreCase) x = x.toLowerCase();
    if (ignoreWs) x = x.split("\n").map((l) => l.trim().replace(/\s+/g, " ")).join("\n");
    // a missing final newline would glue a changed last line to its replacement
    if (mode === "lines" && x && !x.endsWith("\n")) x += "\n";
    return x;
  };
  const parts = $derived.by(() => {
    if (!a && !b) return [];
    const A = prep(a), B = prep(b);
    if (mode === "lines") return diffLines(A, B);
    if (mode === "words") return diffWordsWithSpace(A, B);
    return diffChars(A, B);
  });
  const stats = $derived.by(() => {
    let add = 0, del = 0;
    for (const p of parts) {
      const n = mode === "lines" ? (p.count ?? 0) : p.value.length;
      if (p.added) add += n;
      else if (p.removed) del += n;
    }
    return { add, del, same: parts.length > 0 && add === 0 && del === 0 };
  });
  const unit = $derived(mode === "lines" ? "lines" : mode === "words" ? "characters" : "characters");
  const patch = () => createTwoFilesPatch(aName, bName, prep(a), prep(b), "", "", { context: 3 });

  async function load(which: "a" | "b") {
    const p = await open({ multiple: false });
    if (typeof p !== "string") return;
    const t = await readText(p);
    if (which === "a") { a = t; aName = baseName(p); } else { b = t; bName = baseName(p); }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <div class="seg">
        <button class:on={mode === "lines"} onclick={() => (mode = "lines")}>Lines</button>
        <button class:on={mode === "words"} onclick={() => (mode = "words")}>Words</button>
        <button class:on={mode === "chars"} onclick={() => (mode = "chars")}>Characters</button>
      </div>
      <div class="inline-opts">
        <label><input type="checkbox" bind:checked={ignoreWs} /> Ignore spacing</label>
        <label><input type="checkbox" bind:checked={ignoreCase} /> Ignore case</label>
      </div>
    </div>
    <div class="flex">
      <button onclick={() => { [a, b] = [b, a]; [aName, bName] = [bName, aName]; }}>Swap</button>
      <button disabled={!parts.length} onclick={() => copyText(patch(), "Unified diff copied")}><Icon name="copy" />Copy as patch</button>
    </div>
  </div>
  <div class="panes" style="flex: 0 0 30vh">
    <section class="col"><div class="between"><small>{aName}</small><button class="icon" aria-label="Open original file" title="Open file" onclick={() => load("a")}><Icon name="file" /></button></div><textarea id="diff-a" bind:value={a} spellcheck="false" placeholder="Original text"></textarea></section>
    <section class="col"><div class="between"><small>{bName}</small><button class="icon" aria-label="Open changed file" title="Open file" onclick={() => load("b")}><Icon name="file" /></button></div><textarea id="diff-b" bind:value={b} spellcheck="false" placeholder="Changed text"></textarea></section>
  </div>
  {#if parts.length}
    <div class="between">
      <h2>Differences</h2>
      <small id="diff-stats">{#if stats.same}<span class="good">✓ No differences</span>{:else}<span class="good">+{stats.add}</span> &ensp;<span class="err">−{stats.del}</span> {unit}{/if}</small>
    </div>
    <div class="pre" id="diff-out">{#each parts as p}{#if p.added}<ins class="diff-add">{p.value}</ins>{:else if p.removed}<del class="diff-del">{p.value}</del>{:else}<span>{p.value}</span>{/if}{/each}</div>
  {/if}
</div>
