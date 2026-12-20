<script lang="ts">
  import Icon from "../../../Icon.svelte";
  import ZonePicker from "./ZonePicker.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { fmtDate, fmtHourDiff, fmtOffset, fmtTime, isDst, offsetAt, wallAt, zoneAbbr, WEEKDAYS, type ZoneRef } from "../../../../lib/timedate";
  import type { Opts } from "./opts";

  let { opts = $bindable(), now, local }: { opts: Opts; now: number; local: string } = $props();

  const localRef = $derived<ZoneRef>({ zone: local, label: "Local time" });
  const rows = $derived([localRef, ...opts.pinned].map((ref, i) => {
    const wall = wallAt(ref.zone, now);
    const offset = offsetAt(ref.zone, now);
    return { ref, wall, offset, diff: offset - offsetAt(local, now), abbr: zoneAbbr(ref.zone, now), dst: isDst(ref.zone, now), idx: i - 1, day: wall.h >= 6 && wall.h < 18 };
  }));

  function add(z: ZoneRef) {
    if (!opts.pinned.some((p) => p.zone === z.zone && p.label === z.label)) opts.pinned = [...opts.pinned, z];
  }
  function move(i: number, by: number) {
    const a = [...opts.pinned];
    const j = i + by;
    if (j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]];
    opts.pinned = a;
  }
  const remove = (i: number) => (opts.pinned = opts.pinned.filter((_, j) => j !== i));
</script>

<section class="panel stack">
  <div class="flex">
    <ZonePicker onpick={add} placeholder="Pin a city, country or time zone…" id="td-clock-add" />
  </div>
  <div class="clocks" id="td-clocks">
    {#each rows as r (r.idx < 0 ? "local" : r.ref.zone + "|" + r.ref.label + "|" + r.idx)}
      <div class="rw" class:loc={r.idx < 0}>
        <button class="rb" title="Click to copy" onclick={() => copyText(`${fmtTime(r.wall, opts.h12)} ${r.ref.label}, ${fmtDate(r.wall)} (${fmtOffset(r.offset)})`, `Copied ${fmtTime(r.wall, opts.h12)} ${r.ref.label}`)}>
          <span class="sun" title={r.day ? "Daytime" : "Night"}>{r.day ? "☀" : "☾"}</span>
          <span class="who cut"><b>{r.ref.label}</b><small>{r.ref.country ?? (r.idx < 0 ? r.ref.zone : "")}</small></span>
          <span class="t">{fmtTime(r.wall, opts.h12, true)}</span>
          <span class="d">{WEEKDAYS[r.wall.wd]}<small>{fmtDate(r.wall)}</small></span>
          <span class="o"><span class="mono">{fmtOffset(r.offset)}</span>{#if r.abbr}<small>{r.abbr}</small>{/if}{#if r.dst}<small class="dst">DST</small>{/if}<small>{r.idx < 0 ? "" : fmtHourDiff(r.diff)}</small></span>
        </button>
        {#if r.idx >= 0}
          <button class="icon" aria-label={`Move ${r.ref.label} up`} disabled={r.idx === 0} onclick={() => move(r.idx, -1)}><Icon name="arrowUp" /></button>
          <button class="icon" aria-label={`Move ${r.ref.label} down`} disabled={r.idx === opts.pinned.length - 1} onclick={() => move(r.idx, 1)}><Icon name="arrowDown" /></button>
          <button class="icon" aria-label={`Unpin ${r.ref.label}`} onclick={() => remove(r.idx)}><Icon name="x" /></button>
        {:else}
          <span class="spacer"></span>
        {/if}
      </div>
    {/each}
  </div>
  {#if !opts.pinned.length}<small>Nothing pinned yet. Search for a city above to add it.</small>{/if}
  <small>Offsets are relative to your local time ({local}).</small>
</section>

<style>
  .clocks {
    display: grid;
    gap: 6px;
  }
  .rw {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .spacer {
    width: 98px;
    flex: none;
  }
  .rb {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: 24px minmax(120px, 1.2fr) 130px minmax(140px, 1fr) minmax(190px, 1.2fr);
    gap: var(--m);
    height: auto;
    padding: 10px var(--m);
    margin-right: var(--s);
    text-align: left;
    justify-content: start;
    align-items: center;
    background: var(--base);
    border: 1px solid var(--line);
    font-weight: 400;
  }
  .loc .rb {
    border-color: var(--edge);
  }
  .sun {
    color: var(--accent);
    font-size: 16px;
  }
  .who {
    display: grid;
    min-width: 0;
  }
  .who b {
    color: var(--heading);
    font-weight: 600;
  }
  .t {
    font-size: 22px;
    font-variant-numeric: tabular-nums;
    color: var(--heading);
    font-weight: 600;
  }
  .d,
  .o {
    display: flex;
    align-items: center;
    gap: var(--s);
    flex-wrap: wrap;
    color: var(--muted);
  }
  .dst {
    color: var(--accent);
  }
</style>
