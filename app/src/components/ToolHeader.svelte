<script lang="ts">
  import Icon from "./Icon.svelte";
  import NetworkBadge from "./NetworkBadge.svelte";
  import { nav, settings, toggleFavorite } from "../lib/state.svelte";
  import { toolById } from "../lib/tools";

  let { title }: { title?: string } = $props();
  const tool = $derived(toolById(nav.toolId));
  const fav = $derived(settings.favorites.includes(nav.toolId));
  let online = $state(typeof navigator === "undefined" ? true : navigator.onLine);
</script>

<svelte:window ononline={() => (online = true)} onoffline={() => (online = false)} />

<div class="top flex">
  <button class="icon" aria-label="Back" title="Back (Esc)" onclick={() => (nav.view = "home")}><Icon name="back" /></button>
  <h1>{title ?? tool?.name}</h1>
  {#if tool && !title}
    <NetworkBadge network={tool.network} note={tool.networkNote} />
    <button class="icon star" class:mark={fav} aria-label={fav ? "Remove from Favorites" : "Add to Favorites"}
      title={fav ? "Remove from Favorites" : "Add to Favorites"} onclick={() => toggleFavorite(tool.id)}><Icon name="Favorites" /></button>
    <small class="desc">{tool.desc}</small>
  {/if}
</div>
{#if tool && !title && !online && tool.network !== "none"}
  <div class="offline-note" role="status" data-offline={tool.network}>
    <Icon name="alert" />
    {#if tool.network === "required"}You're offline. This tool needs the internet.{:else}You're offline. The online part won't work; the offline features still do.{/if}
  </div>
{/if}

<style>
  .desc {
    margin-left: var(--s);
    padding-top: 4px;
  }
  .offline-note {
    display: flex;
    align-items: center;
    gap: var(--s);
    padding: var(--s) var(--gutter);
    background: color-mix(in srgb, var(--sand) 12%, var(--rail));
    border-bottom: 1px solid color-mix(in srgb, var(--sand) 35%, var(--line));
    color: var(--sand);
    font-size: var(--sm);
  }
</style>
