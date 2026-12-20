// Canvas drawing for the Spectrogram & Waveform tool: waveform lanes, spectrogram layers, axes and the
// selection / cursor / playhead overlays. Used both by the live view and by the PNG export (any size).
import { colorMap, fmtHzShort, fmtTime, freqTicks, timeTicks, type ColorMapName } from "../../../lib/spectro.ts";
import type { Clip } from "./api";

export const GUT = 56; // left axis gutter
export const RGUT = 46; // right margin (colour bar)
export const RULER = 22; // time ruler height

const BG = "#0e0e0f";
const GRID = "#28282a";
const TEXT = "#a19f9c";
export const C_ACCENT = "#a9d4b8";
export const C_ROSE = "#e3a9a2";
export const C_SKY = "#9cc8df";

export interface PeakSet {
  /** per column and lane: min, max, rms (rms < 0 = no data yet) */
  data: Float32Array;
  start: number;
  spp: number;
  cols: number;
  lanes: number;
}

export interface WaveDraw {
  w: number;
  h: number;
  start: number;
  spp: number;
  rate: number;
  peaks: PeakSet | null;
  laneNames: string[];
  clips: Clip[];
}

const mkFont = (px: number) => `${px}px "Segoe UI", system-ui, sans-serif`;

function ruler(g: CanvasRenderingContext2D, o: { w: number; start: number; spp: number; rate: number }, y: number, bottomEdge: boolean, plotBottom: number) {
  const plotW = o.w - GUT - RGUT;
  const { step, ticks } = timeTicks(o.start / o.rate, (o.spp * plotW) / o.rate, plotW);
  g.save();
  g.beginPath();
  g.rect(GUT, 0, plotW, o.w ? 100000 : 0);
  g.clip();
  g.font = mkFont(11);
  g.textBaseline = "middle";
  g.textAlign = "left";
  for (const t of ticks) {
    const x = Math.round(GUT + (t * o.rate - o.start) / o.spp) + 0.5;
    g.strokeStyle = GRID;
    g.beginPath();
    g.moveTo(x, bottomEdge ? plotBottom : y + RULER - 5);
    g.lineTo(x, bottomEdge ? plotBottom + 5 : y + RULER);
    g.stroke();
    g.fillStyle = TEXT;
    g.fillText(fmtTime(t, step), x + 3, y + RULER / 2 + (bottomEdge ? 2 : -1));
  }
  g.restore();
}

export function drawWave(g: CanvasRenderingContext2D, o: WaveDraw) {
  const { w, h } = o;
  const plotW = w - GUT - RGUT;
  const nl = o.laneNames.length;
  const laneH = (h - RULER) / nl;
  g.fillStyle = BG;
  g.fillRect(0, 0, w, h);
  ruler(g, o, 0, false, 0);
  g.strokeStyle = GRID;
  g.beginPath();
  g.moveTo(0, RULER - 0.5);
  g.lineTo(w, RULER - 0.5);
  g.stroke();
  g.font = mkFont(11);
  g.textBaseline = "middle";
  for (let k = 0; k < nl; k++) {
    const top = RULER + k * laneH;
    const yc = top + laneH / 2;
    const sc = laneH / 2 - 3;
    // grid: 0 and ±1, ±0.5
    g.strokeStyle = GRID;
    g.beginPath();
    for (const a of [-1, -0.5, 0, 0.5, 1]) {
      const y = Math.round(yc - a * sc) + 0.5;
      g.moveTo(GUT, y);
      g.lineTo(GUT + plotW, y);
    }
    g.stroke();
    g.fillStyle = TEXT;
    g.textAlign = "right";
    g.fillText("0", GUT - 6, yc);
    g.fillText("1.0", GUT - 6, yc - sc + 5);
    g.fillText("−1.0", GUT - 6, yc + sc - 5);
    g.textAlign = "left";
    g.fillText(o.laneNames[k], 6, top + 9);
    if (k) {
      g.strokeStyle = "#373739";
      g.beginPath();
      g.moveTo(0, Math.round(top) + 0.5);
      g.lineTo(w, Math.round(top) + 0.5);
      g.stroke();
    }
    // columns
    const p = o.peaks;
    if (p && p.lanes === nl) {
      g.save();
      g.beginPath();
      g.rect(GUT, top, plotW, laneH);
      g.clip();
      const cw = Math.max(1, p.spp / o.spp);
      for (let c = 0; c < p.cols; c++) {
        const i = (c * nl + k) * 3;
        const rms = p.data[i + 2];
        if (rms < 0) continue;
        const x = GUT + (p.start + c * p.spp - o.start) / o.spp;
        if (x + cw < GUT || x > GUT + plotW) continue;
        const mn = p.data[i], mx = p.data[i + 1];
        const y0 = yc - Math.min(1, mx) * sc, y1 = yc - Math.max(-1, mn) * sc;
        g.fillStyle = "#5f8a70";
        g.fillRect(x, y0, cw, Math.max(1, y1 - y0));
        const r = Math.min(rms, Math.max(mx, -mn)) * sc;
        g.fillStyle = C_ACCENT;
        g.fillRect(x, yc - r, cw, Math.max(1, r * 2));
      }
      g.restore();
    }
  }
  // clipping markers
  if (o.clips.length) {
    g.save();
    g.beginPath();
    g.rect(GUT, RULER, plotW, h - RULER);
    g.clip();
    const vEnd = o.start + o.spp * plotW;
    g.fillStyle = "rgba(227,169,162,0.22)";
    for (const c of o.clips) {
      if (c.start > vEnd || c.start + c.len < o.start) continue;
      const x = GUT + (c.start - o.start) / o.spp;
      const cw = Math.max(2, c.len / o.spp);
      g.fillRect(x, RULER, cw, h - RULER);
      g.fillStyle = C_ROSE;
      g.fillRect(x, RULER, cw, 4);
      g.fillRect(x, h - 4, cw, 4);
      g.fillStyle = "rgba(227,169,162,0.22)";
    }
    g.restore();
  }
}

