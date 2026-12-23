<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";
  import { RpcAbort, RpcClient, type WorkerLike } from "../../lib/workerrpc";
  import type { RegexMatch, RegexRequest, RegexResult } from "../../lib/regexrun";

  let pattern = $state("(\\w+)@(\\w+)\\.com");
  let flags = $state<Record<string, boolean>>({ g: true, i: false, m: false, s: false, u: true });
  let text = $state("Write to anna@example.com or ben@test.com.");
  let replace = $state("");
  let showReplace = $state(false);

  const FLAG_HELP: Record<string, string> = { g: "all matches", i: "ignore case", m: "^ $ per line", s: ". matches newline", u: "Unicode" };
  const flagStr = $derived(Object.entries(flags).filter(([, v]) => v).map(([k]) => k).join(""));
  const MAX_MATCHES = 1000;
  const TIME_LIMIT_MS = 2000;

  // The pattern is user input and can backtrack catastrophically, so it runs in a worker with a time limit.
  const rx = new RpcClient(() => new Worker(new URL("../../lib/regex.worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike);
  let matches = $state.raw<RegexMatch[]>([]);
  let replaced = $state("");
  let error = $state("");
  let slow = $state(false);
  let busy = $state(false);

  $effect(() => {
    const req: RegexRequest = { pattern, flags: flagStr, text, replace, withReplace: showReplace, max: MAX_MATCHES };
    rx.cancel(); // a newer edit supersedes a run that is still going (or stuck)
    error = "";
    slow = false;
    if (!req.pattern) {
      matches = [];
      replaced = "";
      busy = false;
      return;
    }
    busy = true;
    const timer = setTimeout(() => {
      rx.call<RegexResult>("eval", req, { timeoutMs: TIME_LIMIT_MS }).then(
        (r) => { matches = r.matches; replaced = r.replaced; busy = false; },
        (e) => {
          if (e instanceof RpcAbort && e.kind === "cancel") return; // superseded
          matches = [];
          replaced = "";
          busy = false;
          if (e instanceof RpcAbort) slow = true;
          else error = String(e?.message ?? e).replace(/^Invalid regular expression: /, "");
        },
      );
    }, 120);
    return () => clearTimeout(timer);
  });
  $effect(() => () => rx.dispose());

  const segments = $derived.by(() => {
    const segs: { t: string; hit: boolean; n: number }[] = [];
    let pos = 0;
    matches.forEach((m, n) => {
      if (m.index > pos) segs.push({ t: text.slice(pos, m.index), hit: false, n });
      segs.push({ t: m.text, hit: true, n });
      pos = m.index + m.text.length;
    });
    if (pos < text.length) segs.push({ t: text.slice(pos), hit: false, n: -1 });
    return segs;
  });
  const CHEATS = [["\\d", "digit"], ["\\w", "word char"], ["\\s", "space"], ["\\b", "word edge"], [".", "any char"], ["[abc]", "one of"], ["[^abc]", "none of"], ["a*", "0 or more"], ["a+", "1 or more"], ["a?", "optional"], ["a{2,4}", "2 to 4"], ["(…)", "group"], ["(?<name>…)", "named group"], ["(?:…)", "no capture"], ["a|b", "a or b"], ["^ $", "start / end"], ["(?=…)", "followed by"], ["(?<!…)", "not preceded by"]];
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="field grow mono"><span class="quiet">/</span><input id="re-pattern" bind:value={pattern} spellcheck="false" placeholder="pattern" /><span class="quiet">/{flagStr}</span></div>
    <div class="inline-opts">{#each Object.keys(flags) as k}<label title={FLAG_HELP[k]}><input type="checkbox" bind:checked={flags[k]} /> {k} <small>{FLAG_HELP[k]}</small></label>{/each}</div>
  </div>
  {#if error}<p class="err">✗ {error}</p>{/if}
  {#if slow}<p class="err" id="re-slow">✗ This pattern took more than {TIME_LIMIT_MS / 1000} s on this text and was stopped. It probably backtracks catastrophically (for example nested quantifiers like (a+)+).</p>{/if}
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
          <tr><td>{i + 1}</td><td class="mono">{m.text}</td><td>{m.index}</td><td class="mono">{m.groups.map((g, j) => `$${j + 1}=${g ?? "∅"}`).join("  ")}{m.named ? "  " + Object.entries(m.named).map(([k, v]) => `${k}=${v}`).join("  ") : ""}</td></tr>
        {/each}
      </tbody>
    </table>
  {/if}
  <details><summary><small>Cheat sheet</small></summary><div class="inline-opts" style="margin-top: 8px">{#each CHEATS as [c, d]}<span><span class="mono">{c}</span> {d}</span>{/each}</div></details>
</div>
