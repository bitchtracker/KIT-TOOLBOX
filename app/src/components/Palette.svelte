<script lang="ts">
  import { hit, kbText } from "../lib/keys.svelte";
  import Icon from "./Icon.svelte";
  import ToolBadges from "./ToolBadges.svelte";
  import { openTool, settings, toggleFavorite, ui } from "../lib/state.svelte";
  import { TOOLS, fuzzy, toolById } from "../lib/tools";
  import type { ToolDef } from "../lib/types";

  let dlg: HTMLDialogElement;
  let input: HTMLInputElement;
  let results: HTMLDivElement;
  let q = $state("");
  let idx = $state(0);

  const favs = $derived(settings.favorites.map(toolById).filter(Boolean) as ToolDef[]);
  const recents = $derived(settings.recent.map(toolById).filter(Boolean) as ToolDef[]);

  const sections = $derived.by(() => {
    if (q.trim()) {
      const found = TOOLS.map((t) => [t, fuzzy(q, t)] as const).filter(([, s]) => s >= 0).sort((a, b) => b[1] - a[1]).map(([t]) => t);
      return found.length ? [{ title: "Results", start: 0, tools: found }] : [];
    }
    const seen = new Set<string>();
    const out: { title: string; start: number; tools: ToolDef[] }[] = [];
    let start = 0;
    const add = (title: string, tools: ToolDef[]) => {
      out.push({ title, start, tools });
      start += tools.length;
      for (const t of tools) seen.add(t.id);
    };
    add("Favorites", favs.filter((t) => !seen.has(t.id)));
    if (recents.length) add("Recent", recents.filter((t) => !seen.has(t.id)));
    add("All tools", TOOLS.filter((t) => !seen.has(t.id)));
    return out;
  });
  const list = $derived(sections.flatMap((s) => s.tools));

  $effect(() => {
    dlg.showModal();
    input.focus();
  });
  $effect(() => {
    q;
    idx = 0;
  });
  $effect(() => {
    if (idx >= list.length) idx = 0;
  });

  function close() {
    ui.palette = false;
  }
  function go(t: ToolDef) {
    close();
    openTool(t.id);
  }
  function toggle(t: ToolDef) {
    toggleFavorite(t.id);
  }
  function key(e: KeyboardEvent) {
    if (hit(e, "palette.close")) { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (hit(e, "palette.favorite")) {
      e.preventDefault();
      if (list[idx]) toggle(list[idx]);
      return;
    }
    if (!list.length) return;
    if (hit(e, "palette.open")) go(list[Math.min(idx, list.length - 1)]);
    const down = hit(e, "palette.next");
    if (down || hit(e, "palette.prev")) {
      e.preventDefault();
      idx = (idx + (down ? 1 : -1) + list.length) % list.length;
      const el = results.querySelectorAll(".pal-row")[idx] as HTMLElement | undefined;
      el?.scrollIntoView({ block: "nearest" });
    }
  }
</script>

<dialog
  bind:this={dlg}
  onclose={close}
  oncancel={(e) => { e.preventDefault(); close(); }}
  onkeydown={(e) => { if (hit(e, "palette.close")) { e.preventDefault(); e.stopPropagation(); close(); } }}
  onpointerdown={(e) => {
    if (e.target !== dlg) return;
    // only clicks outside the dialog box close it; its own padding is not the backdrop
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  }}
>
  <div class="field">
    <Icon name="search" />
    <input bind:this={input} bind:value={q} aria-label="Find a tool" placeholder="Find a tool…" onkeydown={key} />
    <kbd>Esc</kbd>
  </div>
  <div id="results" bind:this={results}>
    {#each sections as sec (sec.title)}
      <div class="pal-sec cap">{sec.title}</div>
      {#each sec.tools as t, i (t.id)}
        {@const k = sec.start + i}
        <div class="pal-row" class:selected={k === idx} onmousemove={() => (idx = k)}>
          <button class="pal-open" onclick={() => go(t)}>
            <Icon name={t.icon ?? t.cat} /><span class="grow cut">{t.name}</span>
            <ToolBadges tool={t} iconOnly />
            <small>{t.cat}</small>
          </button>
          <button class="icon star" class:mark={settings.favorites.includes(t.id)}
            aria-label={settings.favorites.includes(t.id) ? `Remove ${t.name} from Favorites` : `Add ${t.name} to Favorites`}
            title={settings.favorites.includes(t.id) ? "Remove from Favorites" : "Add to Favorites"}
            onclick={(e) => { e.stopPropagation(); toggle(t); }}><Icon name="Favorites" /></button>
        </div>
      {:else}
        {#if sec.title === "Favorites" && !q.trim()}<p class="pal-empty">Star a tool to keep it here.</p>{/if}
      {/each}
    {/each}
    {#if !list.length}<p class="pad">No matches</p>{/if}
  </div>
  <div class="hint flex">{kbText("palette.prev")} {kbText("palette.next")}&ensp;Navigate&emsp;&emsp;{kbText("palette.open")}&ensp;Open&emsp;&emsp;{kbText("palette.favorite")}&ensp;Favorite</div>
</dialog>