export interface Layer {
  canvas: CanvasImageSource;
  start: number;
  spp: number;
  /** image width in columns */
  width: number;
}
export interface SpecDraw {
  w: number;
  h: number;
  start: number;
  spp: number;
  rate: number;
  layers: Layer[];
  log: boolean;
  cmap: ColorMapName;
  dbMin: number;
  dbMax: number;
}

export const specRows = (h: number) => h - RULER;

export function drawSpec(g: CanvasRenderingContext2D, o: SpecDraw) {
  const { w, h } = o;
  const rows = specRows(h);
  const plotW = w - GUT - RGUT;
  const nyq = o.rate / 2;
  g.fillStyle = BG;
  g.fillRect(0, 0, w, h);
  g.save();
  g.beginPath();
  g.rect(GUT, 0, plotW, rows);
  g.clip();
  g.fillStyle = "#000";
  g.fillRect(GUT, 0, plotW, rows);
  for (const l of o.layers) {
    const dx = GUT + (l.start - o.start) / o.spp;
    const dw = (l.width * l.spp) / o.spp;
    if (dx > GUT + plotW || dx + dw < GUT) continue;
    g.drawImage(l.canvas, 0, 0, l.width, rows, dx, 0, dw, rows);
  }
  g.restore();
  // frequency axis
  g.font = mkFont(11);
  g.textBaseline = "middle";
  g.textAlign = "right";
  for (const t of freqTicks(nyq, rows, o.log)) {
    const y = Math.round(t.y) + 0.5;
    g.strokeStyle = "rgba(255,255,255,0.12)";
    g.beginPath();
    g.moveTo(GUT, y);
    g.lineTo(GUT + plotW, y);
    g.stroke();
    g.fillStyle = TEXT;
    g.fillText(fmtHzShort(t.f), GUT - 6, y);
  }
  g.fillText(fmtHzShort(nyq), GUT - 6, 6);
  g.fillText(o.log ? "20" : "0", GUT - 6, rows - 6);
  // colour bar with dB labels
  const bx = GUT + plotW + 10, bw = 10;
  const lut = colorMap(o.cmap);
  for (let y = 0; y < rows; y++) {
    const i = Math.round((1 - y / Math.max(1, rows - 1)) * 255) * 3;
    g.fillStyle = `rgb(${lut[i]},${lut[i + 1]},${lut[i + 2]})`;
    g.fillRect(bx, y, bw, 1);
  }
  g.fillStyle = TEXT;
  g.textAlign = "left";
  g.fillText(`${o.dbMax}`, bx + bw + 3, 6);
  g.fillText(`${Math.round((o.dbMax + o.dbMin) / 2)}`, bx + bw + 3, rows / 2);
  g.fillText(`${o.dbMin}`, bx + bw + 3, rows - 6);
  g.fillText("dB", bx, rows + 11);
  // time ruler under the image
  g.strokeStyle = GRID;
  g.beginPath();
  g.moveTo(0, rows + 0.5);
  g.lineTo(w, rows + 0.5);
  g.stroke();
  ruler(g, o, rows, true, rows);
}

export interface Overlay {
  w: number;
  top: number;
  bottom: number;
  start: number;
  spp: number;
  sel: { a: number; b: number } | null;
  cursor: number;
  playing: boolean;
  hoverX: number | null;
  hoverY: number | null;
}

export function drawOverlay(g: CanvasRenderingContext2D, o: Overlay) {
  const plotW = o.w - GUT - RGUT;
  const xOf = (f: number) => GUT + (f - o.start) / o.spp;
  g.save();
  g.beginPath();
  g.rect(GUT, o.top, plotW, o.bottom - o.top);
  g.clip();
  if (o.sel) {
    const x0 = xOf(Math.min(o.sel.a, o.sel.b)), x1 = xOf(Math.max(o.sel.a, o.sel.b));
    g.fillStyle = "rgba(156,200,223,0.20)";
    g.fillRect(x0, o.top, Math.max(1, x1 - x0), o.bottom - o.top);
    g.fillStyle = C_SKY;
    g.fillRect(Math.round(x0), o.top, 1, o.bottom - o.top);
    g.fillRect(Math.round(x1), o.top, 1, o.bottom - o.top);
  }
  const cx = Math.round(xOf(o.cursor)) + 0.5;
  g.strokeStyle = o.playing ? "#ffffff" : "#dfbd8d";
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(cx, o.top);
  g.lineTo(cx, o.bottom);
  g.stroke();
  if (o.hoverX !== null) {
    g.strokeStyle = "rgba(255,255,255,0.35)";
    g.beginPath();
    g.moveTo(Math.round(o.hoverX) + 0.5, o.top);
    g.lineTo(Math.round(o.hoverX) + 0.5, o.bottom);
    if (o.hoverY !== null) {
      g.moveTo(GUT, Math.round(o.hoverY) + 0.5);
      g.lineTo(GUT + plotW, Math.round(o.hoverY) + 0.5);
    }
    g.stroke();
  }
  g.restore();
}
