<script lang="ts">
  import HolidayPicker from "./HolidayPicker.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { holidays } from "../../../../lib/holidays";
  import {
    MONTH_SHORT, civilNow, civilParts, daysInMonth, dayNum, dayOfYear, diffCivil, fmtDate, fmtDateLong, fmtDiffParts, isLeap, isoDate, isoWeek, isoWeeksInYear, parseCalc, quarter, weekdayOfDay, WEEKDAYS,
  } from "../../../../lib/timedate";
  import type { Opts } from "./opts";

  let { opts = $bindable(), now, local }: { opts: Opts; now: number; local: string } = $props();

  const nowCivil = $derived(civilNow(local, now));
  const parsed = $derived(parseCalc(opts.infoDate, nowCivil));
  const info = $derived.by(() => {
    if (!parsed.ok) return null;
    const w = civilParts(parsed.value);
    const today = civilParts(nowCivil);
    const n = dayNum(w.y, w.m, w.d), tn = dayNum(today.y, today.m, today.d);
    const delta = n - tn;
    const wk = isoWeek(w.y, w.m, w.d);
    const until = delta === 0 ? "Today" : delta === 1 ? "Tomorrow" : delta === -1 ? "Yesterday" : delta > 0 ? `In ${delta} days` : `${-delta} days ago`;
    const span = delta === 0 ? "" : fmtDiffParts(diffCivil(Math.min(n, tn) * 86400000, Math.max(n, tn) * 86400000), false);
    const yearDays = isLeap(w.y) ? 366 : 365;
    return {
      w, delta, until, span,
      weekday: WEEKDAYS[weekdayOfDay(n)],
      iso: `${wk.year}-W${String(wk.week).padStart(2, "0")}-${wk.day}`,
      week: wk,
      weeksInYear: isoWeeksInYear(wk.year),
      doy: dayOfYear(w.y, w.m, w.d),
      yearDays,
      leap: isLeap(w.y),
      quarter: quarter(w.m),
      dim: daysInMonth(w.y, w.m),
      left: yearDays - dayOfYear(w.y, w.m, w.d),
      hol: opts.holiday ? holidays(opts.holiday, w.y) : [],
    };
  });
  const copy = (t: string) => copyText(t, `Copied ${t}`);
  const EX = ["today", "tomorrow", `${new Date().getFullYear() + 1}-01-01`, "29 February 2028"];
</script>

<section class="panel stack">
  <label class="fld">Date
    <input id="td-info-date" class="txt mono" bind:value={opts.infoDate} placeholder="today, 2027-03-01, 25 December 2026" spellcheck="false" autocomplete="off" />
  </label>
  <div class="flex chips">
    {#each EX as ex (ex)}<button class="outline chip" onclick={() => (opts.infoDate = ex)}>{ex}</button>{/each}
  </div>
  {#if !parsed.ok}<p class="err" id="td-info-error">✗ {parsed.error}</p>{/if}
</section>

{#if info}
  <section class="panel stack" id="td-info">
    <button class="big" title="Click to copy" onclick={() => copy(isoDate(info.w))}>
      <b>{fmtDateLong(info.w)}</b><small class="mono">{isoDate(info.w)}</small>
    </button>
    <button class="big until" id="td-until" title="Click to copy" onclick={() => copy(info.until + (info.span ? ` (${info.span})` : ""))}>
      <b>{info.until}</b><small>{info.span}</small>
    </button>
    <div class="cells">
      <button class="cell" onclick={() => copy(info.weekday)}><small>Day of the week</small><b>{info.weekday}</b></button>
      <button class="cell" onclick={() => copy(`${info.week.week}`)}><small>ISO week</small><b>Week {info.week.week} of {info.weeksInYear}</b><small class="mono">{info.iso}{info.week.year !== info.w.y ? ` (week-year ${info.week.year})` : ""}</small></button>
      <button class="cell" onclick={() => copy(`${info.doy}`)}><small>Day of the year</small><b>{info.doy} of {info.yearDays}</b><small>{info.left} left</small></button>
      <button class="cell" onclick={() => copy(info.leap ? "Leap year" : "Not a leap year")}><small>Leap year</small><b>{info.leap ? "Yes" : "No"}</b><small>{info.w.y} has {info.yearDays} days</small></button>
      <button class="cell" onclick={() => copy(`Q${info.quarter}`)}><small>Quarter</small><b>Q{info.quarter}</b></button>
      <button class="cell" onclick={() => copy(`${info.dim}`)}><small>Days in {MONTH_SHORT[info.w.m - 1]}</small><b>{info.dim}</b></button>
    </div>
  </section>
{/if}

<section class="panel stack">
  <div class="flex"><HolidayPicker bind:opts /></div>
  {#if info && opts.holiday}
    <div class="cap">Public holidays in {info.w.y}</div>
    <div class="hol" id="td-info-holidays">
      {#each info.hol as h (h.date + h.name)}
        <div class="flex" class:hit={h.day === dayNum(info.w.y, info.w.m, info.w.d)}>
          <span class="mono">{fmtDate(civilParts(h.day * 86400000))}</span><span>{h.name}{h.substitute ? " (substitute day)" : ""}</span>{#if h.note}<small>{h.note}</small>{/if}
        </div>
      {/each}
    </div>
  {:else}
    <small>Choose a country or state to list its public holidays for the year of the date above.</small>
  {/if}
</section>

<style>
  .fld {
    display: grid;
    gap: 6px;
    justify-items: start;
    color: var(--muted);
    font-size: var(--sm);
  }
  /* same look as the search field (.field): panel fill, subtle border, rounded corners, side padding */
  .txt {
    height: var(--ctl);
    padding: 0 var(--m);
    width: min(100%, 36ch);
    color: var(--ink);
    background: var(--panel);
    border: 1px solid var(--edge);
    border-radius: var(--r);
    outline: none;
  }
  .txt:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .txt::placeholder {
    color: var(--quiet);
  }
  .chips {
    flex-wrap: wrap;
  }
  .chip {
    height: 26px;
    font-size: var(--sm);
    color: var(--muted);
  }
  .big {
    height: auto;
    justify-content: space-between;
    padding: 12px var(--m);
    background: var(--base);
    border: 1px solid var(--edge);
    font-weight: 400;
    white-space: normal;
    text-align: left;
  }
  .big b {
    font-size: 18px;
    color: var(--heading);
    font-weight: 600;
  }
  .until {
    border-color: var(--accent);
  }
  .cells {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
    gap: 6px;
  }
  .cell {
    display: grid;
    gap: 2px;
    height: auto;
    justify-items: start;
    align-content: center;
    justify-content: start; /* the global button rule centres the grid track, which hid the left alignment */
    text-align: left;
    padding: 8px 10px 8px 16px;
    background: var(--base);
    border: 1px solid var(--line);
    font-weight: 400;
  }
  .cell b {
    font-size: var(--label);
    color: var(--heading);
  }
  .hol {
    display: grid;
    gap: 2px;
    font-size: var(--sm);
    color: var(--muted);
  }
  .hol .mono {
    min-width: 110px;
  }
  .hol .hit {
    color: var(--accent);
  }
</style>
