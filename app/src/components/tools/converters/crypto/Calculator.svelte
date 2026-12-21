<script lang="ts">
  import Icon from "../../../Icon.svelte";
  import { copyText } from "../../../../lib/toolkit";
  import { CalcError, evaluate, formatUnit, type CalcResult, type Market } from "../../../../lib/crypto";

  interface Props {
    opts: { expr: string };
    market: Market;
    locale: string;
    decimalComma: boolean;
  }
  let { opts = $bindable(), market, locale, decimalComma }: Props = $props();

  const EXAMPLES = ["0.25 BTC in EUR", "100 EUR to ETH", "1500 sats + 2 USD in EUR", "1 ETH in BTC, USD, EUR", "2 × (0.1 BTC + 3 ETH) in USD", "50000 gwei in ETH"];

  const res = $derived.by((): { ok?: CalcResult; error?: string } => {
    if (!opts.expr.trim()) return {};
    try {
      return { ok: evaluate(opts.expr, market, { decimalComma }) };
    } catch (e) {
      return { error: e instanceof CalcError ? e.message : String(e) };
    }
  });
  const text = (r: CalcResult) => r.lines.map((l) => `${formatUnit(l.value, l.unit, locale)} ${l.unit.label}`).join(" = ");
</script>

<section class="panel stack calc">
  <label class="fld">Expression
    <input id="cry-expr" class="txt mono" bind:value={opts.expr} placeholder="0.25 BTC in EUR" autocomplete="off" spellcheck="false" />
  </label>
  {#if res.error}
    <p class="err" id="cry-calc-error">✗ {res.error}</p>
  {:else if res.ok}
    {#if res.ok.plain != null}
      <div class="result"><div class="big" id="cry-calc-result" data-value={res.ok.plain}>= <b>{new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }).format(res.ok.plain)}</b></div></div>
      <small>No unit in the expression, so this is a plain number. Add a coin or currency, e.g. "0.5 BTC in EUR".</small>
    {:else}
      <div class="lines" id="cry-calc-result" data-value={res.ok.lines[0]?.value} data-lines={res.ok.lines.length}>
        {#each res.ok.lines as l (l.unit.key)}
          <div class="result" data-unit={l.unit.label}>
            <div class="big">= <b>{formatUnit(l.value, l.unit, locale)}</b> <span>{l.unit.label}</span></div>
            <button class="icon" aria-label="Copy {l.unit.label} result" title="Copy" onclick={() => copyText(`${formatUnit(l.value, l.unit, locale)} ${l.unit.label}`, `Copied ${formatUnit(l.value, l.unit, locale)} ${l.unit.label}`)}><Icon name="copy" /></button>
          </div>
        {/each}
      </div>
      {#if res.ok.lines.length > 1}<button class="outline copyall" onclick={() => copyText(text(res.ok!), "Copied")}>Copy all</button>{/if}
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
    <li>Mix coins, smaller units and currencies freely: everything is added up in US dollars and converted into what comes after <code>in</code>, <code>to</code>, <code>as</code>, <code>=</code> or <code>→</code>. Without a target the result is in the first unit you used.</li>
    <li>Several targets: <code>1 ETH in BTC, USD and EUR</code>.</li>
    <li><code>+ - × / ( )</code> work as usual; <code>×</code>, <code>*</code> and <code>x</code> all multiply. Multiply or divide an amount by a plain number; dividing two amounts gives a ratio.</li>
    <li>Units: tickers (<code>BTC</code>), names (<code>bitcoin cash</code>), <code>sats</code>, <code>mBTC</code>, <code>µBTC</code>, <code>gwei</code>, <code>wei</code>, <code>lamports</code>, and currency codes or words (<code>EUR</code>, <code>dollars</code>). Symbols <code>$ € £ ¥ ₿ Ξ</code> work in front of a number.</li>
    <li>Numbers like <code>1,234.56</code>, <code>1.234,56</code> and <code>0,25</code> are understood{decimalComma ? " (with your locale, 1.234 means one thousand two hundred thirty-four)" : ""}.</li>
    <li>Only the coins in the list (top 100, your favourites and the ones you searched for) are known; search for others on the Convert tab first.</li>
  </ul>
</section>

<style>
  .fld { display: grid; gap: 4px; color: var(--muted); font-size: var(--sm); }
  .txt { height: 38px; padding: 0 12px; color: var(--ink); background: var(--base); border: 1px solid var(--edge); border-radius: 6px; font-size: 15px; width: 100%; }
  .txt:focus-visible { outline: none; border-color: var(--accent); }
  .lines { display: grid; gap: 2px; }
  .result { display: flex; align-items: center; gap: var(--s); flex-wrap: wrap; }
  .big { font-size: 22px; color: var(--muted); overflow-wrap: anywhere; min-width: 0; }
  .big b { font-size: 30px; font-weight: 600; color: var(--heading); font-variant-numeric: tabular-nums; }
  .copyall { justify-self: start; }
  .examples { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .examples button { height: 28px; font-size: var(--sm); font-weight: 400; font-family: var(--mono); }
  .help ul { margin: 0; padding-left: 18px; display: grid; gap: 4px; color: var(--muted); font-size: var(--sm); }
  code { font: 12px var(--mono); color: var(--ink); background: var(--base); border-radius: 4px; padding: 0 4px; }
  small { white-space: normal; overflow-wrap: anywhere; }
</style>
