// Tauri transport for src/lib/ai.ts: every request goes through the `ai_http` command (Rust enforces the
// address allow-list and adds API keys from Windows Credential Manager).
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AiError, extraServerHosts, parseBackendError, type AiSettings, type HttpReq, type Transport } from "./ai";
import { newProcId } from "./backend";
import type { KeyRef } from "./ai";

interface Reply {
  status: number;
  body: string;
  ms: number;
}

async function call(r: HttpReq, stream: boolean, onText?: (s: string) => void): Promise<{ status: number; body: string }> {
  if (r.signal?.aborted) throw new AiError("cancelled", "Cancelled.");
  const id = newProcId("ai");
  const abort = () => void invoke("ai_cancel", { id });
  r.signal?.addEventListener("abort", abort, { once: true });
  const un = stream && onText ? await listen<{ id: string; data: string }>("ai-chunk", (e) => e.payload.id === id && onText(e.payload.data)) : null;
  try {
    const res = await invoke<Reply>("ai_http", {
      id,
      method: r.method,
      url: r.url,
      headers: Object.entries(r.headers ?? {}),
      body: r.body === undefined ? null : JSON.stringify(r.body),
      key: r.key ?? null,
      stream,
      timeoutMs: r.timeoutMs ?? 30_000,
    });
    return { status: res.status, body: res.body };
  } catch (e) {
    throw parseBackendError(e);
  } finally {
    un?.();
    r.signal?.removeEventListener("abort", abort);
  }
}

export const tauriTransport: Transport = {
  request: (r) => call(r, false),
  stream: (r, onText) => call(r, true, onText),
};

/** Tell Rust which non-local server addresses requests may go to (the configured LLM server). */
export const syncAiServers = (ai: AiSettings) => invoke<void>("ai_set_servers", { hosts: extraServerHosts(ai) });

/** Multipart upload (text fields + one file from disk) to an allow-listed endpoint, e.g. cloud transcription or DeepL documents. */
export async function aiForm(o: { url: string; fields: Record<string, string>; file?: { field: string; path: string; mime: string }; key?: KeyRef; timeoutMs?: number; signal?: AbortSignal }): Promise<{ status: number; body: string }> {
  if (o.signal?.aborted) throw new AiError("cancelled", "Cancelled.");
  const id = newProcId("ai");
  const abort = () => void invoke("ai_cancel", { id });
  o.signal?.addEventListener("abort", abort, { once: true });
  try {
    const r = await invoke<Reply>("ai_form", { id, url: o.url, fields: Object.entries(o.fields), file: o.file ?? null, key: o.key ?? null, timeoutMs: o.timeoutMs ?? 600_000 });
    return { status: r.status, body: r.body };
  } catch (e) {
    throw parseBackendError(e);
  } finally {
    o.signal?.removeEventListener("abort", abort);
  }
}

/** Download a binary answer to `dest`. Throws `AiError("http", "<status> <body>")` for status >= 400. */
export async function aiFetchFile(o: { method?: "GET" | "POST"; url: string; body?: unknown; key?: KeyRef; dest: string; timeoutMs?: number; signal?: AbortSignal }): Promise<number> {
  if (o.signal?.aborted) throw new AiError("cancelled", "Cancelled.");
  const id = newProcId("ai");
  const abort = () => void invoke("ai_cancel", { id });
  o.signal?.addEventListener("abort", abort, { once: true });
  try {
    return await invoke<number>("ai_fetch_file", { id, method: o.method ?? "GET", url: o.url, body: o.body === undefined ? null : JSON.stringify(o.body), key: o.key ?? null, dest: o.dest, timeoutMs: o.timeoutMs ?? 600_000 });
  } catch (e) {
    throw parseBackendError(e);
  } finally {
    o.signal?.removeEventListener("abort", abort);
  }
}

export interface ExecResult {
  code: number;
  cancelled: boolean;
  stdout: string;
  stderr: string;
}

/** Run an executable from an installed model/engine folder (`models\<model>\<exe>`); lines stream to `onLine`. Abort kills it. */
export async function aiExec(o: { model: string; exe: string; args: string[]; stdin?: string; onLine?: (line: string, stream: "out" | "err") => void; keepLines?: number; signal?: AbortSignal }): Promise<ExecResult> {
  if (o.signal?.aborted) throw new AiError("cancelled", "Cancelled.");
  const id = newProcId("exec");
  const abort = () => void invoke("ai_cancel", { id });
  o.signal?.addEventListener("abort", abort, { once: true });
  const un = o.onLine ? await listen<{ id: string; stream: "out" | "err"; line: string }>("proc-line", (e) => e.payload.id === id && o.onLine!(e.payload.line, e.payload.stream)) : null;
  try {
    return await invoke<ExecResult>("ai_exec", { id, model: o.model, exe: o.exe, args: o.args, stdinText: o.stdin ?? null, keepLines: o.keepLines ?? null });
  } catch (e) {
    throw parseBackendError(e);
  } finally {
    un?.();
    o.signal?.removeEventListener("abort", abort);
  }
}
