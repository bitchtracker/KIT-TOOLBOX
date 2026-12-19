<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { toast } from "../../lib/state.svelte";
  import { copyText } from "../../lib/toolkit";

  const STORE = "kit.colors.v1";
  let hex = $state("#3fb68b");
  let input = $state("");
  function loadHistory(): string[] {
    try {
      const v = JSON.parse(localStorage.getItem(STORE) ?? "[]");
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  let history = $state<string[]>(loadHistory());
  const canEyedrop = typeof (window as any).EyeDropper === "function";

  // ---- conversions ----
  const clamp = (v: number, a = 0, b = 255) => Math.min(b, Math.max(a, v));
  const toRgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const toHex = (r: number, g: number, b: number) => "#" + [r, g, b].map((v) => Math.round(clamp(v)).toString(16).padStart(2, "0")).join("");
  function rgbToHsl(r: number, g: number, b: number) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
    if (mx === mn) return [0, 0, l * 100];
    const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s * 100, l * 100];
  }
  function hslToRgb(h: number, s: number, l: number) {
    s /= 100; l /= 100;
    const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return [f(0) * 255, f(8) * 255, f(4) * 255];
  }
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  function oklch(r: number, g: number, b: number) {
    const [R, G, B] = [lin(r), lin(g), lin(b)];
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return [L * 100, Math.hypot(a, bb), ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360];
  }
  /** Parse hex (#rgb, #rrggbb), rgb(), hsl() or a CSS color name via the browser. */
  function parse(t: string): string | null {
    const s = t.trim();
    if (/^#?[0-9a-f]{3}$/i.test(s)) return "#" + s.replace("#", "").split("").map((c) => c + c).join("").toLowerCase();
    if (/^#?[0-9a-f]{6}([0-9a-f]{2})?$/i.test(s)) return "#" + s.replace("#", "").slice(0, 6).toLowerCase();
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = "#010203";
    ctx.fillStyle = s;
    const v = String(ctx.fillStyle);
    if (v === "#010203" && !/^#?010203$/.test(s)) return null;
    if (v.startsWith("#")) return v;
    const m = v.match(/[\d.]+/g);
    return m ? toHex(+m[0], +m[1], +m[2]) : null;
  }
  $effect(() => {
    if (!input.trim()) return;
    const p = parse(input);
    if (p) hex = p;
  });

  const rgb = $derived(toRgb(hex));
  const hsl = $derived(rgbToHsl(rgb[0], rgb[1], rgb[2]));
  const ok = $derived(oklch(rgb[0], rgb[1], rgb[2]));
  const L = $derived(lum(rgb[0], rgb[1], rgb[2]));
  const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const vsWhite = $derived(ratio(L, 1));
  const vsBlack = $derived(ratio(L, 0));
  const cmyk = $derived.by(() => {
    const [r, g, b] = rgb.map((v) => v / 255);
    const k = 1 - Math.max(r, g, b);
    return k === 1 ? [0, 0, 0, 100] : [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k].map((v) => Math.round(v * 100));
  });
  const formats = $derived([
    ["HEX", hex.toUpperCase()],
    ["RGB", `rgb(${rgb.join(", ")})`],
    ["HSL", `hsl(${Math.round(hsl[0])}, ${Math.round(hsl[1])}%, ${Math.round(hsl[2])}%)`],
    ["OKLCH", `oklch(${ok[0].toFixed(1)}% ${ok[1].toFixed(3)} ${ok[2].toFixed(1)})`],
    ["CMYK", `${cmyk[0]}% ${cmyk[1]}% ${cmyk[2]}% ${cmyk[3]}%`],
    ["Integer", String(parseInt(hex.slice(1), 16))],
  ]);
  const shades = $derived([95, 85, 72, 60, 50, 40, 30, 20, 10].map((l) => toHex(...(hslToRgb(hsl[0], hsl[1], l) as [number, number, number]))));
  const harmony = $derived([
    ["Complement", [180]], ["Analogous", [-30, 30]], ["Triadic", [120, 240]], ["Split", [150, 210]],
  ].map(([n, offs]) => [n, (offs as number[]).map((d) => toHex(...(hslToRgb((hsl[0] + d + 360) % 360, hsl[1], hsl[2]) as [number, number, number])))] as [string, string[]]));
  const grade = (r: number) => (r >= 7 ? "AAA" : r >= 4.5 ? "AA" : r >= 3 ? "AA large" : "fail");

  function remember(h: string) {
    history = [h, ...history.filter((x) => x !== h)].slice(0, 16);
    localStorage.setItem(STORE, JSON.stringify(history));
  }
  async function pickScreen() {
    try {
      const r = await new (window as any).EyeDropper().open();
      hex = r.sRGBHex.startsWith("#") ? r.sRGBHex : parse(r.sRGBHex) ?? hex;
      input = "";
      remember(hex);
    } catch {
      /* cancelled */
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      {#if canEyedrop}<button class="primary" onclick={pickScreen}><Icon name="search" />Pick from screen</button>{/if}
      <input type="color" bind:value={hex} onchange={() => remember(hex)} aria-label="Color" />
      <div class="field" style="width: 240px"><input id="cp-input" bind:value={input} placeholder="#3fb68b, rgb(…), hsl(…), teal" spellcheck="false" /></div>
    </div>
    <button onclick={() => remember(hex)}>Save to history</button>
  </div>
  <div class="cols">
    <div class="swatch" style={`background:${hex}`}><span style={`color:${vsWhite > vsBlack ? "#fff" : "#000"}`}>{hex.toUpperCase()}</span></div>
    <div class="panel grow" style="gap: 0">
      {#each formats as [k, v]}
        <div class="line"><small style="width: 80px; flex: none">{k}</small><span class="grow mono" data-fmt={k}>{v}</span><button class="icon" aria-label={`Copy ${k}`} onclick={() => copyText(v, `${k} copied`)}><Icon name="copy" /></button></div>
      {/each}
    </div>
  </div>
  <div class="panel">
    <h2>Contrast (WCAG)</h2>
    <div class="flex" style="gap: var(--l); flex-wrap: wrap">
      <div class="ct" style={`background:${hex};color:#fff`}>White text <b data-contrast="white">{vsWhite.toFixed(2)}:1</b> <span class:err={grade(vsWhite) === "fail"}>{grade(vsWhite)}</span></div>
      <div class="ct" style={`background:${hex};color:#000`}>Black text <b data-contrast="black">{vsBlack.toFixed(2)}:1</b> <span class:err={grade(vsBlack) === "fail"}>{grade(vsBlack)}</span></div>
    </div>
  </div>
  <div class="panel">
    <h2>Shades</h2>
    <div class="row">{#each shades as s}<button class="chip" style={`background:${s}`} title={s} aria-label={s} onclick={() => { hex = s; input = ""; }}></button>{/each}</div>
    {#each harmony as [n, cs]}
      <div class="flex"><small style="width: 90px">{n}</small>{#each cs as s}<button class="chip sm" style={`background:${s}`} title={s} aria-label={s} onclick={() => { hex = s; input = ""; }}></button>{/each}</div>
    {/each}
  </div>
  {#if history.length}
    <div class="panel">
      <div class="between"><h2>History</h2><button onclick={() => { history = []; localStorage.removeItem(STORE); }}>Clear</button></div>
      <div class="row">{#each history as s}<button class="chip sm" style={`background:${s}`} title={s} aria-label={s} onclick={() => { hex = s; input = ""; }}></button>{/each}</div>
    </div>
  {/if}
</div>

<style>
  .cols { display: flex; gap: var(--l); align-items: stretch; }
  .swatch { width: 220px; min-height: 220px; flex: none; border-radius: var(--r); display: grid; place-items: end start; padding: var(--m); border: 1px solid var(--edge); }
  .swatch span { font-family: var(--mono); font-size: 18px; font-weight: 600; }
  .ct { padding: 10px 14px; border-radius: var(--r); display: flex; gap: 10px; align-items: baseline; border: 1px solid var(--edge); }
  .row { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { width: 44px; height: 32px; min-width: 0; padding: 0; border-radius: 6px; border: 1px solid var(--edge); }
  .chip.sm { width: 32px; height: 26px; }
  input[type="color"] { width: 44px; height: 34px; padding: 2px; background: var(--base); border: 1px solid var(--edge); border-radius: 6px; }
</style>
