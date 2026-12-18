<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, reveal, stemOf } from "../../lib/backend";
  import { copyCanvas, imageFromClipboardEvent, loadImagePath, renderMarkup, saveCanvas, type Shape, type ShapeKind } from "../../lib/imaging";
  import { nav, toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";

  const redactMode = nav.toolId === "redact-image";
  const TOOLS: { k: ShapeKind; label: string }[] = redactMode
    ? [{ k: "redact", label: "Black box" }, { k: "pixelate", label: "Pixelate" }, { k: "blur", label: "Blur" }]
    : [
        { k: "arrow", label: "Arrow" }, { k: "rect", label: "Box" }, { k: "ellipse", label: "Circle" }, { k: "line", label: "Line" },
        { k: "pen", label: "Pen" }, { k: "highlight", label: "Highlight" }, { k: "text", label: "Text" }, { k: "step", label: "Steps" },
        { k: "pixelate", label: "Pixelate" }, { k: "blur", label: "Blur" }, { k: "redact", label: "Black box" },
      ];
  const COLORS = ["#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#0a84ff", "#bf5af2", "#ffffff", "#111111"];

  let img = $state<HTMLImageElement | null>(null);
  let name = $state("image");
  let shapes = $state<Shape[]>([]);
  let redo = $state<Shape[]>([]);
  let tool = $state<ShapeKind>(redactMode ? "redact" : "arrow");
  let color = $state("#ff3b30");
  let width = $state(4);
  let fmt = $state<"png" | "jpg">("png");
  let canvas: HTMLCanvasElement | undefined = $state();
  let cur: Shape | null = null;
  let textAt = $state<{ x: number; y: number; sx: number; sy: number } | null>(null);
  let textVal = $state("");

  async function loadPath(p: string) {
    try {
      img = await loadImagePath(p);
      name = stemOf(baseName(p));
      shapes = [];
      redo = [];
      width = Math.max(3, Math.round(Math.min(img.width, img.height) / 220));
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  async function browse() {
    const sel = await open({ multiple: false, filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif", "avif", "tif", "tiff"] }] });
    if (typeof sel === "string") loadPath(sel);
  }
  $effect(() => onDrop((p) => loadPath(p[0])));
  async function onPaste(e: ClipboardEvent) {
    const i = await imageFromClipboardEvent(e);
    if (i) { img = i; name = "screenshot"; shapes = []; redo = []; width = Math.max(3, Math.round(Math.min(i.width, i.height) / 220)); }
  }

  const all = $derived(cur ? [...shapes] : shapes);
  function redraw(extra?: Shape) {
    if (!img || !canvas) return;
    renderMarkup(canvas, img, extra ? [...shapes, extra] : shapes);
  }
  $effect(() => {
    void all;
    void img;
    redraw();
  });

  function imgPos(e: PointerEvent | MouseEvent) {
    const r = canvas!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * canvas!.width, ((e.clientY - r.top) / r.height) * canvas!.height];
  }
  function down(e: PointerEvent) {
    if (!img || e.button !== 0) return;
    const [x, y] = imgPos(e);
    if (tool === "text") {
      const r = canvas!.getBoundingClientRect();
      textAt = { x, y, sx: e.clientX - r.left, sy: e.clientY - r.top };
      textVal = "";
      setTimeout(() => document.getElementById("mk-text")?.focus());
      return;
    }
    if (tool === "step") {
      shapes = [...shapes, { kind: "step", x1: x, y1: y, x2: x, y2: y, color, width, n: shapes.filter((s) => s.kind === "step").length + 1 }];
      redo = [];
      return;
    }
    cur = { kind: tool, x1: x, y1: y, x2: x, y2: y, color: tool === "highlight" && color === "#ff3b30" ? "#ffcc00" : color, width, points: tool === "pen" ? [[x, y]] : undefined };
    canvas!.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!cur) return;
    let [x, y] = imgPos(e);
    if (e.shiftKey && (cur.kind === "line" || cur.kind === "arrow")) {
      // snap to 45°
      const a = Math.round(Math.atan2(y - cur.y1, x - cur.x1) / (Math.PI / 4)) * (Math.PI / 4);
      const d = Math.hypot(x - cur.x1, y - cur.y1);
      x = cur.x1 + d * Math.cos(a);
      y = cur.y1 + d * Math.sin(a);
    }
    cur.x2 = x;
    cur.y2 = y;
    cur.points?.push([x, y]);
    redraw(cur);
  }
  function up() {
    if (!cur) return;
    const big = Math.hypot(cur.x2 - cur.x1, cur.y2 - cur.y1) > 4 || (cur.points?.length ?? 0) > 2;
    if (big) { shapes = [...shapes, cur]; redo = []; }
    cur = null;
    redraw();
  }
  function commitText() {
    if (textAt && textVal.trim()) { shapes = [...shapes, { kind: "text", x1: textAt.x, y1: textAt.y, x2: textAt.x, y2: textAt.y, color, width, text: textVal }]; redo = []; }
    textAt = null;
  }
  function undo() {
    const s = shapes.at(-1);
    if (!s) return;
    shapes = shapes.slice(0, -1);
    redo = [...redo, s];
  }
  function doRedo() {
    const s = redo.at(-1);
    if (!s) return;
    redo = redo.slice(0, -1);
    shapes = [...shapes, s];
  }
  function key(e: KeyboardEvent) {
    if (textAt) return;
    if (e.ctrlKey && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
    else if (e.ctrlKey && e.key.toLowerCase() === "y") { e.preventDefault(); doRedo(); }
  }
  async function save() {
    if (!canvas) return;
    redraw();
    const p = await saveCanvas(canvas, `${name}-${redactMode ? "redacted" : "annotated"}`, fmt);
    toast(`Saved ${baseName(p)}`);
    await reveal(p);
  }
  async function copy() {
    if (!canvas) return;
    redraw();
    await copyCanvas(canvas);
    toast("Image copied. Paste it anywhere with Ctrl+V");
  }
</script>

<svelte:window onpaste={onPaste} onkeydown={key} />
<ToolHeader />
<div class="pad ttool">
  {#if img}
    <div class="seg tools">{#each TOOLS as t}<button class:on={tool === t.k} data-tool={t.k} onclick={() => (tool = t.k)}>{t.label}</button>{/each}</div>
    <div class="bar">
      <div class="flex">
        {#if !redactMode}
          <div class="flex sw">{#each COLORS as c}<button class="dot" class:on={color === c} style={`background:${c}`} aria-label={`Color ${c}`} onclick={() => (color = c)}></button>{/each}</div>
          <label class="inline-opts">Size <input type="range" min="1" max="20" bind:value={width} /></label>
        {/if}
        <button disabled={!shapes.length} onclick={undo} title="Ctrl+Z">Undo</button>
        <button disabled={!redo.length} onclick={doRedo} title="Ctrl+Y">Redo</button>
      </div>
      <div class="flex">
        <button onclick={browse}><Icon name="file" />Open</button>
        <select class="fmt" bind:value={fmt} aria-label="Format"><option value="png">PNG</option><option value="jpg">JPG</option></select>
        <button onclick={copy}><Icon name="copy" />Copy</button>
        <button id="mk-save" class="primary" onclick={save}>Save</button>
      </div>
    </div>
    {#if redactMode}<small>Drag over what should disappear. Black boxes are the safest: blur and pixelate hide text well but are best for faces. The saved image contains no metadata (location, camera…).</small>{/if}
    <div class="stage">
      <div class="wrap">
        <canvas bind:this={canvas} onpointerdown={down} onpointermove={move} onpointerup={up} class:text={tool === "text"}></canvas>
        {#if textAt}
          <textarea id="mk-text" class="ti" style={`left:${textAt.sx}px;top:${textAt.sy}px;color:${color}`} bind:value={textVal}
            onblur={commitText} onkeydown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commitText(); } if (e.key === "Escape") textAt = null; }} placeholder="Type, Enter to place"></textarea>
        {/if}
      </div>
    </div>
  {:else}
    <button class="drop" onclick={browse}><Icon name="up" />Drop an image, paste a screenshot (Ctrl+V), or click to browse
      <small>{redactMode ? "Black out, pixelate or blur private details" : "Arrows, boxes, text, highlights and numbered steps"}</small></button>
  {/if}
</div>

<style>
  .stage { flex: 1; min-height: 0; display: flex; justify-content: center; align-items: flex-start; }
  .wrap { position: relative; max-width: 100%; }
  canvas { display: block; max-width: 100%; max-height: calc(100vh - 230px); cursor: crosshair; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.5); touch-action: none; background: repeating-conic-gradient(#2a2a2a 0 25%, #222 0 50%) 0 0 / 16px 16px; }
  canvas.text { cursor: text; }
  .sw { gap: 4px; }
  .dot { width: 20px; height: 20px; min-width: 0; padding: 0; border-radius: 50%; border: 2px solid transparent; }
  .dot.on { border-color: var(--heading); outline: 2px solid var(--base); }
  .ti { position: absolute; min-width: 180px; height: 60px; flex: none; font: 600 18px "Segoe UI", sans-serif; background: rgba(0, 0, 0, 0.6); border: 1px dashed var(--accent); padding: 4px 6px; }
  .tools { flex-wrap: wrap; align-self: flex-start; }
  select.fmt { width: auto; flex: none; }
  select { height: 32px; background: var(--base); color: var(--ink); border: 1px solid var(--edge); border-radius: 6px; padding: 0 8px; }
  input[type="range"] { accent-color: var(--accent); width: 90px; }
</style>
