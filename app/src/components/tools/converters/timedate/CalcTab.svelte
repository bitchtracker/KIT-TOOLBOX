<script lang="ts">
  import HolidayPicker from "./HolidayPicker.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { holidayLookup } from "../../../../lib/holidays";
  import {
    businessDays, civilNow, civilParts, dayOf, diffCivil, fmtDate, fmtDateLong, fmtDiffParts, fmtTime, isoDate, parseCalc,
  } from "../../../../lib/timedate";
  import type { Opts } from "./opts";

  let { opts = $bindable(), now, local }: { opts: Opts; now: number; local: string } = $props();

  const nowCivil = $derived(civilNow(local, now));
  const isHoliday = $derived(opts.holiday ? holidayLookup(opts.holiday) : undefined);

  const from = $derived(parseCalc(opts.calcFrom, nowCivil, isHoliday));
  const to = $derived(parseCalc(opts.calcTo, nowCivil, isHoliday));
  const diff = $derived.by(() => {
    if (!from.ok || !to.ok) return null;
    const withTime = from.hasTime || to.hasTime;
    const d = diffCivil(from.value, to.value);
    const biz = businessDays(dayOf(from.value), dayOf(to.value), isHoliday);
    return { d, withTime, biz, parts: fmtDiffParts(d, withTime) };
  });
  const calc = $derived(parseCalc(opts.calcExpr, nowCivil, isHoliday));
  const calcOut = $derived.by(() => {
    if (!calc.ok) return null;
    const w = civilParts(calc.value);
    return { w, long: fmtDateLong(w), time: calc.hasTime ? fmtTime(w, opts.h12, false) : "", iso: isoDate(w) + (calc.hasTime ? `T${fmtTime(w, false)}` : "") };
  });

  const num = (n: number, max = 2) => n.toLocaleString(undefined, { maximumFractionDigits: max });
  const sgn = (n: number) => (n < 0 ? "before" : "after");
  const EXPR = ["today + 90 days", "2027-03-01 - 6 weeks", "today + 2 business days", "in 3 months", "10 days ago", "6 weeks before 1 May 2027"];
  const stat = (t: string, what = t) => copyText(t, `Copied ${what}`);
</script>

<section class="panel stack">
  <div class="cap">Difference between two dates</div>
  <div class="two">
    <label class="fld">From
      <input id="td-calc-from" class="txt mono" bind:value={opts.calcFrom} placeholder="today, 2026-12-25, 1 May 2027 14:30" spellcheck="false" autocomplete="off" />
    </label>
    <label class="fld">To
      <input id="td-calc-to" class="txt mono" bind:value={opts.calcTo} placeholder="2027-01-01" spellcheck="false" autocomplete="off" />
    </label>
  </div>
  {#if !from.ok}<p class="err">✗ From: {from.error}</p>{/if}
  {#if !to.ok}<p class="err">✗ To: {to.error}</p>{/if}
  {#if from.ok && to.ok}
    <small>{fmtDate(civilParts(from.value))}{from.hasTime ? " " + fmtTime(civilParts(from.value), opts.h12) : ""} → {fmtDate(civilParts(to.value))}{to.hasTime ? " " + fmtTime(civilParts(to.value), opts.h12) : ""}</small>
  {/if}

  {#if diff}
    <button class="big" id="td-diff-parts" title="Click to copy" onclick={() => stat(diff.parts)}>
      <b>{diff.parts}</b>{#if diff.d.sign !== 0}<small>{diff.d.sign < 0 ? "(From is after To)" : ""}</small>{/if}
    </button>
    <div class="cells">
      <button class="cell" onclick={() => stat(String(Math.round(diff.d.totalDays * 1e6) / 1e6), "total days")}><small>Total days</small><b>{num(diff.d.totalDays, 4)}</b></button>
      <button class="cell" onclick={() => stat(String(Math.round(diff.d.totalWeeks * 1e4) / 1e4), "total weeks")}><small>Total weeks</small><b>{num(diff.d.totalWeeks, 2)}</b></button>
      {#if diff.withTime}
        <button class="cell" onclick={() => stat(String(Math.round(diff.d.totalHours * 1e4) / 1e4), "total hours")}><small>Total hours</small><b>{num(diff.d.totalHours, 2)}</b></button>
        <button class="cell" onclick={() => stat(String(Math.round(diff.d.totalMinutes)), "total minutes")}><small>Total minutes</small><b>{num(diff.d.totalMinutes, 0)}</b></button>
      {/if}
      <button class="cell acc" id="td-biz" onclick={() => stat(String(diff.biz.days), "business days")}><small>Business days</small><b>{num(diff.biz.days, 0)}</b></button>
      <button class="cell" onclick={() => stat(String(diff.biz.weekendDays), "weekend days")}><small>Weekend days</small><b>{num(diff.biz.weekendDays, 0)}</b></button>
      {#if opts.holiday}
        <button class="cell" onclick={() => stat(String(diff.biz.holidays.length), "holidays")}><small>Holidays on workdays</small><b>{diff.biz.holidays.length}</b></button>
      {/if}
    </div>
    <small>Business days count both the first and the last date, skipping Saturdays and Sundays{opts.holiday ? " and the public holidays below" : ""}.</small>
  {/if}
  <div class="flex"><HolidayPicker bind:opts /></div>
  {#if diff && opts.holiday}
    {#if diff.biz.holidays.length}
      <div class="hol" id="td-holidays">
        {#each diff.biz.holidays as h (h.day)}
          <div class="flex"><span class="mono">{fmtDate(civilParts(h.day * 86400000))}</span><span>{h.name}</span></div>
        {/each}
      </div>
    {:else}
      <small>No public holidays fall on a weekday in that range.</small>
    {/if}
  {/if}
</section>

<section class="panel stack">
  <div class="cap">Add or subtract</div>
  <label class="fld">Expression
    <input id="td-calc-expr" class="txt mono" bind:value={opts.calcExpr} placeholder="today + 90 days" spellcheck="false" autocomplete="off" />
  </label>
  <div class="flex chips">
    {#each EXPR as ex (ex)}<button class="outline chip" onclick={() => (opts.calcExpr = ex)}>{ex}</button>{/each}
  </div>
  {#if !calc.ok}
    <p class="err" id="td-calc-error">✗ {calc.error}</p>
  {:else if calcOut}
    <button class="big" id="td-calc-result" title="Click to copy" onclick={() => stat(calcOut.iso, calcOut.iso)}>
      <b>{calcOut.long}{calcOut.time ? ", " + calcOut.time : ""}</b><small class="mono">{calcOut.iso}</small>
    </button>
    {#if calc.steps.length}
      <small>{fmtDate(civilParts(calc.base))} {calc.steps.join(" ")} ({calc.steps.length > 1 ? "steps applied in order" : sgn(calc.steps[0].startsWith("−") ? -1 : 1) + " the start date"}).{opts.holiday ? " Business days skip weekends and the chosen holidays." : " Business days skip weekends."}</small>
    {/if}
  {/if}
</section>

<style>
  .two {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    gap: var(--m);
  }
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
  .cells {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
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
    font-variant-numeric: tabular-nums;
  }
  .cell.acc {
    border-color: var(--accent);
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
</style>
