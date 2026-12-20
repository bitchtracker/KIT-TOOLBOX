// Remove Background (browser side): runs a segmentation model and composes the cut-out. The maths is in removebg.ts.
import { ensureModel } from "./aimodels.svelte";
import { openModel, type GpuChoice } from "./onnx";
import {
  SEG_MODELS, applyAlpha, coverRect, hardenMask, refineMask, toInput, toMask, workSize, type Refine,
} from "./removebg";

export type Src = CanvasImageSource & { width: number; height: number };

const canvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

/** Resample a single-channel mask (bilinear, via the canvas). */
export function scaleMask(m: Uint8Array, sw: number, sh: number, dw: number, dh: number): Uint8Array {
  if (sw === dw && sh === dh) return m;
  const a = canvas(sw, sh);
  const ac = a.getContext("2d")!;
  const id = ac.createImageData(sw, sh);
  for (let i = 0; i < m.length; i++) id.data.set([m[i], m[i], m[i], 255], i * 4);
  ac.putImageData(id, 0, 0);
  const b = canvas(dw, dh);
  const bc = b.getContext("2d", { willReadFrequently: true })!;
  bc.imageSmoothingEnabled = true;
  bc.imageSmoothingQuality = "high";
  bc.drawImage(a, 0, 0, dw, dh);
  const px = bc.getImageData(0, 0, dw, dh).data;
  const out = new Uint8Array(dw * dh);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4];
  return out;
}

export interface Segmentation {
  /** mask at the working size (longest side ≤ 1024), 0..255 */
  mask: Uint8Array;
  w: number;
  h: number;
  ep: string;
  fallback: string;
  ms: number;
}

/** Run the model on an image and return its mask at the working size. Opens the download dialog on first use. */
export async function segment(img: Src, modelId: string, gpu: GpuChoice): Promise<Segmentation> {
  const cfg = SEG_MODELS[modelId];
  if (!cfg) throw new Error(`Unknown model ${modelId}`);
  const folder = await ensureModel(modelId);
  if (!folder) throw new Error("cancelled");
  const t0 = performance.now();
  const model = await openModel(folder, cfg.file, gpu);
  const sq = canvas(cfg.size, cfg.size);
  const sc = sq.getContext("2d", { willReadFrequently: true })!;
  sc.imageSmoothingQuality = "high";
  sc.drawImage(img, 0, 0, cfg.size, cfg.size);
  const input = toInput(sc.getImageData(0, 0, cfg.size, cfg.size).data, cfg.size, cfg);
  const res = await model.run({ [model.inputs[0]]: { data: input, dims: [1, 3, cfg.size, cfg.size] } }, [cfg.output ?? model.outputs[0]]);
  const out = Object.values(res)[0];
  const raw = toMask(out.data, cfg.sigmoid);
  const ws = workSize(img.width, img.height, 1024);
  return { mask: scaleMask(raw, cfg.size, cfg.size, ws.w, ws.h), w: ws.w, h: ws.h, ep: model.ep, fallback: model.fallbackReason, ms: Math.round(performance.now() - t0) };
}

export type Background =
  | { kind: "transparent" }
  | { kind: "color"; color: string }
  | { kind: "blur"; amount: number }
  | { kind: "image"; img: Src };

/**
 * The finished picture at `outW`×`outH`: the original with `alpha` (mask refined at working size, upscaled, hardened)
 * on a transparent, coloured, blurred-original or picture background.
 */
export function compose(img: Src, seg: Segmentation, refine: Refine, edits: Uint8Array | null, bg: Background, outW = img.width, outH = img.height): HTMLCanvasElement {
  const soft = refineMask(seg.mask, seg.w, seg.h, refine, edits);
  const alpha = hardenMask(scaleMask(soft, seg.w, seg.h, outW, outH), refine.hardness);
  const cut = canvas(outW, outH);
  const cx = cut.getContext("2d", { willReadFrequently: true })!;
  cx.drawImage(img, 0, 0, outW, outH);
  const id = cx.getImageData(0, 0, outW, outH);
  applyAlpha(id.data, alpha);
  cx.putImageData(id, 0, 0);
  if (bg.kind === "transparent") return cut;
  const out = canvas(outW, outH);
  const ox = out.getContext("2d")!;
  if (bg.kind === "color") {
    ox.fillStyle = bg.color;
    ox.fillRect(0, 0, outW, outH);
  } else if (bg.kind === "blur") {
    ox.filter = `blur(${Math.max(1, (bg.amount * Math.max(outW, outH)) / 400)}px)`;
    // draw a little larger so the blur does not fade at the borders
    const m = Math.max(outW, outH) * 0.03;
    ox.drawImage(img, -m, -m, outW + 2 * m, outH + 2 * m);
    ox.filter = "none";
  } else {
    const r = coverRect(bg.img.width, bg.img.height, outW, outH);
    ox.drawImage(bg.img, r.x, r.y, r.w, r.h, 0, 0, outW, outH);
  }
  ox.drawImage(cut, 0, 0);
  return out;
}
