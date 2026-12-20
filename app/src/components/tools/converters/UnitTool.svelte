<script lang="ts">
  import { untrack } from "svelte";
  import Icon from "../../Icon.svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import { copyText } from "../../../lib/toolkit";
  import { saveSettings, settings } from "../../../lib/state.svelte";
  import { convertAll, convertUnit, catById, displayNum, formatNum, INGREDIENTS, parseNumber, parseQuery, UNIT_CATS, type Category, type Unit } from "../../../lib/units";

  const KEY = "unit-converter";
  const saved: Record<string, any> = settings.toolOptions[KEY] ?? {};
  const validCat = (id: unknown) => (typeof id === "string" && catById(id) ? id : "");
  const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

  const initCat = validCat(saved.fav) || validCat(saved.cat) || "length";
  let favCat = $state(validCat(saved.fav));
  let catId = $state(initCat);
  let sig = $state(clamp(saved.sig, 1, 15, 6));
  let dpi = $state(clamp(saved.dpi, 1, 2400, 96));
  let fontPx = $state(clamp(saved.fontPx, 1, 200, 16));
  let ingredient = $state(INGREDIENTS.some((x) => x.id === saved.ingredient) ? (saved.ingredient as string) : "water");
  let pairs = $state<Record<string, [string, string]>>(saved.pairs && typeof saved.pairs === "object" ? { ...saved.pairs } : {});

  const cat = $derived(catById(catId) as Category);
  const pairFor = (c: Category): [string, string] => {
    const p = pairs[c.id];
    return p && c.units.some((x) => x.id === p[0]) && c.units.some((x) => x.id === p[1]) ? p : [c.from, c.to];
  };
  const initPair = pairFor(catById(initCat) as Category);
  let fromId = $state(initPair[0]);
  let toId = $state(initPair[1]);
  let valueText = $state("1");
  let query = $state("");
  let queryError = $state("");
  let queryNote = $state("");

  const from = $derived(cat.units.find((x) => x.id === fromId) ?? cat.units[0]);
  const to = $derived(cat.units.find((x) => x.id === toId) ?? cat.units[1] ?? cat.units[0]);
  // Number inputs give null while empty: fall back to the defaults instead of dividing by zero.
  const ctx = $derived({ dpi: dpi > 0 ? dpi : 96, fontPx: fontPx > 0 ? fontPx : 16, ingredient });
  const digits = $derived(clamp(sig, 1, 15, 6));
  const value = $derived(parseNumber(valueText));
  const main = $derived.by((): { v: number | null; error: string } => {
    if (!valueText.trim()) return { v: null, error: "" };
    if (Number.isNaN(value)) return { v: null, error: "Not a number." };
    try {
      return { v: convertUnit(value, cat, from, to, ctx), error: "" };
    } catch (e) {
      return { v: null, error: (e as Error).message };
    }
  });
  const rows = $derived(Number.isNaN(value) ? [] : convertAll(value, catId, from.id, ctx));
  const groups = $derived.by(() => {
    const out: { name: string; rows: typeof rows }[] = [];
    for (const r of rows) {
      const name = r.unit.group ?? "";
      const last = out[out.length - 1];
      if (last && last.name === name) last.rows.push(r);
      else out.push({ name, rows: [r] });
    }
    return out;
  });
  const unitGroups = $derived.by(() => {
    const out: { name: string; units: Unit[] }[] = [];
    for (const x of cat.units) {
      const last = out[out.length - 1];
      if (last && last.name === (x.group ?? "")) last.units.push(x);
      else out.push({ name: x.group ?? "", units: [x] });
    }
    return out;
  });

  $effect(() => {
    const opts = { sig: digits, cat: catId, fav: favCat, dpi: ctx.dpi, fontPx: ctx.fontPx, ingredient, pairs: $state.snapshot(pairs) };
    untrack(() => {
      settings.toolOptions[KEY] = opts;
      saveSettings();
    });
  });

  function rememberPair() {
    pairs[catId] = [fromId, toId];
  }
  function pickCat(id: string) {
    if (id === catId) return;
    const c = catById(id) as Category;
    catId = id;
    [fromId, toId] = pairFor(c);
    query = "";
    queryError = "";
    queryNote = "";
  }
  function manual() {
    query = "";
    queryError = "";
    queryNote = "";
    rememberPair();
  }
  function swap() {
    [fromId, toId] = [toId, fromId];
    manual();
  }
  function onQuery(text: string) {
    query = text;
    const r = parseQuery(text, { prefer: catId, ctx });
    if (!r) {
      queryError = "";
      queryNote = "";
      return;
    }
    if (!r.ok) {
      queryError = r.error;
      queryNote = "";
      return;
    }
    const q = r.q;
    queryError = "";
    if (q.ingredient) ingredient = q.ingredient.id;
    if (q.dpi) dpi = q.dpi;
    if (q.fontPx) fontPx = q.fontPx;
    if (q.cat.id !== catId) catId = q.cat.id;
    fromId = q.from.id;
    if (q.to) toId = q.to.id;
    else if (toId === fromId || !q.cat.units.some((x) => x.id === toId)) toId = pairFor(q.cat).find((id) => id !== fromId) ?? q.cat.to;
    valueText = formatNum(q.value, 12);
    const parts = q.parts.map((p) => `${formatNum(p.value, 12)} ${p.unit.symbol}`).join(" + ");
    queryNote = `Read as ${parts}${q.ingredient ? ` of ${q.ingredient.name.toLowerCase()}` : ""} (${q.cat.name})`;
    rememberPair();
  }
  const copyValue = (v: number | null, u: Unit) => {
    if (v === null || !Number.isFinite(v)) return;
    copyText(formatNum(v, digits), `Copied ${formatNum(v, digits)} ${u.symbol}`);
  };
