<script lang="ts">
  import Icon from "../../../Icon.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { CalcError, NAMES, SYMBOLS, crossRate, evaluate, formatAmount, formatRate, type CalcResult, type RateDay } from "../../../../lib/currency";

  interface Props {
    opts: { expr: string; from: string };
    latest: RateDay;
    locale: string;
    decimalComma: boolean;
  }
  let { opts = $bindable(), latest, locale, decimalComma }: Props = $props();

  const EXAMPLES = ["120 USD + 45 EUR in GBP", "19.99 × 3 USD to EUR", "€100 + 19 % VAT", "250 CHF - 10% in JPY", "(2 × 4,50 €) + £3 in USD", "$1,299 / 12"];

  const res = $derived.by((): { ok?: CalcResult; error?: string } => {
    if (!opts.expr.trim()) return {};
    try {
      return { ok: evaluate(opts.expr, { day: latest, defaultCurrency: opts.from, decimalComma }) };
    } catch (e) {
      return { error: e instanceof CalcError ? e.message : String(e) };
    }
  });
  const text = $derived(
    res.ok ? (res.ok.currency ? `${formatAmount(res.ok.value, res.ok.currency, locale)} ${res.ok.currency}` : new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }).format(res.ok.value)) : "",
  );
  const rates = $derived.by(() => {
    const r = res.ok;
    if (!r?.currency) return [];
    return r.used.filter((c) => c !== r.currency).map((c) => ({ c, r: crossRate(latest, c, r.currency!) }));
  });
  const symbolList = SYMBOLS.map(([s, c]) => `${s} = ${c}`).join(" · ");
  const nameList = [...new Set(Object.entries(NAMES).map(([w, c]) => `${w.replace(/s$/, "")} = ${c}`))].join(" · ");
</script>

<section class="panel stack calc">
  <label class="fld">Expression
    <input id="cur-expr" class="txt mono" bind:value={opts.expr} placeholder="120 USD + 45 EUR in GBP" autocomplete="off" spellcheck="false" />
  </label>
  {#if res.error}
    <p class="err" id="cur-calc-error">✗ {res.error}</p>
  {:else if res.ok}
    <div class="result">
      <div class="big" id="cur-calc-result" data-value={res.ok.value} data-currency={res.ok.currency ?? ""}>= <b>{text}</b></div>
      <button class="icon" aria-label="Copy result" title="Copy result" onclick={() => copyText(text, `Copied ${text}`)}><Icon name="copy" /></button>
    </div>
    {#if !res.ok.currency}<small>No currency in the expression, so this is a plain number. Add a code or symbol, or "in EUR".</small>{/if}
    {#if rates.length}
      <small id="cur-calc-rates">Rates of {latest.date}: {rates.map((x) => `1 ${x.c} = ${x.r == null ? "—" : formatRate(x.r, locale)} ${res.ok?.currency}`).join(" · ")}</small>
    {/if}
  {/if}
  <div class="examples">
    <small>Try:</small>
    {#each EXAMPLES as ex}<button class="outline" data-example={ex} onclick={() => (opts.expr = ex)}>{ex}</button>{/each}
  </div>
</section>

<section class="panel stack help">
  <b>How it works</b>
  <ul>
    <li>Mix currencies freely: amounts are converted to the currency of the first amount, or to the one after <code>in</code>, <code>to</code>, <code>as</code>, <code>=</code> or <code>→</code>.</li>
    <li><code>+ - × / ( )</code> work as usual; <code>×</code>, <code>*</code> and <code>x</code> all multiply.</li>
    <li>Percentages: <code>+ 19 %</code> adds 19 % of the left side, <code>- 10%</code> takes 10 % off, <code>× 15%</code> is 15 % of it. A word after the % is a label (<code>+ 19 % VAT</code>).</li>
    <li>Numbers: <code>1,234.56</code>, <code>1.234,56</code> and decimal commas like <code>4,50</code> are understood{decimalComma ? " (with your locale, 1.234 means one thousand two hundred thirty-four)" : ""}.</li>
    <li>A number without a currency takes the converter's "From" currency ({opts.from}) when you add a target.</li>
    <li>Symbols: {symbolList}. "kr" and "Fr." are ambiguous; type the code (SEK, NOK, DKK, ISK, CHF).</li>
    <li>Words: {nameList}.</li>
  </ul>
</section>

<style>
  .fld { display: grid; gap: 4px; color: var(--muted); font-size: var(--sm); }
  .txt { height: 38px; padding: 0 12px; color: var(--ink); background: var(--base); border: 1px solid var(--edge); border-radius: 6px; font-size: 15px; width: 100%; }
  .txt:focus-visible { outline: none; border-color: var(--accent); }
  .result { display: flex; align-items: center; gap: var(--s); flex-wrap: wrap; }
  .big { font-size: 22px; color: var(--muted); overflow-wrap: anywhere; min-width: 0; }
  .big b { font-size: 30px; font-weight: 600; color: var(--heading); font-variant-numeric: tabular-nums; }
  .examples { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .examples button { height: 28px; font-size: var(--sm); font-weight: 400; font-family: var(--mono); }
  .help ul { margin: 0; padding-left: 18px; display: grid; gap: 4px; color: var(--muted); font-size: var(--sm); }
  code { font: 12px var(--mono); color: var(--ink); background: var(--base); border-radius: 4px; padding: 0 4px; }
  small { white-space: normal; overflow-wrap: anywhere; }
</style>
