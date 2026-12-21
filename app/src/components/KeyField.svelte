<script lang="ts">
  import { keyHints, keys, refreshKey, removeKey, saveKey } from "../lib/aiclient.svelte";
  import { toast } from "../lib/state.svelte";

  /** `scope` keeps element ids unique when the same key is edited in two places at once (Settings behind the first-run setup). */
  let { name, label, onTest, testLabel = "Test key", onSaved, onRemoved, scope = "" }: { name: string; label: string; onTest?: () => Promise<string>; testLabel?: string; onSaved?: () => void; onRemoved?: () => void; scope?: string } = $props();
  let draft = $state("");
  let busy = $state(false);
  let result = $state<{ ok: boolean; text: string } | null>(null);

  $effect(() => {
    void refreshKey(name);
  });

  async function save() {
    try {
      await saveKey(name, draft);
      draft = "";
      result = null;
      toast(`${label} saved to Windows Credential Manager`);
      onSaved?.();
    } catch (e) {
      result = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
  }
  async function remove() {
    await removeKey(name);
    result = null;
    onRemoved?.();
  }
  async function test() {
    busy = true;
    result = null;
    try {
      result = { ok: true, text: await onTest!() };
    } catch (e) {
      result = { ok: false, text: e instanceof Error ? e.message : String(e) };
    } finally {
      busy = false;
    }
  }
</script>

<div class="stack keyfield" data-key={name}>
  <div class="between">
    <label for="key-{scope}{name}" class="grow">{label}</label>
    <small data-key-state>{keys[name] ? `Stored in Windows Credential Manager${keyHints[name] ? ` · ends in ${keyHints[name]}` : ""}` : "No key stored"}</small>
  </div>
  <div class="flex">
    <div class="field grow"><input id="key-{scope}{name}" type="password" autocomplete="off" spellcheck="false" placeholder={keys[name] ? "•••••••• (enter a new key to replace it)" : "Paste the API key"} bind:value={draft} /></div>
    <button class="outline" id="save-{scope}{name}" disabled={!draft.trim()} onclick={save}>Save</button>
    {#if onTest}<button class="outline" id="test-{scope}{name}" disabled={!keys[name] || busy} onclick={test}>{busy ? "Testing…" : testLabel}</button>{/if}
    <button class="outline" id="remove-{scope}{name}" disabled={!keys[name]} onclick={remove}>Remove</button>
  </div>
  {#if result}<small class:ok={result.ok} class:err={!result.ok} data-key-result>{result.text}</small>{/if}
</div>

<style>
  .ok {
    color: var(--mint);
  }
  .err {
    color: var(--rose);
  }
</style>
