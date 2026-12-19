<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, reveal, stemOf } from "../../lib/backend";
  import { copyCanvas, detectMatchColor, imageFromClipboardEvent, loadImagePath, renderMarkup, saveCanvas, textBox, type Shape, type ShapeKind } from "../../lib/imaging";
  import { nav, toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";

  const redactMode = nav.toolId === "redact-image";
  const TOOLS: { k: ShapeKind; label: string; title?: string }[] = redactMode
    ? [{ k: "redact", label: "Black box" }, { k: "match", label: "Match background", title: "Fill with the surrounding background colour" }, { k: "pixelate", label: "Pixelate" }, { k: "blur", label: "Blur" }]
    : [
        { k: "arrow", label: "Arrow" }, { k: "rect", label: "Box" }, { k: "ellipse", label: "Circle" }, { k: "line", label: "Line" },
        { k: "pen", label: "Pen" }, { k: "highlight", label: "Highlight" }, { k: "text", label: "Text" }, { k: "step", label: "Steps" },
        { k: "pixelate", label: "Pixelate" }, { k: "blur", label: "Blur" }, { k: "redact", label: "Black box" },
        { k: "match", label: "Match background", title: "Fill with the surrounding background colour" },
      ];
  const COLORS = ["#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#0a84ff", "#bf5af2", "#ffffff", "#111111"];

  let img = $state.raw<HTMLImageElement | null>(null);
  let name = $state("image");
  // Shapes are immutable values (never edited in place), so the undo history can keep plain references.
  let shapes = $state.raw<Shape[]>([]);
  let past = $state.raw<Shape[][]>([]);
  let future = $state.raw<Shape[][]>([]);
  let sel = $state<number | null>(null); // selected text / match-background shape
  let tool = $state<ShapeKind>(redactMode ? "redact" : "arrow");
  let color = $state("#ff3b30");
  let width = $state(4);
  let fmt = $state<"png" | "jpg">("png");
  let canvas: HTMLCanvasElement | undefined = $state();
  let cur: Shape | null = null;
  let drag: { i: number; ox: number; oy: number; before: Shape[]; moved: boolean } | null = null;
  let hoverText = $state(false);
  let textAt = $state<{ x: number; y: number; sx: number; sy: number; edit: number | null } | null>(null);
  let textVal = $state("");
  let colorBefore: Shape[] | null = null;

  function reset(i: HTMLImageElement) {
    img = i;
    shapes = [];
    past = [];
    future = [];
    sel = null;
    width = Math.max(3, Math.round(Math.min(i.width, i.height) / 220));
  }
  async function loadPath(p: string) {
    try {
      const i = await loadImagePath(p);
      name = stemOf(baseName(p));
      reset(i);
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  async function browse() {
    const s = await open({ multiple: false, filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif", "avif", "tif", "tiff"] }] });
    if (typeof s === "string") loadPath(s);
  }
  $effect(() => onDrop((p) => loadPath(p[0])));
  async function onPaste(e: ClipboardEvent) {
    if (textAt) return;
    const i = await imageFromClipboardEvent(e);
    if (i) { name = "screenshot"; reset(i); }
  }

  /** Every change goes through here so it can be undone. */
  function commit(next: Shape[], before: Shape[] = shapes) {
    past = [...past, before];
    future = [];
    shapes = next;
  }
  function redraw(extra?: Shape) {
    if (!img || !canvas) return;
    renderMarkup(canvas, img, extra ? [...shapes, extra] : shapes, sel);
  }
  $effect(() => {
    void shapes; void img; void sel; void canvas;
    redraw();
  });

  function imgPos(e: PointerEvent | MouseEvent) {
    const r = canvas!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * canvas!.width, ((e.clientY - r.top) / r.height) * canvas!.height];
  }
  const inRect = (x: number, y: number, b: { x: number; y: number; w: number; h: number }) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  const normBox = (s: Shape) => ({ x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), w: Math.abs(s.x2 - s.x1), h: Math.abs(s.y2 - s.y1) });
  /** Topmost text annotation under the point. */
  function textAtPoint(x: number, y: number) {
    for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i].kind === "text" && inRect(x, y, textBox(shapes[i]))) return i;
    return -1;
  }
  function matchAtPoint(x: number, y: number) {
    for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i].kind === "match" && inRect(x, y, normBox(shapes[i]))) return i;
    return -1;
  }

  function down(e: PointerEvent) {
    if (!img || e.button !== 0) return;
    const [x, y] = imgPos(e);
    // existing text can be grabbed and moved with any tool
    const ti = textAtPoint(x, y);
    if (ti >= 0) {
      sel = ti;
      drag = { i: ti, ox: x - shapes[ti].x1, oy: y - shapes[ti].y1, before: shapes, moved: false };
      canvas!.setPointerCapture(e.pointerId);
      return;
    }
    sel = null;
    if (tool === "text") {
      const r = canvas!.getBoundingClientRect();
      textAt = { x, y, sx: e.clientX - r.left, sy: e.clientY - r.top, edit: null };
      textVal = "";
      setTimeout(() => document.getElementById("mk-text")?.focus());
      return;
    }
    if (tool === "step") {
      commit([...shapes, { kind: "step", x1: x, y1: y, x2: x, y2: y, color, width, n: shapes.filter((s) => s.kind === "step").length + 1 }]);
      return;
    }
    cur = { kind: tool, x1: x, y1: y, x2: x, y2: y, color: tool === "highlight" && color === "#ff3b30" ? "#ffcc00" : color, width, points: tool === "pen" ? [[x, y]] : undefined };
    canvas!.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    if (!img) return;
    let [x, y] = imgPos(e);
    if (drag) {
      const s = shapes[drag.i];
      const nx = x - drag.ox, ny = y - drag.oy;
      if (!drag.moved && Math.hypot(nx - s.x1, ny - s.y1) < 1) return;
      drag.moved = true;
      // a new object each time: the undo history keeps the old one untouched
      shapes = shapes.map((t, i) => (i === drag!.i ? { ...t, x1: nx, y1: ny, x2: nx, y2: ny } : t));
      return;
    }
    if (!cur) {
      hoverText = textAtPoint(x, y) >= 0;
      return;
    }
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
  function up(e: PointerEvent) {
    if (drag) {
      if (drag.moved) { past = [...past, drag.before]; future = []; }
      drag = null;
      return;
    }
    if (!cur) return;
    const c = cur;
    cur = null;
    const big = Math.hypot(c.x2 - c.x1, c.y2 - c.y1) > 4 || (c.points?.length ?? 0) > 2;
    if (big && c.kind === "match") {
      const b = normBox(c);
      const auto = detectMatchColor(img!, shapes, b);
      commit([...shapes, { ...c, color: auto, auto }]);
      sel = shapes.length - 1;
    } else if (big) {
      commit([...shapes, c]);
    } else if (c.kind === "match") {
      // a click (no drag) on an existing Match-background area selects it, so its colour can be changed
      const [x, y] = imgPos(e);
      const mi = matchAtPoint(x, y);
      sel = mi >= 0 ? mi : null;
      redraw();
    } else {
      redraw();
    }
  }
  function dbl(e: MouseEvent) {
    if (!img) return;
    const [x, y] = imgPos(e);
    const ti = textAtPoint(x, y);
    if (ti < 0) return;
    // edit an existing text in place
    const s = shapes[ti];
    const r = canvas!.getBoundingClientRect();
    textAt = { x: s.x1, y: s.y1, sx: (s.x1 / canvas!.width) * r.width, sy: (s.y1 / canvas!.height) * r.height, edit: ti };
    textVal = s.text ?? "";
    sel = ti;
    setTimeout(() => document.getElementById("mk-text")?.focus());
  }
  function commitText() {
    const t = textAt;
    if (!t) return;
    textAt = null;
    if (t.edit != null) {
      const s = shapes[t.edit];
      if (!textVal.trim()) { commit(shapes.filter((_, i) => i !== t.edit)); sel = null; }
      else if (s && textVal !== s.text) commit(shapes.map((x, i) => (i === t.edit ? { ...x, text: textVal } : x)));
      return;
    }
    if (textVal.trim()) {
      commit([...shapes, { kind: "text", x1: t.x, y1: t.y, x2: t.x, y2: t.y, color, width, text: textVal }]);
      sel = shapes.length - 1;
    }
  }
  function undo() {
    const prev = past.at(-1);
    if (!prev) return;
    future = [...future, shapes];
    past = past.slice(0, -1);
    shapes = prev;
    if (sel != null && sel >= shapes.length) sel = null;
  }
  function doRedo() {
    const next = future.at(-1);
    if (!next) return;
    past = [...past, shapes];
    future = future.slice(0, -1);
    shapes = next;
    if (sel != null && sel >= shapes.length) sel = null;
  }
  function key(e: KeyboardEvent) {
    if (textAt) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
    if (e.ctrlKey && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
    else if (e.ctrlKey && e.key.toLowerCase() === "y") { e.preventDefault(); doRedo(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && sel != null) { e.preventDefault(); commit(shapes.filter((_, i) => i !== sel)); sel = null; }
  }

  // Match background: colour of the selected area, or of the newest one
  const matchIdx = $derived.by(() => {
    if (sel != null && shapes[sel]?.kind === "match") return sel;
    if (tool !== "match") return -1;
    for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i].kind === "match") return i;
    return -1;
  });
  function setMatchColor(c: string, final: boolean) {
    const i = matchIdx;
    if (i < 0) return;
    colorBefore ??= shapes;
    shapes = shapes.map((s, j) => (j === i ? { ...s, color: c } : s));
    if (final) { past = [...past, colorBefore]; future = []; colorBefore = null; }
  }

  /** Render a clean copy for export: no selection outline, same renderer as the editor. */
  function exportCanvas() {
    const c = document.createElement("canvas");
    renderMarkup(c, img!, shapes);
    return c;
  }
  async function save() {
    if (!img) return;
    const p = await saveCanvas(exportCanvas(), `${name}-${redactMode ? "redacted" : "annotated"}`, fmt);
    toast(`Saved ${baseName(p)}`);
    await reveal(p);
  }
  async function copy() {
    if (!img) return;
    await copyCanvas(exportCanvas());
    toast("Image copied. Paste it anywhere with Ctrl+V");
  }
</script>

<svelte:window onpaste={onPaste} onkeydown={key} />
<ToolHeader />
<div class="pad ttool">
  {#if img}
    <div class="seg tools">{#each TOOLS as t}<button class:on={tool === t.k} data-tool={t.k} title={t.title} onclick={() => (tool = t.k)}>{t.label}</button>{/each}</div>
    <div class="bar">
      <div class="flex">
        {#if !redactMode}
          <div class="flex sw">{#each COLORS as c}<button class="dot" class:on={color === c} style={`background:${c}`} aria-label={`Color ${c}`} onclick={() => (color = c)}></button>{/each}</div>
          <label class="inline-opts">Size <input type="range" min="1" max="20" bind:value={width} /></label>
        {/if}
        {#if matchIdx >= 0}
          <label class="inline-opts match" title="Detected from the pixels around the area. Pick another colour to override it.">Fill
            <input id="mk-match-color" type="color" value={shapes[matchIdx].color} oninput={(e) => setMatchColor(e.currentTarget.value, false)} onchange={(e) => setMatchColor(e.currentTarget.value, true)} />
            <button id="mk-match-auto" disabled={shapes[matchIdx].color === shapes[matchIdx].auto} onclick={() => setMatchColor(shapes[matchIdx].auto ?? shapes[matchIdx].color, true)}>Auto</button>
          </label>
        {/if}
        <button disabled={!past.length} onclick={undo} title="Ctrl+Z">Undo</button>
        <button disabled={!future.length} onclick={doRedo} title="Ctrl+Y">Redo</button>
      </div>
      <div class="flex">
        <button onclick={browse}><Icon name="file" />Open</button>
        <select class="fmt" bind:value={fmt} aria-label="Format"><option value="png">PNG</option><option value="jpg">JPG</option></select>
        <button onclick={copy}><Icon name="copy" />Copy</button>
        <button id="mk-save" class="primary" onclick={save}>Save</button>
      </div>
    </div>
    {#if redactMode}<small>Drag over what should disappear. Black boxes and Match background are the safest (Match background fills the area with the colour around it, so it blends in); blur and pixelate are best for faces. The saved image contains no metadata (location, camera…).</small>
    {:else}<small>Drag text to move it, double-click it to edit, Delete removes the selected text.</small>{/if}
    <div class="stage">
      <div class="wrap">
        <canvas bind:this={canvas} onpointerdown={down} onpointermove={move} onpointerup={up} ondblclick={dbl} class:text={tool === "text"} class:movable={hoverText}></canvas>
        {#if textAt}
          <textarea id="mk-text" class="ti" style={`left:${textAt.sx}px;top:${textAt.sy}px;color:${textAt.edit != null ? (shapes[textAt.edit]?.color ?? color) : color}`} bind:value={textVal}
            onblur={commitText} onkeydown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commitText(); } if (e.key === "Escape") textAt = null; }} placeholder={textAt.edit != null ? "Edit, Enter to apply" : "Type, Enter to place"}></textarea>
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
  canvas.movable { cursor: move; }
  .match input[type="color"] { width: 32px; height: 26px; padding: 0 2px; flex: none; border: 1px solid var(--edge); border-radius: 4px; background: var(--base); }
  .sw { gap: 4px; }
  .dot { width: 20px; height: 20px; min-width: 0; padding: 0; border-radius: 50%; border: 2px solid transparent; }
  .dot.on { border-color: var(--heading); outline: 2px solid var(--base); }
  .ti { position: absolute; min-width: 180px; height: 60px; flex: none; font: 600 18px "Segoe UI", sans-serif; background: rgba(0, 0, 0, 0.6); border: 1px dashed var(--accent); padding: 4px 6px; }
  .tools { flex-wrap: wrap; align-self: flex-start; }
  /* the last label ("Black box" / "Match background") ran into the bar's right border: widen only that end by
     10 CSS px (≈2.6 mm at 100 %, scales with Windows display scaling). It's button padding, so the highlighted
     and clickable area grow together with the visible box. */
  .tools button:last-child { padding-right: 22px; }
  .tools button[data-tool="match"] { flex: none; padding-left: 12px; } /* longer label: own width instead of the shared one */
  select.fmt { width: auto; flex: none; }
  select { height: 32px; background: var(--base); color: var(--ink); border: 1px solid var(--edge); border-radius: 6px; padding: 0 8px; }
  input[type="range"] { accent-color: var(--accent); width: 90px; }
</style>
