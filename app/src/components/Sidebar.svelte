<script lang="ts">
  import Icon from "./Icon.svelte";
  import ToolBadges from "./ToolBadges.svelte";
  import { nav, openTool, settings } from "../lib/state.svelte";
  import { TOOLS, toolById } from "../lib/tools";
  import { CATEGORIES, type ToolDef } from "../lib/types";

  const favTools = $derived(settings.favorites.map(toolById).filter(Boolean) as ToolDef[]);
  const known = (id: string) => TOOLS.some((t) => t.id === id);
  const count = (c: string) =>
    c === "All" ? TOOLS.length
    : c === "Favorites" ? settings.favorites.filter(known).length
    : c === "Recent" ? settings.recent.filter(known).length
    : TOOLS.filter((t) => t.cat === c).length;
  const cats = CATEGORIES.filter((c) => count(c) > 0);

  function go(c: string) {
    nav.view = "home";
    nav.cat = c;
    nav.query = "";
  }
</script>

<aside>
  <div class="cap first">Favorites</div>
  {#each favTools as t (t.id)}
    <button class="side-tool" title={t.name} onclick={() => openTool(t.id)}>
      <Icon name={t.icon ?? t.cat} /><span class="grow cut">{t.name}</span>
      <ToolBadges tool={t} iconOnly />
    </button>
  {:else}
    <small class="side-empty">Star a tool to keep it here.</small>
  {/each}
  {#each ["All", "Recent", "Favorites"] as c}
    <button class:on={nav.view === "home" && nav.cat === c} onclick={() => go(c)}>
      <Icon name={c} />{c}<span class="count">{count(c)}</span>
    </button>
  {/each}
  <div class="cap">Categories</div>
  {#each cats as c}
    <button class:on={nav.view === "home" && nav.cat === c} onclick={() => go(c)}>
      <Icon name={c} />{c}<span class="count">{count(c)}</span>
    </button>
  {/each}
  <div class="bottom">
    <button id="nav-keybinds" class:on={nav.view === "keybinds"} onclick={() => (nav.view = "keybinds")}><Icon name="keyboard" />Keybinds</button>
    <button class:on={nav.view === "settings"} onclick={() => (nav.view = "settings")}><Icon name="Settings" />Settings</button>
  </div>
</aside>

<style>
  .cap.first {
    margin-top: 0;
  }
  .side-empty {
    padding: 0 var(--m) var(--s);
    font-size: var(--micro);
  }
  .side-tool {
    height: 30px;
    font-size: var(--sm);
  }
  .side-tool :global(svg) {
    width: 15px;
    height: 15px;
  }
</style>
