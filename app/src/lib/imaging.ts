// Image editing core for Annotate / Redact Image / Beautify Screenshot: loading, rendering, saving.
import { extOf, makeOutputDir, readFile, removeFile, runCapture, tempDir, uniquePath, writeFile } from "./backend";
import { settings } from "./state.svelte";

const BROWSER_OK = ["png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "avif", "ico", "svg"];

function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("This image could not be opened."));
    img.src = URL.createObjectURL(blob);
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
  const blob: Blob = await new Promise((res) => c.toBlob((b) => res(b!), "image/png"));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

// ---------- markup (annotate + redact) ----------
export type ShapeKind = "arrow" | "rect" | "ellipse" | "line" | "highlight" | "text" | "step" | "redact" | "pixelate" | "blur" | "pen";
export interface Shape { kind: ShapeKind; x1: number; y1: number; x2: number; y2: number; color: string; width: number; text?: string; n?: number; points?: [number, number][] }

const norm = (s: Shape) => ({ x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), w: Math.abs(s.x2 - s.x1), h: Math.abs(s.y2 - s.y1) });

/** Draw the image plus all shapes onto `c` at full image resolution. */
export function renderMarkup(c: HTMLCanvasElement, img: CanvasImageSource & { width: number; height: number }, shapes: Shape[]) {
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0);
  // privacy shapes first, from the ORIGINAL pixels, so nothing drawn later can leak through
  for (const s of shapes) {
    const { x, y, w, h } = norm(s);
    if (w < 2 || h < 2) continue;
    if (s.kind === "redact") {
      ctx.fillStyle = "#000";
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
      // strong blur via downscale + filter; a light blur can be reversed, so keep it heavy
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.filter = `blur(${Math.max(12, Math.round(Math.min(img.width, img.height) / 40))}px)`;
      const tmp = document.createElement("canvas");
      tmp.width = Math.max(1, Math.round(w / 6));
      tmp.height = Math.max(1, Math.round(h / 6));
      tmp.getContext("2d")!.drawImage(c, x, y, w, h, 0, 0, tmp.width, tmp.height);
      ctx.drawImage(tmp, 0, 0, tmp.width, tmp.height, x - 20, y - 20, w + 40, h + 40);
      ctx.restore();
    }
  }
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
      case "arrow": {
        ctx.beginPath();
        ctx.moveTo(s.x1, s.y1);
        ctx.lineTo(s.x2, s.y2);
        ctx.stroke();
        if (s.kind === "arrow") {
          const a = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
          const L = Math.max(12, s.width * 4.5);
          ctx.beginPath();
          ctx.moveTo(s.x2, s.y2);
          ctx.lineTo(s.x2 - L * Math.cos(a - 0.45), s.y2 - L * Math.sin(a - 0.45));
          ctx.lineTo(s.x2 - L * Math.cos(a + 0.45), s.y2 - L * Math.sin(a + 0.45));
          ctx.closePath();
          ctx.fill();
        }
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
        const size = Math.max(12, s.width * 6);
        ctx.font = `600 ${size}px "Segoe UI", system-ui, sans-serif`;
        ctx.textBaseline = "top";
        ctx.lineWidth = Math.max(2, size / 7);
        ctx.strokeStyle = "rgba(0,0,0,.55)";
        const lines = (s.text ?? "").split("\n");
        lines.forEach((ln, i) => {
          ctx.strokeText(ln, s.x1, s.y1 + i * size * 1.2);
          ctx.fillText(ln, s.x1, s.y1 + i * size * 1.2);
        });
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
    ctx.save();
    ctx.shadowColor = `rgba(0,0,0,${(0.15 + o.shadow / 200).toFixed(2)})`;
    ctx.shadowBlur = (o.shadow / 100) * 60 * s;
    ctx.shadowOffsetY = (o.shadow / 100) * 18 * s;
    path();
    ctx.fillStyle = "#000";
    ctx.fill();
    ctx.restore();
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
