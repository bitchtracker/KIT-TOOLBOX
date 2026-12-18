<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";
  import { parseBig, toBase, bitLength, groupBinary, twosComplement, textToHex, hexToText, toRoman, fromRoman } from "../../lib/numbase";

  type F = "bin" | "oct" | "dec" | "hex" | "custom";
  let customBase = $state(36);
  let src = $state<{ f: F; text: string }>({ f: "dec", text: "" });

  const baseOf = (f: F) => ({ bin: 2, oct: 8, dec: 10, hex: 16, custom: Number.isInteger(customBase) && customBase >= 2 && customBase <= 36 ? customBase : 36 })[f];
  const FIELDS: { f: F; label: string; id: string }[] = [
    { f: "dec", label: "Decimal", id: "nb-dec" },
    { f: "hex", label: "Hex", id: "nb-hex" },
    { f: "bin", label: "Binary", id: "nb-bin" },
    { f: "oct", label: "Octal", id: "nb-oct" },
    { f: "custom", label: "Base", id: "nb-custom" },
  ];

  const parsed = $derived(src.text.trim() ? parseBig(src.text, baseOf(src.f)) : null);
  const value = $derived(parsed?.ok ? parsed.value : null);
  const shown = (f: F) => (f === src.f ? src.text : value === null ? "" : toBase(value, baseOf(f), f === "hex" || f === "custom"));

  const extra = $derived.by(() => {
    if (value === null) return [];
    const rows: [string, string][] = [
      ["Bit length", String(bitLength(value))],
      ["Binary (bytes)", groupBinary(value)],
    ];
    for (const b of [8, 16, 32, 64]) {
      const t = twosComplement(value, b);
      if (t) rows.push([`${b}-bit`, `0x${t.hex} · ${t.bin}`]);
    }
    const r = value >= 1n && value <= 3999n ? toRoman(Number(value)) : null;
    if (r) rows.push(["Roman", r]);
    return rows;
  });

  // text ↔ hex bytes
  let text = $state("");
  let hex = $state("");
  let hexErr = $state("");
  function onText() {
    hex = textToHex(text);
    hexErr = "";
  }
  function onHex() {
    const r = hexToText(hex);
    if (r.ok) {
      text = r.text;
      hexErr = "";
    } else hexErr = r.error;
  }

  // roman
  let roman = $state("");
  let arabic = $state("");
  const romanOut = $derived.by(() => {
    if (roman.trim()) {
      const n = fromRoman(roman);
      return n === null ? { err: "Not a valid Roman numeral (I–MMMCMXCIX)", out: "" } : { err: "", out: String(n) };
    }
    if (arabic.trim()) {
      const n = Number(arabic.trim());
      const r = toRoman(n);
      return r === null ? { err: "Roman numerals cover 1–3999", out: "" } : { err: "", out: r };
    }
    return { err: "", out: "" };
  });
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <small>Type in any field. Prefixes 0x / 0b / 0o, minus sign, spaces and _ are fine.</small>
    <div class="flex"><button disabled={!src.text} onclick={() => (src = { f: src.f, text: "" })}>Clear</button></div>
  </div>
  <div class="panel">
    {#each FIELDS as fl}
      <div class="line">
        <small class="lbl">
          {#if fl.f === "custom"}
            Base <input id="nb-base" type="number" min="2" max="36" bind:value={customBase} onchange={() => (customBase = Math.min(36, Math.max(2, Math.round(customBase || 36))))} />
          {:else}{fl.label}{/if}
        </small>
        <input
          id={fl.id}
          class="grow mono num"
          value={shown(fl.f)}
          oninput={(e) => (src = { f: fl.f, text: e.currentTarget.value })}
          spellcheck="false"
          autocomplete="off"
        />
        <button class="icon" aria-label={`Copy ${fl.label}`} disabled={!shown(fl.f)} onclick={() => copyText(shown(fl.f))}><Icon name="copy" /></button>
      </div>
      {#if fl.f === src.f && parsed && !parsed.ok}<p class="err" id="nb-error">✗ {parsed.error}</p>{/if}
    {/each}
  </div>
  {#if extra.length}
    <table class="data" id="nb-extra">
      <tbody>
        {#each extra as [k, v]}<tr><td style="width: 130px">{k}</td><td class="mono">{v}</td></tr>{/each}
      </tbody>
    </table>
  {/if}

  <h3>Text ↔ hex bytes (UTF-8)</h3>
  <div class="panes small">
    <section class="col"><small>Text</small><textarea id="nb-text" bind:value={text} oninput={onText} spellcheck="false" placeholder="Hello"></textarea></section>
    <section class="col"><small>Hex bytes</small><textarea id="nb-hexbytes" class="mono" bind:value={hex} oninput={onHex} spellcheck="false" placeholder="48 65 6C 6C 6F"></textarea></section>
  </div>
  {#if hexErr}<p class="err">✗ {hexErr}</p>{/if}

  <h3>Roman numerals</h3>
  <div class="inline-opts">
    <label>Number <input id="nb-arabic" type="text" bind:value={arabic} oninput={() => (roman = "")} placeholder="1994" /></label>
    <label>Roman <input id="nb-roman" type="text" bind:value={roman} oninput={() => (arabic = "")} placeholder="MCMXCIV" /></label>
    {#if romanOut.out}<b id="nb-roman-out" class="mono">= {romanOut.out}</b>{/if}
    {#if romanOut.err}<span class="err">✗ {romanOut.err}</span>{/if}
  </div>
</div>

<style>
  .lbl { width: 130px; flex: none; display: flex; align-items: center; gap: 6px; }
  .lbl input { width: 56px; }
  input.num { min-width: 0; }
  h3 { margin: var(--s) 0 0; font-size: var(--label); font-weight: 500; color: var(--heading); }
  .panes.small { min-height: 120px; flex: none; height: 140px; }
</style>
