<script lang="ts">
  import Icon from "./Icon.svelte";
  import { nav, settings, toggleFavorite } from "../lib/state.svelte";
  import { toolById } from "../lib/tools";

  let { title }: { title?: string } = $props();
  const tool = $derived(toolById(nav.toolId));
  const fav = $derived(settings.favorites.includes(nav.toolId));
</script>

<div class="top flex">
  <button class="icon" aria-label="Back" title="Back (Esc)" onclick={() => (nav.view = "home")}><Icon name="back" /></button>
  <h1>{title ?? tool?.name}</h1>
  {#if tool && !title}
    <button class="icon star" class:mark={fav} aria-label={fav ? "Remove from Favorites" : "Add to Favorites"}
      title={fav ? "Remove from Favorites" : "Add to Favorites"} onclick={() => toggleFavorite(tool.id)}><Icon name="Favorites" /></button>
    <small class="desc">{tool.desc}</small>
  {/if}
</div>

<style>
  .desc {
    margin-left: var(--s);
    padding-top: 4px;
  }
</style>
