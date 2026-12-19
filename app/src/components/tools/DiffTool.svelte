<script lang="ts">
  import { diffArrays, diffWordsWithSpace, diffChars, createTwoFilesPatch } from "diff";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readText } from "../../lib/backend";
  import { copyText } from "../../lib/toolkit";
  import { toast } from "../../lib/state.svelte";

  let a = $state("");
  let b = $state("");
  let aName = $state("Original");
  let bName = $state("Changed");
  let mode = $state<"lines" | "words" | "chars">("lines");
  let ignoreWs = $state(false);
  let ignoreCase = $state(false);

  type Part = { value: string; added?: boolean; removed?: boolean; count?: number };

  // Ignore case / spacing only decides which lines count as equal; the diff is always rendered from
  // the original text, so the output never shows the normalised (lower-cased) version.
  const normLine = (l: string) => {
    let x = ignoreWs ? l.trim().replace(/\s+/g, " ") : l;
    if (ignoreCase) x = x.toLowerCase();
    return x;
  };
  function lineParts(A: string, B: string, equal: (x: string, y: string) => boolean): Part[] {
    const al = A.split("\n"), bl = B.split("\n");
    const join = (arr: string[], start: number, n: number) => arr.slice(start, start + n).join("\n");
    const out: Part[] = [];
    let ia = 0, ib = 0;
    for (const ch of diffArrays(al, bl, { comparator: equal })) {
      const n = ch.value.length;
      if (!n) continue;
      if (ch.added) { out.push({ value: join(bl, ib, n), added: true, count: n }); ib += n; }
      else if (ch.removed) { out.push({ value: join(al, ia, n), removed: true, count: n }); ia += n; }
      else { out.push({ value: join(al, ia, n), count: n }); ia += n; ib += n; }
    }
    return out;
  }
  const parts = $derived.by((): Part[] => {
    if (!a && !b) return [];
    if (mode === "lines") {
      const A = a.replace(/\r\n?/g, "\n"), B = b.replace(/\r\n?/g, "\n");
      const ignore = ignoreWs || ignoreCase;
      return lineParts(A, B, (x, y) => x === y || (ignore && normLine(x) === normLine(y)));
    }
    // words / characters: no normalisation, so the display is the original text
    return mode === "words" ? diffWordsWithSpace(a, b) : diffChars(a, b);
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
  const unit = $derived(mode === "lines" ? "lines" : "characters");
  const patch = () => createTwoFilesPatch(aName, bName, a.replace(/\r\n?/g, "\n"), b.replace(/\r\n?/g, "\n"), "", "", { context: 3 });

  async function load(which: "a" | "b") {
    try {
      const p = await open({ multiple: false });
      if (typeof p !== "string") return;
      const t = await readText(p);
      if (which === "a") { a = t; aName = baseName(p); } else { b = t; bName = baseName(p); }
    } catch (e) {
      toast(`Could not open the file: ${e}`);
    }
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
      {#if mode === "lines"}
        <div class="inline-opts">
          <label><input type="checkbox" bind:checked={ignoreWs} /> Ignore spacing</label>
          <label><input type="checkbox" bind:checked={ignoreCase} /> Ignore case</label>
        </div>
      {/if}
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
