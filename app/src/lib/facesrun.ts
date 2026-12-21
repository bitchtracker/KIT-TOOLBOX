// Blur Faces (browser side): runs YuNet on images and video frames, and applies blur / pixelate / black box.
// The maths (decoding, NMS, tiling, tracking, filters) is in faces.ts.
import { ensureModel } from "./aimodels.svelte";
import { openModel, type GpuChoice, type OnnxModel } from "./onnx";
import { gaussianBlurRect } from "./markup";
import { YUNET_SIZE, bgrInput, decodeYunet, faceBlock, faceSigma, letterbox, nms, tileGrid, type Box, type Det, type FaceMode } from "./faces";

export type Src = CanvasImageSource & { width: number; height: number };
export type Shape = "rect" | "ellipse";

const canvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

const FILE = "face_detection_yunet_2023mar.onnx";
/** Tile images whose longest side exceeds this, so small faces in big photos are still seen. */
const TILE_FROM = 1300;
const TILE = 800;
const MAX_TILES = 64;

export class FaceDetector {
  private work = canvas(YUNET_SIZE, YUNET_SIZE);
  private ctx = this.work.getContext("2d", { willReadFrequently: true })!;
  constructor(private model: OnnxModel) {}

  get ep() { return this.model.ep; }
  get fallback() { return this.model.fallbackReason; }

  /** One YuNet pass over a region of `src`, boxes in the source's pixels. */
  private async pass(src: Src, r: Box, minScore: number): Promise<Det[]> {
    const lb = letterbox(r.w, r.h);
    this.ctx.fillStyle = "#000";
    this.ctx.fillRect(0, 0, YUNET_SIZE, YUNET_SIZE);
    this.ctx.imageSmoothingQuality = "high";
    this.ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, lb.w, lb.h);
    const input = bgrInput(this.ctx.getImageData(0, 0, YUNET_SIZE, YUNET_SIZE).data);
    const res = await this.model.run({ [this.model.inputs[0]]: { data: input, dims: [1, 3, YUNET_SIZE, YUNET_SIZE] } });
    const pick = (p: string) => [8, 16, 32].map((s) => res[`${p}_${s}`].data);
    const dets = decodeYunet({ cls: pick("cls"), obj: pick("obj"), bbox: pick("bbox") }, YUNET_SIZE, minScore);
    return dets
      .map((d) => ({ x: d.x / lb.scale + r.x, y: d.y / lb.scale + r.y, w: d.w / lb.scale, h: d.h / lb.scale, score: d.score }))
      .filter((d) => d.x < r.x + r.w && d.y < r.y + r.h && d.w > 2 && d.h > 2);
  }

  /** All faces with a score ≥ `minScore` (the caller filters further by sensitivity). `tiles` also scans big images in pieces. */
  async detect(src: Src, minScore = 0.3, tiles = true): Promise<Det[]> {
    const W = src.width, H = src.height;
    let all = await this.pass(src, { x: 0, y: 0, w: W, h: H }, minScore);
    if (tiles && Math.max(W, H) > TILE_FROM) {
      let grid = tileGrid(W, H, TILE, TILE / 4);
      if (grid.length > MAX_TILES) grid = tileGrid(W, H, Math.ceil(Math.max(W, H) / 8), TILE / 4);
      for (const t of grid) all = all.concat(await this.pass(src, t, minScore));
    }
    return nms(all).map((d) => ({ ...d, x: Math.max(0, d.x), y: Math.max(0, d.y), w: Math.min(W - Math.max(0, d.x), d.w), h: Math.min(H - Math.max(0, d.y), d.h) }));
  }
}

/** Open the detector (download dialog on first use). Null when the download was cancelled. */
export async function openFaceDetector(gpu: GpuChoice): Promise<FaceDetector | null> {
  const folder = await ensureModel("yunet");
  if (!folder) return null;
  return new FaceDetector(await openModel(folder, FILE, gpu));
}

/**
 * The image with every box blurred, pixelated or blacked out (rect or ellipse). Pixels outside the boxes are copied
 * unchanged. Boxes are in image pixels (padding already applied).
 */
export function applyFaces(img: Src, boxes: (Box & { rect?: boolean })[], o: { mode: FaceMode; strength: number; shape: Shape }): HTMLCanvasElement {
  const out = canvas(img.width, img.height);
  const ctx = out.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  for (const b of boxes) {
    const x = Math.max(0, Math.floor(b.x)), y = Math.max(0, Math.floor(b.y));
    const w = Math.min(out.width, Math.ceil(b.x + b.w)) - x, h = Math.min(out.height, Math.ceil(b.y + b.h)) - y;
    if (w < 2 || h < 2) continue;
    ctx.save();
    ctx.beginPath();
    if (o.shape === "ellipse" && !b.rect) ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else ctx.rect(x, y, w, h);
    ctx.clip();
    if (o.mode === "black") {
      ctx.fillStyle = "#000";
      ctx.fillRect(x, y, w, h);
    } else if (o.mode === "pixelate") {
      const cell = faceBlock(b, o.strength);
      const t = canvas(Math.max(1, Math.round(w / cell)), Math.max(1, Math.round(h / cell)));
      t.getContext("2d")!.drawImage(out, x, y, w, h, 0, 0, t.width, t.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(t, 0, 0, t.width, t.height, x, y, w, h);
      ctx.imageSmoothingEnabled = true;
    } else {
      const sigma = faceSigma(b, o.strength);
      const pad = Math.ceil(sigma * 3);
      const rx = Math.max(0, x - pad), ry = Math.max(0, y - pad);
      const rw = Math.min(out.width, x + w + pad) - rx, rh = Math.min(out.height, y + h + pad) - ry;
      const id = ctx.getImageData(rx, ry, rw, rh);
      gaussianBlurRect(id.data, rw, rh, { x: x - rx, y: y - ry, w, h }, sigma);
      const t = canvas(rw, rh);
      t.getContext("2d")!.putImageData(id, 0, 0);
      ctx.drawImage(t, rx, ry); // (putImageData would ignore the clip, so the ellipse shape needs a draw)
    }
    ctx.restore();
  }
  return out;
}
