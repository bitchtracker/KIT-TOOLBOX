<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";

  let input = $state("Café​ ﻿Ｈｅｌｌｏ — “quotes” 😀 Аpple");

  const SPECIAL: Record<number, string> = {
    0x00: "NULL", 0x09: "TAB", 0x0a: "LINE FEED", 0x0d: "CARRIAGE RETURN", 0x20: "SPACE", 0xa0: "NO-BREAK SPACE", 0xad: "SOFT HYPHEN",
    0x200b: "ZERO WIDTH SPACE", 0x200c: "ZERO WIDTH NON-JOINER", 0x200d: "ZERO WIDTH JOINER", 0x200e: "LEFT-TO-RIGHT MARK", 0x200f: "RIGHT-TO-LEFT MARK",
    0x202a: "LEFT-TO-RIGHT EMBEDDING", 0x202b: "RIGHT-TO-LEFT EMBEDDING", 0x202c: "POP DIRECTIONAL FORMATTING", 0x202d: "LEFT-TO-RIGHT OVERRIDE",
    0x202e: "RIGHT-TO-LEFT OVERRIDE", 0x2060: "WORD JOINER", 0x2066: "LEFT-TO-RIGHT ISOLATE", 0x2067: "RIGHT-TO-LEFT ISOLATE", 0x2068: "FIRST STRONG ISOLATE",
    0x2069: "POP DIRECTIONAL ISOLATE", 0xfeff: "BYTE ORDER MARK / ZWNBSP", 0x2028: "LINE SEPARATOR", 0x2029: "PARAGRAPH SEPARATOR", 0x3000: "IDEOGRAPHIC SPACE",
    0x2002: "EN SPACE", 0x2003: "EM SPACE", 0x2009: "THIN SPACE", 0x202f: "NARROW NO-BREAK SPACE", 0x2013: "EN DASH", 0x2014: "EM DASH", 0x2018: "LEFT SINGLE QUOTE",
    0x2019: "RIGHT SINGLE QUOTE", 0x201c: "LEFT DOUBLE QUOTE", 0x201d: "RIGHT DOUBLE QUOTE", 0x2026: "ELLIPSIS", 0xfffd: "REPLACEMENT CHARACTER", 0x34f: "COMBINING GRAPHEME JOINER",
  };
  const INVISIBLE = (cp: number) => /[\p{Cf}\p{Zl}\p{Zp}]/u.test(String.fromCodePoint(cp)) || cp === 0xad || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0000 && cp <= 0xe007f);
  const CATS: [RegExp, string][] = [[/\p{Lu}/u, "Uppercase letter"], [/\p{Ll}/u, "Lowercase letter"], [/\p{L}/u, "Letter"], [/\p{Nd}/u, "Digit"], [/\p{N}/u, "Number"], [/\p{M}/u, "Combining mark"], [/\p{Zs}/u, "Space"], [/\p{P}/u, "Punctuation"], [/\p{Sm}/u, "Math symbol"], [/\p{Sc}/u, "Currency"], [/\p{Extended_Pictographic}/u, "Emoji / pictograph"], [/\p{S}/u, "Symbol"], [/\p{Cc}/u, "Control"], [/\p{Cf}/u, "Format (invisible)"]];
  const SCRIPTS = ["Latin", "Cyrillic", "Greek", "Arabic", "Hebrew", "Han", "Hiragana", "Katakana", "Hangul", "Thai", "Devanagari", "Armenian", "Georgian"];
  const scriptOf = (c: string) => SCRIPTS.find((s) => new RegExp(`\\p{Script=${s}}`, "u").test(c)) ?? "";
  const hex = (n: number, w = 4) => n.toString(16).toUpperCase().padStart(w, "0");

  const rows = $derived(
    [...input].slice(0, 2000).map((c) => {
      const cp = c.codePointAt(0)!;
      const utf8 = [...new TextEncoder().encode(c)].map((b) => hex(b, 2)).join(" ");
      const utf16 = [...c].length && c.length === 2 ? `${hex(c.charCodeAt(0))} ${hex(c.charCodeAt(1))}` : hex(cp);
      return { c, cp, name: SPECIAL[cp] ?? "", cat: CATS.find(([re]) => re.test(c))?.[1] ?? "Other", script: scriptOf(c), utf8, utf16, invisible: INVISIBLE(cp) || cp === 0xa0 || cp === 0x3000 || (cp >= 0x2000 && cp <= 0x200a) };
    }),
  );
  const scripts = $derived(new Set(rows.map((r) => r.script).filter(Boolean)));
  const mixed = $derived(scripts.size > 1 && scripts.has("Latin") && (scripts.has("Cyrillic") || scripts.has("Greek")));
  const invisibleCount = $derived(rows.filter((r) => INVISIBLE(r.cp)).length);
  const stripped = $derived([...input].filter((c) => !INVISIBLE(c.codePointAt(0)!)).join(""));
  const normalized = $derived(input.normalize("NFKC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u00a0\u2000-\u200a\u202f\u3000]/g, " "));
  const show = (r: (typeof rows)[number]) => (r.invisible || /\p{C}|\p{Z}/u.test(r.c) ? "·" : r.c);
</script>

<ToolHeader />
<div class="pad ttool">
  <textarea id="uni-input" class="short" bind:value={input} spellcheck="false" placeholder="Paste text to inspect…"></textarea>
  <div class="inline-opts">
    <span>{[...input].length} code points · {new TextEncoder().encode(input).length} UTF-8 bytes · {input.length} UTF-16 units</span>
    {#if invisibleCount}<span class="warn" id="uni-invisible">⚠ {invisibleCount} invisible character{invisibleCount > 1 ? "s" : ""}</span>{/if}
    {#if mixed}<span class="warn">⚠ Mixed scripts ({[...scripts].join(" + ")}): possible look-alike letters</span>{/if}
  </div>
  <div class="flex" style="flex-wrap: wrap">
    <button disabled={!invisibleCount} onclick={() => copyText(stripped, "Copied without invisible characters")}><Icon name="copy" />Copy without invisible chars</button>
    <button disabled={!input} onclick={() => copyText(normalized, "Copied normalized text")}><Icon name="copy" />Copy normalized (NFKC, plain quotes/spaces)</button>
  </div>
  <table class="data">
    <thead><tr><th>Char</th><th>Code point</th><th>Name / type</th><th>Script</th><th>UTF-8</th><th>UTF-16</th><th>Escape</th></tr></thead>
    <tbody>
      {#each rows as r}
        <tr class:bad={r.invisible || (mixed && r.script !== "Latin" && !!r.script)}>
          <td style="font-size: 18px">{show(r)}</td>
          <td class="mono">U+{hex(r.cp)}</td>
          <td>{r.name || r.cat}</td>
          <td>{r.script}</td>
          <td class="mono">{r.utf8}</td>
          <td class="mono">{r.utf16}</td>
          <td class="mono">{r.cp > 0xffff ? `\\u{${hex(r.cp)}}` : `\\u${hex(r.cp)}`} &amp;#{r.cp};</td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
