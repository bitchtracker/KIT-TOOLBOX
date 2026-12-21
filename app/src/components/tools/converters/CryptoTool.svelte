<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import Icon from "../../Icon.svelte";
  import Converter from "./crypto/Converter.svelte";
  import Calculator from "./crypto/Calculator.svelte";
  import PriceChart from "./crypto/PriceChart.svelte";
  import { saveSettings, settings, toast } from "../../../lib/state.svelte";
  import { openUrl } from "../../../lib/backend";
  import { PROVIDER, isOld, type Coin, type Market } from "../../../lib/crypto";
  import { currencyForLocale, isStale, type RateDay } from "../../../lib/currency";
  import { download as downloadRates, loadCached as loadRates } from "./currency/api";
  import { Run, downloadCoins, errorCode, errorText, loadCoins } from "./crypto/api";
  import type { ChartRange } from "../../../lib/crypto";

  const TOOL = "crypto-converter";
  const locale = typeof navigator === "undefined" ? "en-US" : navigator.language;
  const decimalComma = new Intl.NumberFormat(locale).format(1.5).includes(",");
  const localeCur = currencyForLocale(locale) ?? "USD";

  // ---- remembered choices (settings.toolOptions, like the other converters) ----
  type Tab = "convert" | "calc" | "chart";
  interface Opts {
    tab: Tab;
    amount: string;
    /** unit keys: "fiat:EUR", "coin:bitcoin", "sub:bitcoin:sats" */
    from: string;
    to: string;
    /** starred coin ids (shown on top) */
    favorites: string[];
    /** starred fiat codes */
    fiatFavs: string[];
    /** coins outside the top 100 that were searched for or starred; kept in the list */
    extraIds: string[];
    expr: string;
    cCoin: string;
    cFiat: string;
    range: ChartRange;
  }
  const defaults: Opts = {
    tab: "convert",
    amount: "1",
    from: "coin:bitcoin",
    to: `fiat:${localeCur}`,
    favorites: ["bitcoin", "ethereum"],
    fiatFavs: [...new Set([localeCur, "USD", "EUR"])],
    extraIds: [],
    expr: "0.25 BTC in EUR",
    cCoin: "bitcoin",
    cFiat: localeCur,
    range: "7d",
  };
  let opts = $state<Opts>({ ...defaults, ...(settings.toolOptions[TOOL] ?? {}) });
  $effect(() => {
    const snap = $state.snapshot(opts);
    // Untracked: saveSettings() reads all settings, which must not make this effect depend on its own write.
    untrack(() => {
      settings.toolOptions[TOOL] = snap;
      saveSettings();
    });
  });

  // ---- prices: cached copies, downloads ----
  let top = $state.raw<{ data: Coin[]; fetchedMs: number } | null>(null);
  let extra = $state.raw<{ data: Coin[]; fetchedMs: number } | null>(null);
  let day = $state.raw<RateDay | null>(null);
  let loading = $state(true);
  let busy = $state(false);
  let waiting = $state(0);
  let error = $state("");
  let errCode = $state("");
  let online = $state(typeof navigator === "undefined" ? true : navigator.onLine);
  let run = new Run();
  let alive = true;

  const coins = $derived.by(() => {
    const seen = new Set<string>();
    return [...(top?.data ?? []), ...(extra?.data ?? [])].filter((c) => !seen.has(c.id) && !!seen.add(c.id));
  });
  const market = $derived<Market>({ coins, day });
  const fetchedMs = $derived(top?.fetchedMs ?? 0);
  /** Starred / searched coins that the top-100 list doesn't carry. */
  const extraWanted = $derived.by(() => {
    const have = new Set((top?.data ?? []).map((c) => c.id));
    return [...new Set([...opts.favorites, ...opts.extraIds])].filter((id) => !have.has(id)).slice(0, 50);
  });

  const fmtFetched = (ms: number) => {
    const d = new Date(ms);
    return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
  };

  function fail(e: unknown) {
    if (!alive || errorCode(e) === "cancelled") return;
    errCode = errorCode(e);
    error = errorText(e);
  }

  /** Download the top 100 (and starred / searched coins outside it). Errors keep the saved prices. */
  async function refresh() {
    if (busy) return;
    busy = true;
    error = "";
    errCode = "";
    run = new Run();
    const r = run;
    try {
      const t = await downloadCoins(PROVIDER, PROVIDER.markets({}), r, (s) => (waiting = s));
      waiting = 0;
      if (alive) top = t;
      await refreshExtra(r);
    } catch (e) {
      fail(e);
    } finally {
      waiting = 0;
      busy = false;
    }
    void refreshRates();
  }

  async function refreshExtra(r: Run) {
    if (!extraWanted.length || !alive) return;
    try {
      const x = await downloadCoins(PROVIDER, PROVIDER.markets({ ids: extraWanted }), r, (s) => (waiting = s));
      if (alive) extra = x;
    } catch (e) {
      if (errorCode(e) !== "cancelled") fail(e);
    }
  }

  /** The ECB rates for fiat other than USD: saved copy first, a download when missing or older than 12 h and online. */
  async function refreshRates() {
    try {
      day ??= (await loadRates("daily"))?.days.at(-1) ?? null;
      const cached = await loadRates("daily");
      if ((!cached || isStale(cached.fetchedMs, Date.now())) && navigator.onLine) {
        const l = await downloadRates("daily", `cry-ecb-${Date.now().toString(36)}`);
        if (alive) day = l.days.at(-1) ?? day;
      }
    } catch {
      /* fiat other than USD stays unavailable until the next try; the status line says which rates are used */
    }
  }

  /** Search the whole market for a name / ticker (the list only carries the top 100); found coins are added to the list. */
  async function searchOnline(query: string): Promise<number> {
    const r = new Run();
    const hits = PROVIDER.parseSearch((await r.fetch(PROVIDER.search(query), (s) => (waiting = s))).body);
    waiting = 0;
    const fresh = hits.slice(0, 8).map((h) => h.id).filter((id) => !coins.some((c) => c.id === id));
    if (!fresh.length) return hits.length;
    opts.extraIds = [...new Set([...opts.extraIds, ...fresh])];
    await refreshExtra(r);
    return hits.length;
  }

  function cancel() {
    run.cancel();
  }

  onMount(async () => {
    try {
      [top, extra] = await Promise.all([loadCoins(PROVIDER, PROVIDER.markets({})), loadCoins(PROVIDER, PROVIDER.markets({ ids: ["x"] }))]);
      day = (await loadRates("daily"))?.days.at(-1) ?? null;
    } catch (e) {
      fail(e);
    }
    loading = false;
    if (!top || isOld(top.fetchedMs, Date.now())) {
      if (navigator.onLine) await refresh();
      else {
        void refreshRates();
        if (!top) {
          errCode = "offline";
          error = "No internet connection.";
        }
      }
    } else void refreshRates();
  });
  onDestroy(() => {
    alive = false;
    cancel();
  });
