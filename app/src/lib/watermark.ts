// Watermark Images: one renderer for the live preview AND the export, so what you see is what is saved.
// The watermark position is stored resolution-independently as (fx, fy) in 0..1: the fraction of the free
// space (image size minus watermark size minus a 3 % margin on each side). 0/0 = top-left, 1/1 = bottom-right,
// 0.5/0.5 = centred. The same fractions put the watermark at the same relative place on every image of a batch,
// whatever its resolution or aspect ratio. Values slightly outside 0..1 reach into the margin; the result is
// always clamped so the watermark stays fully inside the image.

export interface WatermarkOpts {
  kind: "text" | "image";
  text: string;
  color: string;
  size: "s" | "m" | "l" | string;
  opacity: number; // percent
  fx: number;
  fy: number;
}

export const TEXT_SIZE: Record<string, number> = { s: 0.035, m: 0.055, l: 0.09 }; // of the image height
export const LOGO_SIZE: Record<string, number> = { s: 0.12, m: 0.2, l: 0.32 }; // of the image width

/** Margin around the watermark at the preset positions (same rule the old ffmpeg-only version used). */
export const marginFor = (W: number, H: number) => Math.max(4, Math.round(Math.min(W, H) * 0.03));

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Top-left pixel position of a lw×lh watermark on a W×H image for the fractions fx/fy. */
export function placeWatermark(W: number, H: number, lw: number, lh: number, fx: number, fy: number) {
  const m = marginFor(W, H);
  const x = clamp(Math.round(m + fx * (W - lw - 2 * m)), 0, W - lw);
  const y = clamp(Math.round(m + fy * (H - lh - 2 * m)), 0, H - lh);
  return { x, y };
}

/** Inverse of placeWatermark: fractions for a desired top-left (x, y), limited so it stays inside the image. */
export function fractionsFor(W: number, H: number, lw: number, lh: number, x: number, y: number) {
  const m = marginFor(W, H);
  const fw = W - lw - 2 * m, fh = H - lh - 2 * m;
  const cx = clamp(x, 0, W - lw), cy = clamp(y, 0, H - lh);
  return { fx: fw > 0 ? (cx - m) / fw : 0.5, fy: fh > 0 ? (cy - m) / fh : 0.5 };
}

export const PRESETS: { label: string; fx: number; fy: number }[] = [
  { label: "Top left", fx: 0, fy: 0 }, { label: "Top", fx: 0.5, fy: 0 }, { label: "Top right", fx: 1, fy: 0 },
  { label: "Left", fx: 0, fy: 0.5 }, { label: "Center", fx: 0.5, fy: 0.5 }, { label: "Right", fx: 1, fy: 0.5 },
  { label: "Bottom left", fx: 0, fy: 1 }, { label: "Bottom", fx: 0.5, fy: 1 }, { label: "Bottom right", fx: 1, fy: 1 },
];

/**
 * Draw the watermark (text with a soft shadow, or the logo) at full resolution for a W×H image.
 * Returns a transparent canvas just big enough for the watermark; opacity is baked into its alpha.
 */
export function renderWatermarkLayer(o: WatermarkOpts, W: number, H: number, logo?: CanvasImageSource & { width: number; height: number }): HTMLCanvasElement {
  const alpha = Math.min(1, Math.max(0.05, Number(o.opacity) / 100));
  const c = document.createElement("canvas");
  if (o.kind === "image") {
    if (!logo || !logo.width || !logo.height) throw new Error("The logo image could not be opened.");
    const lw = Math.max(16, Math.round((W * (LOGO_SIZE[o.size] ?? 0.2)) / 2) * 2);
    const lh = Math.max(1, Math.round((lw * logo.height) / logo.width));
    c.width = lw;
    c.height = lh;
    const x = c.getContext("2d")!;
    x.globalAlpha = alpha;
    x.imageSmoothingQuality = "high";
    x.drawImage(logo, 0, 0, lw, lh);
    return c;
  }
  const fs = Math.max(10, Math.round(H * (TEXT_SIZE[o.size] ?? 0.055)));
  const font = `${fs}px Arial, "Segoe UI", sans-serif`;
  const sh = Math.max(1, Math.round(fs / 18));
  const text = String(o.text ?? "");
  const m = c.getContext("2d")!;
  m.font = font;
  const met = m.measureText(text);
  const asc = Math.ceil(met.fontBoundingBoxAscent || fs * 0.9);
  const desc = Math.ceil(met.fontBoundingBoxDescent || fs * 0.25);
  // include glyph overhang (italic/serif edges) so nothing is clipped
  const left = Math.ceil(Math.max(0, met.actualBoundingBoxLeft || 0));
  const right = Math.ceil(Math.max(met.width, met.actualBoundingBoxRight || 0));
  c.width = Math.max(1, left + right + sh);
  c.height = Math.max(1, asc + desc + sh);
  const x = c.getContext("2d")!; // resizing reset the context state
  x.font = font;
  x.textBaseline = "alphabetic";
  x.fillStyle = `rgba(0,0,0,${(alpha * 0.6).toFixed(3)})`;
  x.fillText(text, left + sh, asc + sh);
  x.globalAlpha = alpha;
  x.fillStyle = /^#[0-9a-f]{3,8}$/i.test(o.color) ? o.color : "#ffffff";
  x.fillText(text, left, asc);
  return c;
}
