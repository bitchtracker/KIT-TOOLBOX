<script lang="ts">
  import Icon from "../../../Icon.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { convert, crossRate, currenciesOf, dayOnOrBefore, formatAmount, formatRate, isIsoDate, isoOf, kindForDate, onDateNote, parseNumber, type RateDay } from "../../../../lib/currency";

  type HKind = "hist90" | "hist";
  interface Props {
    opts: { amount: string; from: string; to: string; favorites: string[]; onDate: boolean; date: string };
    days: RateDay[];
    latest: RateDay;
    currencies: string[];
    locale: string;
    decimalComma: boolean;
    histState: Record<HKind, string>;
    histError: Record<HKind, string>;
    ensureHistory: (k: HKind) => Promise<void>;
  }
  let { opts = $bindable(), days, latest, currencies, locale, decimalComma, histState, histError, ensureHistory }: Props = $props();

  const names = $derived(new Intl.DisplayNames([locale], { type: "currency" }));
  const nameOf = (c: string) => {
    try {
      return names.of(c) ?? c;
    } catch {
      return c;
    }
  };
  const today = isoOf(new Date());

  // "On date": the last ECB day on or before the chosen date (history loaded on demand).
  const useDate = $derived(opts.onDate && isIsoDate(opts.date) && opts.date < latest.date);
  const needKind = $derived<HKind | null>(useDate ? kindForDate(opts.date, latest.date) : null);
  $effect(() => {
    if (needKind) ensureHistory(needKind);
  });
  const histReady = $derived(!needKind || histState[needKind] === "ready" || histState.hist === "ready");
  const day = $derived<RateDay | null>(!useDate ? latest : histReady ? dayOnOrBefore(days, opts.date) : null);
  const dateNote = $derived(useDate && histReady ? onDateNote(opts.date, day, days[0]?.date ?? null, locale) : "");

  const amount = $derived(parseNumber(opts.amount, decimalComma));
  const list = $derived(day ? currenciesOf(day) : currencies);
  const options = $derived([...new Set([...list, opts.from, opts.to])].sort());
  const result = $derived(day && amount != null ? convert(amount, day, opts.from, opts.to) : null);
  const rate = $derived(day ? crossRate(day, opts.from, opts.to) : null);
  const missing = $derived(day ? [opts.from, opts.to].filter((c) => !list.includes(c)) : []);

  let query = $state("");
  const rows = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const match = (c: string) => !q || c.toLowerCase().includes(q) || nameOf(c).toLowerCase().includes(q);
    const all = list.filter((c) => c !== opts.from && match(c));
    const favs = opts.favorites.filter((c) => all.includes(c));
    return { favs, rest: all.filter((c) => !favs.includes(c)) };
  });

  function swap() {
    [opts.from, opts.to] = [opts.to, opts.from];
  }
  function toggleFav(c: string) {
    opts.favorites = opts.favorites.includes(c) ? opts.favorites.filter((x) => x !== c) : [...opts.favorites, c];
  }
  const fmt = (v: number | null, c: string) => (v == null ? "—" : formatAmount(v, c, locale));
</script>

