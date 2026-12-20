<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, reveal } from "../../lib/backend";
  import { copyText } from "../../lib/toolkit";
  import { saveCanvas } from "../../lib/imaging";
  import { toast } from "../../lib/state.svelte";
  import {
    apcaContrast, canvasStops, contrastRatio, conversions, gradientCss, harmony, linearGradientLine, parseColor, shades, tints, toHex, wcagGrades,
    HARMONIES, type Gradient, type GradientStop, type Harmony, type RGBA,
  } from "../../lib/colors";

  type Parsed = { color: RGBA | null; error: string };
  const safeParse = (s: string): Parsed => {
    try {
      return { color: parseColor(s), error: "" };
    } catch (e) {
      return { color: null, error: (e as Error).message };
    }
  };

  // ---- main color
  let text = $state("#3b82f6");
  const main = $derived(safeParse(text));
  let last = $state<RGBA>(parseColor("#3b82f6")); // keep the last valid color so sections don't flicker while typing
  $effect(() => {
    if (main.color) last = main.color;
  });
  const color = $derived(main.color ?? last);
  const hex6 = $derived(toHex({ ...color, alpha: 1 }));
  const convs = $derived(conversions(color));

  // ---- contrast
  let fgText = $state("");
  let bgText = $state("#ffffff");
  const fg = $derived(fgText.trim() ? safeParse(fgText) : { color, error: "" });
  const bg = $derived(safeParse(bgText));
  const contrast = $derived.by(() => {
    if (!fg.color || !bg.color) return null;
    const ratio = contrastRatio(fg.color, bg.color);
    return { ratio, grades: wcagGrades(ratio), apca: apcaContrast(fg.color, bg.color), fgCss: toHex(fg.color), bgCss: toHex(bg.color) };
  });
  function swapContrast() {
    const f = fgText.trim() || toHex(color);
    fgText = bgText;
    bgText = f;
  }

  // ---- palette
  const tintList = $derived(tints(color));
  const shadeList = $derived(shades(color));
  const harmonies = $derived(Object.keys(HARMONIES).map((k) => ({ name: k as Harmony, colors: harmony(color, k as Harmony) })));

  // ---- gradient
  let gType = $state<"linear" | "radial">("linear");
  let gAngle = $state(90);
  let gSpace = $state<"oklch" | "srgb">("oklch");
  let stops = $state<GradientStop[]>([
    { color: "#3b82f6", pos: 0 },
    { color: "#f59e0b", pos: 100 },
  ]);
  const gradient = $derived<Gradient>({ type: gType, angle: gAngle, space: gSpace, stops });
  const stopErrors = $derived(stops.map((s) => safeParse(s.color).error));
  const gradError = $derived(stopErrors.find(Boolean) ?? "");
  const gradCssText = $derived(gradError ? "" : gradientCss(gradient));
  function addStop() {
    if (stops.length >= 5) return;
    const sorted = [...stops].sort((a, b) => a.pos - b.pos);
    let gap = 0, at = 50;
    for (let i = 0; i < sorted.length - 1; i++) {
      const g = sorted[i + 1].pos - sorted[i].pos;
      if (g > gap) {
        gap = g;
        at = Math.round((sorted[i + 1].pos + sorted[i].pos) / 2);
      }
    }
    stops.push({ color: toHex(color), pos: at });
  }
  function hexOrBlack(s: string) {
    const p = safeParse(s);
    return p.color ? toHex({ ...p.color, alpha: 1 }) : "#000000";
  }
  async function exportPng() {
    try {
      const W = 1920, H = 1080;
      const c = document.createElement("canvas");
      c.width = W;
      c.height = H;
      const ctx = c.getContext("2d")!;
      const grad = gType === "linear" ? ctx.createLinearGradient(...linearGradientLine(gAngle, W, H)) : ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.hypot(W / 2, H / 2));
      for (const s of canvasStops(gradient)) grad.addColorStop(Math.min(1, Math.max(0, s.offset)), s.color);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
      const p = await saveCanvas(c, `gradient-${gType}`, "png");
      toast(`Saved ${baseName(p)}`);
      await reveal(p);
    } catch (e) {
      toast(`Couldn't export: ${(e as Error).message ?? e}`);
    }
  }
  // Color Picker's screen eyedropper and history (stored under the old key so existing history carries over).
  const STORE = "kit.colors.v1";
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
  function remember(h: string) {
    history = [h, ...history.filter((x) => x !== h)].slice(0, 16);
    localStorage.setItem(STORE, JSON.stringify(history));
  }
  async function pickScreen() {
    try {
      const r = await new (window as any).EyeDropper().open();
      const h = String(r.sRGBHex).toLowerCase();
      text = h;
      remember(h);
    } catch {
      /* cancelled */
    }
  }
  function clearHistory() {
    history = [];
    localStorage.removeItem(STORE);
  }
  const copyHex = (h: string) => copyText(h, `Copied ${h}`);
  const fmt = (n: number, d = 2) => (Math.round(n * 10 ** d) / 10 ** d).toString();
