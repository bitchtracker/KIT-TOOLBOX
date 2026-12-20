// Background spectrogram computation: the cached dB columns (SpecBuf), the worker wrapper, the column pump
// that fills the cache batch by batch, and the offscreen image the columns are painted into.
import { paintColumns } from "../../../lib/spectro.ts";
import type { WindowKind } from "../../../lib/spectro.ts";
import { vizFrames } from "./api";
import type { Lane, SpecReply, SpecRequest } from "./spectro.worker.ts";

/** One quantised dB column per display pixel. Column c shows frames [start + c·spp, start + (c+1)·spp). */
export class SpecBuf {
  cache: Uint8Array;
  done: Uint8Array;
  constructor(public cols: number, public nb: number, public start: number, public spp: number) {
    this.cache = new Uint8Array(cols * nb);
    this.done = new Uint8Array(cols);
  }
  /** Scroll by d columns (positive = later in time), keeping the columns that stay visible. */
  shift(d: number) {
    const { cols, nb } = this;
    if (d === 0) return;
    if (Math.abs(d) >= cols) this.done.fill(0);
    else if (d > 0) {
      this.cache.copyWithin(0, d * nb, cols * nb);
      this.done.copyWithin(0, d, cols);
      this.done.fill(0, cols - d);
    } else {
      this.cache.copyWithin(-d * nb, 0, (cols + d) * nb);
      this.done.copyWithin(-d, 0, cols + d);
      this.done.fill(0, 0, -d);
    }
    this.start += d * this.spp;
  }
  get complete() {
    return this.done.every((x) => x === 1);
  }
  get any() {
    return this.done.some((x) => x === 1);
  }
}

export class SpecEngine {
  private worker = new Worker(new URL("./spectro.worker.ts", import.meta.url), { type: "module" });
  private seq = 0;
  private waiting = new Map<number, { ok: (d: Uint8Array) => void; fail: (e: Error) => void }>();
  constructor() {
    this.worker.onmessage = (e: MessageEvent<SpecReply>) => {
      this.waiting.get(e.data.seq)?.ok(e.data.data);
      this.waiting.delete(e.data.seq);
    };
    this.worker.onerror = (e) => {
      e.preventDefault();
      for (const w of this.waiting.values()) w.fail(new Error("The spectrogram worker stopped unexpectedly."));
      this.waiting.clear();
    };
  }
  run(frames: Int16Array, channels: number, count: number, size: number, window: WindowKind, lane: Lane): Promise<Uint8Array> {
    return new Promise((ok, fail) => {
      const seq = ++this.seq;
      this.waiting.set(seq, { ok, fail });
      const msg: SpecRequest = { seq, frames, channels, count, size, window, lane };
      this.worker.postMessage(msg, [frames.buffer]);
    });
  }
  dispose() {
    this.worker.terminate();
    for (const w of this.waiting.values()) w.fail(new Error("cancelled"));
    this.waiting.clear();
  }
}

export interface PumpJob {
  id: string;
  engine: SpecEngine;
  buf: SpecBuf;
  channels: number;
  size: number;
  window: WindowKind;
  lane: Lane;
  /** false once a newer request supersedes this one */
  alive: () => boolean;
  onBatch: (c0: number, c1: number) => void;
}

/** Compute every missing column of `job.buf`, left to right, in worker-sized batches. */
export async function pumpColumns(job: PumpJob): Promise<void> {
  const { buf, size } = job;
  const batch = Math.max(1, Math.min(256, Math.floor(262144 / size)));
  let c = 0;
  while (c < buf.cols && job.alive()) {
    if (buf.done[c]) { c++; continue; }
    let n = 1;
    while (c + n < buf.cols && n < batch && !buf.done[c + n]) n++;
    const frames = await vizFrames(job.id, buf.start + (c + 0.5) * buf.spp, buf.spp, n, size);
    if (!job.alive()) return;
    const data = await job.engine.run(frames, job.channels, n, size, job.window, job.lane);
    if (!job.alive()) return;
    buf.cache.set(data, c * buf.nb);
    buf.done.fill(1, c, c + n);
    job.onBatch(c, c + n);
    c += n;
  }
}

/** Offscreen RGBA image of a SpecBuf (width = columns, height = rows). */
export class SpecImage {
  canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private data: ImageData;
  private px: Uint32Array;
  constructor(public w: number, public rows: number) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = w;
    this.canvas.height = rows;
    this.g = this.canvas.getContext("2d")!;
    this.data = this.g.createImageData(w, rows);
    this.px = new Uint32Array(this.data.data.buffer);
  }
  clear() {
    this.px.fill(0);
  }
  paint(buf: SpecBuf, c0: number, c1: number, ranges: Int32Array, colors: Uint32Array) {
    paintColumns(buf.cache, buf.nb, c0, c1, ranges, colors, this.px, this.w, buf.done);
  }
  flush() {
    this.g.putImageData(this.data, 0, 0);
  }
  /** Independent copy of the current picture (used as a placeholder while a new one is computed). */
  snapshot(): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = this.w;
    c.height = this.rows;
    c.getContext("2d")!.drawImage(this.canvas, 0, 0);
    return c;
  }
}
