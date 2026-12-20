<script lang="ts">
  import Icon from "../../../Icon.svelte";
  import { RANGES, buildChart, formatDate, formatRate, indexOnOrBefore, pairSeries, rangeStart, samplePoints, seriesStats, type Range, type RateDay } from "../../../../lib/currency";

  type HKind = "hist90" | "hist";
  interface Props {
    opts: { hFrom: string; hTo: string; range: Range };
    days: RateDay[];
    latest: RateDay;
    currencies: string[];
    locale: string;
    histState: Record<HKind, string>;
    histError: Record<HKind, string>;
    ensureHistory: (k: HKind) => Promise<void>;
  }
  let { opts = $bindable(), days, latest, currencies, locale, histState, histError, ensureHistory }: Props = $props();

  const names = $derived(new Intl.DisplayNames([locale], { type: "currency" }));
  const nameOf = (c: string) => {
    try {
      return names.of(c) ?? c;
    } catch {
      return c;
    }
  };
  const options = $derived([...new Set([...currencies, opts.hFrom, opts.hTo])].sort());

  const kind = $derived<HKind>(opts.range === "1M" ? "hist90" : "hist");
  $effect(() => {
    ensureHistory(kind);
  });
  const ready = $derived(histState[kind] === "ready" || histState.hist === "ready");
  const start = $derived(rangeStart(latest.date, opts.range));
  const series = $derived(ready ? pairSeries(days, opts.hFrom, opts.hTo, start, latest.date) : []);
  /** History starts later than the range (a young currency, or only the 90-day file is available). */
  const partial = $derived(series.length > 0 && series[0].date > addGrace(start));
  function addGrace(iso: string) {
    const i = indexOnOrBefore(days, iso);
    return i >= 0 && i + 1 < days.length ? days[i + 1].date : iso;
  }
  const stats = $derived(seriesStats(series));

  let width = $state(720);
  const H = 260;
  const box = $derived({ w: Math.max(320, width), h: H, left: 56, right: 14, top: 12, bottom: 26 });
  const shown = $derived(samplePoints(series, Math.max(60, Math.floor(box.w / 3))));
  const chart = $derived(buildChart(shown, box));
  let hover = $state<number | null>(null);

  function move(e: PointerEvent) {
    if (!chart) return;
    const svg = e.currentTarget as SVGSVGElement;
    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * box.w;
    let lo = 0, hi = chart.xs.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (chart.xs[mid] < x) lo = mid; else hi = mid;
    }
    hover = Math.abs(chart.xs[lo] - x) <= Math.abs(chart.xs[hi] - x) ? lo : hi;
  }

  const fmtTick = (iso: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...(opts.range === "1M" ? { day: "numeric", month: "short" } : opts.range === "1Y" ? { month: "short", year: "2-digit" } : { month: "short", year: "numeric" }) }).format(new Date(iso + "T00:00:00Z"));
  const pct = (v: number) => `${v >= 0 ? "+" : ""}${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v)} %`;
  const up = $derived((stats?.change ?? 0) >= 0);
</script>

<section class="panel stack hist">
  <div class="controls">
    <label class="fld">From
      <select id="cur-h-from" bind:value={opts.hFrom}>{#each options as c (c)}<option value={c}>{c} · {nameOf(c)}</option>{/each}</select>
    </label>
    <button class="icon" id="cur-h-swap" title="Swap currencies" aria-label="Swap currencies" onclick={() => ([opts.hFrom, opts.hTo] = [opts.hTo, opts.hFrom])}><Icon name="convert" /></button>
    <label class="fld">To
      <select id="cur-h-to" bind:value={opts.hTo}>{#each options as c (c)}<option value={c}>{c} · {nameOf(c)}</option>{/each}</select>
    </label>
    <div class="seg" id="cur-range">
      {#each RANGES as r}<button data-range={r} class:on={opts.range === r} onclick={() => (opts.range = r)}>{r === "1M" ? "1 M" : r === "1Y" ? "1 Y" : "5 Y"}</button>{/each}
    </div>
  </div>

  {#if !ready}
    {#if histState[kind] === "error"}
      <p class="err" id="cur-h-error">✗ The ECB history isn't available{histError[kind] ? `: ${histError[kind]}` : "."} It's downloaded once when you're online and then kept for offline use.</p>
      <div><button class="outline" id="cur-h-retry" onclick={() => ensureHistory(kind)}>Try again</button></div>
    {:else}
      <small id="cur-h-loading">{kind === "hist" ? "Loading the ECB history (the first download is several MB)…" : "Loading recent ECB history…"}</small>
    {/if}
  {:else if opts.hFrom === opts.hTo}
    <small>Pick two different currencies.</small>
  {:else if series.length < 2}
    <p class="warn" id="cur-h-empty">The ECB has no {opts.hFrom}/{opts.hTo} rates in this period.</p>
  {:else if stats && chart}
    {#if histError[kind]}<p class="warn">Couldn't update the history: {histError[kind]} Showing the saved copy.</p>{/if}
    <div class="stats" id="cur-h-stats" data-points={series.length} data-first={stats.first.date} data-last={stats.last.date}>
      <div class="stat"><b>{formatRate(stats.last.v, locale)}</b><small>1 {opts.hFrom} in {opts.hTo} · {formatDate(stats.last.date, locale)}</small></div>
      <div class="stat"><b class:good={up} class:down={!up}>{pct(stats.changePct)}</b><small>since {formatDate(stats.first.date, locale)}</small></div>
      <div class="stat"><b>{formatRate(stats.min.v, locale)}</b><small>Low · {formatDate(stats.min.date, locale)}</small></div>
      <div class="stat"><b>{formatRate(stats.max.v, locale)}</b><small>High · {formatDate(stats.max.date, locale)}</small></div>
    </div>
    <div class="chartbox" bind:clientWidth={width}>
      <svg id="cur-chart" viewBox="0 0 {box.w} {box.h}" width="100%" height={H} role="img" aria-label="{opts.hFrom} to {opts.hTo} rate, {opts.range}"
        onpointermove={move} onpointerleave={() => (hover = null)}>
        {#each chart.yTicks as t}
          <line class="grid" x1={box.left} x2={box.w - box.right} y1={t.y} y2={t.y} />
          <text class="ylab" x={box.left - 6} y={t.y + 4}>{formatRate(t.v, locale)}</text>
        {/each}
        {#each chart.xTicks as t, i}
          <text class="xlab" x={t.x} y={box.h - 8} text-anchor={i === 0 ? "start" : i === chart.xTicks.length - 1 ? "end" : "middle"}>{fmtTick(t.date)}</text>
        {/each}
        <path class="area" d={chart.area} />
        <path class="line" d={chart.line} />
        {#if hover != null}
          <line class="cross" x1={chart.xs[hover]} x2={chart.xs[hover]} y1={box.top} y2={box.h - box.bottom} />
          <circle class="dot-h" cx={chart.xs[hover]} cy={chart.ys[hover]} r="4" />
        {/if}
      </svg>
      {#if hover != null}
        <div class="tip" id="cur-h-tip" style:left="{(chart.xs[hover] / box.w) * 100}%" class:flip={chart.xs[hover] > box.w * 0.7}>
          <b>{formatRate(shown[hover].v, locale)}</b> {opts.hTo}<br /><small>{formatDate(shown[hover].date, locale, true)}</small>
        </div>
      {/if}
    </div>
    {#if partial}<small>History for this pair starts on {formatDate(series[0].date, locale)}.</small>{/if}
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
