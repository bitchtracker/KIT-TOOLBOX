<script lang="ts">
  import { open, save } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readFile, writeFile } from "../../lib/backend";
  import { fmtBytes } from "../../lib/media";
  import { toast } from "../../lib/state.svelte";

  let mode = $state<"encode" | "decode">("encode");
  let urlSafe = $state(false);
  let wrap = $state(false);
  let input = $state("");
  let saveError = $state("");
  let fileNote = $state("");

  function bytesToB64(b: Uint8Array) {
    let s = "";
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    let out = btoa(s);
    if (urlSafe) out = out.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    if (wrap) out = out.replace(/(.{76})/g, "$1\n");
    return out;
  }
  function b64ToBytes(t: string) {
    let s = t.replace(/^data:[^,]*,/, "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // Output and its error are derived together: writing $state inside $derived throws
  // `state_unsafe_mutation` in Svelte 5, which aborted mounting the whole tool.
  const result = $derived.by((): { out: string; err: string } => {
    if (!input) return { out: "", err: "" };
    try {
      if (mode === "encode") return { out: bytesToB64(new TextEncoder().encode(input)), err: "" };
      const bytes = b64ToBytes(input);
      return { out: new TextDecoder("utf-8", { fatal: true }).decode(bytes), err: "" };
    } catch {
      if (mode === "decode") {
        try {
          const n = b64ToBytes(input).length;
          return { out: `(binary data, ${fmtBytes(n)}: use "Save as file")`, err: "" };
        } catch {
          return { out: "", err: "This isn't valid Base64." };
        }
      }
      return { out: "", err: "This text could not be encoded." };
    }
  });
  const output = $derived(result.out);
  const error = $derived(saveError || result.err);

  async function encodeFile() {
    try {
      const p = await open({});
      if (typeof p !== "string") return;
      const b = await readFile(p);
      mode = "encode";
      input = "";
      const enc = bytesToB64(b);
      fileNote = `${baseName(p)} · ${fmtBytes(b.length)} → ${fmtBytes(enc.length)} of text`;
      await navigator.clipboard.writeText(enc);
      toast("Base64 copied to clipboard");
    } catch (e) {
      toast(`Could not encode the file: ${e}`);
    }
  }
  async function saveDecoded() {
    saveError = "";
    try {
      const bytes = b64ToBytes(input);
      const p = await save({ defaultPath: "decoded.bin" });
      if (p) {
        await writeFile(p, bytes);
        toast("Saved");
      }
    } catch {
      saveError = "This isn't valid Base64.";
    }
  }
  async function copy() {
    await navigator.clipboard.writeText(output);
    toast("Copied to clipboard");
  }
</script>

<ToolHeader />
<div class="pad col text-tool">
  <div class="between bar">
    <div class="flex">
      <div class="seg">
        <button class:on={mode === "encode"} onclick={() => (mode = "encode")}>Encode</button>
        <button class:on={mode === "decode"} onclick={() => (mode = "decode")}>Decode</button>
      </div>
      <span class="flex sk">URL-safe <button role="switch" aria-label="URL-safe" aria-checked={urlSafe} class="switch" onclick={() => (urlSafe = !urlSafe)}></button></span>
      {#if mode === "encode"}<span class="flex sk">Wrap at 76 <button role="switch" aria-label="Wrap lines" aria-checked={wrap} class="switch" onclick={() => (wrap = !wrap)}></button></span>{/if}
    </div>
    <div class="flex">
      <button onclick={encodeFile}>Encode a file…</button>
      {#if mode === "decode"}<button disabled={!input} onclick={saveDecoded}>Save as file…</button>{/if}
      <button disabled={!output} onclick={copy}><Icon name="copy" />Copy</button>
    </div>
  </div>
  {#if fileNote}<small>{fileNote}</small>{/if}
  {#if error}<p class="err">✗ {error}</p>{/if}
  <div class="panes">
    <section><small>{mode === "encode" ? "Text" : "Base64"}</small><textarea bind:value={input} oninput={() => (saveError = "")} spellcheck="false"></textarea></section>
    <section><small>{mode === "encode" ? "Base64" : "Text"}</small><textarea readonly value={output} spellcheck="false"></textarea></section>
  </div>
</div>

<style>
  .text-tool { flex: 1; min-height: 0; gap: var(--m); padding-top: 0; }
  .bar { flex-wrap: wrap; gap: var(--s); }
  .err { color: var(--rose); font-size: 13px; }
  .sk { color: var(--muted); font-size: var(--sm); margin-left: var(--s); }
</style>
