<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";

  let input = $state("");
  let mode = $state("title");

  const words = (t: string) =>
    t
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
      .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
  const cap = (w: string) => w.charAt(0).toLocaleUpperCase() + w.slice(1).toLocaleLowerCase();
  const SMALL = new Set("a an the and but or nor for so yet as at by in of off on per to up via vs".split(" "));

  // line-wise so multi-line lists convert item by item
  const perLine = (t: string, fn: (l: string) => string) => t.split("\n").map(fn).join("\n");
  const MODES: Record<string, { label: string; fn: (t: string) => string }> = {
    upper: { label: "UPPER CASE", fn: (t) => t.toLocaleUpperCase() },
    lower: { label: "lower case", fn: (t) => t.toLocaleLowerCase() },
    title: {
      label: "Title Case",
      fn: (t) => perLine(t, (l) => l.toLocaleLowerCase().replace(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu, (w, i: number) => (i > 0 && SMALL.has(w) ? w : cap(w)))),
    },
    sentence: {
      label: "Sentence case",
      fn: (t) => t.toLocaleLowerCase().replace(/(^\s*|[.!?]\s+|\n\s*)(\p{L})/gu, (_m, p: string, c: string) => p + c.toLocaleUpperCase()),
    },
    camel: { label: "camelCase", fn: (t) => perLine(t, (l) => words(l).map((w, i) => (i ? cap(w) : w.toLocaleLowerCase())).join("")) },
    pascal: { label: "PascalCase", fn: (t) => perLine(t, (l) => words(l).map(cap).join("")) },
    snake: { label: "snake_case", fn: (t) => perLine(t, (l) => words(l).map((w) => w.toLocaleLowerCase()).join("_")) },
    kebab: { label: "kebab-case", fn: (t) => perLine(t, (l) => words(l).map((w) => w.toLocaleLowerCase()).join("-")) },
    constant: { label: "CONSTANT_CASE", fn: (t) => perLine(t, (l) => words(l).map((w) => w.toLocaleUpperCase()).join("_")) },
    dot: { label: "dot.case", fn: (t) => perLine(t, (l) => words(l).map((w) => w.toLocaleLowerCase()).join(".")) },
    invert: { label: "iNVERT cASE", fn: (t) => [...t].map((c) => (c === c.toLocaleUpperCase() ? c.toLocaleLowerCase() : c.toLocaleUpperCase())).join("") },
    alt: { label: "aLtErNaTiNg", fn: (t) => { let i = 0; return [...t].map((c) => (/\p{L}/u.test(c) ? (i++ % 2 ? c.toLocaleUpperCase() : c.toLocaleLowerCase()) : c)).join(""); } },
  };
  const output = $derived(input ? MODES[mode].fn(input) : "");
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="seg" style="flex-wrap: wrap">
      {#each Object.entries(MODES) as [k, m]}<button class:on={mode === k} data-mode={k} onclick={() => (mode = k)}>{m.label}</button>{/each}
    </div>
    <div class="flex"><button disabled={!output} onclick={() => (input = output)}>Use as input</button><button disabled={!output} onclick={() => copyText(output)}><Icon name="copy" />Copy</button></div>
  </div>
  <div class="panes">
    <section class="col"><small>Input</small><textarea bind:value={input} spellcheck="false" placeholder="Type or paste text…"></textarea></section>
    <section class="col"><small>Result</small><textarea readonly value={output} spellcheck="false"></textarea></section>
  </div>
</div>
