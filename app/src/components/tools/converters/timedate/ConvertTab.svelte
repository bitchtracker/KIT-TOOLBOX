<script lang="ts">
  import Icon from "../../../Icon.svelte";
  import ZonePicker from "./ZonePicker.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { openTool } from "../../../../lib/state.svelte";
  import {
    conversionNotes, dayNum, fmtDate, fmtHourDiff, fmtOffset, fmtTime, isDst, offsetAt, parseConvert, wallAt, zonedToUtc, zoneAbbr,
    type ConvertQuery, type Zoned, type ZoneRef, type WallW,
  } from "../../../../lib/timedate";
  import type { Opts } from "./opts";

  let { opts = $bindable(), now, local }: { opts: Opts; now: number; local: string } = $props();

  const EXAMPLES = ["15:00 Berlin in Tokyo", "3pm PST", "9:30 am New York to London, Sydney", "tomorrow 10:00 Paris", "Tokyo"];

  const parsed = $derived(parseConvert(opts.convertText.trim() || "local", now, local));
  interface Row { ref: ZoneRef; wall: WallW; offset: number; diff: number; dayDiff: number; abbr: string; dst: boolean }
  const result = $derived.by(() => {
    if (!parsed.ok) return null;
    const q: ConvertQuery = parsed;
    const live = q.wall === null;
    const z: Zoned = live
      ? (() => {
          const ms = Math.floor(now / 1000) * 1000;
          return { ms, kind: "ok" as const, offset: offsetAt(q.from.zone, ms), wall: wallAt(q.from.zone, ms) };
        })()
      : zonedToUtc(q.from.zone, q.wall!);
    const srcWall = wallAt(q.from.zone, z.ms);
    const mk = (ref: ZoneRef): Row => {
      const wall = wallAt(ref.zone, z.ms);
      const offset = offsetAt(ref.zone, z.ms);
      return { ref, wall, offset, diff: offset - z.offset, dayDiff: dayNum(wall.y, wall.m, wall.d) - dayNum(srcWall.y, srcWall.m, srcWall.d), abbr: zoneAbbr(ref.zone, z.ms), dst: isDst(ref.zone, z.ms) };
    };
    const named = q.targets !== undefined;
    const targets = q.targets ?? opts.convertTargets;
    return { z, live, src: mk(q.from), rows: targets.map(mk), named, notes: live ? [] : conversionNotes(q.from, z, opts.h12) };
  });

  const line = (r: Row) => `${fmtTime(r.wall, opts.h12)} ${r.ref.label}, ${fmtDate(r.wall)} (${fmtOffset(r.offset)})`;
  const copy = (r: Row) => copyText(line(r), `Copied ${fmtTime(r.wall, opts.h12)} ${r.ref.label}`);
  const dayText = (n: number) => (n === 0 ? "" : n > 0 ? `+${n} day${n > 1 ? "s" : ""}` : `−${-n} day${n < -1 ? "s" : ""}`);

  function addTarget(z: ZoneRef) {
    if (!opts.convertTargets.some((t) => t.zone === z.zone && t.label === z.label)) opts.convertTargets = [...opts.convertTargets, z];
  }
  const removeTarget = (i: number) => (opts.convertTargets = opts.convertTargets.filter((_, j) => j !== i));
</script>

<section class="panel stack">
  <label class="fld">Time and place
    <div class="field">
      <Icon name="clock" />
      <input id="td-convert" bind:value={opts.convertText} placeholder="15:00 Berlin in Tokyo" spellcheck="false" autocomplete="off" aria-label="Time and place" />
      {#if opts.convertText}<button class="icon" aria-label="Clear" onclick={() => (opts.convertText = "")}><Icon name="x" /></button>{/if}
    </div>
  </label>
  <div class="flex chips">
    {#each EXAMPLES as ex (ex)}<button class="outline chip" onclick={() => (opts.convertText = ex)}>{ex}</button>{/each}
  </div>
  {#if !parsed.ok}<p class="err" id="td-convert-error">✗ {parsed.error}</p>{/if}
</section>

{#if result}
  <section class="panel stack" id="td-convert-result">
    <div class="between">
      <div class="cap">{result.live ? "Now" : "From"}</div>
      <div class="flex">
        <small class="mono">Unix {Math.floor(result.z.ms / 1000)}</small>
        <button class="outline" onclick={() => copyText(String(Math.floor(result.z.ms / 1000)), "Copied Unix timestamp")} title="Copy the Unix timestamp"><Icon name="copy" />Unix</button>
        <button class="outline" onclick={() => openTool("timestamp")} title="Open the Timestamp Converter"><Icon name="open" />Timestamp Converter</button>
      </div>
    </div>
    {@render row(result.src, true)}
    {#each result.notes as n (n)}<p class="note"><Icon name="alert" />{n}</p>{/each}

    <div class="cap">{result.named ? "In" : "Also in"}</div>
    {#each result.rows as r, i (r.ref.zone + "|" + r.ref.label + "|" + i)}
      {@render row(r, false, result.named ? undefined : i)}
    {:else}
      <small>Add a place below, or write one in the input: <span class="mono">3pm PST in Tokyo</span>.</small>
    {/each}
    {#if !result.named}
      <div class="flex"><ZonePicker onpick={addTarget} placeholder="Add a place to convert to…" id="td-convert-add" /></div>
    {/if}
  </section>
{/if}

{#snippet row(r: Row, src: boolean, idx?: number)}
  <div class="rw" class:src>
    <button class="rb" onclick={() => copy(r)} title="Click to copy">
      <span class="who cut"><b>{r.ref.label}</b>{#if r.ref.country}<small>{r.ref.country}</small>{/if}</span>
      <span class="t">{fmtTime(r.wall, opts.h12, src && result?.live)}</span>
      <span class="d">{fmtDate(r.wall)}{#if !src && r.dayDiff}<b class="dd">{dayText(r.dayDiff)}</b>{/if}</span>
      <span class="o"><span class="mono">{fmtOffset(r.offset)}</span>{#if r.abbr}<small>{r.abbr}</small>{/if}{#if r.dst}<small class="dst">DST</small>{/if}{#if !src}<small>{fmtHourDiff(r.diff)}</small>{/if}</span>
    </button>
    {#if idx !== undefined}
      <button class="icon" aria-label={`Remove ${r.ref.label}`} onclick={() => removeTarget(idx)}><Icon name="x" /></button>
    {/if}
  </div>
{/snippet}

<style>
  .fld {
    display: grid;
    gap: 6px;
    color: var(--muted);
    font-size: var(--sm);
  }
  .chips {
    flex-wrap: wrap;
  }
  .chip {
    height: 26px;
    font-size: var(--sm);
    color: var(--muted);
  }
  .rw {
    display: flex;
    align-items: center;
    gap: var(--s);
  }
  .rb {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(120px, 1.2fr) 110px minmax(150px, 1fr) minmax(190px, 1.3fr);
    gap: var(--m);
    height: auto;
    padding: 10px var(--m);
    text-align: left;
    justify-content: start;
    align-items: center;
    background: var(--base);
    border: 1px solid var(--line);
    font-weight: 400;
  }
  .src .rb {
    border-color: var(--edge);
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
  .dd {
    color: var(--accent);
    font-weight: 500;
  }
  .dst {
    color: var(--accent);
  }
  .note {
    display: flex;
    gap: var(--s);
    align-items: flex-start;
    margin: 0;
    font-size: var(--sm);
    color: var(--muted);
  }
  .note :global(svg) {
    margin-top: 2px;
    color: var(--accent);
  }
</style>
