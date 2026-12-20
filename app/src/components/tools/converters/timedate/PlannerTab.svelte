<script lang="ts">
  import { untrack } from "svelte";
  import Icon from "../../../Icon.svelte";
  import ZonePicker from "./ZonePicker.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { HOUR, fmtDate, fmtOffset, fmtTime, isoDate, offsetAt, pad2, wallAt, zonedToUtc, zoneAbbr, type ZoneRef } from "../../../../lib/timedate";
  import type { Opts } from "./opts";

  let { opts = $bindable(), now, local }: { opts: Opts; now: number; local: string } = $props();

  const todayLocal = $derived(isoDate(wallAt(local, now)));
  let date = $state(untrack(() => isoDate(wallAt(local, Date.now()))));
  let sel = $state<number | null>(null);

  const ref = $derived(opts.plannerZones[0] ?? { zone: local, label: "Local time" });
  const t0 = $derived.by(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    const [y, mo, d] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
    return m ? zonedToUtc(ref.zone, { y, m: mo, d, h: 0, mi: 0, s: 0 }).ms : NaN;
  });
  const hours = Array.from({ length: 24 }, (_, i) => i);

  interface Cell { h: number; mi: number; work: boolean; day: string }
  const grid = $derived.by(() => {
    if (Number.isNaN(t0)) return null;
    const zs = opts.plannerZones;
    const lo = opts.workStart * 60, hi = opts.workEnd * 60;
    const cells: Cell[][] = zs.map((z) => {
      let prev = -1;
      return hours.map((i) => {
        const w = wallAt(z.zone, t0 + i * HOUR);
        const mins = w.h * 60 + w.mi;
        const day = w.d !== prev ? fmtDate(w, false) : "";
        prev = w.d;
        return { h: w.h, mi: w.mi, work: mins >= lo && mins < hi, day };
      });
    });
    const overlap = hours.map((i) => cells.length > 0 && cells.every((r) => r[i].work));
    // contiguous overlap runs → readable windows
    const runs: { from: number; to: number }[] = [];
    for (const i of hours) {
      if (!overlap[i]) continue;
      const last = runs[runs.length - 1];
      if (last && last.to === i) last.to = i + 1;
      else runs.push({ from: i, to: i + 1 });
    }
    return { cells, overlap, runs };
  });
  const nowIdx = $derived(!Number.isNaN(t0) && now >= t0 && now < t0 + 24 * HOUR ? Math.floor((now - t0) / HOUR) : -1);
  const picked = $derived(sel ?? grid?.runs[0]?.from ?? (nowIdx >= 0 ? nowIdx : 0));

  const hourLabel = (c: Cell) => {
    const base = opts.h12 ? `${c.h % 12 || 12}${c.h < 12 ? "a" : "p"}` : pad2(c.h);
    return c.mi ? `${base}:${pad2(c.mi)}` : base;
  };
  const at = (z: ZoneRef, ms: number) => {
    const w = wallAt(z.zone, ms);
    return `${fmtTime(w, opts.h12)} ${z.label} (${fmtDate(w, false)}, ${fmtOffset(offsetAt(z.zone, ms))})`;
  };
  const windowText = (r: { from: number; to: number }) =>
    opts.plannerZones.map((z) => `${fmtTime(wallAt(z.zone, t0 + r.from * HOUR), opts.h12)}–${fmtTime(wallAt(z.zone, t0 + r.to * HOUR), opts.h12)} ${z.label}`).join(" · ");

  function add(z: ZoneRef) {
    if (!opts.plannerZones.some((p) => p.zone === z.zone && p.label === z.label)) opts.plannerZones = [...opts.plannerZones, z];
  }
  const remove = (i: number) => (opts.plannerZones = opts.plannerZones.filter((_, j) => j !== i));
  function makeRef(i: number) {
    const a = [...opts.plannerZones];
    const [z] = a.splice(i, 1);
    opts.plannerZones = [z, ...a];
    sel = null;
  }
  function setStart(v: number) {
    opts.workStart = v;
    if (opts.workEnd <= v) opts.workEnd = Math.min(24, v + 1);
  }
  function setEnd(v: number) {
    opts.workEnd = v;
    if (opts.workStart >= v) opts.workStart = Math.max(0, v - 1);
  }
