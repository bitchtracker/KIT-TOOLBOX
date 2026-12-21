// Auto Blur (browser side): YOLOX detectors (people / screens and license plates), Windows OCR for text, and one
// function that runs the chosen categories on a picture or a video frame. The maths is in autoblur.ts / faces.ts.
import { invoke } from "@tauri-apps/api/core";
import { ensureModel } from "./aimodels.svelte";
import { openModel, type GpuChoice, type OnnxModel } from "./onnx";
import { joinPath, removeFile, tempDir, writeFile } from "./backend";
import { canvasBytes } from "./imaging";
import { COCO_CATS, COCO_CLASSES, YOLOX_SIZE, decodeYolox, nmsByClass, textBoxes, yoloxInput, type Cat, type CatDet, type OcrLine, type TextFilter } from "./autoblur";
import { letterbox, tileGrid, type Box, type Det } from "./faces";
import { openFaceDetector, type FaceDetector, type Src } from "./facesrun";

const canvas = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};

const TILE_FROM = 1300;
const TILE = 800;
const MAX_TILES = 64;

type YDet = Det & { cls: number };

/** A YOLOX model (COCO's 80 classes, or a single-class one) behind the model manager's first-use dialog. */
export class YoloxDetector {
  private work = canvas(YOLOX_SIZE, YOLOX_SIZE);
  private ctx = this.work.getContext("2d", { willReadFrequently: true })!;
  constructor(private model: OnnxModel, private nClasses: number, private classes?: number[]) {}
  get ep() { return this.model.ep; }
  get fallback() { return this.model.fallbackReason; }

  private async pass(src: Src, r: Box, minScore: number): Promise<YDet[]> {
    const lb = letterbox(r.w, r.h, YOLOX_SIZE);
    this.ctx.fillStyle = "rgb(114,114,114)";
    this.ctx.fillRect(0, 0, YOLOX_SIZE, YOLOX_SIZE);
    this.ctx.imageSmoothingQuality = "high";
    this.ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, lb.w, lb.h);
    const input = yoloxInput(this.ctx.getImageData(0, 0, YOLOX_SIZE, YOLOX_SIZE).data);
    const res = await this.model.run({ [this.model.inputs[0]]: { data: input, dims: [1, 3, YOLOX_SIZE, YOLOX_SIZE] } });
    const out = res[this.model.outputs[0]].data as Float32Array;
    return decodeYolox(out, this.nClasses, minScore, this.classes)
      .map((d) => ({ ...d, x: d.x / lb.scale + r.x, y: d.y / lb.scale + r.y, w: d.w / lb.scale, h: d.h / lb.scale }))
      .filter((d) => d.x < r.x + r.w && d.y < r.y + r.h && d.w > 2 && d.h > 2);
  }

  /** All detections ≥ `minScore` in the source's pixels. `tiles` also scans big images in pieces (small plates in a big photo). */
  async detect(src: Src, minScore: number, tiles = true): Promise<YDet[]> {
    const W = src.width, H = src.height;
    let all = await this.pass(src, { x: 0, y: 0, w: W, h: H }, minScore);
    if (tiles && Math.max(W, H) > TILE_FROM) {
      let grid = tileGrid(W, H, TILE, TILE / 4);
      if (grid.length > MAX_TILES) grid = tileGrid(W, H, Math.ceil(Math.max(W, H) / 8), TILE / 4);
      for (const t of grid) all = all.concat(await this.pass(src, t, minScore));
    }
    return nmsByClass(all).map((d) => {
      const x = Math.max(0, d.x), y = Math.max(0, d.y);
      return { ...d, x, y, w: Math.min(W - x, d.w), h: Math.min(H - y, d.h) };
    });
  }
}

async function openYolox(id: string, file: string, gpu: GpuChoice, nClasses: number, classes?: number[]): Promise<YoloxDetector | null> {
  const folder = await ensureModel(id);
  if (!folder) return null;
  return new YoloxDetector(await openModel(folder, file, gpu), nClasses, classes);
}
export const openPeopleScreens = (gpu: GpuChoice) => openYolox("yolox-coco", "object_detection_yolox_2022nov.onnx", gpu, COCO_CLASSES, Object.keys(COCO_CATS).map(Number));
export const openPlates = (gpu: GpuChoice) => openYolox("yolox-plates", "yolox_plates_s.onnx", gpu, 1);

