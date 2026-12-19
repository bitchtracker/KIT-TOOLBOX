// Image editing core for Annotate / Redact Image / Beautify Screenshot: loading, rendering, saving.
import { extOf, makeOutputDir, readFile, removeFile, runCapture, tempDir, uniquePath, writeFile } from "./backend";
import { settings } from "./state.svelte";
import { arrowGeometry, blurSigma, boxCenter, clipRect, detectBackground, gaussianBlurRect, selectionOverlay, toHex, toImage, type Rect } from "./markup";

const BROWSER_OK = ["png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "avif", "ico", "svg"];

function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  // Promise.withResolvers() isn't in this project's TS lib target (es2022)
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This image could not be opened."));
    };
    img.src = url;
  });
}

/** Load any image the app supports. Formats WebView2 can't show (HEIC, TIFF…) go through ffmpeg → PNG. */
export async function loadImagePath(path: string): Promise<HTMLImageElement> {
  if (BROWSER_OK.includes(extOf(path))) {
    const bytes = await readFile(path);
    return blobToImage(new Blob([bytes], { type: extOf(path) === "svg" ? "image/svg+xml" : "" }));
  }
  const tmp = await uniquePath(await tempDir(), "kit-edit.png");
  const r = await runCapture("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", path, "-frames:v", "1", "-update", "1", tmp]);
  try {
    if (r.code !== 0) throw new Error("This image could not be opened.");
    return await blobToImage(new Blob([await readFile(tmp)]));
  } finally {
    await removeFile(tmp); // don't leave copies of the user's images in %TEMP%
  }
}

export async function imageFromClipboardEvent(e: ClipboardEvent): Promise<HTMLImageElement | null> {
  const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
  const f = item?.getAsFile();
  return f ? blobToImage(f) : null;
}

