<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";

  let pattern = $state("(\\w+)@(\\w+)\\.com");
  let flags = $state<Record<string, boolean>>({ g: true, i: false, m: false, s: false, u: true });
  let text = $state("Write to anna@example.com or ben@test.com.");
  let replace = $state("");
  let showReplace = $state(false);

  const FLAG_HELP: Record<string, string> = { g: "all matches", i: "ignore case", m: "^ $ per line", s: ". matches newline", u: "Unicode" };
  const compiled = $derived.by(() => {
    if (!pattern) return { re: null, error: "" };
    try {
      const f = Object.entries(flags).filter(([, v]) => v).map(([k]) => k).join("");
      return { re: new RegExp(pattern, f.includes("g") ? f : f + "g"), error: "" };
    } catch (e: any) {
      return { re: null, error: e.message.replace(/^Invalid regular expression: /, "") };
    }
  });
  const matches = $derived.by(() => {
    const re = compiled.re;
    if (!re || !text) return [];
    const out: RegExpExecArray[] = [];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) && out.length < 1000) {
      out.push(m);
      if (m[0] === "") re.lastIndex++;
      if (!flags.g) break;
    }
    return out;
  });
  const segments = $derived.by(() => {
    const segs: { t: string; hit: boolean; n: number }[] = [];
    let pos = 0;
    matches.forEach((m, n) => {
      if (m.index > pos) segs.push({ t: text.slice(pos, m.index), hit: false, n });
      segs.push({ t: m[0] || "", hit: true, n });
      pos = m.index + m[0].length;
    });
    if (pos < text.length) segs.push({ t: text.slice(pos), hit: false, n: -1 });
    return segs;
  });
  const replaced = $derived.by(() => {
    if (!compiled.re || !showReplace) return "";
    const f = compiled.re.flags.replace(flags.g ? "" : "g", "");
    try { return text.replace(new RegExp(compiled.re.source, f), replace); } catch { return ""; }
  });
  const CHEATS = [["\\d", "digit"], ["\\w", "word char"], ["\\s", "space"], ["\\b", "word edge"], [".", "any char"], ["[abc]", "one of"], ["[^abc]", "none of"], ["a*", "0 or more"], ["a+", "1 or more"], ["a?", "optional"], ["a{2,4}", "2 to 4"], ["(…)", "group"], ["(?<name>…)", "named group"], ["(?:…)", "no capture"], ["a|b", "a or b"], ["^ $", "start / end"], ["(?=…)", "followed by"], ["(?<!…)", "not preceded by"]];
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="field grow mono"><span class="quiet">/</span><input id="re-pattern" bind:value={pattern} spellcheck="false" placeholder="pattern" /><span class="quiet">/{Object.entries(flags).filter(([, v]) => v).map(([k]) => k).join("")}</span></div>
    <div class="inline-opts">{#each Object.keys(flags) as k}<label title={FLAG_HELP[k]}><input type="checkbox" bind:checked={flags[k]} /> {k} <small>{FLAG_HELP[k]}</small></label>{/each}</div>
  </div>
  {#if compiled.error}<p class="err">✗ {compiled.error}</p>{/if}
  <textarea class="short" style="height: 140px" bind:value={text} spellcheck="false" placeholder="Test text"></textarea>
  <div class="between"><h2>Matches <small>&ensp;<span id="re-count">{matches.length}</span></small></h2><label class="inline-opts"><input type="checkbox" bind:checked={showReplace} /> Replace</label></div>
  <div class="pre" style="max-height: 180px">{#each segments as s}{#if s.hit}<mark class="hit" class:alt={s.n % 2 === 1}>{s.t || "∅"}</mark>{:else}{s.t}{/if}{/each}</div>
  {#if showReplace}
    <div class="field mono"><input bind:value={replace} placeholder="Replacement, e.g. $2: $1 or $<name>" spellcheck="false" /></div>
    <div class="between"><small>Result</small><button class="icon" aria-label="Copy result" onclick={() => copyText(replaced)}><Icon name="copy" /></button></div>
    <div class="pre" id="re-replaced" style="max-height: 160px">{replaced}</div>
  {/if}
  {#if matches.length}
    <table class="data">
      <thead><tr><th>#</th><th>Match</th><th>Position</th><th>Groups</th></tr></thead>
      <tbody>
        {#each matches.slice(0, 200) as m, i}
          <tr><td>{i + 1}</td><td class="mono">{m[0]}</td><td>{m.index}</td><td class="mono">{m.slice(1).map((g, j) => `$${j + 1}=${g ?? "∅"}`).join("  ")}{m.groups ? "  " + Object.entries(m.groups).map(([k, v]) => `${k}=${v}`).join("  ") : ""}</td></tr>
        {/each}
      </tbody>
    </table>
  {/if}
  <details><summary><small>Cheat sheet</small></summary><div class="inline-opts" style="margin-top: 8px">{#each CHEATS as [c, d]}<span><span class="mono">{c}</span> {d}</span>{/each}</div></details>
</div>