// ------------------------------------------------------------------------------------------ OCR

interface OcrReply { language: string; lines: OcrLine[] }
/** Windows OCR refuses pictures larger than this on a side (the engine reports it; 2600 is its usual limit). */
const OCR_MAX = 2600;

/** OCR lines of an image file (pixels of that file). */
export const ocrFile = (path: string) => invoke<OcrReply>("ocr_words_image", { path, lang: null }).then((r) => r.lines);

/** OCR of a picture in memory: saved as a temporary PNG (at most the engine's size limit) and read back. Lines are in the picture's pixels. */
export async function ocrSource(src: Src): Promise<OcrLine[]> {
  const k = Math.min(1, OCR_MAX / Math.max(src.width, src.height));
  const c = canvas(Math.round(src.width * k), Math.round(src.height * k));
  c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
  const path = joinPath(await tempDir(), `autoblur-ocr-${Date.now().toString(36)}.png`);
  await writeFile(path, await canvasBytes(c, "png"));
  try {
    const lines = await ocrFile(path);
    return lines.map((l) => ({ words: l.words.map((w) => ({ text: w.text, x: w.x / k, y: w.y / k, w: w.w / k, h: w.h / k })) }));
  } finally {
    await removeFile(path).catch(() => {});
  }
}

// ------------------------------------------------------------------------------------------ all detectors

export type Wanted = Record<Cat, boolean>;

/** The loaded detectors; each model is opened (first-use download dialog) only when its category is asked for. */
export class AutoDetector {
  private face: FaceDetector | null = null;
  private plate: YoloxDetector | null = null;
  private coco: YoloxDetector | null = null;
  constructor(private gpu: GpuChoice) {}

  /** Description of where the models run, for the info line. */
  get where(): string {
    const m = [this.face, this.plate, this.coco].find(Boolean);
    return m ? `${m.ep === "webgpu" ? "the GPU (WebGPU)" : "the CPU (WASM)"}${m.fallback ? ` · ${m.fallback}` : ""}` : "";
  }

  /** Open the models for `cats` (null: the user cancelled a download). */
  async prepare(cats: Cat[]): Promise<boolean> {
    if (cats.includes("face") && !this.face) { this.face = await openFaceDetector(this.gpu); if (!this.face) return false; }
    if (cats.includes("plate") && !this.plate) { this.plate = await openPlates(this.gpu); if (!this.plate) return false; }
    if ((cats.includes("person") || cats.includes("screen")) && !this.coco) { this.coco = await openPeopleScreens(this.gpu); if (!this.coco) return false; }
    return true;
  }

  /**
   * Detections of `cats` in `src`, in its pixels. YOLOX scores are kept down to `floor` so the sensitivity slider can
   * work on stored results; text comes back as OCR lines (filtered into boxes by the caller: they depend on the text filter).
   * `ocrPath` = an image file to read instead of re-encoding `src` (video frames).
   */
  async run(src: Src, cats: Cat[], opts: { floor?: number; tiles?: boolean; ocrPath?: string } = {}): Promise<{ dets: CatDet[]; lines: OcrLine[] | null }> {
    const floor = opts.floor ?? 0.1;
    const tiles = opts.tiles ?? true;
    const dets: CatDet[] = [];
    if (cats.includes("face") && this.face) dets.push(...(await this.face.detect(src, 0.3, tiles)).map((d) => ({ ...d, cat: "face" as const })));
    if (cats.includes("plate") && this.plate) dets.push(...(await this.plate.detect(src, floor, tiles)).map(({ cls: _c, ...d }) => ({ ...d, cat: "plate" as const })));
    if (this.coco && (cats.includes("person") || cats.includes("screen"))) {
      for (const d of await this.coco.detect(src, floor, false)) {
        const cat = COCO_CATS[d.cls];
        if (cat && cats.includes(cat)) dets.push({ x: d.x, y: d.y, w: d.w, h: d.h, score: d.score, cat });
      }
    }
    let lines: OcrLine[] | null = null;
    if (cats.includes("text")) lines = opts.ocrPath ? await ocrFile(opts.ocrPath) : await ocrSource(src);
    return { dets, lines };
  }
}

export { textBoxes };
export type { TextFilter };
