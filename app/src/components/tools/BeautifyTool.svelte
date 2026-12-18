<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, reveal, stemOf } from "../../lib/backend";
  import { copyCanvas, imageFromClipboardEvent, loadImagePath, renderBeautify, saveCanvas, type BeautifyOpts } from "../../lib/imaging";
  import { toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";

  // muted backgrounds that fit the app's look; gradients are for the exported image, not the UI
  const BGS = [
    "gradient:#2b5876:#4e4376", "gradient:#355c7d:#c06c84", "gradient:#134e5e:#71b280", "gradient:#e0c3fc:#8ec5fc",
    "gradient:#f5af19:#f12711", "#1c1c1f", "#f2f2f2", "#ffffff", "transparent",
  ];
  let img = $state<HTMLImageElement | null>(null);
  let name = $state("screenshot");
  let o = $state<BeautifyOpts>({ padding: 8, background: BGS[0], radius: 12, shadow: 50, frame: "none", aspect: "auto", scale: 1 });
  let custom = $state("#3a6073");
  let canvas: HTMLCanvasElement | undefined = $state();
  let outSize = $state("");

  async function loadPath(p: string) {
    try {
      img = await loadImagePath(p);
      name = stemOf(baseName(p));
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  async function browse() {
    const sel = await open({ multiple: false, filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "heic", "avif"] }] });
    if (typeof sel === "string") loadPath(sel);
  }
  $effect(() => onDrop((p) => loadPath(p[0])));
  async function onPaste(e: ClipboardEvent) {
    const i = await imageFromClipboardEvent(e);
    if (i) { img = i; name = "screenshot"; }
  }
  $effect(() => {
    const snap = $state.snapshot(o);
    if (img && canvas) {
      renderBeautify(canvas, img, snap);
      outSize = `${canvas.width} × ${canvas.height} px`;
    }
  });
  const sw = (b: string) => (b.startsWith("gradient:") ? `linear-gradient(135deg, ${b.split(":")[1]}, ${b.split(":")[2]})` : b === "transparent" ? "repeating-conic-gradient(#666 0 25%, #333 0 50%) 0 0 / 8px 8px" : b);

  async function save() {
    if (!canvas) return;
    const p = await saveCanvas(canvas, `${name}-beautified`, "png");
    toast(`Saved ${baseName(p)}`);
    await reveal(p);
  }
</script>

<svelte:window onpaste={onPaste} />
<ToolHeader />
<div class="pad ttool">
  {#if img}
    <div class="cols">
      <div class="stage"><canvas bind:this={canvas}></canvas></div>
      <aside class="panel side">
        <div class="opt"><small>Background</small>
          <div class="bgs">
            {#each BGS as b}<button class="bg" class:on={o.background === b} style={`background:${sw(b)}`} aria-label={b} onclick={() => (o.background = b)}></button>{/each}
            <label class="bg custom" style={`background:${custom}`} title="Custom color"><input type="color" bind:value={custom} oninput={() => (o.background = custom)} /></label>
          </div>
        </div>
        <label class="opt"><small>Padding {o.padding}%</small><input type="range" min="0" max="30" bind:value={o.padding} /></label>
        <label class="opt"><small>Rounded corners {o.radius}px</small><input type="range" min="0" max="48" bind:value={o.radius} /></label>
        <label class="opt"><small>Shadow {o.shadow}</small><input type="range" min="0" max="100" bind:value={o.shadow} /></label>
        <div class="opt"><small>Window frame</small><div class="seg"><button class:on={o.frame === "none"} onclick={() => (o.frame = "none")}>None</button><button class:on={o.frame === "light"} onclick={() => (o.frame = "light")}>Light</button><button class:on={o.frame === "dark"} onclick={() => (o.frame = "dark")}>Dark</button></div></div>
        <div class="opt"><small>Shape</small><div class="seg" style="flex-wrap: wrap">{#each ["auto", "16:9", "4:3", "1:1", "9:16"] as a}<button class:on={o.aspect === a} onclick={() => (o.aspect = a as BeautifyOpts["aspect"])}>{a === "auto" ? "Fit" : a}</button>{/each}</div></div>
        <div class="opt"><small>Size</small><div class="seg"><button class:on={o.scale === 1} onclick={() => (o.scale = 1)}>1×</button><button class:on={o.scale === 2} onclick={() => (o.scale = 2)}>2× (sharp)</button></div></div>
        <div class="two"><button onclick={browse}><Icon name="file" />Open</button><button id="bt-copy" onclick={async () => { if (canvas) { await copyCanvas(canvas); toast("Copied. Paste it anywhere with Ctrl+V"); } }}><Icon name="copy" />Copy</button></div>
        <button id="bt-save" class="primary" onclick={save}>Save PNG</button>
        <small>{outSize}</small>
      </aside>
    </div>
  {:else}
    <button class="drop" onclick={browse}><Icon name="up" />Drop an image, paste a screenshot (Ctrl+V), or click to browse<small>Background, padding, rounded corners and shadow for screenshots you share</small></button>
  {/if}
</div>

<style>
  .cols { display: flex; gap: var(--l); align-items: flex-start; flex: 1; min-height: 0; }
  .stage { flex: 1; display: flex; justify-content: center; min-width: 0; }
  canvas { max-width: 100%; max-height: calc(100vh - 200px); background: repeating-conic-gradient(#2a2a2a 0 25%, #222 0 50%) 0 0 / 16px 16px; }
  .side { width: 290px; flex: none; gap: var(--m); overflow: hidden; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: var(--s); }
  .two button { width: 100%; justify-content: center; }
  .opt { display: grid; gap: 6px; }
  .bgs { display: flex; flex-wrap: wrap; gap: 6px; }
  .bg { width: 28px; height: 28px; min-width: 0; padding: 0; border-radius: 6px; border: 2px solid transparent; position: relative; cursor: pointer; }
  .bg.on { border-color: var(--heading); }
  .custom input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
  input[type="range"] { accent-color: var(--accent); width: 100%; }
</style>