</script>

<svelte:window ononline={() => (online = true)} onoffline={() => (online = false)} />

<ToolHeader />
<div class="pad ttool cry">
  <div class="bar">
    <div class="seg" id="cry-tabs" role="tablist">
      <button role="tab" id="cry-tab-convert" aria-selected={opts.tab === "convert"} class:on={opts.tab === "convert"} onclick={() => (opts.tab = "convert")}>Convert</button>
      <button role="tab" id="cry-tab-calc" aria-selected={opts.tab === "calc"} class:on={opts.tab === "calc"} onclick={() => (opts.tab = "calc")}>Calculator</button>
      <button role="tab" id="cry-tab-chart" aria-selected={opts.tab === "chart"} class:on={opts.tab === "chart"} onclick={() => (opts.tab = "chart")}>Chart</button>
    </div>
    <div class="flex status">
      <small id="cry-status" data-state={busy ? "busy" : loading ? "loading" : top ? (error || !online ? "stale" : "ok") : "empty"} data-fetched={fetchedMs || ""}>
        {#if waiting}Too many requests. Trying again in {waiting} s…
        {:else if busy}Updating prices…
        {:else if loading}Loading saved prices…
        {:else if top}Prices from <b>{fmtFetched(fetchedMs)}</b>
        {:else}No prices yet{/if}
      </small>
      {#if busy}
        <button class="outline" id="cry-cancel" onclick={cancel}>Cancel</button>
      {:else}
        <button id="cry-refresh" onclick={refresh} disabled={loading} title="Download the latest prices"><Icon name="reset" />Refresh</button>
      {/if}
    </div>
  </div>

  {#if error && top}
    <p class="warn" id="cry-error" data-code={errCode}>
      {errCode === "ratelimit" ? "CoinGecko is limiting requests. Wait a minute and press Refresh." : `Couldn't update the prices: ${error}`} Showing the saved prices from {fmtFetched(fetchedMs)}.
    </p>
  {:else if top && !online && !busy}
    <p class="warn" id="cry-offline">You're offline. These are the saved prices from {fmtFetched(fetchedMs)}.</p>
  {/if}

  {#if top}
    {#if !day && opts.tab !== "chart"}
      <p class="warn" id="cry-nofiat">Only USD is available as a fiat currency: the ECB exchange rates for the others aren't saved yet. They are downloaded when you're online.</p>
    {/if}
    {#if opts.tab === "convert"}
      <Converter bind:opts {market} {locale} {decimalComma} {online} {searchOnline} />
    {:else if opts.tab === "calc"}
      <Calculator bind:opts {market} {locale} {decimalComma} />
    {:else}
      <PriceChart bind:opts {market} {locale} {online} />
    {/if}
  {:else if !loading && !busy}
    <section class="panel stack" id="cry-empty" data-code={errCode}>
      <b>No prices saved yet</b>
      <p class="sub wrap">
        {#if errCode === "offline"}You're offline. Connect to the internet and press Refresh to download the prices once; after that the converter shows the saved prices offline.
        {:else if error}The prices couldn't be downloaded: {error}
        {:else}Press Refresh to download the prices.{/if}
      </p>
    </section>
  {/if}

  <p class="sub wrap source" id="cry-source">
    Prices are indicative, not trading advice. Prices and charts: <button class="link" id="cry-attribution" onclick={() => openUrl(PROVIDER.attribution.url).catch(() => toast("Could not open the link"))}>{PROVIDER.attribution.text}</button>
    (quoted in USD{#if day}; other currencies use the ECB reference rates of {day.date}{/if}).
  </p>
</div>

<style>
  .cry .status { flex-wrap: wrap; justify-content: flex-end; gap: var(--s); }
  .cry .status small { color: var(--muted); }
  .cry .status small b { color: var(--ink); font-weight: 500; }
  .cry #cry-tabs { min-width: 300px; }
  .cry .seg button { padding: 0 var(--m); }
  .wrap { white-space: normal; overflow-wrap: anywhere; }
  .source { font-size: var(--micro); margin-top: auto; padding-top: var(--s); }
  .source .link { display: inline; height: auto; padding: 0; background: none; border: 0; color: var(--accent); font: inherit; text-decoration: underline; }
  .warn { font-size: var(--sm); }
</style>