</script>

<ToolHeader />
<div class="pad ttool units">
  <div class="field" style="flex: none">
    <Icon name="search" />
    <input id="unit-query" value={query} oninput={(e) => onQuery(e.currentTarget.value)} spellcheck="false" autocomplete="off"
      placeholder="Type a conversion, e.g. 5 ft 11 in to cm, 350 F in C, 2 cups flour in g, 1.5 GiB to MB" aria-label="Conversion" />
    {#if query}<button class="icon" aria-label="Clear" onclick={() => onQuery("")}><Icon name="x" /></button>{/if}
  </div>
  {#if queryError}<p class="err" id="unit-query-error">✗ {queryError}</p>{:else if queryNote}<small id="unit-query-note">{queryNote}</small>{/if}

  <div class="cats" aria-label="Category">
    {#each UNIT_CATS as c (c.id)}
      <button aria-pressed={c.id === catId} class:on={c.id === catId} data-cat={c.id} onclick={() => pickCat(c.id)}>
        {c.name}{#if c.id === favCat}<span class="fav-dot" title="Default category">★</span>{/if}
      </button>
    {/each}
  </div>

  <section class="panel conv">
    <div class="side">
      <input id="unit-value" class="num" value={valueText} oninput={(e) => { valueText = e.currentTarget.value; manual(); }} inputmode="decimal" spellcheck="false" aria-label="Value" />
      <select id="unit-from" value={fromId} onchange={(e) => { fromId = e.currentTarget.value; manual(); }} aria-label="From unit">
        {#each unitGroups as gr}
          <optgroup label={gr.name || cat.name}>
            {#each gr.units as x (x.id)}<option value={x.id}>{x.name} ({x.symbol})</option>{/each}
          </optgroup>
        {/each}
      </select>
    </div>
    <button class="icon outline swap" id="unit-swap" aria-label="Swap units" title="Swap units" onclick={swap}><Icon name="convert" /></button>
    <div class="side">
      <button id="unit-result" class="num result" title="Click to copy" disabled={main.v === null}
        data-value={main.v === null ? "" : formatNum(main.v, digits)} onclick={() => copyValue(main.v, to)}>
        <span class="cut">{main.v === null ? "—" : displayNum(main.v, digits)}</span><small>{to.symbol}</small>
      </button>
      <select id="unit-to" value={toId} onchange={(e) => { toId = e.currentTarget.value; manual(); }} aria-label="To unit">
        {#each unitGroups as gr}
          <optgroup label={gr.name || cat.name}>
            {#each gr.units as x (x.id)}<option value={x.id}>{x.name} ({x.symbol})</option>{/each}
          </optgroup>
        {/each}
      </select>
    </div>
  </section>
  {#if main.error}<p class="err" id="unit-error">✗ {main.error}</p>{/if}

  <div class="inline-opts">
    {#if catId === "cooking"}
      <label>Ingredient
        <select id="unit-ingredient" bind:value={ingredient}>
          {#each INGREDIENTS as ing (ing.id)}<option value={ing.id}>{ing.name} ({formatNum(ing.gPerCup, 3)} g/cup)</option>{/each}
        </select>
      </label>
    {/if}
    {#if catId === "typography"}
      <label>DPI <input id="unit-dpi" type="number" min="1" max="2400" step="1" bind:value={dpi} /></label>
      <label>Base font size (px) <input id="unit-font" type="number" min="1" max="200" step="0.5" bind:value={fontPx} /></label>
    {/if}
    <label>Significant digits <input id="unit-sig" type="number" min="1" max="15" step="1" bind:value={sig} onchange={() => (sig = digits)} /></label>
    <button class="outline fav" id="unit-fav" class:mark={favCat === catId} aria-pressed={favCat === catId}
      onclick={() => (favCat = favCat === catId ? "" : catId)}
      title={favCat === catId ? `Stop opening with ${cat.name}` : `Always open with ${cat.name}`}>
      <Icon name="Favorites" />{favCat === catId ? "Default category" : "Make default"}
    </button>
  </div>
  {#if cat.note}<small class="note" id="unit-note">{cat.note}</small>{/if}

  <section class="all" aria-label={`${cat.name} in every unit`}>
    {#each groups as gr}
      {#if gr.name}<div class="cap">{gr.name}</div>{/if}
      <div class="cells">
        {#each gr.rows as r (r.unit.id)}
          <button class="cell" class:src={r.unit.id === from.id} class:dst={r.unit.id === to.id} data-unit={r.unit.id}
            data-value={r.value === null ? "" : formatNum(r.value, digits)} disabled={r.value === null || !Number.isFinite(r.value)}
            title={r.unit.note ? `${r.unit.note}. Click to copy` : "Click to copy"} onclick={() => copyValue(r.value, r.unit)}>
            <small class="cut">{r.unit.name}</small>
            <span class="val"><b class="cut">{r.value === null ? "—" : displayNum(r.value, digits)}</b><small>{r.unit.symbol}</small></span>
          </button>
        {/each}
      </div>
    {/each}
  </section>

  <details class="help">
    <summary>How input is read</summary>
    <ul>
      <li>Write an amount, a unit and optionally “to” / “in” and a target: <span class="mono">180 lbs in kg</span>, <span class="mono">60 mph to km/h</span>, <span class="mono">8 L/100km to mpg</span>.</li>
      <li>Amounts can be combined: <span class="mono">5 ft 11 in</span>, <span class="mono">5'11"</span>, <span class="mono">1 h 30 min</span>, <span class="mono">1 lb 4 oz</span>. Fractions work: <span class="mono">1 1/2 cups</span>, <span class="mono">½ cup</span>.</li>
      <li>Dot or comma decimals: <span class="mono">1.5</span> = <span class="mono">1,5</span>. A comma is a decimal mark unless the number also has a dot (<span class="mono">1,234.5</span>) or several groups (<span class="mono">1,000,000</span>).</li>
      <li>Capitals matter where they change the unit: <span class="mono">m</span> metre vs <span class="mono">M</span>-prefixed units, <span class="mono">mW</span> milliwatt vs <span class="mono">MW</span> megawatt, <span class="mono">nm</span> nanometre vs <span class="mono">NM</span> nautical mile, <span class="mono">cal</span> vs <span class="mono">Cal</span> (kcal). If a spelling could mean two units, you're asked to fix the capitals.</li>
      <li>Data: <span class="mono">B</span> = byte, <span class="mono">b</span> = bit (<span class="mono">MB</span> megabyte, <span class="mono">Mb</span> megabit). All-lowercase <span class="mono">mb</span>, <span class="mono">gb</span>, <span class="mono">kib</span> mean bytes. <span class="mono">KB</span>/<span class="mono">kB</span> = 1000 bytes, <span class="mono">KiB</span> = 1024. <span class="mono">Mbps</span> is always bits per second, <span class="mono">MB/s</span> bytes per second.</li>
      <li>US units are the default for <span class="mono">cup</span>, <span class="mono">tbsp</span>, <span class="mono">fl oz</span>, <span class="mono">gallon</span>, <span class="mono">mpg</span> and <span class="mono">ton</span>; add “UK”, “imperial” or “metric” for the others.</li>
      <li>Cooking: name an ingredient to convert volume ↔ weight (<span class="mono">2 cups flour in g</span>); otherwise the ingredient picked above is used. Typography: add <span class="mono">at 300 dpi</span> or <span class="mono">base 18px</span>.</li>
    </ul>
  </details>
</div>

<style>
  .units {
    gap: var(--m);
  }
  .cats {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .cats button {
    height: 30px;
    font-size: var(--sm);
    color: var(--muted);
    border: 1px solid var(--line);
  }
  .cats button.on {
    color: var(--ink);
    border-color: var(--edge);
  }
  .fav-dot {
    color: var(--accent);
    font-size: 11px;
  }
  .conv {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    gap: var(--m);
    align-items: center;
    flex: none;
  }
  .side {
    display: grid;
    gap: var(--s);
    min-width: 0;
  }
  .num {
    height: 46px;
    font-size: 22px;
    font-variant-numeric: tabular-nums;
    border: 1px solid var(--edge);
    border-radius: var(--r);
    background: var(--base);
    padding: 0 var(--m);
    min-width: 0;
    width: 100%;
  }
  .num:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .result {
    justify-content: space-between;
    color: var(--heading);
    font-weight: 600;
  }
  .result:disabled {
    opacity: 1;
    color: var(--quiet);
  }
  .result .cut {
    min-width: 0;
  }
  .result small {
    font-weight: 400;
    flex: none;
  }
  .conv select {
    height: 34px;
  }
  .swap {
    width: 36px;
    height: 36px;
  }
  .fav.mark {
    color: var(--ink);
  }
  .fav.mark :global(svg) {
    fill: currentColor;
    color: var(--accent);
  }
  .note {
    color: var(--quiet);
  }
  .all {
    display: grid;
    gap: var(--s);
    flex: none;
  }
  .all .cap {
    margin-top: var(--s);
  }
  .cells {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
    gap: 6px;
  }
  .cell {
    display: grid;
    gap: 2px;
    height: auto;
    padding: 8px 10px;
    justify-items: start;
    text-align: left;
    background: var(--panel);
    border: 1px solid var(--line);
    min-width: 0;
    white-space: normal;
  }
  .cell > * {
    max-width: 100%;
  }
  .cell.src {
    border-color: var(--edge);
  }
  .cell.dst {
    border-color: var(--accent);
  }
  .cell:disabled {
    opacity: 0.6;
  }
  .val {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
  }
  .val b {
    font-weight: 600;
    font-size: var(--label);
    color: var(--heading);
    font-variant-numeric: tabular-nums;
    min-width: 0;
  }
  .val small {
    flex: none;
  }
  .help ul {
    margin: var(--s) 0 0;
    padding-left: 20px;
    display: grid;
    gap: 6px;
    color: var(--muted);
    font-size: var(--sm);
  }
</style>
