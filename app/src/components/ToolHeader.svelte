<script lang="ts">
  import Icon from "./Icon.svelte";
  import ToolBadges from "./ToolBadges.svelte";
  import { nav, settings, toggleFavorite, toolNet } from "../lib/state.svelte";
  import { toolById } from "../lib/tools";
  import { kbTip } from "../lib/keys.svelte";

  let { title }: { title?: string } = $props();
  const tool = $derived(toolById(nav.toolId));
  const fav = $derived(settings.favorites.includes(nav.toolId));
  const net = $derived(tool ? toolNet(tool) : { network: "none" as const, note: "" });
  let online = $state(typeof navigator === "undefined" ? true : navigator.onLine);
</script>

<svelte:window ononline={() => (online = true)} onoffline={() => (online = false)} />

<div class="top flex">
  <button class="icon" aria-label="Back" title={kbTip("Back", "app.back")} onclick={() => (nav.view = "home")}><Icon name="back" /></button>
  <h1>{title ?? tool?.name}</h1>
  {#if tool && !title}
    <ToolBadges {tool} />
    <button class="icon star" class:mark={fav} aria-label={fav ? "Remove from Favorites" : "Add to Favorites"}
      title={fav ? "Remove from Favorites" : "Add to Favorites"} onclick={() => toggleFavorite(tool.id)}><Icon name="Favorites" /></button>
    <small class="desc">{tool.desc}</small>
  {/if}
</div>
{#if tool && !title && !online && net.network !== "none"}
  <div class="offline-note" role="status" data-offline={net.network}>
    <Icon name="alert" />
    {#if net.network === "required"}You're offline. This tool needs the internet.{:else}You're offline. The online part won't work; the offline features still do.{/if}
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
