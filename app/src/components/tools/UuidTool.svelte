<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { toast } from "../../lib/state.svelte";

  let version = $state<"v4" | "v7">("v4");
  let count = $state(10);
  let upper = $state(false);
  let hyphens = $state(true);
  let list = $state<string[]>([]);
  let inspect = $state("");

  function v7(): string {
    const b = crypto.getRandomValues(new Uint8Array(16));
    const ms = BigInt(Date.now());
    for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
    b[6] = (b[6] & 0x0f) | 0x70;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  function generate() {
    const n = Math.max(1, Math.min(10000, Number(count) || 1));
    list = Array.from({ length: n }, () => {
      let u = version === "v4" ? crypto.randomUUID() : v7();
      if (!hyphens) u = u.replace(/-/g, "");
      return upper ? u.toUpperCase() : u;
    });
  }
  $effect(() => {
    version; upper; hyphens;
    generate();
  });

  const info = $derived.by(() => {
    const h = inspect.trim().toLowerCase().replace(/^urn:uuid:/, "").replace(/[{}]/g, "").replace(/-/g, "");
    if (!h) return null;
    if (!/^[0-9a-f]{32}$/.test(h)) return { error: "Not a UUID" };
    const ver = parseInt(h[12], 16);
    const variant = (parseInt(h[16], 16) & 0b1100) === 0b1000 ? "RFC 9562" : "other";
    let time = "";
    if (ver === 7) time = new Date(parseInt(h.slice(0, 12), 16)).toISOString();
    if (ver === 1) {
      const t = BigInt("0x" + h.slice(13, 16) + h.slice(8, 12) + h.slice(0, 8));
      time = new Date(Number((t - 122192928000000000n) / 10000n)).toISOString();
    }
    return { ver, variant, time };
  });

  async function copyAll() {
    await navigator.clipboard.writeText(list.join("\n"));
    toast(`Copied ${list.length} UUID${list.length > 1 ? "s" : ""}`);
  }
</script>

<ToolHeader />
<div class="pad col text-tool">
  <div class="between bar">
    <div class="flex">
      <div class="seg">
        <button class:on={version === "v4"} onclick={() => (version = "v4")}>v4 random</button>
        <button class:on={version === "v7"} onclick={() => (version = "v7")}>v7 time-ordered</button>
      </div>
      <div class="field num"><input type="number" min="1" max="10000" bind:value={count} aria-label="How many" /><small>UUIDs</small></div>
      <span class="flex sk">Uppercase <button role="switch" aria-label="Uppercase" aria-checked={upper} class="switch" onclick={() => (upper = !upper)}></button></span>
      <span class="flex sk">Hyphens <button role="switch" aria-label="Hyphens" aria-checked={hyphens} class="switch" onclick={() => (hyphens = !hyphens)}></button></span>
    </div>
    <div class="flex">
      <button class="outline" onclick={generate}>Generate</button>
      <button onclick={copyAll}><Icon name="copy" />Copy all</button>
    </div>
  </div>
  <textarea class="out" readonly value={list.join("\n")}></textarea>
  <div class="panel inspect">
    <h2>Inspect a UUID</h2>
    <div class="field"><input bind:value={inspect} placeholder="Paste a UUID" spellcheck="false" /></div>
    {#if info}
      {#if "error" in info}<small class="err">{info.error}</small>
      {:else}<small>Version {info.ver} · variant {info.variant}{info.time ? ` · created ${info.time}` : ""}</small>{/if}
    {/if}
  </div>
</div>

<style>
  .text-tool { flex: 1; min-height: 0; gap: var(--m); padding-top: 0; }
  .bar { flex-wrap: wrap; gap: var(--s); }
  .sk { color: var(--muted); font-size: var(--sm); margin-left: var(--s); }
  .field.num { height: 34px; width: 150px; }
  .out { flex: 1; min-height: 120px; }
  .inspect { display: grid; gap: var(--s); }
  .err { color: var(--rose); }
</style>
