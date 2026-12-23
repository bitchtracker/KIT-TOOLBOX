<script lang="ts">
  import { hit, kbText } from "../lib/keys.svelte";
  import { ask, open } from "@tauri-apps/plugin-dialog";
  import Icon from "./Icon.svelte";
  import { baseName, reveal, stemOf } from "../lib/backend";
  import { copyCanvas, defaultTextSize, detectMatchColor, imageFromClipboardEvent, loadImagePath, renderMarkup, saveCanvas, textBox, textSize, type Shape, type ShapeKind } from "../lib/imaging";
  import { failMessage, replaceQuestion, anchorOf, anchorShift, clampFont, fmtDeg, fmtSize, FONT_MAX, FONT_MIN, handleAt, hitRotatedBox, isResizeId, normDeg, pinnedShift, resizeCursor, resizeFromDrag, rotateFromDrag, selectionOverlay, boxCenter, type Pt, type Rect, type ResizeId } from "../lib/markup";
  import { toast } from "../lib/state.svelte";
  import { onDrop } from "../lib/toolkit";

  let { redact = false, initial = null, initialName = "", onback = null }: {
    redact?: boolean;
    initial?: HTMLImageElement | null;
    initialName?: string;
    onback?: (() => void) | null;
  } = $props();
  const TOOLS: { k: ShapeKind; label: string; title?: string }[] = redact
    ? [{ k: "match", label: "Censor", title: "Censor: fill with the surrounding background colour" }, { k: "pixelate", label: "Pixelate" }, { k: "blur", label: "Blur" }]
    : [
        { k: "arrow", label: "Arrow" }, { k: "rect", label: "Box" }, { k: "ellipse", label: "Circle" }, { k: "line", label: "Line" },
        { k: "pen", label: "Pen" }, { k: "highlight", label: "Highlight" }, { k: "text", label: "Text" }, { k: "step", label: "Steps" },
        { k: "pixelate", label: "Pixelate" }, { k: "blur", label: "Blur" },
        { k: "match", label: "Censor", title: "Censor: fill with the surrounding background colour" },
      ];
  const COLORS = ["#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#0a84ff", "#bf5af2", "#ffffff", "#111111"];

  let img = $state.raw<HTMLImageElement | null>(initial ?? null);
  let name = $state(initialName || "image");
  // Shapes are immutable values (never edited in place), so the undo history can keep plain references.
  let shapes = $state.raw<Shape[]>([]);
  let past = $state.raw<Shape[][]>([]);
  let future = $state.raw<Shape[][]>([]);
  let sel = $state<number | null>(null); // selected text / censor shape
  let tool = $state<ShapeKind>(redact ? "match" : "arrow");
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
  // text rotation: handle drag (one history entry per gesture) and the numeric angle field
  let rotDrag: { i: number; c: Pt; start: Pt; startRot: number; before: Shape[]; moved: boolean } | null = null;
  let rotating = $state(false);
  let hoverHandle = $state(false);
  let rotBefore: Shape[] | null = null;
  let angleEl: HTMLInputElement | undefined = $state();
  // text resizing: corner/edge handle drag (one history entry per gesture) and the numeric font-size field
  let sizeDrag: { i: number; id: ResizeId; s0: Shape; box: Rect; start: Pt; before: Shape[]; moved: boolean } | null = null;
  let resizeCur = $state<string | null>(null); // resize cursor while hovering / dragging a resize handle
  let resizing = $state<ResizeId | null>(null); // handle being dragged
  let sizeBefore: Shape[] | null = null;
  let sizeEl: HTMLInputElement | undefined = $state();
  let dispW = $state(0); // canvas width on screen in CSS px (handles keep a fixed on-screen size)

  function reset(i: HTMLImageElement) {
    img = i;
    shapes = [];
    past = [];
    future = [];
    sel = null;
    width = Math.max(3, Math.round(Math.min(i.width, i.height) / 220));
  }
  if (initial) {
    name = initialName || "image";
    reset(initial);
  }
  let replacing = false;
  /** Swap in a new image; asks first when that would throw away annotations. */
  async function replaceImage(i: HTMLImageElement, nm: string) {
    if (replacing) return;
    replacing = true;
    try {
      const q = replaceQuestion(shapes.length);
      if (q && !(await ask(q, { title: "Kit", kind: "warning", okLabel: "Replace", cancelLabel: "Keep editing" }))) return;
      name = nm;
      reset(i);
    } finally {
      replacing = false;
    }
  }
  async function loadPath(p: string) {
    try {
      const i = await loadImagePath(p);
      await replaceImage(i, stemOf(baseName(p)));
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
    if (i) await replaceImage(i, "screenshot");
  }

  /** Every change goes through here so it can be undone. */
  function commit(next: Shape[], before: Shape[] = shapes) {
    past = [...past, before];
    future = [];
    shapes = next;
  }
  /** Image pixels per CSS pixel of the canvas on screen. */
  const unit = () => (img && dispW > 0 ? img.width / dispW : 1);
  function redraw(extra?: Shape) {
    if (!img || !canvas) return;
    renderMarkup(canvas, img, extra ? [...shapes, extra] : shapes, sel, unit());
  }
  $effect(() => {
    void shapes; void img; void sel; void canvas; void dispW;
    redraw();
  });
  $effect(() => {
    const c = canvas;
    if (!c) return;
    const ro = new ResizeObserver(() => (dispW = c.getBoundingClientRect().width));
    ro.observe(c);
    return () => ro.disconnect();
  });

  function imgPos(e: PointerEvent | MouseEvent) {
    const r = canvas!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * canvas!.width, ((e.clientY - r.top) / r.height) * canvas!.height];
  }
  const inRect = (x: number, y: number, b: { x: number; y: number; w: number; h: number }) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  const normBox = (s: Shape) => ({ x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), w: Math.abs(s.x2 - s.x1), h: Math.abs(s.y2 - s.y1) });
  /** Topmost text annotation under the point (tested in the text's own rotated frame). */
  function textAtPoint(x: number, y: number) {
    for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i].kind === "text" && hitRotatedBox([x, y], textBox(shapes[i]), shapes[i].rot ?? 0)) return i;
    return -1;
  }
  // selected text (or -1), its rotation and its editor overlay (outline + rotation handle)
  const selText = $derived(sel != null && shapes[sel]?.kind === "text" ? sel : -1);
  const selRot = $derived(selText >= 0 ? normDeg(shapes[selText].rot ?? 0) : 0);
  const overlay = $derived(selText >= 0 && img ? selectionOverlay(textBox(shapes[selText]), shapes[selText].rot ?? 0, img.width / Math.max(1, dispW), img.width, img.height) : null);
  /** Image point → CSS px inside the canvas box (for the angle readout). */
  const cssPt = (p: Pt) => (img && dispW ? [(p[0] / img.width) * dispW, (p[1] / img.width) * dispW] : [0, 0]);
  function onRotateHandle(x: number, y: number) {
    return !!overlay && handleAt(overlay, [x, y], unit()) === "rotate";
  }
  /** Resize handle of the selected text under the point, or null. */
  function resizeHandleAt(x: number, y: number): ResizeId | null {
    const id = overlay ? handleAt(overlay, [x, y], unit()) : null;
    return isResizeId(id) ? id : null;
  }
  const selSize = $derived(selText >= 0 ? textSize(shapes[selText]) : 0);
  // keep the angle and size fields in sync with the selected text, but never overwrite what the user is typing
  $effect(() => {
    const v = fmtDeg(selRot);
    if (angleEl && document.activeElement !== angleEl) angleEl.value = v;
  });
  $effect(() => {
    const v = fmtSize(selSize);
    if (sizeEl && document.activeElement !== sizeEl) sizeEl.value = v;
  });
  /**
   * `s` re-rendered at font size `size` (the font is drawn at that size, never scaled as a bitmap), moved so
   * the point at fractions (fx, fy) of its box stays where it was in the rotated frame.
   */
  function resized(s: Shape, size: number, fx: number, fy: number): Shape {
    const next = { ...s, fontSize: size };
    const [dx, dy] = anchorShift(textBox(s), textBox(next), s.rot ?? 0, fx, fy);
    return { ...next, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x1 + dx, y2: s.y1 + dy };
  }
  function matchAtPoint(x: number, y: number) {
    for (let i = shapes.length - 1; i >= 0; i--) if (shapes[i].kind === "match" && inRect(x, y, normBox(shapes[i]))) return i;
    return -1;
  }

  function down(e: PointerEvent) {
    if (!img || e.button !== 0) return;
    const [x, y] = imgPos(e);
    // rotation handle of the selected text: turn it around its centre
    if (selText >= 0 && onRotateHandle(x, y)) {
      const s = shapes[selText];
      rotDrag = { i: selText, c: boxCenter(textBox(s)), start: [x, y], startRot: s.rot ?? 0, before: shapes, moved: false };
      rotating = true;
      canvas!.setPointerCapture(e.pointerId);
      return;
    }
    // resize handle of the selected text: scale it around the opposite corner / edge
    const rh = selText >= 0 ? resizeHandleAt(x, y) : null;
    if (rh) {
      const s = shapes[selText];
      sizeDrag = { i: selText, id: rh, s0: s, box: textBox(s), start: [x, y], before: shapes, moved: false };
      resizing = rh;
      resizeCur = resizeCursor(rh, s.rot ?? 0);
      canvas!.setPointerCapture(e.pointerId);
      return;
    }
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
    if (rotDrag) {
      const r = rotateFromDrag(rotDrag.startRot, rotDrag.c, rotDrag.start, [x, y]);
      if (!rotDrag.moved && Math.hypot(x - rotDrag.start[0], y - rotDrag.start[1]) < unit()) return;
      rotDrag.moved = true;
      shapes = shapes.map((t, i) => (i === rotDrag!.i ? { ...t, rot: r } : t));
      return;
    }
    if (sizeDrag) {
      const d = sizeDrag;
      if (!d.moved && Math.hypot(x - d.start[0], y - d.start[1]) < unit()) return;
      d.moved = true;
      const size = resizeFromDrag(d.box, d.s0.rot ?? 0, d.id, textSize(d.s0), d.start, [x, y]);
      const [fx, fy] = anchorOf(d.id);
      // always computed from the shape at the grab, so the anchor can't drift over many moves
      const next = size === textSize(d.s0) ? d.s0 : resized(d.s0, size, fx, fy);
      if (shapes[d.i] !== next) shapes = shapes.map((t, i) => (i === d.i ? next : t));
      return;
    }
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
      hoverHandle = selText >= 0 && onRotateHandle(x, y);
      const rh = selText >= 0 && !hoverHandle ? resizeHandleAt(x, y) : null;
      resizeCur = rh ? resizeCursor(rh, shapes[selText].rot ?? 0) : null;
      hoverText = !hoverHandle && !rh && textAtPoint(x, y) >= 0;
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
    if (sizeDrag) {
      if (sizeDrag.moved && shapes !== sizeDrag.before) { past = [...past, sizeDrag.before]; future = []; }
      sizeDrag = null;
      resizing = null;
      const [x, y] = imgPos(e);
      const rh = selText >= 0 ? resizeHandleAt(x, y) : null;
      resizeCur = rh ? resizeCursor(rh, shapes[selText].rot ?? 0) : null;
      return;
    }
    if (rotDrag) {
      if (rotDrag.moved) { past = [...past, rotDrag.before]; future = []; }
      rotDrag = null;
      rotating = false;
      return;
    }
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
      // a click (no drag) on an existing Censor area selects it, so its colour can be changed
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
    // rotated text: open the editor box centred on the text (the field itself stays horizontal)
    const [ax, ay] = s.rot ? boxCenter(textBox(s)) : [s.x1, s.y1];
    const off = s.rot ? [-90, -30] : [0, 0];
    textAt = { x: s.x1, y: s.y1, sx: (ax / canvas!.width) * r.width + off[0], sy: (ay / canvas!.height) * r.height + off[1], edit: ti };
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
      else if (s && textVal !== s.text) {
        // rotated text keeps its rotated top-left corner in place when its box grows or shrinks
        const next = { ...s, text: textVal };
        const [dx, dy] = s.rot ? pinnedShift(textBox(s), textBox(next), s.rot) : [0, 0];
        commit(shapes.map((x, i) => (i === t.edit ? { ...next, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x1 + dx, y2: s.y1 + dy } : x)));
      }
      return;
    }
    if (textVal.trim()) {
      commit([...shapes, { kind: "text", x1: t.x, y1: t.y, x2: t.x, y2: t.y, color, width, fontSize: defaultTextSize(width), text: textVal }]);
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
    if (hit(e, "markup.undo")) { e.preventDefault(); undo(); }
    else if (hit(e, "markup.redo")) { e.preventDefault(); doRedo(); }
    else if ((hit(e, "markup.delete") || hit(e, "markup.deleteAlt")) && sel != null) { e.preventDefault(); commit(shapes.filter((_, i) => i !== sel)); sel = null; }
  }

  // Censor: colour of the selected area, or of the newest one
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

  /** Angle field / reset: live while typing, one history entry when the value is committed. */
  function setAngle(v: number, final: boolean) {
    const i = selText;
    if (i < 0 || !Number.isFinite(v)) { if (final) rotBefore = null; return; }
    rotBefore ??= shapes;
    const r = final ? normDeg(v) : v;
    if ((shapes[i].rot ?? 0) !== r) shapes = shapes.map((s, j) => (j === i ? { ...s, rot: r } : s));
    if (final) {
      if (shapes !== rotBefore) { past = [...past, rotBefore]; future = []; }
      rotBefore = null;
      if (angleEl) angleEl.value = fmtDeg(r);
    }
  }
  /**
   * Font-size field: live while typing, one history entry when the value is committed. Scales around the
   * text's centre (rotation and colour stay), always from the size the text had when editing started.
   */
  function setFontSize(v: number, final: boolean) {
    const i = selText;
    const size = clampFont(v);
    if (i < 0 || size == null) {
      if (final) { if (sizeBefore && shapes !== sizeBefore) { past = [...past, sizeBefore]; future = []; } sizeBefore = null; if (sizeEl && i >= 0) sizeEl.value = fmtSize(selSize); }
      return;
    }
    sizeBefore ??= shapes;
    const s0 = sizeBefore[i] ?? shapes[i];
    const next = size === textSize(s0) ? s0 : resized(s0, size, 0.5, 0.5);
    if (shapes[i] !== next) shapes = shapes.map((s, j) => (j === i ? next : s));
    if (final) {
      if (shapes !== sizeBefore) { past = [...past, sizeBefore]; future = []; }
      sizeBefore = null;
      if (sizeEl) sizeEl.value = fmtSize(size);
    }
  }
  // readout in the user's number format, like the angle field (e.g. "32,5" on a German system)
  const degFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const degLabel = (a: number) => degFmt.format(Number(fmtDeg(a)));
  const parseAngle = (t: string) => (t.trim() === "" ? NaN : Number(t.replace(",", ".")));
  const sizeLabel = (v: number) => degFmt.format(Number(fmtSize(v)));

  /** Render a clean copy for export: no selection outline, same renderer as the editor. */
  function exportCanvas() {
    const c = document.createElement("canvas");
    renderMarkup(c, img!, shapes);
    return c;
  }
  async function save() {
    if (!img) return;
    let p: string;
    try {
      p = await saveCanvas(exportCanvas(), `${name}-${redact ? "redacted" : "annotated"}`, fmt);
    } catch (e) {
      toast(failMessage("save the image", e));
      return;
    }
    toast(`Saved ${baseName(p)}`);
    await reveal(p).catch(() => {});
  }
  async function copy() {
    if (!img) return;
    try {
      await copyCanvas(exportCanvas());
    } catch (e) {
      toast(failMessage("copy the image", e));
      return;
    }
    toast("Image copied. Paste it anywhere with Ctrl+V");
  }
