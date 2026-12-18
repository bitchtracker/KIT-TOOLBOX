<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import { baseName } from "../lib/backend";
  import type { Opt } from "../lib/types";
  let { options, values }: { options: Opt[]; values: Record<string, any> } = $props();
  const visible = $derived(options.filter((o) => !o.show || o.show(values)));
  async function pick(key: string, accept: string[]) {
    const sel = await open({ multiple: false, filters: [{ name: "Files", extensions: accept }] });
    if (typeof sel === "string") values[key] = sel;
  }
</script>

{#each visible as o (o.key)}
  {#if o.type === "switch"}
    <div class="opt">
      <div class="between">
        <span>{o.label}</span>
        <button role="switch" aria-label={o.label} aria-checked={!!values[o.key]} class="switch"
          onclick={() => (values[o.key] = !values[o.key])}></button>
      </div>
      {#if o.help}<small>{o.help}</small>{/if}
    </div>
  {:else if o.type === "seg"}
    <div class="opt stack-s">
      <span>{o.label}</span>
      <div class="seg" role="radiogroup" aria-label={o.label}>
        {#each o.choices as c}
          <button role="radio" aria-checked={values[o.key] === c.value} class:on={values[o.key] === c.value}
            onclick={() => (values[o.key] = c.value)}>{c.label}</button>
        {/each}
      </div>
      {#if o.help}<small>{o.help}</small>{/if}
    </div>
  {:else if o.type === "select"}
    <label class="opt">
      {o.label}
      <select bind:value={values[o.key]}>
        {#each o.choices as c}<option value={c.value}>{c.label}</option>{/each}
      </select>
      {#if o.help}<small>{o.help}</small>{/if}
    </label>
  {:else if o.type === "number"}
    <label class="opt">
      {o.label}
      <div class="field small">
        <input type="number" min={o.min} max={o.max} step={o.step ?? 1} bind:value={values[o.key]} />
        {#if o.suffix}<small>{o.suffix}</small>{/if}
      </div>
      {#if o.help}<small>{o.help}</small>{/if}
    </label>
  {:else if o.type === "color"}
    <label class="opt">
      {o.label}
      <div class="flex"><input type="color" bind:value={values[o.key]} /><span class="mono">{values[o.key]}</span></div>
      {#if o.help}<small>{o.help}</small>{/if}
    </label>
  {:else if o.type === "file"}
    <div class="opt">
      <span>{o.label}</span>
      <div class="flex">
        <button class="outline" onclick={() => pick(o.key, o.accept)}>Choose…</button>
        <span class="cut grow" title={values[o.key]}>{values[o.key] ? baseName(values[o.key]) : (o.placeholder ?? "No file chosen")}</span>
        {#if values[o.key]}<button class="icon" aria-label="Clear" onclick={() => (values[o.key] = "")}>×</button>{/if}
      </div>
      {#if o.help}<small>{o.help}</small>{/if}
    </div>
  {:else}
    <label class="opt">
      {o.label}
      <div class="field small">
        <input type={o.type === "password" ? "password" : "text"} placeholder={o.placeholder ?? ""} bind:value={values[o.key]}
          autocomplete="off" spellcheck="false" />
      </div>
      {#if o.help}<small>{o.help}</small>{/if}
    </label>
  {/if}
{/each}

<style>
  .opt {
    display: grid;
    gap: var(--s);
  }
  .stack-s {
    display: grid;
    gap: var(--s);
  }
  .field.small {
    height: 36px;
    background: var(--base);
  }
  .seg {
    flex-wrap: wrap;
  }
  input[type="color"] {
    flex: none;
    width: 44px !important;
    height: 32px;
    padding: 2px;
    border: 1px solid var(--edge);
    border-radius: 6px;
    background: var(--base);
  }
  .mono {
    font-family: var(--mono);
    font-size: 13px;
    color: var(--muted);
  }
  .seg button {
    min-width: fit-content;
  }
</style>
