<script lang="ts">
    import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readText } from "../../lib/backend";
  import { copyText } from "../../lib/toolkit";
  import { toast } from "../../lib/state.svelte";
  import { RpcAbort, RpcClient, type WorkerLike } from "../../lib/workerrpc";
  import type { DiffMode, DiffRequest, Part, PatchRequest } from "../../lib/difflib";

  let a = $state("");
  let b = $state("");
  let aName = $state("Original");
  let bName = $state("Changed");
  let mode = $state<DiffMode>("lines");
  let ignoreWs = $state(false);
  let ignoreCase = $state(false);

  const TIME_LIMIT_MS = 15000;
  // The comparison can be very slow on big inputs (character mode especially), so it runs in a worker with a time limit.
  const worker = new RpcClient(() => new Worker(new URL("../../lib/diff.worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike);
  let parts = $state.raw<Part[]>([]);
  let working = $state(false);
  let failure = $state("");

  $effect(() => {
    const req: DiffRequest = { a, b, mode, ignoreWs, ignoreCase };
    worker.cancel();
    failure = "";
    if (!req.a && !req.b) {
      parts = [];
      working = false;
      return;
    }
    working = true;
    const timer = setTimeout(() => {
      worker.call<Part[]>("diff", req, { timeoutMs: TIME_LIMIT_MS }).then(
        (r) => { parts = r; working = false; },
        (e) => {
          if (e instanceof RpcAbort && e.kind === "cancel") return; // superseded by a newer edit
          parts = [];
          working = false;
          failure = e instanceof RpcAbort ? `The comparison took longer than ${TIME_LIMIT_MS / 1000} s and was stopped. Try Lines mode or smaller texts.` : String(e?.message ?? e);
        },
      );
    }, 150);
    return () => clearTimeout(timer);
  });
  $effect(() => () => worker.dispose());

  const stats = $derived.by(() => {
    let add = 0, del = 0;
    for (const p of parts) {
      const n = mode === "lines" ? (p.count ?? 0) : p.value.length;
      if (p.added) add += n;
      else if (p.removed) del += n;
    }
    return { add, del, same: parts.length > 0 && add === 0 && del === 0 };
  });
  const unit = $derived(mode === "lines" ? "lines" : "characters");
  async function copyPatch() {
    try {
      const text = await worker.call<string>("patch", { a, b, aName, bName } satisfies PatchRequest, { timeoutMs: TIME_LIMIT_MS });
      await copyText(text, "Unified diff copied");
    } catch (e) {
      if (!(e instanceof RpcAbort && e.kind === "cancel")) toast(`Could not build the patch: ${(e as Error)?.message ?? e}`);
    }
  }

  async function load(which: "a" | "b") {
    try {
      const p = await open({ multiple: false });
      if (typeof p !== "string") return;
      const t = await readText(p);
      if (which === "a") { a = t; aName = baseName(p); } else { b = t; bName = baseName(p); }
    } catch (e) {
      toast(`Could not open the file: ${e}`);
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <div class="seg">
        <button class:on={mode === "lines"} onclick={() => (mode = "lines")}>Lines</button>
        <button class:on={mode === "words"} onclick={() => (mode = "words")}>Words</button>
        <button class:on={mode === "chars"} onclick={() => (mode = "chars")}>Characters</button>
      </div>
      {#if mode === "lines"}
        <div class="inline-opts">
          <label><input type="checkbox" bind:checked={ignoreWs} /> Ignore spacing</label>
          <label><input type="checkbox" bind:checked={ignoreCase} /> Ignore case</label>
        </div>
      {/if}
    </div>
    <div class="flex">
      <button onclick={() => { [a, b] = [b, a]; [aName, bName] = [bName, aName]; }}>Swap</button>
      <button disabled={!parts.length} onclick={copyPatch}><Icon name="copy" />Copy as patch</button>
    </div>
  </div>
  <div class="panes" style="flex: 0 0 30vh">
    <section class="col"><div class="between"><small>{aName}</small><button class="icon" aria-label="Open original file" title="Open file" onclick={() => load("a")}><Icon name="file" /></button></div><textarea id="diff-a" bind:value={a} spellcheck="false" placeholder="Original text"></textarea></section>
    <section class="col"><div class="between"><small>{bName}</small><button class="icon" aria-label="Open changed file" title="Open file" onclick={() => load("b")}><Icon name="file" /></button></div><textarea id="diff-b" bind:value={b} spellcheck="false" placeholder="Changed text"></textarea></section>
  </div>
  {#if working}<small>Comparing…</small>{/if}
  {#if failure}<p class="err" id="diff-fail">✗ {failure}</p>{/if}
  {#if parts.length}
    <div class="between">
      <h2>Differences</h2>
      <small id="diff-stats">{#if stats.same}<span class="good">✓ No differences</span>{:else}<span class="good">+{stats.add}</span> &ensp;<span class="err">−{stats.del}</span> {unit}{/if}</small>
    </div>
    <div class="pre" id="diff-out">{#each parts as p}{#if p.added}<ins class="diff-add">{p.value}</ins>{:else if p.removed}<del class="diff-del">{p.value}</del>{:else}<span>{p.value}</span>{/if}{/each}</div>
  {/if}
</div>
