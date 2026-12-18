<script lang="ts">
  import cronstrue from "cronstrue/i18n";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";
  import { parseCron, nextRuns, describeValues, PRESETS } from "../../lib/cron";

  let expr = $state("*/15 9-17 * * 1-5");
  let lang = $state<"en" | "de">("en");
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 20000);
    return () => clearInterval(t);
  });

  const parsed = $derived(parseCron(expr));
  const description = $derived.by(() => {
    if (!parsed.ok) return "";
    if (parsed.reboot) return lang === "de" ? "Beim Systemstart" : "At system startup";
    try {
      return cronstrue.toString(parsed.normalized, { locale: lang, use24HourTimeFormat: true, throwExceptionOnParseError: true, verbose: false });
    } catch (e) {
      return String(e);
    }
  });
  const runs = $derived(parsed.ok ? nextRuns(parsed, new Date(now), 10) : []);

  const fmtDate = (d: Date) =>
    d.toLocaleString(lang === "de" ? "de-DE" : "en-GB", { weekday: "short", year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: parsed.ok && !parsed.reboot && parsed.hasSeconds ? "2-digit" : undefined, hour12: false });
  const rel = (t: number) => {
    const s = Math.round((t - now) / 1000);
    const units: [number, Intl.RelativeTimeFormatUnit][] = [[86400 * 365, "year"], [86400 * 30, "month"], [86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
    const [div, unit] = units.find(([u]) => s >= u) ?? [1, "second"];
    return new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(Math.round(s / div), unit);
  };
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="field grow" style="max-width: 560px"><input id="cron-input" class="mono" bind:value={expr} placeholder="*/5 * * * *  or  @daily" spellcheck="false" autocomplete="off" /></div>
    <div class="flex">
      <div class="seg">
        <button class:on={lang === "en"} onclick={() => (lang = "en")}>English</button>
        <button class:on={lang === "de"} onclick={() => (lang = "de")}>Deutsch</button>
      </div>
      <button disabled={!expr.trim()} onclick={() => copyText(expr.trim())}><Icon name="copy" />Copy</button>
    </div>
  </div>
  <div class="inline-opts">
    {#each PRESETS as p}<button data-expr={p.expr} class:on={expr.trim() === p.expr} onclick={() => (expr = p.expr)}>{p.label}</button>{/each}
  </div>
  {#if !parsed.ok}
    <p class="err" id="cron-error">✗ {parsed.error}</p>
  {:else}
    <p class="desc" id="cron-desc">{description}</p>
    {#if !parsed.reboot}
      <table class="data" id="cron-fields">
        <thead><tr><th>Field</th><th>Value</th><th>Means</th></tr></thead>
        <tbody>
          {#each parsed.fields as f, i}
            {#if i > 0 || parsed.hasSeconds}
              <tr><td>{f.name}</td><td class="mono">{f.raw}</td><td>{describeValues(f)}</td></tr>
            {/if}
          {/each}
        </tbody>
      </table>
      {#if !parsed.fields[3].star && !parsed.fields[5].star}
        <small class="warn">Both day fields are set: runs when <b>either</b> the day of month or the weekday matches.</small>
      {/if}
      <div>
        <small>Next 10 runs (local time)</small>
        {#if runs.length}
          <ol id="cron-runs" class="runs mono">
            {#each runs as r}<li><span>{fmtDate(r)}</span><small>{rel(r.getTime())}</small></li>{/each}
          </ol>
        {:else}
          <p class="warn">Never runs: no date matches this expression.</p>
        {/if}
      </div>
    {:else}
      <small>@reboot runs once when the cron daemon starts, so there are no scheduled times.</small>
    {/if}
  {/if}
  <small class="hint">Fields: [second] minute hour day-of-month month day-of-week · lists 1,2 · ranges 1-5 · steps */15 · names JAN, MON · 0 and 7 = Sunday</small>
</div>

<style>
  .desc { font-size: var(--label); color: var(--heading); margin: 0; }
  .runs { margin: var(--s) 0 0; padding-left: 28px; display: grid; gap: 4px; }
  .runs li span { display: inline-block; min-width: 260px; }
  .runs li small { color: var(--muted); font-family: var(--font); }
  .inline-opts button.on { border-color: var(--accent); color: var(--accent); }
</style>