</script>

<ToolHeader />
<div class="pad ttool ct">
  <div class="bar">
    <div class="flex pick">
      {#if canEyedrop}<button class="primary" id="ct-eyedrop" onclick={pickScreen}><Icon name="search" />Pick from screen</button>{/if}
      <input type="color" aria-label="Pick a color" value={hex6} oninput={(e) => (text = (e.currentTarget as HTMLInputElement).value)} onchange={(e) => remember(e.currentTarget.value)} />
      <input id="ct-input" class="txt" type="text" bind:value={text} spellcheck="false" placeholder="#3b82f6, rgb(), hsl(), oklch(), rebeccapurple…" />
    </div>
    <div class="flex">
      <button onclick={() => remember(hex6)}>Save to history</button>
      <button onclick={() => copyText(toHex(color))}><Icon name="copy" />Copy hex</button>
    </div>
  </div>
  {#if main.error}<p class="err" id="ct-error">✗ {main.error}</p>{/if}

  <div class="top">
    <div class="big checker"><div style:background={toHex(color)}></div></div>
    <div class="convs" id="ct-conversions">
      {#each convs as c}
        <div class="conv">
          <small>{c.label}</small>
          <code data-label={c.label} title={c.value}>{c.value}</code>
          <button class="icon" aria-label="Copy {c.label}" title="Copy" onclick={() => copyText(c.value, `Copied ${c.value}`)}><Icon name="copy" /></button>
        </div>
      {/each}
    </div>
  </div>

  <h2>Contrast</h2>
  <div class="contrast">
    <div class="cfields">
      <label>Text <input id="ct-fg" class="txt" type="text" bind:value={fgText} placeholder={toHex(color)} spellcheck="false" /></label>
      <button class="icon" title="Swap text and background" aria-label="Swap" onclick={swapContrast}><Icon name="convert" /></button>
      <label>Background <input id="ct-bg" class="txt" type="text" bind:value={bgText} spellcheck="false" /></label>
    </div>
    {#if fg.error || bg.error}<p class="err">✗ {fg.error || bg.error}</p>{/if}
    {#if contrast}
      <div class="cgrid">
        <div class="preview checker">
          <div style:background={contrast.bgCss} style:color={contrast.fgCss}>
            <p class="large">Large text 24px</p>
            <p>Normal text — The quick brown fox jumps over the lazy dog.</p>
            <span class="ui" style:border-color={contrast.fgCss}>Button</span>
          </div>
        </div>
        <div class="grades">
          <div class="ratio"><b id="ct-ratio">{fmt(contrast.ratio)}:1</b><small>WCAG 2.x contrast</small></div>
          <table class="data">
            <tbody>
              <tr><td>Normal text</td><td class:good={contrast.grades.aaNormal} class:bad={!contrast.grades.aaNormal}>AA {contrast.grades.aaNormal ? "✓" : "✗"}</td><td class:good={contrast.grades.aaaNormal} class:bad={!contrast.grades.aaaNormal}>AAA {contrast.grades.aaaNormal ? "✓" : "✗"}</td></tr>
              <tr><td>Large text</td><td class:good={contrast.grades.aaLarge} class:bad={!contrast.grades.aaLarge}>AA {contrast.grades.aaLarge ? "✓" : "✗"}</td><td class:good={contrast.grades.aaaLarge} class:bad={!contrast.grades.aaaLarge}>AAA {contrast.grades.aaaLarge ? "✓" : "✗"}</td></tr>
              <tr><td>UI components</td><td class:good={contrast.grades.ui} class:bad={!contrast.grades.ui}>AA {contrast.grades.ui ? "✓" : "✗"}</td><td></td></tr>
            </tbody>
          </table>
          <small class="apca" title="APCA (WCAG 3 draft) lightness contrast. |Lc| 75+ body text, 60+ large text, 45+ headlines, 30+ UI.">APCA Lc <b id="ct-apca">{fmt(contrast.apca, 1)}</b></small>
        </div>
      </div>
    {/if}
  </div>

  <h2>Palette</h2>
  <div class="pal">
    <div class="row"><small>Tints</small><div class="sw">{#each tintList as h}<button class="chip" style:background={h} title="{h} — click to copy" aria-label="Copy {h}" onclick={() => copyHex(h)}></button>{/each}</div></div>
    <div class="row"><small>Shades</small><div class="sw">{#each shadeList as h}<button class="chip" style:background={h} title="{h} — click to copy" aria-label="Copy {h}" onclick={() => copyHex(h)}></button>{/each}</div></div>
    {#each harmonies as hm}
      <div class="row"><small>{hm.name[0].toUpperCase() + hm.name.slice(1)}</small><div class="sw">{#each hm.colors as h}<button class="chip wide" style:background={h} title="{h} — click to copy" onclick={() => copyHex(h)}><span style:color={contrastRatio(parseColor(h), parseColor("#000")) > 7 ? "#000" : "#fff"}>{h}</span></button>{/each}</div></div>
    {/each}
  </div>

  {#if history.length}
    <h2>History</h2>
    <div class="hist">
      {#each history as h}<button class="chip sm" style:background={h} title={h} aria-label={h} onclick={() => (text = h)}></button>{/each}
      <button class="outline" id="ct-history-clear" onclick={clearHistory}>Clear history</button>
    </div>
  {/if}

  <h2>Gradient</h2>
  <div class="grad">
    <div class="inline-opts">
      <div class="seg">
        <button class:on={gType === "linear"} onclick={() => (gType = "linear")}>Linear</button>
        <button class:on={gType === "radial"} onclick={() => (gType = "radial")}>Radial</button>
      </div>
      {#if gType === "linear"}<label>Angle <input type="range" min="0" max="360" bind:value={gAngle} /> <input type="number" min="0" max="360" bind:value={gAngle} />°</label>{/if}
      <label>Interpolation <select bind:value={gSpace}><option value="oklch">OKLCH (vivid)</option><option value="srgb">sRGB (classic)</option></select></label>
    </div>
    <div class="stops">
      {#each stops as s, i}
        <div class="stop">
          <input type="color" aria-label="Stop {i + 1} color" value={hexOrBlack(s.color)} oninput={(e) => (s.color = (e.currentTarget as HTMLInputElement).value)} />
          <input class="txt" type="text" bind:value={s.color} spellcheck="false" class:invalid={!!stopErrors[i]} />
          <input type="number" min="0" max="100" bind:value={s.pos} aria-label="Stop {i + 1} position" />%
          <button class="icon" aria-label="Remove stop" title="Remove stop" disabled={stops.length <= 2} onclick={() => stops.splice(i, 1)}><Icon name="x" /></button>
        </div>
      {/each}
      <button disabled={stops.length >= 5} onclick={addStop}>+ Add stop</button>
    </div>
    {#if gradError}<p class="err">✗ {gradError}</p>{/if}
    <div class="gprev checker"><div id="ct-gradient" style:background={gradCssText || "transparent"}></div></div>
    <div class="flex gcode">
      <code id="ct-gradient-css">background: {gradCssText};</code>
      <button disabled={!gradCssText} onclick={() => copyText(`background: ${gradCssText};`)}><Icon name="copy" />Copy CSS</button>
      <button class="primary" disabled={!gradCssText} onclick={exportPng}>Export PNG 1920×1080</button>
    </div>
  </div>
</div>

<style>
  .ct h2 { font-size: var(--label); font-weight: 500; color: var(--heading); margin: var(--s) 0 0; }
  .pick { flex: 1; min-width: 280px; }
  .txt { height: var(--ctl); padding: 0 10px; color: var(--ink); background: var(--base); border: 1px solid var(--edge); border-radius: 6px; font: 13px var(--mono); }
  .txt:focus-visible { outline: none; border-color: var(--accent); }
  .txt.invalid { border-color: var(--rose); }
  .pick .txt { flex: 1; max-width: 460px; }
  input[type="color"] { flex: none; width: 44px; height: 34px; padding: 2px; background: var(--base); border: 1px solid var(--edge); border-radius: 6px; }
  .checker { background: repeating-conic-gradient(#555 0 25%, #333 0 50%) 0 0 / 14px 14px; border-radius: var(--lg); overflow: hidden; border: 1px solid var(--edge); }
  .checker > div { width: 100%; height: 100%; }
  .top { display: grid; grid-template-columns: minmax(160px, 240px) 1fr; gap: var(--l); }
  .big { min-height: 180px; }
  .convs { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 6px; align-content: start; }
  .conv { display: grid; grid-template-columns: 92px minmax(0, 1fr) auto; align-items: center; gap: var(--s); background: var(--panel); border: 1px solid var(--line); border-radius: var(--r); padding: 4px 4px 4px 10px; }
  .conv small { color: var(--muted); }
  code { font: 13px var(--mono); color: var(--ink); user-select: all; word-break: break-all; }
  .conv code { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; word-break: normal; }
  .contrast, .grad, .pal { display: grid; gap: var(--m); }
  .cfields { display: flex; flex-wrap: wrap; gap: var(--s); align-items: center; }
  .cfields label { display: flex; gap: 6px; align-items: center; color: var(--muted); font-size: var(--sm); }
  .cfields .txt { width: 200px; }
  .cgrid { display: grid; grid-template-columns: 1fr minmax(260px, 340px); gap: var(--l); }
  .preview > div { padding: var(--l) var(--xl); display: grid; gap: var(--s); align-content: center; min-height: 150px; }
  .preview p { margin: 0; font-size: 14px; }
  .preview .large { font-size: 24px; }
  .preview .ui { justify-self: start; border: 2px solid; border-radius: 6px; padding: 4px 12px; font-size: 13px; }
  .grades { display: grid; gap: var(--s); align-content: start; }
  .ratio { display: flex; align-items: baseline; gap: var(--s); }
  .ratio b { font-size: 30px; font-weight: 600; color: var(--heading); font-variant-numeric: tabular-nums; }
  .ratio small, .apca { color: var(--muted); }
  td.good { color: var(--accent); }
  td.bad { color: var(--rose); }
  .row { display: grid; grid-template-columns: 150px 1fr; align-items: center; gap: var(--m); }
  .row small { color: var(--muted); }
  .sw { display: flex; gap: 4px; flex-wrap: wrap; }
  .hist { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .chip { width: 40px; height: var(--ctl); padding: 0; border-radius: 6px; border: 1px solid #fff2; min-width: 0; }
  .chip.wide { width: 96px; font: 11px var(--mono); display: grid; place-items: center; }
  .chip:hover { outline: 1px solid var(--ink); outline-offset: 1px; }
  .stops { display: flex; flex-wrap: wrap; gap: var(--s); align-items: center; }
  .stop { display: flex; gap: 6px; align-items: center; color: var(--muted); font-size: var(--sm); background: var(--panel); border: 1px solid var(--line); border-radius: var(--r); padding: 4px; }
  .stop .txt { width: 150px; }
  .stop input[type="number"], .inline-opts input[type="number"] { width: 64px; height: var(--ctl); padding: 0 6px; color: var(--ink); background: var(--base); border: 1px solid var(--edge); border-radius: 6px; }
  .gprev { height: 200px; flex: none; }
  .gcode { flex-wrap: wrap; gap: var(--s); }
  .gcode code { flex: 1; min-width: 260px; background: var(--rail); border-radius: var(--r); padding: 8px 10px; }
  @media (max-width: 860px) {
    .top, .cgrid { grid-template-columns: 1fr; }
  }
</style>
