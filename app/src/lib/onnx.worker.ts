// Web Worker that owns the ONNX Runtime sessions (see onnx.ts): inference never blocks the UI thread, on WebGPU or WASM alike.
import type * as Ort from "onnxruntime-web/webgpu";
import mjsUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";

export type Provider = "webgpu" | "wasm";
export interface Tensor { data: Float32Array; dims: number[] }

export type Req =
  | { id: number; type: "open"; key: string; bytes: Uint8Array; gpu: "auto" | "cpu" }
  | { id: number; type: "run"; key: string; feeds: Record<string, Tensor>; outputs?: string[] }
  | { id: number; type: "dispose"; key: string };
export type Reply =
  | { id: number; ok: true; ep?: Provider; fallbackReason?: string; inputs?: string[]; outputs?: string[]; results?: Record<string, Tensor> }
  | { id: number; ok: false; error: string };

interface Slot { session: Ort.InferenceSession; bytes: Uint8Array; ep: Provider; reason: string }
const slots = new Map<string, Slot>();
let ortP: Promise<typeof Ort> | null = null;

function loadOrt() {
  ortP ??= import("onnxruntime-web/webgpu").then((ort) => {
    ort.env.wasm.wasmPaths = { mjs: mjsUrl, wasm: wasmUrl };
    ort.env.wasm.numThreads = 1; // no cross-origin isolation in the webview, so no SharedArrayBuffer threads
    return ort;
  });
  return ortP;
}

async function webgpuAvailable() {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  try {
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

const create = (ort: typeof Ort, bytes: Uint8Array, ep: Provider) => ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: "all" });
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function open(r: Extract<Req, { type: "open" }>): Promise<Reply> {
  const ort = await loadOrt();
  let reason = "";
  let slot: Slot | null = null;
  if (r.gpu === "auto") {
    if (await webgpuAvailable()) {
      try {
        slot = { session: await create(ort, r.bytes, "webgpu"), bytes: r.bytes, ep: "webgpu", reason: "" };
      } catch (e) {
        reason = `WebGPU unavailable (${msg(e).slice(0, 120)})`;
      }
    } else reason = "No WebGPU adapter";
  }
  slot ??= { session: await create(ort, r.bytes, "wasm"), bytes: r.bytes, ep: "wasm", reason };
  slots.set(r.key, slot);
  return { id: r.id, ok: true, ep: slot.ep, fallbackReason: slot.reason, inputs: [...slot.session.inputNames], outputs: [...slot.session.outputNames] };
}

async function runOnce(ort: typeof Ort, s: Slot, r: Extract<Req, { type: "run" }>) {
  const feeds: Record<string, Ort.Tensor> = {};
  for (const [k, v] of Object.entries(r.feeds)) feeds[k] = new ort.Tensor("float32", v.data, v.dims);
  const res = r.outputs ? await s.session.run(feeds, r.outputs) : await s.session.run(feeds);
  const out: Record<string, Tensor> = {};
  for (const [k, v] of Object.entries(res)) out[k] = { data: (await v.getData()) as Float32Array, dims: [...v.dims] };
  for (const v of Object.values(res)) v.dispose();
  return out;
}

async function run(r: Extract<Req, { type: "run" }>): Promise<Reply> {
  const ort = await loadOrt();
  const s = slots.get(r.key);
  if (!s) throw new Error("Model is not loaded.");
  try {
    return { id: r.id, ok: true, results: await runOnce(ort, s, r), ep: s.ep, fallbackReason: s.reason };
  } catch (e) {
    if (s.ep !== "webgpu") throw e;
    // a WebGPU failure (unsupported operator, lost device) must not stop the job: redo it on the CPU
    await s.session.release().catch(() => {});
    s.reason = `WebGPU failed (${msg(e).slice(0, 120)})`;
    try {
      s.session = await create(ort, s.bytes, "wasm");
      s.ep = "wasm";
      return { id: r.id, ok: true, results: await runOnce(ort, s, r), ep: s.ep, fallbackReason: s.reason };
    } catch (e2) {
      throw new Error(`${msg(e2)} (after ${s.reason})`);
    }
  }
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const r = e.data;
  let reply: Reply;
  try {
    if (r.type === "open") reply = await open(r);
    else if (r.type === "run") reply = await run(r);
    else {
      await slots.get(r.key)?.session.release().catch(() => {});
      slots.delete(r.key);
      reply = { id: r.id, ok: true };
    }
  } catch (err) {
    reply = { id: r.id, ok: false, error: msg(err) };
  }
  const transfer: Transferable[] = reply.ok && reply.results ? Object.values(reply.results).map((t) => t.data.buffer) : [];
  (self as unknown as Worker).postMessage(reply, transfer);
};
