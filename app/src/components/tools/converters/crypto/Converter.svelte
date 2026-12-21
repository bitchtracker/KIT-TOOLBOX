<script lang="ts">
  import Icon from "../../../Icon.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { coinUnit, convertUnits, fiatCodes, fiatUnit, formatPrice, formatUnit, orderCoins, searchCoins, subUnits, unitOf, type Coin, type Market, type Unit } from "../../../../lib/crypto";
  import { parseNumber } from "../../../../lib/currency";
  import { errorText } from "./api";

  interface Props {
    opts: { amount: string; from: string; to: string; favorites: string[]; fiatFavs: string[] };
    market: Market;
    locale: string;
    decimalComma: boolean;
    online: boolean;
    searchOnline: (query: string) => Promise<number>;
  }
  let { opts = $bindable(), market, locale, decimalComma, online, searchOnline }: Props = $props();

  const names = $derived(new Intl.DisplayNames([locale], { type: "currency" }));
  const fiatName = (c: string) => {
    try {
      return names.of(c) ?? c;
    } catch {
      return c;
    }
  };

  const amount = $derived(parseNumber(opts.amount, decimalComma));
  const from = $derived(unitOf(opts.from, market));
  const to = $derived(unitOf(opts.to, market));
  const result = $derived(from && to && amount != null ? convertUnits(amount, from, to) : null);
  const fmt = (v: number | null, u: Unit | null) => (v == null || !u ? "—" : formatUnit(v, u, locale));

  // ---- the unit pickers: fiat, coins, and the sub-units of the coins in use
  const codes = $derived(fiatCodes(market.day));
  const coinOf = (key: string) => market.coins.find((c) => c.id === key.split(":")[1] && key.split(":")[0] !== "fiat");
  const subs = $derived.by(() => {
    const picked = [coinOf(opts.from), coinOf(opts.to)].filter((c): c is Coin => !!c);
    return [...new Map(picked.map((c) => [c.id, c])).values()].flatMap((c) => subUnits(c));
  });
  const known = $derived(new Set([...codes.map((c) => `fiat:${c}`), ...market.coins.map((c) => `coin:${c.id}`), ...subs.map((u) => u.key)]));
  const label = (key: string) => {
    const [k, a, b] = key.split(":");
    return k === "fiat" ? a : k === "coin" ? (market.coins.find((c) => c.id === a)?.symbol ?? a) : (b ?? a);
  };

  /** The coin's units (coin, mBTC, sats, …) for the amount in the "From" unit, when it is a coin or one of its sub-units. */
  const unitsPanel = $derived.by(() => {
    const c = coinOf(opts.from);
    if (!c || !from || amount == null) return null;
    return { coin: c, rows: [coinUnit(c), ...subUnits(c)].map((u) => ({ u, v: convertUnits(amount, from, u) })) };
  });

  // ---- the list of everything the amount converts into
  let query = $state("");
  let searching = $state(false);
  let searchNote = $state("");
  const q = $derived(query.trim().toLowerCase());
  const fiatRows = $derived(codes.filter((c) => `fiat:${c}` !== opts.from && (!q || c.toLowerCase().includes(q) || fiatName(c).toLowerCase().includes(q))));
  const coinRows = $derived.by(() => {
    const found = q ? searchCoins(market.coins, q, opts.favorites) : market.coins;
    return orderCoins(found.filter((c) => `coin:${c.id}` !== opts.from), opts.favorites);
  });
  const fiatFavRows = $derived(opts.fiatFavs.filter((c) => fiatRows.includes(c)));
  const fiatRest = $derived(fiatRows.filter((c) => !opts.fiatFavs.includes(c)));
  const anyRow = $derived(fiatRows.length + coinRows.favs.length + coinRows.rest.length > 0);

  function swap() {
    [opts.from, opts.to] = [opts.to, opts.from];
  }
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  async function findOnline() {
    searching = true;
    searchNote = "";
    try {
      const n = await searchOnline(query.trim());
      searchNote = n ? "" : `No coin on CoinGecko matches "${query.trim()}".`;
    } catch (e) {
      searchNote = `The search failed: ${errorText(e)}`;
    } finally {
      searching = false;
    }
  }
  const change = (c: Coin) => (c.change24h == null ? "" : `${c.change24h >= 0 ? "+" : ""}${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(c.change24h)} %`);
  const priceIn = $derived(to?.kind === "fiat" ? to : fiatUnit("USD", market.day)!);
