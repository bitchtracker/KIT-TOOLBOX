// Tauri transport for src/lib/ai.ts: every request goes through the `ai_http` command (Rust enforces the
// address allow-list and adds API keys from Windows Credential Manager).
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AiError, extraServerHosts, parseBackendError, type AiSettings, type HttpReq, type Transport } from "./ai";
import { newProcId } from "./backend";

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