{#snippet row(c: string, fav: boolean)}
  {@const v = day && amount != null ? convert(amount, day, opts.from, c) : null}
  {@const r = day ? crossRate(day, opts.from, c) : null}
  <tr data-code={c} class:sel={c === opts.to}>
    <td class="st">
      <button class="icon star" class:mark={fav} data-fav={c} aria-label={fav ? `Remove ${c} from favourites` : `Add ${c} to favourites`}
        title={fav ? "Remove from favourites" : "Add to favourites (shown on top)"} onclick={() => toggleFav(c)}><Icon name="Favorites" /></button>
    </td>
    <td><button class="pick" title="Convert to {c}" onclick={() => (opts.to = c)}><b>{c}</b><small>{nameOf(c)}</small></button></td>
    <td class="r"><button class="amt mono" data-value={v ?? ""} title="Copy" disabled={v == null} onclick={() => copyText(`${fmt(v, c)} ${c}`, `Copied ${fmt(v, c)} ${c}`)}>{fmt(v, c)}</button></td>
    <td class="r mono rate">{r == null ? "—" : formatRate(r, locale)}</td>
  </tr>
{/snippet}

<section class="panel stack conv">
  <div class="inputs">
    <label class="fld amount">Amount
      <input id="cur-amount" class="txt mono" inputmode="decimal" autocomplete="off" spellcheck="false" bind:value={opts.amount} />
    </label>
    <label class="fld">From
      <select id="cur-from" bind:value={opts.from}>{#each options as c (c)}<option value={c}>{c} · {nameOf(c)}</option>{/each}</select>
    </label>
    <button class="icon swap" id="cur-swap" title="Swap currencies" aria-label="Swap currencies" onclick={swap}><Icon name="convert" /></button>
    <label class="fld">To
      <select id="cur-to" bind:value={opts.to}>{#each options as c (c)}<option value={c}>{c} · {nameOf(c)}</option>{/each}</select>
    </label>
  </div>
  {#if amount == null && opts.amount.trim()}<p class="err" id="cur-amount-error">✗ Can't read "{opts.amount}" as a number.</p>{/if}

  <div class="result">
    <div class="big" id="cur-result" data-value={result ?? ""} data-currency={opts.to}>
      <span>{amount == null ? "—" : formatAmount(amount, opts.from, locale)} {opts.from} =</span>
      <b>{fmt(result, opts.to)}</b> <span>{opts.to}</span>
    </div>
    <button class="icon" aria-label="Copy result" title="Copy result" disabled={result == null} onclick={() => copyText(`${fmt(result, opts.to)} ${opts.to}`)}><Icon name="copy" /></button>
  </div>
  {#if rate != null}
    <small id="cur-rate">1 {opts.from} = {formatRate(rate, locale)} {opts.to} · 1 {opts.to} = {formatRate(1 / rate, locale)} {opts.from}</small>
  {:else if missing.length}
    <p class="warn" id="cur-missing">No ECB rate for {missing.join(" and ")} {useDate && day ? `on ${day.date}` : "in these rates"}.</p>
  {/if}

  <div class="ondate">
    <label class="chk"><input type="checkbox" id="cur-ondate" bind:checked={opts.onDate} />On date</label>
    {#if opts.onDate}
      <input type="date" id="cur-date" bind:value={opts.date} min="1999-01-04" max={today} />
      {#if !opts.date}<small>Pick a date to use that day's rates.</small>
      {:else if !useDate}<small id="cur-date-note">Using the latest rates ({latest.date}).</small>
      {:else if needKind && histState[needKind] === "loading" && !histReady}<small id="cur-date-note" data-state="loading">Loading ECB history…</small>
      {:else if !histReady}<p class="err" id="cur-date-note" data-state="error">✗ No history available{histError[needKind ?? "hist90"] ? `: ${histError[needKind ?? "hist90"]}` : "."}</p>
      {:else}<small id="cur-date-note" data-used={day?.date ?? ""}>{dateNote}</small>{/if}
    {/if}
  </div>
</section>

<section class="panel stack">
  <div class="between">
    <b>{amount == null ? "" : formatAmount(amount, opts.from, locale)} {opts.from} in every currency</b>
    <input id="cur-filter" class="txt" type="search" placeholder="Filter currencies…" bind:value={query} spellcheck="false" />
  </div>
  <div class="tw">
    <table class="data" id="cur-targets">
      <thead><tr><th class="st"></th><th>Currency</th><th class="r">Amount</th><th class="r">Rate</th></tr></thead>
      <tbody>
        {#each rows.favs as c (c)}{@render row(c, true)}{/each}
        {#if rows.favs.length && rows.rest.length}<tr class="sep"><td colspan="4">Other currencies</td></tr>{/if}
        {#each rows.rest as c (c)}{@render row(c, false)}{/each}
        {#if !rows.favs.length && !rows.rest.length}<tr><td colspan="4" class="sub">No currency matches "{query}".</td></tr>{/if}
      </tbody>
    </table>
  </div>
</section>

<style>
  .inputs { display: flex; flex-wrap: wrap; gap: var(--s) var(--m); align-items: end; }
  .fld { display: grid; gap: 4px; color: var(--muted); font-size: var(--sm); min-width: 0; flex: 1 1 180px; }
  .fld.amount { flex: 1 1 160px; max-width: 240px; }
  .fld select { width: 100%; height: 34px; }
  .txt { height: 34px; padding: 0 10px; color: var(--ink); background: var(--base); border: 1px solid var(--edge); border-radius: 6px; font-size: 15px; width: 100%; }
  .txt:focus-visible, input[type="date"]:focus-visible { outline: none; border-color: var(--accent); }
  .swap { flex: none; margin-bottom: 1px; }
  .result { display: flex; align-items: center; gap: var(--s); flex-wrap: wrap; }
  .big { font-size: 22px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; overflow-wrap: anywhere; min-width: 0; }
  .big b { font-size: 30px; font-weight: 600; color: var(--heading); font-variant-numeric: tabular-nums; }
  .ondate { display: flex; flex-wrap: wrap; gap: var(--s) var(--m); align-items: center; }
  .chk { display: flex; gap: 6px; align-items: center; color: var(--ink); font-size: var(--sm); }
  input[type="date"] { height: 30px; padding: 0 8px; color: var(--ink); background: var(--base); border: 1px solid var(--edge); border-radius: 6px; font: inherit; font-size: var(--sm); color-scheme: dark; }
  #cur-filter { width: 220px; max-width: 100%; height: 30px; font-size: var(--sm); }
  .between { flex-wrap: wrap; }
  .tw { overflow-x: auto; }
  .r { text-align: right; }
  th.r { text-align: right; }
  .st { width: 36px; padding-left: 0; padding-right: 0; }
  td { vertical-align: middle; }
  .star { color: var(--muted); }
  .star.mark { color: var(--sand); }
  .pick { height: auto; padding: 0; gap: var(--s); justify-content: flex-start; font-weight: 400; }
  .pick b { color: var(--ink); font-weight: 600; min-width: 34px; text-align: left; }
  .pick small { white-space: normal; text-align: left; }
  .pick:hover b { color: var(--accent); }
  .amt { display: inline-flex; height: auto; padding: 2px 4px; font-variant-numeric: tabular-nums; color: var(--ink); }
  .amt:hover:not(:disabled) { background: var(--hover); }
  .rate { color: var(--muted); white-space: nowrap; }
  tr.sel td { background: color-mix(in srgb, var(--accent) 7%, transparent); }
  tr.sep td { color: var(--muted); font-size: var(--micro); text-transform: uppercase; letter-spacing: 0.06em; padding-top: var(--m); }
</style>
