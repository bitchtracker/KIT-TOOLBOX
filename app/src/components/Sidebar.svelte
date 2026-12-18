<script lang="ts">
  import Icon from "./Icon.svelte";
  import { nav, settings } from "../lib/state.svelte";
  import { TOOLS } from "../lib/tools";
  import { CATEGORIES } from "../lib/types";

  const count = (c: string) =>
    c === "All" ? TOOLS.length
    : c === "Favorites" ? settings.favorites.filter((id) => TOOLS.some((t) => t.id === id)).length
    : c === "Recent" ? settings.recent.filter((id) => TOOLS.some((t) => t.id === id)).length
    : TOOLS.filter((t) => t.cat === c).length;
  const cats = CATEGORIES.filter((c) => count(c) > 0);

  function go(c: string) {
    nav.view = "home";
    nav.cat = c;
    nav.query = "";
  }
</script>

<aside>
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
    <button class:on={nav.view === "settings"} onclick={() => (nav.view = "settings")}><Icon name="Settings" />Settings</button>
  </div>
</aside>
