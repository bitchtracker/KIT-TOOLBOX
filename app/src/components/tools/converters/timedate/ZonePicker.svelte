<script lang="ts">
  import Icon from "../../../Icon.svelte";
  import { searchZones, type ZoneRef } from "../../../../lib/timedate";

  let { onpick, placeholder = "Add a city, country or time zone…", id }: { onpick: (z: ZoneRef) => void; placeholder?: string; id?: string } = $props();

  let q = $state("");
  let open = $state(false);
  let hl = $state(0);
  const results = $derived(q.trim() ? searchZones(q, 8) : []);

  function pick(z: ZoneRef | undefined) {
    if (!z) return;
    onpick({ zone: z.zone, label: z.label, country: z.country });
    q = "";
    open = false;
    hl = 0;
  }
  function key(e: KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      open = true;
      hl = Math.min(results.length - 1, hl + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      hl = Math.max(0, hl - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(results[hl]);
    } else if (e.key === "Escape" && open) {
      e.stopPropagation();
      open = false;
    }
  }
</script>

<div class="zp">
  <div class="field">
    <Icon name="search" />
    <input {id} bind:value={q} oninput={() => { open = true; hl = 0; }} onfocus={() => (open = true)} onblur={() => (open = false)} onkeydown={key}
      placeholder={placeholder} spellcheck="false" autocomplete="off" aria-label="Find a place" role="combobox" aria-expanded={open && results.length > 0} aria-controls="zp-list" />
  </div>
  {#if open && q.trim()}
    <ul id="zp-list" class="list" role="listbox">
      {#each results as r, i (r.zone + "|" + r.label)}
        <li role="option" aria-selected={i === hl} class:on={i === hl}>
          <button type="button" tabindex="-1" onmousedown={(e) => { e.preventDefault(); pick(r); }}>
            <span class="cut">{r.label}{#if r.country}<small>, {r.country}</small>{/if}</span>
            <small class="mono">{r.zone}</small>
          </button>
        </li>
      {:else}
        <li class="none"><small>No match.</small></li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .zp {
    position: relative;
    min-width: 240px;
    flex: 1;
  }
  .list {
    position: absolute;
    z-index: 20;
    left: 0;
    right: 0;
    top: calc(100% + 4px);
    margin: 0;
    padding: 4px;
    list-style: none;
    background: var(--panel);
    border: 1px solid var(--edge);
    border-radius: var(--r);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
  }
  .list li.on button {
    background: var(--active);
    color: var(--ink);
  }
  .list button {
    width: 100%;
    justify-content: space-between;
    height: 30px;
    font-weight: 400;
    gap: var(--m);
  }
  .list .cut {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .none {
    padding: 6px 10px;
  }
</style>
