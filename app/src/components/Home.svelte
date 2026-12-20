<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "./Icon.svelte";
  import ToolBadges from "./ToolBadges.svelte";
  import { expandPaths, extOf } from "../lib/backend";
  import { nav, openTool, settings, saveSettings, toggleFavorite, ui, addFiles } from "../lib/state.svelte";
  import { TOOLS, fuzzy, toolById, toolsForExtensions } from "../lib/tools";
  import { CATEGORIES } from "../lib/types";
  import { kbText } from "../lib/keys.svelte";
  import type { ToolDef } from "../lib/types";

  let search: HTMLInputElement;

  const pool = $derived.by(() => {
    let list: ToolDef[];
    if (nav.cat === "Favorites") list = settings.favorites.map(toolById).filter(Boolean) as ToolDef[];
    else if (nav.cat === "Recent") list = settings.recent.map(toolById).filter(Boolean) as ToolDef[];
    else if (nav.cat === "All") list = TOOLS;
    else list = TOOLS.filter((t) => t.cat === nav.cat);
    if (ui.dropped.length) {
      const ok = new Set(toolsForExtensions(ui.dropped.map((f) => extOf(f.name))).map((t) => t.id));
      list = list.filter((t) => ok.has(t.id) || t.accept?.includes("*"));
    }
    return list;
  });

  const matches = $derived.by(() => {
    if (!nav.query.trim()) return pool;
    return pool
      .map((t) => [t, fuzzy(nav.query, t)] as const)
      .filter(([, s]) => s >= 0)
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t);
  });

  const grouped = $derived(nav.cat === "All" && !nav.query.trim());
  const groups = $derived(
    grouped
      ? CATEGORIES.map((c) => [c, matches.filter((t) => t.cat === c)] as const).filter(([, l]) => l.length)
      : [["", matches] as const],
  );
  const caption = $derived(
    nav.query.trim() ? "Search results"
    : ui.dropped.length ? "Suggested tools"
    : nav.cat === "All" ? "All tools" : nav.cat,
  );

  function launch(t: ToolDef) {
    if (ui.dropped.length && t.kind === "file") addFiles(t, ui.dropped);
    ui.dropped = [];
    openTool(t.id);
  }

  async function browse() {
    const sel = await open({ multiple: true });
    if (!sel) return;
    ui.dropped = await expandPaths(Array.isArray(sel) ? sel : [sel]);
    nav.cat = "All";
  }

  function setLayout(l: "grid" | "list") {
    settings.layout = l;
    saveSettings();
  }

  $effect(() => {
    search?.focus();
  });
</script>

<style>
  .nameline {
    display: flex;
    align-items: center;
    gap: var(--s);
    min-width: 0;
  }
</style>

<div class="top">
  <div class="field">
    <Icon name="search" />
    <input bind:this={search} aria-label="Search tools" placeholder="Search tools…" bind:value={nav.query}
      onkeydown={(e) => { if (e.key === "Enter" && matches.length) launch(matches[0]); }} />
    <button onclick={() => (ui.palette = true)} title="Command palette"><kbd>{kbText("app.palette").replace("+", " ")}</kbd></button>
  </div>
  <div class="between heading">
    <div class="flex"><h1>{caption}</h1><small>{matches.length}</small></div>
    <div class="seg">
      <button class="icon" class:on={settings.layout === "grid"} aria-label="Two columns" title="Two columns" onclick={() => setLayout("grid")}><Icon name="grid" /></button>
      <button class="icon" class:on={settings.layout === "list"} aria-label="List" title="List" onclick={() => setLayout("list")}><Icon name="list" /></button>
    </div>
  </div>
  {#if ui.dropped.length}
    <div class="line">
      <Icon name="Files" />
      <span class="grow cut">{ui.dropped.length} file{ui.dropped.length > 1 ? "s" : ""}: {ui.dropped.map((f) => f.name).join(", ")}</span>
      <button onclick={() => (ui.dropped = [])}>Clear</button>
    </div>
  {/if}
</div>
<div class="catalog scroll">
  {#each groups as [c, list]}
    {#if c}<div class="group cap">{c}&emsp;{list.length}</div>{/if}
    <div class="grid" class:single={settings.layout === "list"}>
      {#each list as t (t.id)}
        <div class="tool">
          <button class="grow" onclick={() => launch(t)}>
            <Icon name={t.icon ?? t.cat} />
            <span class="grow detail"><span class="nameline"><b title={t.name}>{t.name}</b><ToolBadges tool={t} /></span><span class="sub" title={t.desc}>{t.desc}</span></span>
          </button>
          <button class="icon star" class:mark={settings.favorites.includes(t.id)}
            aria-label={settings.favorites.includes(t.id) ? "Remove from Favorites" : "Add to Favorites"}
            onclick={() => toggleFavorite(t.id)}><Icon name="Favorites" /></button>
        </div>
      {/each}
    </div>
  {:else}
    <p class="pad">
      {#if nav.cat === "Favorites" && !nav.query}Star a tool to keep it here.
      {:else if nav.cat === "Recent" && !nav.query}Tools you open show up here.
      {:else if ui.dropped.length}No tool can open these files yet.
      {:else}No matching tools. Try another name.{/if}
    </p>
  {/each}
</div>
<div class="hint flex">
  <Icon name="Files" /> Drop files anywhere to find matching tools<span class="grow"></span>
  <button onclick={browse}>Browse files</button>
</div>
