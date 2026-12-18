<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText, randomInt } from "../../lib/toolkit";

  let unit = $state<"paragraphs" | "sentences" | "words">("paragraphs");
  let count = $state(3);
  let classic = $state(true);
  let html = $state(false);
  let seed = $state(0);

  const W = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum curabitur pretium tincidunt lacus nunc pulvinar sapien vitae ligula mauris vestibulum integer vel arcu porta viverra felis fringilla massa donec placerat nibh morbi eros semper augue suspendisse potenti phasellus aliquam erat volutpat faucibus orci luctus ultrices posuere cubilia".split(" ");
  const CLASSIC = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.";
  const word = () => W[randomInt(W.length)];
  const sentence = () => {
    const n = 6 + randomInt(10);
    const ws = Array.from({ length: n }, word);
    if (n > 9) ws[3 + randomInt(n - 6)] += ",";
    const s = ws.join(" ");
    return s[0].toUpperCase() + s.slice(1) + ".";
  };
  const paragraph = () => Array.from({ length: 4 + randomInt(4) }, sentence).join(" ");

  const output = $derived.by(() => {
    void seed;
    const n = Math.max(1, Math.min(500, Math.floor(count) || 1));
    let items: string[];
    if (unit === "words") {
      const ws = Array.from({ length: n }, word);
      if (classic) ws.splice(0, Math.min(n, 5), ...["Lorem", "ipsum", "dolor", "sit", "amet"].slice(0, n));
      return ws.join(" ");
    }
    items = Array.from({ length: n }, unit === "sentences" ? sentence : paragraph);
    if (classic) items[0] = unit === "sentences" ? CLASSIC : CLASSIC + " " + items[0];
    if (unit === "sentences") return items.join(" ");
    return html ? items.map((p) => `<p>${p}</p>`).join("\n") : items.join("\n\n");
  });
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <div class="field small" style="width: 90px"><input id="lorem-count" type="number" min="1" max="500" bind:value={count} aria-label="How many" /></div>
      <div class="seg">
        <button class:on={unit === "paragraphs"} onclick={() => (unit = "paragraphs")}>Paragraphs</button>
        <button class:on={unit === "sentences"} onclick={() => (unit = "sentences")}>Sentences</button>
        <button class:on={unit === "words"} onclick={() => (unit = "words")}>Words</button>
      </div>
      <div class="inline-opts">
        <label><input type="checkbox" bind:checked={classic} /> Start with "Lorem ipsum…"</label>
        {#if unit === "paragraphs"}<label><input type="checkbox" bind:checked={html} /> HTML &lt;p&gt;</label>{/if}
      </div>
    </div>
    <div class="flex"><button onclick={() => seed++}>Regenerate</button><button class="primary" onclick={() => copyText(output)}><Icon name="copy" />Copy</button></div>
  </div>
  <small id="lorem-stats">{output.split(/\s+/).filter(Boolean).length} words · {output.length} characters</small>
  <div class="pre grow" id="lorem-out">{output}</div>
</div>
