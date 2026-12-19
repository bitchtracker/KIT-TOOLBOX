<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, htmlToPdf, makeOutputDir, reveal, stemOf, uniquePath } from "../../lib/backend";
  import { settings, toast } from "../../lib/state.svelte";

  let url = $state("");
  let paper = $state<"a4" | "letter">("a4");
  let landscape = $state(false);
  let backgrounds = $state(true);
  let wait = $state(2);
  let busy = $state(false);
  let last = $state("");

  const normalized = $derived.by(() => {
    const t = url.trim();
    if (!t) return "";
    if (/^[a-z]:\\/i.test(t)) return t; // local file
    return /^https?:\/\//i.test(t) ? t : `https://${t}`;
  });
  const valid = $derived.by(() => {
    if (!normalized) return false;
    if (/^[a-z]:\\/i.test(normalized)) return /\.html?$/i.test(normalized);
    try {
      const u = new URL(normalized);
      return /\./.test(u.hostname) || u.hostname === "localhost";
    } catch {
      return false;
    }
  });
  function nameFor(u: string) {
    if (/^[a-z]:\\/i.test(u)) return stemOf(baseName(u));
    const x = new URL(u);
    const path = x.pathname.replace(/\/$/, "").split("/").pop();
    return `${x.hostname.replace(/^www\./, "")}${path ? " - " + decodeURIComponent(path).replace(/\.[a-z]+$/i, "") : ""}`.replace(/[\\/:*?"<>|]/g, "_").slice(0, 120);
  }
  async function pickFile() {
    const p = await open({ multiple: false, filters: [{ name: "Web page", extensions: ["html", "htm"] }] });
    if (typeof p === "string") url = p;
  }
  async function go() {
    if (!valid || busy) return;
    busy = true;
    try {
      const dir = await makeOutputDir(settings.outputRoot);
      const out = await uniquePath(dir, `${nameFor(normalized)}.pdf`);
      await htmlToPdf(normalized, out, { paper, landscape, backgrounds, margin: 0.4, wait_ms: wait * 1000 });
      last = out;
      toast(`Saved ${baseName(out)}`);
      reveal(out).catch(() => {});
    } catch (e) {
      toast(String(e));
    } finally {
      busy = false;
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="field grow"><input id="wp-url" bind:value={url} placeholder="https://example.com/article" spellcheck="false" onkeydown={(e) => e.key === "Enter" && go()} /></div>
    <div class="flex"><button onclick={pickFile}><Icon name="file" />Local HTML file</button><button id="wp-go" class="primary" disabled={!valid || busy} onclick={go}>{busy ? "Rendering…" : "Save as PDF"}</button></div>
  </div>
  <div class="inline-opts">
    <div class="seg"><button class:on={paper === "a4"} onclick={() => (paper = "a4")}>A4</button><button class:on={paper === "letter"} onclick={() => (paper = "letter")}>Letter</button></div>
    <label><input type="checkbox" bind:checked={landscape} /> Landscape</label>
    <label><input type="checkbox" bind:checked={backgrounds} /> Background colors and images</label>
    <label>Wait <input type="number" min="0" max="15" bind:value={wait} /> s for the page to settle</label>
  </div>
  <small>The page is opened invisibly by Windows' built-in web engine (Edge WebView2) and printed. Pages that need a login show what a logged-out visitor sees.</small>
  {#if last}<div class="panel"><div class="line"><Icon name="check" /><span class="grow cut">{baseName(last)}</span><button onclick={() => reveal(last)}><Icon name="folder" />Show</button></div></div>{/if}
</div>
