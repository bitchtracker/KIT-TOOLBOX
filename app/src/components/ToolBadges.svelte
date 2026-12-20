<script lang="ts">
  import Icon from "./Icon.svelte";
  import NetworkBadge from "./NetworkBadge.svelte";
  import { toolNet } from "../lib/state.svelte";
  import type { ToolDef } from "../lib/types";

  let { tool, iconOnly = false }: { tool: ToolDef; iconOnly?: boolean } = $props();
  const net = $derived(toolNet(tool));
</script>

{#if tool.ai}
  {#if iconOnly}
    <span class="aiicon" title="AI tool" aria-label="AI tool"><Icon name="sparkle" size={14} /></span>
  {:else}
    <span class="aipill" title="Uses an AI model"><Icon name="sparkle" size={12} />AI</span>
  {/if}
{/if}
<NetworkBadge network={net.network} note={net.note} {iconOnly} />

<style>
  .aipill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 19px;
    padding: 0 6px;
    border-radius: var(--pill);
    border: 1px solid color-mix(in srgb, var(--rose) 45%, var(--edge));
    background: color-mix(in srgb, var(--rose) 12%, transparent);
    color: var(--rose);
    font-size: 10.5px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    flex: none;
    vertical-align: 1px;
  }
  .aipill :global(svg) {
    width: 12px;
    height: 12px;
  }
  .aiicon {
    display: inline-flex;
    align-items: center;
    color: var(--rose);
    flex: none;
  }
</style>