</script>

{#snippet amountCell(u: Unit | null, key: string)}
  {@const v = from && u && amount != null ? convertUnits(amount, from, u) : null}
  <button class="amt mono" data-value={v ?? ""} title="Copy" disabled={v == null} onclick={() => copyText(`${fmt(v, u)} ${u?.label ?? key}`, `Copied ${fmt(v, u)} ${u?.label ?? key}`)}>{fmt(v, u)}</button>
{/snippet}

<section class="panel stack conv">
  <div class="inputs">
    <label class="fld amount">Amount
      <input id="cry-amount" class="txt mono" inputmode="decimal" autocomplete="off" spellcheck="false" bind:value={opts.amount} />
    </label>
    <label class="fld">From
      <select id="cry-from" bind:value={opts.from}>
        {#if !known.has(opts.from)}<option value={opts.from}>{label(opts.from)}</option>{/if}
        <optgroup label="Coins">{#each market.coins as c (c.id)}<option value="coin:{c.id}">{c.symbol} · {c.name}</option>{/each}</optgroup>
        {#if subs.length}<optgroup label="Smaller units">{#each subs as u (u.key)}<option value={u.key}>{u.label}</option>{/each}</optgroup>{/if}
        <optgroup label="Currencies">{#each codes as c (c)}<option value="fiat:{c}">{c} · {fiatName(c)}</option>{/each}</optgroup>
      </select>
    </label>
    <button class="icon swap" id="cry-swap" title="Swap" aria-label="Swap" onclick={swap}><Icon name="convert" /></button>
    <label class="fld">To
      <select id="cry-to" bind:value={opts.to}>
        {#if !known.has(opts.to)}<option value={opts.to}>{label(opts.to)}</option>{/if}
        <optgroup label="Currencies">{#each codes as c (c)}<option value="fiat:{c}">{c} · {fiatName(c)}</option>{/each}</optgroup>
        <optgroup label="Coins">{#each market.coins as c (c.id)}<option value="coin:{c.id}">{c.symbol} · {c.name}</option>{/each}</optgroup>
        {#if subs.length}<optgroup label="Smaller units">{#each subs as u (u.key)}<option value={u.key}>{u.label}</option>{/each}</optgroup>{/if}
      </select>
    </label>
  </div>
  {#if amount == null && opts.amount.trim()}<p class="err" id="cry-amount-error">✗ Can't read "{opts.amount}" as a number.</p>{/if}

  <div class="result">
    <div class="big" id="cry-result" data-value={result ?? ""} data-unit={to?.label ?? ""}>
      <span>{amount == null ? "—" : fmt(amount, from)} {label(opts.from)} =</span>
      <b>{fmt(result, to)}</b> <span>{label(opts.to)}</span>
    </div>
    <button class="icon" aria-label="Copy result" title="Copy result" disabled={result == null} onclick={() => copyText(`${fmt(result, to)} ${label(opts.to)}`)}><Icon name="copy" /></button>
  </div>
  {#if from && to && from.usd > 0}
    <small id="cry-rate">1 {from.label} = {fmt(convertUnits(1, from, to), to)} {to.label}{#if to.usd > 0}&nbsp;· 1 {to.label} = {fmt(convertUnits(1, to, from), from)} {from.label}{/if}</small>
  {:else if !from || !to}
    <p class="warn" id="cry-missing">No rate for {[!from ? label(opts.from) : "", !to ? label(opts.to) : ""].filter(Boolean).join(" and ")} right now{market.day ? "" : ": only USD is available until the ECB rates are saved"}.</p>
  {/if}

  {#if unitsPanel}
    <div class="units" id="cry-units" data-coin={unitsPanel.coin.id}>
      <small>Units of {unitsPanel.coin.symbol}: {unitsPanel.coin.symbol} has {unitsPanel.rows[0].u.digits} decimals.</small>
      <ul>
        {#each unitsPanel.rows as r (r.u.key)}
          <li data-unit={r.u.label}><button class="amt mono" title="Copy" onclick={() => copyText(`${formatUnit(r.v, r.u, locale)} ${r.u.label}`, `Copied ${formatUnit(r.v, r.u, locale)} ${r.u.label}`)}>{formatUnit(r.v, r.u, locale)}</button> <span>{r.u.label}</span></li>
        {/each}
      </ul>
    </div>
  {/if}
</section>

<section class="panel stack">
  <div class="between">
    <b>{amount == null ? "" : fmt(amount, from)} {label(opts.from)} in every currency and coin</b>
    <input id="cry-filter" class="txt" type="search" placeholder="Search name or ticker…" bind:value={query} spellcheck="false" />
  </div>
  <div class="tw">
    <table class="data" id="cry-targets">
      <thead><tr><th class="st"></th><th>Currency / coin</th><th class="r">Amount</th><th class="r">Price</th><th class="r">24 h</th></tr></thead>
      <tbody>
        {#snippet fiatRow(c: string, fav: boolean)}
          {@const u = fiatUnit(c, market.day)}
          <tr data-unit="fiat:{c}" class:sel={opts.to === `fiat:${c}`}>
            <td class="st"><button class="icon star" class:mark={fav} data-fav="fiat:{c}" aria-label={fav ? `Remove ${c} from favourites` : `Add ${c} to favourites`} title={fav ? "Remove from favourites" : "Add to favourites (shown on top)"} onclick={() => (opts.fiatFavs = toggle(opts.fiatFavs, c))}><Icon name="Favorites" /></button></td>
            <td><button class="pick" title="Convert to {c}" onclick={() => (opts.to = `fiat:${c}`)}><b>{c}</b><small>{fiatName(c)}</small></button></td>
            <td class="r">{@render amountCell(u, `fiat:${c}`)}</td>
            <td class="r mono rate">—</td><td></td>
          </tr>
        {/snippet}
        {#snippet coinRow(c: Coin, fav: boolean)}
          <tr data-unit="coin:{c.id}" class:sel={opts.to === `coin:${c.id}`}>
            <td class="st"><button class="icon star" class:mark={fav} data-fav="coin:{c.id}" aria-label={fav ? `Remove ${c.name} from favourites` : `Add ${c.name} to favourites`} title={fav ? "Remove from favourites" : "Add to favourites (shown on top)"} onclick={() => (opts.favorites = toggle(opts.favorites, c.id))}><Icon name="Favorites" /></button></td>
            <td><button class="pick" title="Convert to {c.symbol}" onclick={() => (opts.to = `coin:${c.id}`)}><b>{c.symbol}</b><small>{c.name}{c.rank ? ` · #${c.rank}` : ""}</small></button></td>
            <td class="r">{@render amountCell(coinUnit(c), `coin:${c.id}`)}</td>
            <td class="r mono rate">{formatPrice(c.usd, priceIn, locale)} {priceIn.label}</td>
            <td class="r mono rate" class:up={(c.change24h ?? 0) > 0} class:down={(c.change24h ?? 0) < 0}>{change(c)}</td>
          </tr>
        {/snippet}
        {#if fiatFavRows.length || coinRows.favs.length}
          <tr class="sep"><td colspan="5">Favourites</td></tr>
          {#each fiatFavRows as c (c)}{@render fiatRow(c, true)}{/each}
          {#each coinRows.favs as c (c.id)}{@render coinRow(c, true)}{/each}
        {/if}
        {#if fiatRest.length}
          <tr class="sep"><td colspan="5">Currencies</td></tr>
          {#each fiatRest as c (c)}{@render fiatRow(c, false)}{/each}
        {/if}
        {#if coinRows.rest.length}
          <tr class="sep"><td colspan="5">Coins</td></tr>
          {#each coinRows.rest as c (c.id)}{@render coinRow(c, false)}{/each}
        {/if}
        {#if !anyRow}<tr><td colspan="5" class="sub">Nothing matches "{query}".</td></tr>{/if}
      </tbody>
    </table>
  </div>
  {#if q.length >= 2}
    <div class="flex online">
      <button class="outline" id="cry-search-online" disabled={!online || searching} onclick={findOnline}>{searching ? "Searching…" : "Search all coins online"}</button>
      <small id="cry-search-note">{#if !online}You're offline: only the saved coins can be searched.{:else if searchNote}{searchNote}{:else}The list holds the top 100 coins by market value; this looks the name up on CoinGecko.{/if}</small>
    </div>
  {/if}
</section>

<style>
  .inputs { display: flex; flex-wrap: wrap; gap: var(--s) var(--m); align-items: end; }
  .fld { display: grid; gap: 4px; color: var(--muted); font-size: var(--sm); min-width: 0; flex: 1 1 180px; }
  .fld.amount { flex: 1 1 160px; max-width: 240px; }
  .fld select { width: 100%; height: 34px; }
  .txt { height: 34px; padding: 0 10px; color: var(--ink); background: var(--base); border: 1px solid var(--edge); border-radius: 6px; font-size: 15px; width: 100%; }
  .txt:focus-visible { outline: none; border-color: var(--accent); }
  .swap { flex: none; margin-bottom: 1px; }
  .result { display: flex; align-items: center; gap: var(--s); flex-wrap: wrap; }
  .big { font-size: 22px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; overflow-wrap: anywhere; min-width: 0; }
  .big b { font-size: 30px; font-weight: 600; color: var(--heading); font-variant-numeric: tabular-nums; }
  .units { display: grid; gap: 4px; }
  .units ul { margin: 0; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 2px var(--l); }
  .units li { display: flex; gap: 6px; align-items: baseline; }
  .units li span { color: var(--muted); font-size: var(--sm); }
  #cry-filter { width: 240px; max-width: 100%; height: 30px; font-size: var(--sm); }
  .between { flex-wrap: wrap; }
  .tw { overflow-x: auto; }
  .r { text-align: right; }
  th.r { text-align: right; }
  .st { width: 36px; padding-left: 0; padding-right: 0; }
  td { vertical-align: middle; }
  .star { color: var(--muted); }
  .star.mark { color: var(--sand); }
  .pick { height: auto; padding: 0; gap: var(--s); justify-content: flex-start; font-weight: 400; }
  .pick b { color: var(--ink); font-weight: 600; min-width: 44px; text-align: left; }
  .pick small { white-space: normal; text-align: left; }
  .pick:hover b { color: var(--accent); }
  .amt { display: inline-flex; height: auto; padding: 2px 4px; font-variant-numeric: tabular-nums; color: var(--ink); }
  .amt:hover:not(:disabled) { background: var(--hover); }
  .rate { color: var(--muted); white-space: nowrap; }
  .up { color: var(--good, var(--accent)); }
  .down { color: var(--rose); }
  tr.sel td { background: color-mix(in srgb, var(--accent) 7%, transparent); }
  tr.sep td { color: var(--muted); font-size: var(--micro); text-transform: uppercase; letter-spacing: 0.06em; padding-top: var(--m); }
  .online { flex-wrap: wrap; gap: var(--s); }
  small { white-space: normal; overflow-wrap: anywhere; }
</style>
