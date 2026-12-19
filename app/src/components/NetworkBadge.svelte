<script lang="ts">
  import Icon from "./Icon.svelte";
  import type { NetworkMode } from "../lib/types";

  let { network, note = "", iconOnly = false }: { network: NetworkMode; note?: string; iconOnly?: boolean } = $props();
  const label = $derived(network === "required" ? "Uses Internet" : network === "optional" ? "Internet optional" : "");
</script>

{#if network !== "none"}
  {#if iconOnly}
    <span class="neticon" title={note || label} aria-label={label}><Icon name="globe" size={14} /></span>
  {:else}
    <span class="netpill" class:req={network === "required"} title={note || label}><Icon name="globe" size={12} />{label}</span>
  {/if}
{/if}

<style>
  .netpill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 19px;
    padding: 0 6px;
    border-radius: var(--pill);
    border: 1px solid color-mix(in srgb, var(--sky) 45%, var(--edge));
    background: color-mix(in srgb, var(--sky) 12%, transparent);
    color: var(--sky);
    font-size: 10.5px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    flex: none;
    vertical-align: 1px;
  }
  .netpill.req {
    border-color: color-mix(in srgb, var(--sand) 50%, var(--edge));
    background: color-mix(in srgb, var(--sand) 14%, transparent);
    color: var(--sand);
  }
  .netpill :global(svg) {
    width: 12px;
    height: 12px;
  }
  .neticon {
    display: inline-flex;
    align-items: center;
    color: var(--sky);
    flex: none;
  }
</style>