</script>

<svelte:window onpaste={onPaste} onkeydown={key} />
<div class="pad ttool">
  {#if img}
    <div class="seg tools">{#each TOOLS as t}<button class:on={tool === t.k} data-tool={t.k} title={t.title} onclick={() => (tool = t.k)}>{t.label}</button>{/each}</div>
    <div class="bar">
      <div class="flex">
        {#if !redact}
          <div class="flex sw">{#each COLORS as c}<button class="dot" class:on={color === c} style={`background:${c}`} aria-label={`Color ${c}`} onclick={() => (color = c)}></button>{/each}</div>
          <label class="inline-opts">Size <input type="range" min="1" max="20" bind:value={width} /></label>
        {/if}
        {#if matchIdx >= 0}
          <label class="inline-opts match" title="Detected from the pixels around the area. Pick another colour to override it.">Fill
            <input id="mk-match-color" type="color" value={shapes[matchIdx].color} oninput={(e) => setMatchColor(e.currentTarget.value, false)} onchange={(e) => setMatchColor(e.currentTarget.value, true)} />
            <button id="mk-match-auto" disabled={shapes[matchIdx].color === shapes[matchIdx].auto} onclick={() => setMatchColor(shapes[matchIdx].auto ?? shapes[matchIdx].color, true)}>Auto</button>
          </label>
        {/if}
        <button disabled={!past.length} onclick={undo} title={kbText("markup.undo")}>Undo</button>
        <button disabled={!future.length} onclick={doRedo} title={kbText("markup.redo")}>Redo</button>
      </div>
      <div class="flex">
        {#if onback}<button onclick={onback}><Icon name="back" />Screenshot</button>{/if}
        <button onclick={browse}><Icon name="file" />Open</button>
        <select class="fmt" bind:value={fmt} aria-label="Format"><option value="png">PNG</option><option value="jpg">JPG</option></select>
        <button onclick={copy}><Icon name="copy" />Copy</button>
        <button id="mk-save" class="primary" onclick={save}>Save</button>
      </div>
    </div>
    {#if redact}<small>Drag over what should disappear. Censor is the safest (it fills the area with the colour around it, so it blends in); blur and pixelate are best for faces. The saved image contains no metadata (location, camera…).</small>
    {:else}
      <!-- one fixed-height row: the hint, or the selected text's controls. Swapping in place keeps the canvas
           from jumping when a text gets selected (a jump would make the second click of a double-click miss). -->
      <div class="ctx">
        {#if selText >= 0}
          <label class="inline-opts rot" title="Rotation of the selected text in degrees (clockwise). Drag the round handle above the text to rotate it freely.">Angle
            <input id="mk-rot" type="number" step="0.1" bind:this={angleEl} oninput={(e) => setAngle(parseAngle(e.currentTarget.value), false)} onchange={(e) => setAngle(parseAngle(e.currentTarget.value), true)}
              onkeydown={(e) => { if (e.key === "Enter") { e.preventDefault(); setAngle(parseAngle(e.currentTarget.value), true); } }} />°
          </label>
          <button id="mk-rot-reset" class="mini" disabled={selRot === 0} title="Reset the rotation to 0°" onclick={() => setAngle(0, true)}>Reset to 0°</button>
          <label class="inline-opts rot" title={`Font size of the selected text in image pixels (${FONT_MIN}–${FONT_MAX}). Drag a square handle on the outline to resize it with the mouse.`}>Font
            <input id="mk-size" type="number" step="1" min={FONT_MIN} max={FONT_MAX} bind:this={sizeEl} oninput={(e) => setFontSize(parseAngle(e.currentTarget.value), false)} onchange={(e) => setFontSize(parseAngle(e.currentTarget.value), true)}
              onkeydown={(e) => { if (e.key === "Enter") { e.preventDefault(); setFontSize(parseAngle(e.currentTarget.value), true); } }} />px
          </label>
          <small class="ctx-hint">Drag the round handle to rotate, a square handle to resize, double-click to edit, Delete removes it.</small>
        {:else}
          <small class="ctx-hint" title="Drag text to move it. Select it to rotate it (round handle) or resize it (square handles), double-click it to edit, Delete removes the selected text.">Drag text to move it. Select it to rotate it (round handle) or resize it (square handles), double-click it to edit, Delete removes the selected text.</small>
        {/if}
      </div>
    {/if}
    <div class="stage">
      <div class="wrap">
        <canvas bind:this={canvas} onpointerdown={down} onpointermove={move} onpointerup={up} ondblclick={dbl} class:text={tool === "text"} class:movable={hoverText} class:rotatable={hoverHandle} class:rotating style:cursor={resizeCur}></canvas>
        {#if rotating && overlay}
          {@const [hx, hy] = cssPt([overlay.handles[0].x, overlay.handles[0].y])}
          <div id="mk-rot-readout" class="rot-readout" style={`left:${hx + 16}px;top:${hy - 30}px`}>{degLabel(selRot)}°</div>
        {/if}
        {#if resizing && overlay}
          {@const h = overlay.handles.find((o) => o.id === resizing) ?? overlay.handles[0]}
          {@const [hx, hy] = cssPt([h.x, h.y])}
          <div id="mk-size-readout" class="rot-readout" style={`left:${hx + 14}px;top:${hy + 10}px`}>{sizeLabel(selSize)} px</div>
        {/if}
        {#if textAt}
          <textarea id="mk-text" class="ti" style={`left:${textAt.sx}px;top:${textAt.sy}px;color:${textAt.edit != null ? (shapes[textAt.edit]?.color ?? color) : color}`} bind:value={textVal}
            onblur={commitText} onkeydown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commitText(); } if (e.key === "Escape") textAt = null; }} placeholder={textAt.edit != null ? "Edit, Enter to apply" : "Type, Enter to place"}></textarea>
        {/if}
      </div>
    </div>
  {:else}
    <button class="drop" onclick={browse}><Icon name="up" />Drop an image, paste a screenshot (Ctrl+V), or click to browse
      <small>{redact ? "Censor, pixelate or blur private details" : "Arrows, boxes, text, highlights and numbered steps"}</small></button>
  {/if}
</div>

<style>
  .stage { flex: 1; min-height: 0; display: flex; justify-content: center; align-items: flex-start; }
  .wrap { position: relative; max-width: 100%; }
  canvas { display: block; max-width: 100%; max-height: calc(100vh - 230px); cursor: crosshair; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.5); touch-action: none; background: repeating-conic-gradient(#2a2a2a 0 25%, #222 0 50%) 0 0 / 16px 16px; }
  canvas.text { cursor: text; }
  canvas.movable { cursor: move; }
  canvas.rotatable { cursor: grab; }
  canvas.rotating { cursor: grabbing; }
  .rot-readout { position: absolute; pointer-events: none; padding: 2px 7px; border-radius: var(--r); background: var(--panel); border: 1px solid var(--edge); color: var(--ink); font: 600 var(--sm) var(--font); font-variant-numeric: tabular-nums; box-shadow: 0 2px 8px #0008; white-space: nowrap; }
  .ctx { display: flex; align-items: center; gap: var(--m); height: 32px; min-width: 0; flex: none; }
  .ctx .ctx-hint { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .ctx button.mini { flex: none; height: 30px; }
  .rot input[type="number"] { width: 68px; height: 30px; flex: none; padding: 0 6px; color: var(--ink); background: var(--base); border: 1px solid var(--edge); border-radius: 6px; }
  .match input[type="color"] { width: 32px; height: 26px; padding: 0 2px; flex: none; border: 1px solid var(--edge); border-radius: 4px; background: var(--base); }
  .sw { gap: 4px; }
  .dot { width: 20px; height: 20px; min-width: 0; padding: 0; border-radius: 50%; border: 2px solid transparent; }
  .dot.on { border-color: var(--heading); outline: 2px solid var(--base); }
  .ti { position: absolute; min-width: 180px; height: 60px; flex: none; font: 600 18px "Segoe UI", sans-serif; background: rgba(0, 0, 0, 0.6); border: 1px dashed var(--accent); padding: 4px 6px; }
  .tools { flex-wrap: wrap; align-self: flex-start; }
  /* the last label ("Censor") needs a little more room than the shared 12px end padding so it doesn't
     run into the bar's right border: 14px is +2 CSS px over the other buttons, pulled back 8 CSS px
     (≈2.1 mm at 96 DPI) from the earlier 22px. It's button padding, so the highlighted and clickable
     area grow together with the visible box. */
  .tools button:last-child { padding-right: 14px; }
  .tools button[data-tool="match"] { flex: none; padding-left: 12px; } /* own width instead of the shared one */
  select.fmt { width: auto; flex: none; }
  select { height: 32px; background: var(--base); color: var(--ink); border: 1px solid var(--edge); border-radius: 6px; padding: 0 8px; }
  input[type="range"] { accent-color: var(--accent); width: 90px; }
</style>
