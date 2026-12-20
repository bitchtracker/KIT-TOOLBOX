<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import Icon from "../../Icon.svelte";
  import Converter from "./currency/Converter.svelte";
  import Calculator from "./currency/Calculator.svelte";
  import History from "./currency/History.svelte";
  import { saveSettings, settings } from "../../../lib/state.svelte";
  import { ECB, REFERENCE_NOTE, currenciesOf, currencyForLocale, formatDate, isStale, mergeDays, needsFullHistory, type FetchKind, type Range } from "../../../lib/currency";
  import { currencyCancel, download, errorCode, errorText, loadCached, type Loaded } from "./currency/api";

  const TOOL = "currency-converter";
  const locale = typeof navigator === "undefined" ? "en-US" : navigator.language;
  const decimalComma = new Intl.NumberFormat(locale).format(1.5).includes(",");
  const localeCur = currencyForLocale(locale) ?? "EUR";

  // ---- remembered choices (settings.toolOptions, like the option-panel tools) ----
  type Tab = "convert" | "calc" | "history";
  interface Opts {
    tab: Tab;
    amount: string;
    from: string;
    to: string;
    favorites: string[];
    onDate: boolean;
    date: string;
    expr: string;
    hFrom: string;
    hTo: string;
    range: Range;
  }
  const other = (c: string) => (c === "EUR" ? "USD" : "EUR");
  const defaults: Opts = {
    tab: "convert",
    amount: "100",
    from: localeCur,
    to: other(localeCur),
    favorites: [...new Set([localeCur, "EUR", "USD", "GBP", "JPY", "CHF"])],
    onDate: false,
    date: "",
    expr: `120 USD + 45 EUR in ${localeCur === "EUR" ? "GBP" : localeCur}`,
    hFrom: localeCur === "EUR" ? "EUR" : localeCur,
    hTo: localeCur === "EUR" ? "USD" : "EUR",
    range: "1Y",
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

  // ---- rates: cached copies, merged view, downloads ----
  // Raw state: the full history has ~7,000 days × 30 rates; deep proxies would be wasteful.
  let daily = $state.raw<Loaded | null>(null);
  let hist90 = $state.raw<Loaded | null>(null);
  let hist = $state.raw<Loaded | null>(null);
  let loading = $state(true);
  let busy = $state<FetchKind[]>([]);
  let error = $state("");
  let errCode = $state("");
  let histState = $state<Record<"hist90" | "hist", "idle" | "loading" | "ready" | "error">>({ hist90: "idle", hist: "idle" });
  let histError = $state<Record<"hist90" | "hist", string>>({ hist90: "", hist: "" });
  const running = new Set<string>();
  let alive = true;

  const days = $derived(mergeDays(hist?.days, hist90?.days, daily?.days));
  const latest = $derived(days.length ? days[days.length - 1] : null);
  const fetchedMs = $derived(Math.max(daily?.fetchedMs ?? 0, hist90?.fetchedMs ?? 0));
  const currencies = $derived(currenciesOf(latest));

  async function fetchKind(kind: FetchKind): Promise<Loaded> {
    const id = `cur-${kind}-${Date.now().toString(36)}`;
    running.add(id);
    busy = [...busy, kind];
    try {
      return await download(kind, id);
    } finally {
      running.delete(id);
      busy = busy.filter((k) => k !== kind);
    }
  }

  /** Refresh the latest rates (and the 90-day file if it's in use). Errors keep the saved rates. */
  async function refresh() {
    error = "";
    errCode = "";
    try {
      const d = await fetchKind("daily");
      if (alive) daily = d;
      if (hist90 && alive) hist90 = await fetchKind("hist90");
    } catch (e) {
      if (!alive) return;
      errCode = errorCode(e);
      error = errorText(e);
    }
  }

  function cancel() {
    for (const id of running) currencyCancel(id).catch(() => {});
  }

  const pending: Partial<Record<"hist90" | "hist", Promise<void>>> = {};
  /**
   * Make sure a history file is loaded (cache first, download when missing/outdated and online).
   * Called from child effects: untracked, so a failed download doesn't re-trigger itself.
   */
  function ensureHistory(kind: "hist90" | "hist"): Promise<void> {
    return untrack(() => (pending[kind] ??= (async () => {
      if (histState[kind] === "ready" && (kind === "hist" || !isStale(hist90?.fetchedMs, Date.now()))) return;
      histState[kind] = "loading";
      histError[kind] = "";
      try {
        if (kind === "hist90") {
          hist90 ??= await loadCached("hist90");
          if (!hist90 || (isStale(hist90.fetchedMs, Date.now()) && navigator.onLine)) hist90 = await fetchKind("hist90");
        } else {
          await ensureHistory("hist90");
          hist ??= await loadCached("hist");
          const recent = (hist90?.days ?? daily?.days)?.[0]?.date;
          if (!hist || (needsFullHistory(hist.days[hist.days.length - 1]?.date, recent) && navigator.onLine)) hist = await fetchKind("hist");
        }
      } catch (e) {
        histError[kind] = errorText(e);
      }
      const have = kind === "hist90" ? hist90 : hist;
      histState[kind] = have ? "ready" : "error";
    })().finally(() => delete pending[kind])));
  }

  onMount(async () => {
    try {
      daily = await loadCached("daily");
    } catch (e) {
      error = errorText(e);
    }
    loading = false;
    if (!daily || isStale(daily.fetchedMs, Date.now())) {
      if (navigator.onLine) await refresh();
      else if (!daily) {
        errCode = "offline";
        error = "No internet connection.";
      }
    }
  });
  onDestroy(() => {
    alive = false;
    cancel();
  });

  const fmtFetched = (ms: number) => {
    const d = new Date(ms);
    const sameDay = d.toDateString() === new Date().toDateString();
    const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(d);
    return sameDay ? `today ${time}` : `${new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(d)} ${time}`;
  };
  const ageDays = $derived(latest ? Math.floor((Date.now() - Date.parse(latest.date + "T16:00:00Z")) / 86_400_000) : 0);
  const busyText = $derived(
    busy.includes("hist") ? "Downloading the full ECB history (several MB)…" : busy.includes("hist90") ? "Downloading recent ECB history…" : busy.length ? "Updating rates…" : "",
  );
</script>

<ToolHeader />
<div class="pad ttool cur">
  <div class="bar">
    <div class="seg" id="cur-tabs" role="tablist">
      <button role="tab" id="cur-tab-convert" aria-selected={opts.tab === "convert"} class:on={opts.tab === "convert"} onclick={() => (opts.tab = "convert")}>Convert</button>
      <button role="tab" id="cur-tab-calc" aria-selected={opts.tab === "calc"} class:on={opts.tab === "calc"} onclick={() => (opts.tab = "calc")}>Calculator</button>
      <button role="tab" id="cur-tab-history" aria-selected={opts.tab === "history"} class:on={opts.tab === "history"} onclick={() => (opts.tab = "history")}>History</button>
    </div>
    <div class="flex status">
      <small id="cur-status" data-state={busy.length ? "busy" : loading ? "loading" : latest ? (error ? "stale" : "ok") : "empty"} data-date={latest?.date ?? ""}>
        {#if busy.length}{busyText}
        {:else if loading}Loading saved rates…
        {:else if latest}Rates from <b>{formatDate(latest.date, locale, true)}</b>{#if fetchedMs} · fetched {fmtFetched(fetchedMs)}{/if}
        {:else}No rates yet{/if}
      </small>
      {#if busy.length}
        <button class="outline" id="cur-cancel" onclick={cancel}>Cancel</button>
      {:else}
        <button id="cur-refresh" onclick={refresh} disabled={loading} title="Download the latest ECB reference rates"><Icon name="reset" />Refresh</button>
      {/if}
    </div>
  </div>

  {#if error && latest}
    <p class="warn" id="cur-error" data-code={errCode}>Couldn't update the rates: {error} Using the saved rates from {formatDate(latest.date, locale)}.</p>
  {:else if latest && ageDays > 4 && !busy.length}
    <p class="warn" id="cur-old">These rates are {ageDays} days old. Press Refresh when you're online.</p>
  {/if}

  {#if latest}
    {#if opts.tab === "convert"}
      <Converter bind:opts {days} {latest} {currencies} {locale} {decimalComma} {histState} {histError} {ensureHistory} />
    {:else if opts.tab === "calc"}
      <Calculator bind:opts {latest} {locale} {decimalComma} />
    {:else}
      <History bind:opts {days} {latest} {currencies} {locale} {histState} {histError} {ensureHistory} />
    {/if}
  {:else if !loading && !busy.length}
    <section class="panel stack" id="cur-empty" data-code={errCode}>
      <b>No exchange rates saved yet</b>
      <p class="sub wrap">
        {#if errCode === "offline"}You're offline. Connect to the internet and press Refresh to download the ECB reference rates once; after that the converter works offline with the saved rates.
        {:else if error}The rates couldn't be downloaded: {error}
        {:else}Press Refresh to download the ECB reference rates.{/if}
      </p>
      {#if error && errCode !== "offline"}<p class="err">{error}</p>{/if}
    </section>
  {/if}

  <p class="sub wrap source" id="cur-source">
    Source: {ECB.name} ({ECB.short}) euro foreign exchange reference rates{#if latest}, reference date {formatDate(latest.date, locale)}{/if}{#if fetchedMs}, downloaded {fmtFetched(fetchedMs)}{/if}. {REFERENCE_NOTE}
  </p>
</div>

<style>
  .cur .status { flex-wrap: wrap; justify-content: flex-end; gap: var(--s); }
  .cur .status small { color: var(--muted); }
  .cur .status small b { color: var(--ink); font-weight: 500; }
  .cur #cur-tabs { min-width: 300px; }
  .cur .seg button { padding: 0 var(--m); }
  .wrap { white-space: normal; overflow-wrap: anywhere; }
  .source { font-size: var(--micro); margin-top: auto; padding-top: var(--s); }
  .warn { font-size: var(--sm); }
</style>
