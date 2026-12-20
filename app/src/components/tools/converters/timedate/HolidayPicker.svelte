<script lang="ts">
  import { HOLIDAY_REGIONS } from "../../../../lib/holidays";
  import type { Opts } from "./opts";

  let { opts = $bindable() }: { opts: Opts } = $props();
  const note = $derived(HOLIDAY_REGIONS.find((r) => r.id === opts.holiday)?.note);
</script>

<label class="hp">Public holidays
  <select id="td-holiday" bind:value={opts.holiday}>
    <option value="">None (weekends only)</option>
    {#each HOLIDAY_REGIONS as r (r.id)}<option value={r.id}>{r.name}</option>{/each}
  </select>
</label>
{#if note}<small>{note}</small>{/if}

<style>
  .hp {
    display: flex;
    align-items: center;
    gap: var(--s);
    color: var(--muted);
    font-size: var(--sm);
  }
</style>
