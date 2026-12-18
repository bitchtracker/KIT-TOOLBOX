<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";

  let input = $state("");
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });

  /** Parse unix seconds/ms/µs/ns, ISO 8601, RFC 2822 and most date strings. */
  function parse(raw: string): { ms: number; how: string } | null {
    const t = raw.trim();
    if (!t) return null;
    if (/^-?\d+(\.\d+)?$/.test(t)) {
      const n = Number(t);
      const a = Math.abs(n);
      if (a < 1e11) return { ms: n * 1000, how: "Unix seconds" };
      if (a < 1e14) return { ms: n, how: "Unix milliseconds" };
      if (a < 1e17) return { ms: n / 1000, how: "Unix microseconds" };
      return { ms: n / 1e6, how: "Unix nanoseconds" };
    }
    const m = /^\/Date\((-?\d+)\)\/$/.exec(t);
    if (m) return { ms: Number(m[1]), how: ".NET JSON date" };
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return { ms: new Date(t + "T00:00:00").getTime(), how: "Date (local midnight)" };
    const d = Date.parse(t);
    if (!Number.isNaN(d)) return { ms: d, how: /Z$|[+-]\d{2}:?\d{2}$/.test(t) ? "Date with time zone" : "Date (local time)" };
    return null;
  }
  const parsed = $derived(parse(input));
  const ms = $derived(parsed?.ms ?? now);
  const d = $derived(new Date(ms));
  const valid = $derived(!Number.isNaN(d.getTime()));

  const rel = (t: number) => {
    const s = Math.round((t - now) / 1000);
    const a = Math.abs(s);
    const units: [number, Intl.RelativeTimeFormatUnit][] = [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
    const [div, unit] = units.find(([u]) => a >= u) ?? [1, "second"];
    return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(Math.round(s / div), unit);
  };
  const pad = (n: number) => String(n).padStart(2, "0");
  const localIso = (x: Date) => {
    const o = -x.getTimezoneOffset();
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}:${pad(x.getSeconds())}${o >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(o) / 60))}:${pad(Math.abs(o) % 60)}`;
  };
  const isoWeek = (x: Date) => {
    const t = new Date(Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()));
    const day = t.getUTCDay() || 7;
    t.setUTCDate(t.getUTCDate() + 4 - day);
    const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
    return Math.ceil(((t.getTime() - y0.getTime()) / 86400000 + 1) / 7);
  };
  const rows = $derived(
    valid
      ? [
          ["Unix seconds", String(Math.floor(ms / 1000))],
          ["Unix milliseconds", String(Math.round(ms))],
          ["ISO 8601 (UTC)", d.toISOString()],
          ["ISO 8601 (local)", localIso(d)],
          ["Local", d.toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" })],
          ["UTC", d.toUTCString()],
          ["Relative", rel(ms)],
          ["Day of year / week", `Day ${Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 0)) / 86400000)}, ISO week ${isoWeek(d)}`],
        ]
      : [],
  );
  let picker = $state("");
  $effect(() => {
    if (picker) input = String(Math.floor(new Date(picker).getTime() / 1000));
  });
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="field grow" style="max-width: 560px"><input id="ts-input" bind:value={input} placeholder="Unix timestamp or a date, e.g. 1766000000 or 2026-12-18 14:30" spellcheck="false" /></div>
    <div class="flex">
      <input type="datetime-local" bind:value={picker} aria-label="Pick a date" />
      <button onclick={() => (input = String(Math.floor(Date.now() / 1000)))}>Now</button>
      {#if input}<button onclick={() => (input = "")}>Clear</button>{/if}
    </div>
  </div>
  {#if input && !parsed}<p class="err">✗ Not a timestamp or date I can read.</p>{/if}
  <small>{parsed ? `Read as: ${parsed.how}` : "Showing the current time (live). Type a value to convert it."}</small>
  <div class="panel">
    {#each rows as [k, v]}
      <div class="line"><small style="width: 170px; flex: none">{k}</small><span class="grow cut mono" data-row={k}>{v}</span><button class="icon" aria-label={`Copy ${k}`} onclick={() => copyText(v)}><Icon name="copy" /></button></div>
    {/each}
  </div>
</div>
