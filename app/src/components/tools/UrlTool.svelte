<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { toast } from "../../lib/state.svelte";

  let mode = $state<"encode" | "decode">("encode");
  let component = $state(true);
  let input = $state("");

  // Output and its error are derived together: writing $state inside $derived throws
  // `state_unsafe_mutation` in Svelte 5, which aborted mounting the whole tool.
  const result = $derived.by((): { out: string; err: string } => {
    if (!input) return { out: "", err: "" };
    try {
      if (mode === "encode") return { out: component ? encodeURIComponent(input) : encodeURI(input), err: "" };
      return { out: decodeURIComponent(input.replace(/\+/g, " ")), err: "" };
    } catch {
      return { out: "", err: mode === "encode" ? "Contains an unpaired surrogate character." : "Contains an invalid % sequence." };
    }
  });
  const output = $derived(result.out);
  const error = $derived(result.err);

  const parsed = $derived.by(() => {
    const src = input.trim();
    try {
      const u = new URL(src);
      return { u, params: [...u.searchParams.entries()] };
    } catch {
      return null;
    }
  });
  // a URL may contain a malformed % escape in its path; decodeURIComponent would throw during render
  const safeDecode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };

  async function copy(t: string) {
    await navigator.clipboard.writeText(t);
    toast("Copied to clipboard");
  }
</script>

<ToolHeader />
<div class="pad col text-tool">
  <div class="between bar">
    <div class="flex">
      <div class="seg">
        <button class:on={mode === "encode"} onclick={() => (mode = "encode")}>Encode</button>
        <button class:on={mode === "decode"} onclick={() => (mode = "decode")}>Decode</button>
      </div>
      {#if mode === "encode"}
        <span class="flex sk" title="On: encode every reserved character (for a query value). Off: keep :/?&= so a whole URL stays valid.">
          Encode everything <button role="switch" aria-label="Encode everything" aria-checked={component} class="switch" onclick={() => (component = !component)}></button></span>
      {/if}
    </div>
    <button disabled={!output} onclick={() => copy(output)}><Icon name="copy" />Copy</button>
  </div>
  {#if error}<p class="err">✗ {error}</p>{/if}
  <div class="panes small">
    <section><small>Input</small><textarea bind:value={input} spellcheck="false" placeholder={mode === "encode" ? "Text or URL" : "Encoded text, e.g. a%20b%26c"}></textarea></section>
    <section><small>Output</small><textarea readonly value={output} spellcheck="false"></textarea></section>
  </div>
  {#if parsed}
    <div class="panel">
      <h2>URL parts</h2>
      <div class="line"><small class="k">Host</small><span class="grow cut">{parsed.u.host}</span></div>
      <div class="line"><small class="k">Path</small><span class="grow cut">{safeDecode(parsed.u.pathname)}</span></div>
      {#each parsed.params as [k, v]}
        <div class="line"><small class="k">{k}</small><span class="grow cut mono">{v}</span><button class="icon" aria-label="Copy value" onclick={() => copy(v)}><Icon name="copy" /></button></div>
      {/each}
      {#if parsed.u.hash}<div class="line"><small class="k">Fragment</small><span class="grow cut">{parsed.u.hash}</span></div>{/if}
    </div>
  {/if}
</div>

<style>
  .text-tool { flex: 1; min-height: 0; gap: var(--m); padding-top: 0; overflow: auto; }
  .bar { flex-wrap: wrap; gap: var(--s); }
  .err { color: var(--rose); font-size: 13px; }
  .sk { color: var(--muted); font-size: var(--sm); margin-left: var(--s); }
  .panes.small { min-height: 180px; flex: 0 0 34vh; }
  .k { width: 130px; flex: none; }
  .mono { font-family: var(--mono); font-size: 13px; }
</style>