</script>

<section class="panel stack">
  <div class="flex opts">
    <label class="lab">Date <input type="date" id="td-plan-date" bind:value={date} onchange={() => (sel = null)} /></label>
    <label class="lab">Working hours from
      <select id="td-work-start" value={opts.workStart} onchange={(e) => setStart(Number(e.currentTarget.value))}>
        {#each hours as h (h)}<option value={h}>{fmtTime({ h, mi: 0 }, opts.h12)}</option>{/each}
      </select>
    </label>
    <label class="lab">to
      <select id="td-work-end" value={opts.workEnd} onchange={(e) => setEnd(Number(e.currentTarget.value))}>
        {#each [...hours.slice(1), 24] as h (h)}<option value={h}>{h === 24 ? (opts.h12 ? "12:00 AM" : "24:00") : fmtTime({ h, mi: 0 }, opts.h12)}</option>{/each}
      </select>
    </label>
    <button class="outline" onclick={() => { date = todayLocal; sel = null; }}>Today</button>
  </div>
  <div class="flex"><ZonePicker onpick={add} placeholder="Add a city or time zone…" id="td-plan-add" /></div>

  {#if grid}
    <div class="scroll">
      <div class="grid" id="td-planner" style="--n: 24">
        <div class="corner"><small>Hours in {ref.label}</small></div>
        {#each hours as i (i)}
          <button class="hh" class:now={i === nowIdx} class:pick={i === picked} class:ovl={grid.overlap[i]} onclick={() => (sel = i)}
            aria-label={`Select hour ${i}`}>{hourLabel({ h: wallAt(ref.zone, t0 + i * HOUR).h, mi: wallAt(ref.zone, t0 + i * HOUR).mi, work: false, day: "" })}</button>
        {/each}
        {#each opts.plannerZones as z, zi (z.zone + "|" + z.label + "|" + zi)}
          <div class="zn">
            <span class="cut"><b>{z.label}</b><small>{zoneAbbr(z.zone, t0) || fmtOffset(offsetAt(z.zone, t0))}</small></span>
            <span class="acts">
              {#if zi > 0}<button class="icon sm" title="Use as reference (hours row above)" aria-label={`Make ${z.label} the reference`} onclick={() => makeRef(zi)}><Icon name="up" /></button>{/if}
              {#if opts.plannerZones.length > 1}<button class="icon sm" aria-label={`Remove ${z.label}`} onclick={() => remove(zi)}><Icon name="x" /></button>{/if}
            </span>
          </div>
          {#each hours as i (i)}
            {@const c = grid.cells[zi][i]}
            <button class="cell" class:wk={c.work} class:ovl={grid.overlap[i]} class:pick={i === picked} class:now={i === nowIdx} onclick={() => (sel = i)}
              title={`${at(z, t0 + i * HOUR)}${c.work ? " · working hours" : ""}`}>
              {#if c.day}<small class="dy">{c.day}</small>{/if}<span>{hourLabel(c)}</span>
            </button>
          {/each}
        {/each}
      </div>
    </div>
    <div class="legend flex">
      <span class="sw wk"></span><small>Working hours</small>
      <span class="sw ovl"></span><small>Everyone's working</small>
      <span class="sw now"></span><small>Now</small>
    </div>

    <div class="cap">Overlap</div>
    {#each grid.runs as r (r.from)}
      <button class="win" title="Click to copy" onclick={() => copyText(windowText(r), "Copied meeting window")}>
        <Icon name="check" /><span>{windowText(r)}</span>
      </button>
    {:else}
      <small id="td-no-overlap">No hour on this day falls inside everyone's working hours ({fmtTime({ h: opts.workStart, mi: 0 }, opts.h12)}–{opts.workEnd === 24 ? (opts.h12 ? "12:00 AM" : "24:00") : fmtTime({ h: opts.workEnd, mi: 0 }, opts.h12)}). Try adjusting the hours or dropping a zone.</small>
    {/each}

    <div class="cap">Selected hour</div>
    <div class="sel">
      {#each opts.plannerZones as z, zi (z.zone + "|" + z.label + "|" + zi)}
        <button class="outline" onclick={() => copyText(at(z, t0 + picked * HOUR), "Copied time")} title="Click to copy">{at(z, t0 + picked * HOUR)}</button>
      {/each}
    </div>
  {:else}
    <p class="err">✗ Pick a valid date.</p>
  {/if}
</section>

<style>
  .opts {
    flex-wrap: wrap;
    align-items: end;
    gap: var(--m);
  }
  .lab {
    display: flex;
    align-items: center;
    gap: var(--s);
    white-space: nowrap;
    color: var(--muted);
    font-size: var(--sm);
  }
  .lab :global(select),
  .lab :global(input) {
    width: auto;
    flex: none;
  }
  .legend small {
    margin-right: var(--s);
  }
  .scroll {
    overflow-x: auto;
    padding-bottom: 4px;
  }
  .grid {
    display: grid;
    grid-template-columns: 170px repeat(24, minmax(34px, 1fr));
    gap: 2px;
    min-width: 960px;
  }
  .corner {
    display: flex;
    align-items: end;
  }
  .hh,
  .cell {
    height: 30px;
    padding: 0;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    border-radius: 3px;
    color: var(--muted);
    flex-direction: column;
    gap: 0;
  }
  .hh {
    height: 22px;
    color: var(--quiet);
  }
  .cell {
    background: var(--base);
    border: 1px solid transparent;
    position: relative;
  }
  .cell.wk {
    background: color-mix(in srgb, var(--accent) 24%, var(--base));
    color: var(--ink);
  }
  .cell.ovl {
    background: color-mix(in srgb, var(--accent) 60%, var(--base));
    color: var(--bar);
    font-weight: 600;
  }
  .hh.ovl {
    color: var(--accent);
    font-weight: 700;
  }
  .cell.pick,
  .hh.pick {
    border-color: var(--ink);
  }
  .hh.now,
  .cell.now {
    box-shadow: inset 2px 0 0 var(--rose);
  }
  .dy {
    position: absolute;
    top: -1px;
    left: 2px;
    font-size: 8px;
    line-height: 1;
    opacity: 0.85;
  }
  .zn {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-width: 0;
    padding-right: 4px;
  }
  .zn .cut {
    display: grid;
    min-width: 0;
  }
  .zn b {
    color: var(--heading);
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .acts {
    display: flex;
    flex: none;
  }
  .icon.sm {
    width: 22px;
    height: 22px;
  }
  .legend {
    gap: var(--s);
    flex-wrap: wrap;
  }
  .sw {
    width: 14px;
    height: 14px;
    border-radius: 3px;
    background: var(--base);
    margin-left: var(--m);
  }
  .sw:first-child {
    margin-left: 0;
  }
  .sw.wk {
    background: color-mix(in srgb, var(--accent) 24%, var(--base));
  }
  .sw.ovl {
    background: color-mix(in srgb, var(--accent) 60%, var(--base));
  }
  .sw.now {
    box-shadow: inset 2px 0 0 var(--rose);
  }
  .win {
    justify-content: flex-start;
    height: auto;
    min-height: 34px;
    padding: 6px var(--m);
    white-space: normal;
    text-align: left;
    background: var(--base);
    border: 1px solid var(--line);
    font-weight: 400;
  }
  .win :global(svg) {
    color: var(--accent);
  }
  .sel {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s);
  }
  .sel button {
    height: auto;
    min-height: 30px;
    padding: 4px var(--m);
    white-space: normal;
    text-align: left;
    font-size: var(--sm);
  }
</style>
