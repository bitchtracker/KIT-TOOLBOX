<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import Icon from "../../../Icon.svelte";
  import { CHART_RANGES, PROVIDER, buildTimeChart, fiatCodes, fiatUnit, formatPrice, isOld, seriesIn, type ChartRange, type Market, type PricePoint } from "../../../../lib/crypto";
  import { Run, downloadChart, errorText, loadChart } from "./api";

  interface Props {
    opts: { cCoin: string; cFiat: string; range: ChartRange };
    market: Market;
    locale: string;
    online: boolean;
  }
  let { opts = $bindable(), market, locale, online }: Props = $props();

  const names = $derived(new Intl.DisplayNames([locale], { type: "currency" }));
  const fiatName = (c: string) => {
    try {
      return names.of(c) ?? c;
    } catch {
      return c;
    }
  };
  const coin = $derived(market.coins.find((c) => c.id === opts.cCoin) ?? market.coins[0]);
  const fiat = $derived(fiatUnit(opts.cFiat, market.day) ?? fiatUnit("USD", market.day)!);
  const codes = $derived(fiatCodes(market.day));

  // ---- data: cache first, a download when missing or older than ~5 minutes and online
  let data = $state.raw<{ data: PricePoint[]; fetchedMs: number } | null>(null);
  let phase = $state<"loading" | "ready" | "error">("loading");
  let error = $state("");
  let waiting = $state(0);
  let run = new Run();
  let token = 0;
  let alive = true;

  async function load(force = false) {
    if (!coin) return;
    const my = ++token;
    run.cancel();
    run = new Run();
    const req = PROVIDER.chart(coin.id, opts.range);
    phase = "loading";
    error = "";
    waiting = 0;
    let have: Awaited<ReturnType<typeof loadChart>> = null;
    try {
      have = await loadChart(PROVIDER, req);
      if (my !== token || !alive) return;
      data = have;
      if (have) phase = "ready";
      if ((force || !have || isOld(have.fetchedMs, Date.now())) && navigator.onLine) {
        try {
          const d = await downloadChart(PROVIDER, req, run, (s) => (waiting = s));
          if (my !== token || !alive) return;
          data = d;
        } catch (e) {
          if (my !== token || !alive || String(e).startsWith("cancelled")) return;
          error = errorText(e);
        }
      } else if (!have) error = "No internet connection.";
    } catch (e) {
      error = errorText(e);
    }
    if (my !== token || !alive) return;
    waiting = 0;
    phase = data ? "ready" : "error";
  }
  $effect(() => {
    void [opts.cCoin, opts.range, coin?.id];
    untrack(() => void load());
  });
  onDestroy(() => {
    alive = false;
    run.cancel();
  });

  const series = $derived(data ? seriesIn(data.data, fiat) : []);
  const first = $derived(series[0]);
  const last = $derived(series.at(-1));
  const lo = $derived(series.length ? series.reduce((a, b) => (b.v < a.v ? b : a)) : null);
  const hi = $derived(series.length ? series.reduce((a, b) => (b.v > a.v ? b : a)) : null);
  const changePct = $derived(first && last && first.v ? ((last.v - first.v) / first.v) * 100 : 0);
  const up = $derived(changePct >= 0);

  let width = $state(720);
  const H = 260;
  const box = $derived({ w: Math.max(320, width), h: H, left: 64, right: 14, top: 12, bottom: 26 });
  const chart = $derived(buildTimeChart(series, box));
  let hover = $state<number | null>(null);

  function move(e: PointerEvent) {
    if (!chart) return;
    const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * box.w;
    let a = 0, b = chart.xs.length - 1;
    while (b - a > 1) {
      const mid = (a + b) >> 1;
      if (chart.xs[mid] < x) a = mid; else b = mid;
    }
    hover = Math.abs(chart.xs[a] - x) <= Math.abs(chart.xs[b] - x) ? a : b;
  }
  const price = (v: number) => formatPrice(v * fiat.usd, fiat, locale);
  const fmtTick = (t: number) =>
    new Intl.DateTimeFormat(locale, opts.range === "24h" ? { hour: "2-digit", minute: "2-digit" } : opts.range === "7d" ? { weekday: "short", day: "numeric" } : { month: "short", year: "2-digit" }).format(new Date(t));
  const fmtFull = (t: number) => new Intl.DateTimeFormat(locale, opts.range === "1y" ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" }).format(new Date(t));
  const pct = (v: number) => `${v >= 0 ? "+" : ""}${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v)} %`;
  const label = { "24h": "24 h", "7d": "7 d", "1y": "1 y" } as const;
</script>

<section class="panel stack hist">
  <div class="controls">
    <label class="fld">Coin
      <select id="cry-c-coin" bind:value={opts.cCoin}>{#each market.coins as c (c.id)}<option value={c.id}>{c.symbol} · {c.name}</option>{/each}</select>
    </label>
    <label class="fld">Price in
      <select id="cry-c-fiat" bind:value={opts.cFiat}>{#each codes as c (c)}<option value={c}>{c} · {fiatName(c)}</option>{/each}</select>
    </label>
    <div class="seg" id="cry-range">
      {#each CHART_RANGES as r}<button data-range={r} class:on={opts.range === r} onclick={() => (opts.range = r)}>{label[r]}</button>{/each}
    </div>
    <button class="icon" id="cry-c-refresh" title="Download the latest chart" aria-label="Refresh chart" disabled={!online || phase === "loading"} onclick={() => load(true)}><Icon name="reset" /></button>
  </div>

  {#if !series.length || !chart}
    {#if phase === "error"}
      <p class="err" id="cry-c-error">✗ No price history{error ? `: ${error}` : "."} It is downloaded when you're online and kept for offline use.</p>
      <div><button class="outline" id="cry-c-retry" onclick={() => load(true)} disabled={!online}>Try again</button></div>
    {:else}
      <small id="cry-c-loading">{waiting ? `Too many requests. Trying again in ${waiting} s…` : "Loading the price history…"}</small>
    {/if}
  {:else}
    {#if error}<p class="warn" id="cry-c-warn">Couldn't update the chart: {error} Showing the saved copy from {fmtFull(data?.fetchedMs ?? 0)}.</p>{/if}
    {#if waiting}<small id="cry-c-wait">Too many requests. Trying again in {waiting} s…</small>{/if}
    <div class="stats" id="cry-c-stats" data-points={series.length} data-coin={coin?.id} data-range={opts.range} data-fetched={data?.fetchedMs}>
      <div class="stat"><b>{price(last!.v)}</b><small>{coin?.symbol} in {fiat.label} · {fmtFull(last!.t)}</small></div>
      <div class="stat"><b class:good={up} class:down={!up}>{pct(changePct)}</b><small>over {label[opts.range]}</small></div>
      <div class="stat"><b>{price(lo!.v)}</b><small>Low · {fmtTick(lo!.t)}</small></div>
      <div class="stat"><b>{price(hi!.v)}</b><small>High · {fmtTick(hi!.t)}</small></div>
    </div>
    <div class="chartbox" bind:clientWidth={width}>
      <svg id="cry-chart" viewBox="0 0 {box.w} {box.h}" width="100%" height={H} role="img" aria-label="{coin?.name} price in {fiat.label}, {label[opts.range]}"
        onpointermove={move} onpointerleave={() => (hover = null)}>
        {#each chart.yTicks as t}
          <line class="grid" x1={box.left} x2={box.w - box.right} y1={t.y} y2={t.y} />
          <text class="ylab" x={box.left - 6} y={t.y + 4}>{price(t.v)}</text>
        {/each}
        {#each chart.xTicks as t, i}
          <text class="xlab" x={t.x} y={box.h - 8} text-anchor={i === 0 ? "start" : i === chart.xTicks.length - 1 ? "end" : "middle"}>{fmtTick(t.t)}</text>
        {/each}
        <path class="area" d={chart.area} />
        <path class="line" d={chart.line} />
        {#if hover != null}
          <line class="cross" x1={chart.xs[hover]} x2={chart.xs[hover]} y1={box.top} y2={box.h - box.bottom} />
          <circle class="dot-h" cx={chart.xs[hover]} cy={chart.ys[hover]} r="4" />
        {/if}
      </svg>
      {#if hover != null}
        <div class="tip" id="cry-c-tip" style:left="{(chart.xs[hover] / box.w) * 100}%" class:flip={chart.xs[hover] > box.w * 0.7}>
          <b>{price(series[hover].v)}</b> {fiat.label}<br /><small>{fmtFull(series[hover].t)}</small>
        </div>
      {/if}
    </div>
  {/if}
</section>

<style>
  .controls { display: flex; flex-wrap: wrap; gap: var(--s) var(--m); align-items: end; }
  .fld { display: grid; gap: 4px; color: var(--muted); font-size: var(--sm); flex: 1 1 170px; min-width: 0; }
  .fld select { width: 100%; height: 34px; }
  .seg { flex: none; }
  .seg button { padding: 0 var(--m); }
  .stat b.down { color: var(--rose); }
  .chartbox { position: relative; width: 100%; min-width: 0; }
  svg { display: block; touch-action: none; }
  .grid { stroke: var(--line); stroke-width: 1; }
  .ylab, .xlab { fill: var(--muted); font-size: 11px; font-family: var(--font); }
  .ylab { text-anchor: end; }
  .area { fill: color-mix(in srgb, var(--accent) 12%, transparent); stroke: none; }
  .line { fill: none; stroke: var(--accent); stroke-width: 1.6; stroke-linejoin: round; }
  .cross { stroke: var(--edge); stroke-dasharray: 3 3; }
  .dot-h { fill: var(--base); stroke: var(--accent); stroke-width: 2; }
  .tip { position: absolute; top: 4px; transform: translateX(8px); background: var(--rail); border: 1px solid var(--edge); border-radius: var(--r); padding: 4px 8px; font-size: var(--sm); pointer-events: none; white-space: nowrap; }
  .tip.flip { transform: translateX(calc(-100% - 8px)); }
  small { white-space: normal; }
</style>
