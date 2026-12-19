<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import BoxLayer, { type LBox } from "../BoxLayer.svelte";
  import MarkupEditor from "../MarkupEditor.svelte";
  import { baseName, removeFile, reveal, runCapture, stemOf, tempDir, uniquePath } from "../../lib/backend";
  import { copyCanvas, imageFromClipboardEvent, loadImagePath, saveCanvas } from "../../lib/imaging";
  import { listScreens, type Screen } from "../../lib/screens";
  import { toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";

  const IMAGE_EXT = ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif", "avif", "tif", "tiff"];
  let screens = $state<Screen[]>([]);
  let screen = $state(0);
  let delay = $state(0);
  let hide = $state(true);
  let busy = $state(false);
  let img = $state<HTMLImageElement | null>(null);
  let boxes = $state<LBox[]>([]);
  let editing = $state<{ img: HTMLImageElement; name: string } | null>(null);
  $effect(() => { listScreens().then((s) => (screens = s)); });
  $effect(() => onDrop((paths) => { if (!editing && paths[0]) void openPath(paths[0]); }));

  async function openPath(p: string) {
    try {
      const i = await loadImagePath(p);
      editing = { img: i, name: stemOf(baseName(p)) };
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  async function openImage() {
    const sel = await open({ multiple: false, filters: [{ name: "Image", extensions: IMAGE_EXT }] });
    if (typeof sel === "string") await openPath(sel);
  }
  async function onPaste(e: ClipboardEvent) {
    if (editing) return;
    const i = await imageFromClipboardEvent(e);
    if (i) editing = { img: i, name: "screenshot" };
  }

  async function capture() {
    busy = true;
    const w = getCurrentWindow();
    try {
      if (hide) await w.minimize();
      await new Promise((r) => setTimeout(r, (hide ? 450 : 0) + delay * 1000));
      const a = screens[screen]?.area ?? { x: 0, y: 0, w: 0, h: 0 };
      const tmp = await uniquePath(await tempDir(), "kit-screenshot.png");
      const r = await runCapture("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-f", "gdigrab", "-framerate", "1",
        ...(a.w ? ["-offset_x", String(a.x), "-offset_y", String(a.y), "-video_size", `${a.w}x${a.h}`] : []), "-i", "desktop", "-frames:v", "1", "-update", "1", tmp]);
      if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "Capture failed");
      try {
        img = await loadImagePath(tmp);
      } finally {
        await removeFile(tmp); // the capture lives on only in memory until you save it
      }
      boxes = [];
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    } finally {
      if (hide) { await w.unminimize(); await w.setFocus(); }
      busy = false;
    }
  }
  function cropped(): HTMLCanvasElement {
    const c = document.createElement("canvas");
    const b = boxes[0];
    const [x, y, cw, ch] = b && b.w > 0.01 ? [b.x * img!.width, b.y * img!.height, b.w * img!.width, b.h * img!.height].map(Math.round) : [0, 0, img!.width, img!.height];
    c.width = cw;
    c.height = ch;
    c.getContext("2d")!.drawImage(img!, x, y, cw, ch, 0, 0, cw, ch);
    return c;
  }
  const stamp = () => new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-");
  async function save() {
    const p = await saveCanvas(cropped(), `Screenshot ${stamp()}`, "png");
    toast(`Saved ${baseName(p)}`);
    await reveal(p);
  }
  async function annotate() {
    const p = await saveCanvas(cropped(), `Screenshot ${stamp()}`, "png");
    const i = await loadImagePath(p);
    editing = { img: i, name: stemOf(baseName(p)) };
  }
</script>

<svelte:window onpaste={onPaste} />

<ToolHeader />
{#if editing}
  <MarkupEditor redact={false} initial={editing.img} initialName={editing.name} onback={() => (editing = null)} />
{:else}
  <div class="pad ttool">
    <div class="bar">
      <div class="flex">
        {#if screens.length > 1}<select bind:value={screen} aria-label="Screen">{#each screens as s, i}<option value={i}>{s.label}</option>{/each}</select>{/if}
        <div class="seg">{#each [0, 3, 5, 10] as d}<button class:on={delay === d} onclick={() => (delay = d)}>{d ? `${d} s delay` : "Now"}</button>{/each}</div>
        <label class="inline-opts"><input type="checkbox" bind:checked={hide} /> Hide Kit while capturing</label>
      </div>
      <div class="flex">
        <button id="shot-open" onclick={openImage}><Icon name="file" />Open image…</button>
        <button id="shot-go" class="primary" disabled={busy} onclick={capture}><Icon name="Images" />{img ? "Capture again" : "Take screenshot"}</button>
      </div>
    </div>
    {#if img}
      <div class="bar">
        <small>Drag over the image to keep only part of it (optional).</small>
        <div class="flex">
          {#if boxes.length}<button onclick={() => (boxes = [])}>Whole image</button>{/if}
          <button onclick={async () => { await copyCanvas(cropped()); toast("Copied. Paste with Ctrl+V"); }}><Icon name="copy" />Copy</button>
          <button onclick={annotate}>Annotate…</button>
          <button id="shot-save" class="primary" onclick={save}>Save PNG</button>
        </div>
      </div>
      <div class="stage">
        <div class="wrap" style={`aspect-ratio: ${img.width} / ${img.height}`}>
          <img src={img.src} alt="Screenshot" draggable="false" />
          <BoxLayer bind:boxes single style="crop" />
        </div>
      </div>
      <small>{img.width} × {img.height} px</small>
    {:else}
      <p class="muted">Captures the {screens.length > 1 ? "chosen screen" : "screen"} as a PNG. Kit hides itself for the moment of the shot. You can also open an image (Open image…), paste one with Ctrl+V, or drop one here to annotate it.</p>
    {/if}
  </div>
{/if}

<style>
  .stage { display: flex; justify-content: center; }
  .wrap { position: relative; width: min(100%, calc((100vh - 280px) * 16 / 9)); max-height: calc(100vh - 280px); box-shadow: 0 2px 12px rgba(0, 0, 0, 0.5); }
  .wrap img { width: 100%; height: 100%; display: block; }
  select { height: 34px; background: var(--base); color: var(--ink); border: 1px solid var(--edge); border-radius: 6px; padding: 0 8px; }
  .muted { color: var(--muted); }
</style>
