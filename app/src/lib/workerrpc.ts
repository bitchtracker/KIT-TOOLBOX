// Request/response RPC to a Web Worker with a per-call time limit and cancel. Used to keep user-controlled heavy work
// (regex backtracking, huge diffs, SQL) off the UI thread: when a call overruns or is cancelled the worker is
// terminated (the only way to stop synchronous code) and a fresh one is created on the next call.
// Erasable TypeScript only (runs in plain Node for the unit test).

/** The subset of Worker the client needs; tests adapt node:worker_threads to it. */
export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
}

/** Rejection reason for a call that was stopped by its time limit or by cancel()/dispose(). */
export class RpcAbort extends Error {
  kind: "timeout" | "cancel";
  constructor(kind: "timeout" | "cancel", message: string) {
    super(message);
    this.kind = kind;
  }
}

interface Pending { res: (v: any) => void; rej: (e: Error) => void; timer: ReturnType<typeof setTimeout> | undefined }
type Reply = { id: number; result: unknown } | { id: number; error: string };

export class RpcClient {
  private w: WorkerLike | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private make: () => WorkerLike;

  constructor(make: () => WorkerLike) {
    this.make = make;
  }

  /** Number of calls in flight. */
  get busy(): number {
    return this.pending.size;
  }

  call<T>(op: string, args: unknown, o: { timeoutMs?: number; transfer?: Transferable[] } = {}): Promise<T> {
    const w = (this.w ??= this.spawn());
    const id = ++this.seq;
    return new Promise<T>((res, rej) => {
      const p: Pending = { res, rej, timer: undefined };
      if (o.timeoutMs) {
        const secs = Math.max(1, Math.round(o.timeoutMs / 1000));
        p.timer = setTimeout(() => this.stop(new RpcAbort("timeout", `Stopped after ${secs} s`)), o.timeoutMs);
      }
      this.pending.set(id, p);
      w.postMessage({ id, op, args }, o.transfer ?? []);
    });
  }

  /** Stop the running work: every pending call rejects with a "cancel" abort. The next call starts a new worker. */
  cancel(): void {
    this.stop(new RpcAbort("cancel", "Cancelled"));
  }

  dispose(): void {
    this.stop(new RpcAbort("cancel", "Closed"));
  }

  private spawn(): WorkerLike {
    const w = this.make();
    w.onmessage = (e) => {
      if (this.w !== w) return;
      const r = e.data as Reply;
      const p = this.pending.get(r.id);
      if (!p) return;
      this.pending.delete(r.id);
      clearTimeout(p.timer);
      if ("error" in r) p.rej(new Error(r.error));
      else p.res(r.result);
    };
    w.onerror = (e) => {
      if (this.w !== w) return;
      this.stop(new Error(e.message || "The worker failed"));
    };
    return w;
  }

  private stop(reason: Error) {
    const w = this.w;
    this.w = null;
    w?.terminate();
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const p of all) {
      clearTimeout(p.timer);
      p.rej(reason);
    }
  }
}

export type RpcHandlers = Record<string, (args: any) => unknown>;

/** Worker side: returns the message handler to wire to `self.onmessage` / `parentPort.on("message")`. */
export function serve(handlers: RpcHandlers, post: (reply: Reply) => void): (req: { id: number; op: string; args: unknown }) => void {
  return (req) => {
    const h = handlers[req.op];
    Promise.resolve()
      .then(() => {
        if (!h) throw new Error(`Unknown operation ${req.op}`);
        return h(req.args);
      })
      .then(
        (result) => post({ id: req.id, result }),
        (e) => post({ id: req.id, error: e instanceof Error ? e.message : String(e) }),
      );
  };
}
