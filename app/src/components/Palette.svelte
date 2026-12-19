<script lang="ts">
  import Icon from "./Icon.svelte";
  import { openTool, settings, ui } from "../lib/state.svelte";
  import { TOOLS, fuzzy, toolById } from "../lib/tools";
  import type { ToolDef } from "../lib/types";

  let dlg: HTMLDialogElement;
  let input: HTMLInputElement;
  let results: HTMLDivElement;
  let q = $state("");
  let idx = $state(0);

  const list = $derived.by(() => {
    if (!q.trim()) {
      const recent = settings.recent.map(toolById).filter(Boolean) as ToolDef[];
      return [...recent, ...TOOLS.filter((t) => !recent.includes(t))];
    }
    return TOOLS.map((t) => [t, fuzzy(q, t)] as const).filter(([, s]) => s >= 0).sort((a, b) => b[1] - a[1]).map(([t]) => t);
  });

  $effect(() => {
    dlg.showModal();
    input.focus();
  });
  $effect(() => {
    q;
    idx = 0;
  });

  function close() {
    ui.palette = false;
  }
  function go(t: ToolDef) {
    close();
    openTool(t.id);
  }
  function key(e: KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (!list.length) return;
    if (e.key === "Enter") go(list[idx]);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      idx = (idx + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      const el = results.children[idx] as HTMLElement | undefined;
      el?.scrollIntoView({ block: "nearest" });
    }
  }
</script>

<dialog
  bind:this={dlg}
  onclose={close}
  oncancel={(e) => { e.preventDefault(); close(); }}
  onkeydown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}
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
    {#each list as t, k (t.id)}
      <button class="line" class:selected={k === idx} onclick={() => go(t)} onmousemove={() => (idx = k)}>
        <Icon name={t.icon ?? t.cat} /><span class="grow">{t.name}</span><small>{t.cat}</small>
      </button>
    {:else}
      <p class="pad">No matches</p>
    {/each}
  </div>
  <div class="hint flex">↑ ↓&ensp;Navigate&emsp;&emsp;Enter&ensp;Open</div>
</dialog>