export async function canvasBytes(c: HTMLCanvasElement, fmt: "png" | "jpg" | "webp", quality = 0.92): Promise<Uint8Array<ArrayBuffer>> {
  const type = fmt === "jpg" ? "image/jpeg" : `image/${fmt}`;
  const blob: Blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Could not encode the image"))), type, quality));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Save to today's output folder (never overwrites). Canvas export never carries EXIF/GPS metadata. */
export async function saveCanvas(c: HTMLCanvasElement, name: string, fmt: "png" | "jpg" | "webp" = "png"): Promise<string> {
  const dir = await makeOutputDir(settings.outputRoot);
  const path = await uniquePath(dir, `${name.replace(/[\\/:*?"<>|]/g, "_")}.${fmt}`);
  let src = c;
  if (fmt === "jpg") {
    // JPEG has no transparency: flatten onto white
    src = document.createElement("canvas");
    src.width = c.width;
    src.height = c.height;
    const x = src.getContext("2d")!;
    x.fillStyle = "#fff";
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(c, 0, 0);
  }
  await writeFile(path, await canvasBytes(src, fmt));
  return path;
}

export async function copyCanvas(c: HTMLCanvasElement) {
  const blob: Blob | null = await new Promise((res) => c.toBlob(res, "image/png"));
  if (!blob) throw new Error("Could not encode the image for the clipboard.");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

// ---------- markup (annotate + redact) ----------
export type ShapeKind = "arrow" | "rect" | "ellipse" | "line" | "highlight" | "text" | "step" | "match" | "pixelate" | "blur" | "pen";
/**
 * `match` = Censor: `color` is the opaque fill, `auto` the colour detected around the area.
 * `rot` (text only): rotation in degrees, clockwise, around the centre of `textBox`; missing or 0 = unrotated.
 * `fontSize` (text only): font size in image px, independent of the pen width; missing = derived from `width`
 * (texts placed before resizing existed).
 */
export interface Shape { kind: ShapeKind; x1: number; y1: number; x2: number; y2: number; color: string; width: number; text?: string; n?: number; points?: [number, number][]; auto?: string; rot?: number; fontSize?: number }

const norm = (s: Shape) => ({ x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), w: Math.abs(s.x2 - s.x1), h: Math.abs(s.y2 - s.y1) });
export const PRIVACY: ShapeKind[] = ["match", "pixelate", "blur"];
const isPrivacy = (s: Shape) => PRIVACY.includes(s.kind);

// The image with every privacy shape burned in is cached, so live drawing (pointer moves) doesn't redo
// the blur on every frame. Keyed by the image and the privacy shapes.
const baseCache = new WeakMap<object, { key: string; canvas: HTMLCanvasElement }>();
function privacyKey(shapes: Shape[]) {
  return JSON.stringify(shapes.filter(isPrivacy).map((s) => [s.kind, Math.round(s.x1), Math.round(s.y1), Math.round(s.x2), Math.round(s.y2), s.kind === "match" ? s.color : 0]));
}

/** The image with the privacy shapes applied to its pixels (in drawing order). */
export function privacyBase(img: CanvasImageSource & { width: number; height: number }, shapes: Shape[]): HTMLCanvasElement {
  const key = privacyKey(shapes);
  const hit = baseCache.get(img);
  if (hit && hit.key === key && hit.canvas.width === img.width && hit.canvas.height === img.height) return hit.canvas;
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  for (const s of shapes) {
    if (!isPrivacy(s)) continue;
    const { x, y, w, h } = norm(s);
    if (w < 2 || h < 2) continue;
    if (s.kind === "match") {
      // solid, fully opaque fill in the surrounding background colour
      ctx.globalAlpha = 1;
      ctx.fillStyle = s.color;
      ctx.fillRect(x, y, w, h);
    } else if (s.kind === "pixelate") {
      const cell = Math.max(8, Math.round(Math.min(img.width, img.height) / 60));
      const tmp = document.createElement("canvas");
      tmp.width = Math.max(1, Math.round(w / cell));
      tmp.height = Math.max(1, Math.round(h / cell));
      const t = tmp.getContext("2d")!;
      t.drawImage(c, x, y, w, h, 0, 0, tmp.width, tmp.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tmp, 0, 0, tmp.width, tmp.height, x, y, w, h);
      ctx.imageSmoothingEnabled = true;
    } else if (s.kind === "blur") {
      // real Gaussian blur of the underlying pixels, only inside the area (see markup.ts)
      const sigma = blurSigma(img.width, img.height, w, h);
      const pad = Math.ceil(sigma * 3);
      const r = clipRect({ x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad }, c.width, c.height);
      if (!r) continue;
      const id = ctx.getImageData(r.x, r.y, r.w, r.h);
      gaussianBlurRect(id.data, r.w, r.h, { x: x - r.x, y: y - r.y, w, h }, sigma);
      ctx.putImageData(id, r.x, r.y);
    }
  }
  baseCache.set(img, { key, canvas: c });
  return c;
}

/** Background colour around `rect` on the image as it currently looks (earlier censoring included). */
export function detectMatchColor(img: CanvasImageSource & { width: number; height: number }, shapes: Shape[], rect: Rect): string {
  const base = privacyBase(img, shapes);
  const pad = 8;
  const r = clipRect({ x: rect.x - pad, y: rect.y - pad, w: rect.w + 2 * pad, h: rect.h + 2 * pad }, base.width, base.height);
  if (!r) return "#ffffff";
  const id = base.getContext("2d", { willReadFrequently: true })!.getImageData(r.x, r.y, r.w, r.h);
  return toHex(detectBackground(id.data, r.w, r.h, { x: rect.x - r.x, y: rect.y - r.y, w: rect.w, h: rect.h }));
}

const TEXT_FONT = (size: number) => `600 ${size}px "Segoe UI", system-ui, sans-serif`;
/** Font size a new text gets from the pen width (also the fallback for texts without `fontSize`). */
export const defaultTextSize = (width: number) => Math.max(12, width * 6);
/** Font size of a text annotation in image px. */
export const textSize = (s: Shape) => s.fontSize ?? defaultTextSize(s.width);
let measureCtx: CanvasRenderingContext2D | null = null;
/** Bounding box of a text annotation in image pixels (for clicking/selecting/moving it). */
export function textBox(s: Shape): Rect {
  measureCtx ??= document.createElement("canvas").getContext("2d")!;
  const size = textSize(s);
  measureCtx.font = TEXT_FONT(size);
  const lines = (s.text ?? "").split("\n");
  const w = Math.max(...lines.map((l) => measureCtx!.measureText(l).width), size * 0.5);
  const pad = Math.max(2, size / 7);
  return { x: s.x1 - pad, y: s.y1 - pad, w: w + pad * 2, h: lines.length * size * 1.2 + pad };
}

/**
 * Draw the image plus all shapes onto `c` at full image resolution. `selected` draws an editor-only
 * selection outline around that shape (for text also the rotation and resize handles); never pass it when exporting.
 * `unit` = image pixels per CSS pixel on screen, so the overlay keeps its on-screen size at any zoom.
 */
export function renderMarkup(c: HTMLCanvasElement, img: CanvasImageSource & { width: number; height: number }, shapes: Shape[], selected: number | null = null, unit?: number) {
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d")!;
  // privacy shapes first, from the ORIGINAL pixels, so nothing drawn later can leak through
  ctx.drawImage(privacyBase(img, shapes), 0, 0);
  for (const s of shapes) {
    const { x, y, w, h } = norm(s);
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = s.width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    switch (s.kind) {
      case "rect":
        ctx.strokeRect(x, y, w, h);
        break;
      case "ellipse":
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
        ctx.stroke();
        break;
      case "line":
        ctx.beginPath();
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
        ctx.stroke();
        break;
      case "arrow": {
        // straight butt-capped shaft + sharp filled head pointing at the drag's end point
        const g = arrowGeometry(s.x1, s.y1, s.x2, s.y2, s.width);
        ctx.lineCap = "butt";
        ctx.beginPath();
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(g.shaftEnd[0], g.shaftEnd[1]);
        ctx.stroke();
        ctx.lineJoin = "miter";
        ctx.beginPath();
        ctx.moveTo(g.head[0][0], g.head[0][1]);
        ctx.lineTo(g.head[1][0], g.head[1][1]);
        ctx.lineTo(g.head[2][0], g.head[2][1]);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case "highlight":
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = 1;
        break;
      case "pen":
        if (s.points?.length) {
          ctx.beginPath();
          ctx.moveTo(s.points[0][0], s.points[0][1]);
          for (const [px, py] of s.points.slice(1)) ctx.lineTo(px, py);
          ctx.stroke();
        }
        break;
      case "text": {
        const size = textSize(s);
        ctx.font = TEXT_FONT(size);
        ctx.textBaseline = "top";
        ctx.lineWidth = Math.max(2, size / 7);
        ctx.strokeStyle = "rgba(0,0,0,.55)";
        const lines = (s.text ?? "").split("\n");
        const rot = s.rot ?? 0;
        if (rot) {
          // turn around the centre of the text's box (same centre as hit testing and the editor overlay)
          const [cx, cy] = boxCenter(textBox(s));
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate((rot * Math.PI) / 180);
          ctx.translate(-cx, -cy);
        }
        lines.forEach((ln, i) => {
          ctx.strokeText(ln, s.x1, s.y1 + i * size * 1.2);
          ctx.fillText(ln, s.x1, s.y1 + i * size * 1.2);
        });
        if (rot) ctx.restore();
        break;
      }
      case "step": {
        const r = Math.max(14, s.width * 4, Math.min(c.width, c.height) / 45);
        ctx.beginPath();
        ctx.arc(s.x1, s.y1, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.font = `700 ${r * 1.15}px "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(s.n ?? 1), s.x1, s.y1 + r * 0.05);
        ctx.textAlign = "start";
        break;
      }
    }
  }
  const sel = selected != null ? shapes[selected] : undefined;
  if (sel?.kind === "text") {
    drawTextSelection(ctx, sel, unit ?? Math.max(1, Math.max(img.width, img.height) / 900), img.width, img.height);
  } else if (sel) {
    const b = norm(sel);
    const u = Math.max(1, Math.round(Math.max(img.width, img.height) / 900)); // ~1 screen px at typical zoom
    ctx.save();
    ctx.lineWidth = u * 1.5;
    ctx.setLineDash([u * 5, u * 4]);
    ctx.strokeStyle = "rgba(255,255,255,0.95)";
    ctx.strokeRect(b.x - u * 2, b.y - u * 2, b.w + u * 4, b.h + u * 4);
    ctx.lineDashOffset = u * 5;
    ctx.strokeStyle = "rgba(10,132,255,0.95)";
    ctx.strokeRect(b.x - u * 2, b.y - u * 2, b.w + u * 4, b.h + u * 4);
    ctx.restore();
  }
}

/** Editor-only overlay of a selected text: rotated dashed outline, stem, circular rotation handle and square
 * resize handles (turned with the text). */
function drawTextSelection(ctx: CanvasRenderingContext2D, s: Shape, u: number, W: number, H: number) {
  const deg = s.rot ?? 0;
  const o = selectionOverlay(textBox(s), deg, u, W, H);
  const outline = () => {
    ctx.beginPath();
    o.corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  };
  ctx.save();
  ctx.lineWidth = u * 1.5;
  ctx.setLineDash([u * 5, u * 4]);
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  outline();
  ctx.stroke();
  ctx.lineDashOffset = u * 5;
  ctx.strokeStyle = "rgba(10,132,255,0.95)";
  outline();
  ctx.stroke();
  ctx.setLineDash([]);
  // stem: solid, so the handle reads as attached to the box but clearly separate from its dashed outline
  ctx.beginPath();
  ctx.moveTo(o.stem[0][0], o.stem[0][1]);
  ctx.lineTo(o.stem[1][0], o.stem[1][1]);
  ctx.strokeStyle = "rgba(10,132,255,0.95)";
  ctx.lineWidth = u * 1.5;
  ctx.stroke();
  for (const h of o.handles) {
    ctx.beginPath();
    if (h.id !== "rotate") {
      // resize handle: small white square, aligned with the rotated outline
      const sq = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as [number, number][]).map(([dx, dy]) => toImage([h.x + dx * h.r, h.y + dy * h.r], [h.x, h.y], deg));
      sq.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.lineWidth = u * 1.5;
      ctx.strokeStyle = "rgba(10,132,255,1)";
      ctx.stroke();
      continue;
    }
    ctx.arc(h.x, h.y, h.r, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.lineWidth = u * 1.5;
    ctx.strokeStyle = "rgba(10,132,255,1)";
    ctx.stroke();
    if (h.id === "rotate") {
      // circular-arrow glyph inside the handle
      const r = h.r * 0.5, a0 = -Math.PI * 0.35, a1 = Math.PI * 1.15;
      ctx.beginPath();
      ctx.arc(h.x, h.y, r, a0, a1);
      ctx.lineWidth = u * 1.4;
      ctx.lineCap = "round";
      ctx.stroke();
      const ex = h.x + r * Math.cos(a0), ey = h.y + r * Math.sin(a0), k = u * 2.6;
      ctx.beginPath();
      ctx.moveTo(ex + k * 0.9, ey + k * 0.2);
      ctx.lineTo(ex, ey);
      ctx.lineTo(ex + k * 0.1, ey + k);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// ---------- beautify ----------
export interface BeautifyOpts {
  padding: number; // % of the larger image side
  background: string; // css color, "transparent", or "gradient:<c1>:<c2>"
  radius: number; // px at image scale
  shadow: number; // 0..100
  frame: "none" | "light" | "dark";
  aspect: "auto" | "16:9" | "4:3" | "1:1" | "9:16";
  scale: number;
}

export function renderBeautify(c: HTMLCanvasElement, img: CanvasImageSource & { width: number; height: number }, o: BeautifyOpts) {
  const s = o.scale;
  const bar = o.frame === "none" ? 0 : Math.round(Math.max(28, img.width * 0.028));
  const iw = img.width * s, ih = (img.height + bar) * s;
  const pad = Math.round((Math.max(img.width, img.height) * o.padding) / 100) * s;
  let W = iw + pad * 2, H = ih + pad * 2;
  if (o.aspect !== "auto") {
    const [a, b] = o.aspect.split(":").map(Number);
    if (W / H < a / b) W = Math.round((H * a) / b);
    else H = Math.round((W * b) / a);
  }
  c.width = Math.round(W);
  c.height = Math.round(H);
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, W, H);
  if (o.background.startsWith("gradient:")) {
    const [, c1, c2] = o.background.split(":");
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, c1);
    g.addColorStop(1, c2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  } else if (o.background !== "transparent") {
    ctx.fillStyle = o.background;
    ctx.fillRect(0, 0, W, H);
  }
  const x = (W - iw) / 2, y = (H - ih) / 2, r = o.radius * s;
  const path = () => {
    ctx.beginPath();
    ctx.roundRect(x, y, iw, ih, r);
  };
  if (o.shadow > 0) {
    // Draw only the shadow: fill the rounded rect on a scratch canvas, then punch the rect out again so it
    // doesn't show as a solid black box through transparent or semi-transparent image pixels.
    const sc = document.createElement("canvas");
    sc.width = c.width;
    sc.height = c.height;
    const sx = sc.getContext("2d")!;
    sx.shadowColor = `rgba(0,0,0,${(0.15 + o.shadow / 200).toFixed(2)})`;
    sx.shadowBlur = (o.shadow / 100) * 60 * s;
    sx.shadowOffsetY = (o.shadow / 100) * 18 * s;
    sx.fillStyle = "#000";
    sx.beginPath();
    sx.roundRect(x, y, iw, ih, r);
    sx.fill();
    sx.shadowColor = "transparent";
    sx.globalCompositeOperation = "destination-out";
    sx.beginPath();
    sx.roundRect(x, y, iw, ih, r);
    sx.fill();
    ctx.drawImage(sc, 0, 0);
  }
  ctx.save();
  path();
  ctx.clip();
  if (bar) {
    ctx.fillStyle = o.frame === "dark" ? "#2b2b2e" : "#ececee";
    ctx.fillRect(x, y, iw, bar * s);
    const dots = ["#ff5f57", "#febc2e", "#28c840"];
    dots.forEach((d, i) => {
      ctx.fillStyle = d;
      ctx.beginPath();
      ctx.arc(x + (bar * 0.6 + i * bar * 0.55) * s, y + (bar / 2) * s, bar * 0.17 * s, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  ctx.drawImage(img, x, y + bar * s, img.width * s, img.height * s);
  ctx.restore();
}
