// Shared ONNX Runtime client for the local vision models (Remove Background, Blur Faces).
// onnxruntime-web (MIT) runs in a Web Worker (src/lib/onnx.worker.ts), so the UI never freezes: WebGPU execution provider
// when the GPU allows it and `settings.ai.gpu` is "auto", WASM (CPU) otherwise. Model files are read from the installed
// model folder (`ensureModel` in aimodels.svelte.ts opens the first-use download dialog).
import { joinPath, readFile } from "./backend";
import type { Provider, Reply, Req, Tensor } from "./onnx.worker";

export type { Provider };
export type GpuChoice = "auto" | "cpu";
/** A float32 tensor as plain data (what the pure pre/post-processing code works with). */
export type F32Tensor = Tensor;

export interface OnnxModel {
  /** execution provider in use */
  readonly ep: Provider;
  /** why WebGPU was not used (empty when it is, or when the user chose CPU) */
  readonly fallbackReason: string;
  readonly inputs: string[];
  readonly outputs: string[];
  /** run with named float32 inputs; returns the requested outputs (all when omitted) */
  run(feeds: Record<string, F32Tensor>, outputs?: string[]): Promise<Record<string, F32Tensor>>;
  dispose(): Promise<void>;
}

/** True when the webview exposes a WebGPU adapter (what `gpu: "auto"` can use). */
export async function webgpuAvailable(): Promise<boolean> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  try {
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

let worker: Worker | null = null;
/** Counts worker lifetimes: sessions of an earlier worker are gone and must be loaded again. */
let generation = 0;
let seq = 0;
const pending = new Map<number, { ok: (r: Extract<Reply, { ok: true }>) => void; fail: (e: Error) => void }>();

function call(req: DistOmit<Req, "id">, transfer: Transferable[] = []): Promise<Extract<Reply, { ok: true }>> {
  if (!worker) {
    worker = new Worker(new URL("./onnx.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const p = pending.get(e.data.id);
      pending.delete(e.data.id);
      if (!p) return;
      if (e.data.ok) p.ok(e.data);
      else p.fail(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.fail(new Error(e.message || "The model runtime stopped."));
      pending.clear();
      worker = null;
      generation++;
    };
  }
  const id = ++seq;
  return new Promise((ok, fail) => {
    pending.set(id, { ok, fail });
    worker!.postMessage({ ...req, id }, transfer);
  });
}
type DistOmit<T, K extends string> = T extends unknown ? Omit<T, K> : never;

class Model implements OnnxModel {
  inputs: string[] = [];
  outputs: string[] = [];
  ep: Provider = "wasm";
  fallbackReason = "";
  private loadedGen = -1; // runtime generation the session lives in (-1: not loaded)
  private loading: Promise<void> | null = null;
  private active = 0; // runs in flight; a retired model is only closed when none is left
  private retired = false;
  constructor(private key: string, private path: string, private gpu: GpuChoice) {}

  /** (Re)create the session in the worker. Needed first, and again after the worker crashed or the session was closed. */
  load(): Promise<void> {
    this.loading ??= (async () => {
      try {
        const bytes = await readFile(this.path);
        const r = await call({ type: "open", key: this.key, bytes, gpu: this.gpu }, [bytes.buffer]);
        this.ep = r.ep!;
        this.fallbackReason = r.fallbackReason ?? "";
        this.inputs = r.inputs ?? [];
        this.outputs = r.outputs ?? [];
        this.loadedGen = generation;
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  async run(feeds: Record<string, F32Tensor>, outputs?: string[]) {
    this.active++;
    try {
      if (this.loadedGen !== generation) await this.load();
      const r = await call({ type: "run", key: this.key, feeds, outputs }, Object.values(feeds).map((t) => t.data.buffer));
      this.ep = r.ep ?? this.ep;
      this.fallbackReason = r.fallbackReason ?? this.fallbackReason;
      return r.results ?? {};
    } finally {
      this.active--;
      if (this.retired && !this.active) void this.dispose().catch(() => {});
    }
  }
  /** Free the session; a later `run` loads it again. */
  async dispose() {
    if (this.loadedGen !== generation) return;
    this.loadedGen = -1;
    await call({ type: "dispose", key: this.key });
  }
  /** Dropped from the cache: dispose now, or after the runs in flight. */
  retire() {
    this.retired = true;
    if (!this.active) void this.dispose().catch(() => {});
  }
}

const cache = new Map<string, Promise<Model>>();

/** Open (and cache) a model file from an installed model folder. `gpu: "cpu"` never uses WebGPU. */
export function openModel(folder: string, file: string, gpu: GpuChoice): Promise<OnnxModel> {
  const key = `${folder}|${file}|${gpu}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      const m = new Model(key, joinPath(folder, file), gpu);
      await m.load();
      return m;
    })();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
    // keep at most four sessions in memory (Auto Blur uses three small detectors at once)
    if (cache.size > 4) {
      const first = cache.keys().next().value as string;
      const old = cache.get(first);
      cache.delete(first);
      void old?.then((m) => m.retire()).catch(() => {});
    }
  }
  return p;
}
