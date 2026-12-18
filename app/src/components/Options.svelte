<script lang="ts">
  import type { Opt } from "../lib/types";
  let { options, values }: { options: Opt[]; values: Record<string, any> } = $props();
  const visible = $derived(options.filter((o) => !o.show || o.show(values)));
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
  .seg button {
    min-width: fit-content;
  }
</style>
