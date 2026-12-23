// Shared AI infrastructure (Phase 4D, section 4.0): one OpenAI-compatible client for local servers and cloud
// providers, SSE streaming, local-server discovery, context length, chunking, and the per-tool network state.
// Pure logic only: the HTTP transport is injected (Tauri in the app, plain fetch in the unit tests).

import type { SignInMark } from "./oauth.ts";

// ------------------------------------------------------------------ JSON access (server answers are untrusted)

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
/** Walk `path` through nested objects/arrays; undefined when any step is missing. */
export function at(v: unknown, ...path: (string | number)[]): unknown {
  let cur = v;
  for (const k of path) {
    if (typeof k === "number" ? !Array.isArray(cur) : !isObj(cur)) return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------ settings model

export type AiTask = "transcribe" | "summarize" | "ask" | "translate" | "tts" | "removebg" | "blurfaces" | "ocrpdf";
export type AiEngine = "local" | "llm" | "cloud" | "piper" | "windows" | "deepl";

export interface CloudProviderInfo {
  id: string;
  name: string;
  /** "openai": OpenAI-compatible chat/embeddings; "anthropic": the Messages API */
  api: "openai" | "anthropic";
  baseUrl: string;
  host: string;
  model: string;
}

export const CLOUD_PROVIDERS: CloudProviderInfo[] = [
  { id: "openai", name: "OpenAI", api: "openai", baseUrl: "https://api.openai.com/v1", host: "api.openai.com", model: "gpt-4o-mini" },
  { id: "anthropic", name: "Anthropic", api: "anthropic", baseUrl: "https://api.anthropic.com/v1", host: "api.anthropic.com", model: "claude-haiku-4-5" },
  { id: "google", name: "Google (Gemini)", api: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", host: "generativelanguage.googleapis.com", model: "gemini-2.0-flash" },
  { id: "mistral", name: "Mistral", api: "openai", baseUrl: "https://api.mistral.ai/v1", host: "api.mistral.ai", model: "mistral-small-latest" },
  { id: "groq", name: "Groq", api: "openai", baseUrl: "https://api.groq.com/openai/v1", host: "api.groq.com", model: "llama-3.1-8b-instant" },
  { id: "openrouter", name: "OpenRouter", api: "openai", baseUrl: "https://openrouter.ai/api/v1", host: "openrouter.ai", model: "openai/gpt-4o-mini" },
  // xAI's API is OpenAI-compatible, so it needs no code of its own.
  { id: "xai", name: "xAI (Grok)", api: "openai", baseUrl: "https://api.x.ai/v1", host: "api.x.ai", model: "grok-3-mini" },
  // Any other OpenAI-compatible service: the address is `settings.ai.cloud.customUrl` (see resolveCloud).
  { id: "custom", name: "Custom (OpenAI-compatible)", api: "openai", baseUrl: "", host: "", model: "" },
];

export interface AiSettings {
  llm: { baseUrl: string; model: string; /** 0 = detect from the server, else a fixed context length in tokens */ ctx: number };
  /** `customUrl` / `customModel`: address (OpenAI-compatible, ends in /v1) and model of the "custom" provider */
  cloud: { provider: string; model: string; customUrl: string; customModel: string };
  /** DeepL plan decides the API host (Free keys end in ":fx") */
  deeplPlan: "free" | "pro";
  engines: Record<AiTask, AiEngine>;
  /** built-in local models: "auto" uses a GPU where the model runtime supports one, "cpu" never does */
  gpu: "auto" | "cpu";
  /** providers the user signed in to with the browser (Phase 6C); the key itself is only in Credential Manager */
  signedIn: Record<string, SignInMark>;
}

export const DEFAULT_CTX = 4096;

export const aiDefaults = (): AiSettings => ({
  llm: { baseUrl: "", model: "", ctx: 0 },
  cloud: { provider: "openai", model: "", customUrl: "", customModel: "" },
  deeplPlan: "free",
  engines: { transcribe: "local", summarize: "llm", ask: "llm", translate: "deepl", tts: "piper", removebg: "local", blurfaces: "local", ocrpdf: "local" },
  gpu: "auto",
  signedIn: {},
});

/** Which engines each task can use (Blur Faces and the other image/PDF tasks never offer a cloud engine). */
export const TASK_ENGINES: Record<AiTask, { id: AiEngine; label: string }[]> = {
  transcribe: [{ id: "local", label: "Local (whisper.cpp)" }, { id: "cloud", label: "Cloud provider" }],
  summarize: [{ id: "llm", label: "Local LLM server" }, { id: "cloud", label: "Cloud provider" }],
  ask: [{ id: "llm", label: "Local LLM server" }, { id: "cloud", label: "Cloud provider" }],
  translate: [{ id: "deepl", label: "DeepL" }],
  tts: [{ id: "piper", label: "Local (Piper voices)" }, { id: "windows", label: "Windows built-in voices" }],
  removebg: [{ id: "local", label: "Local (ONNX model)" }],
  blurfaces: [{ id: "local", label: "Local (ONNX detectors)" }],
  ocrpdf: [{ id: "local", label: "Local (Windows OCR)" }],
};

export const TASK_NAMES: Record<AiTask, string> = {
  transcribe: "Transcribe", summarize: "Summarize", ask: "Ask a Document", translate: "Translator",
  tts: "Text to Speech", removebg: "Remove Background", blurfaces: "Auto Blur", ocrpdf: "Make PDF Searchable",
};

function normalizeSignedIn(raw: unknown): Record<string, SignInMark> {
  const out: Record<string, SignInMark> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const m = v as Partial<SignInMark> | null;
    if (!m || typeof m.at !== "number" || !Number.isFinite(m.at)) continue;
    out[id] = { at: m.at, ...(typeof m.expiresAt === "number" && Number.isFinite(m.expiresAt) ? { expiresAt: m.expiresAt } : {}), ...(m.reauth === true ? { reauth: true } : {}) };
  }
  return out;
}

/** Merge saved settings over the defaults (older settings files have no `ai`, or only some fields). */
export function normalizeAi(raw: unknown): AiSettings {
  const d = aiDefaults();
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<AiSettings>;
  const engines = { ...d.engines };
  for (const t of Object.keys(engines) as AiTask[]) {
    const e = r.engines?.[t];
    if (e && TASK_ENGINES[t].some((x) => x.id === e)) engines[t] = e;
  }
  const ctx = Number(r.llm?.ctx);
  return {
    llm: { baseUrl: String(r.llm?.baseUrl ?? ""), model: String(r.llm?.model ?? ""), ctx: Number.isFinite(ctx) && ctx >= 0 ? Math.round(ctx) : 0 },
    cloud: { provider: CLOUD_PROVIDERS.some((p) => p.id === r.cloud?.provider) ? r.cloud!.provider : d.cloud.provider, model: String(r.cloud?.model ?? ""), customUrl: String(r.cloud?.customUrl ?? ""), customModel: String(r.cloud?.customModel ?? "") },
    deeplPlan: r.deeplPlan === "pro" ? "pro" : "free",
    engines,
    gpu: r.gpu === "cpu" ? "cpu" : "auto",
    signedIn: normalizeSignedIn(r.signedIn),
  };
}

// ------------------------------------------------------------------ network state of a tool

export interface NetState {
  network: "none" | "optional" | "required";
  note: string;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

/** localhost, 127.x.x.x and [::1] count as this PC. */
export function isLocalUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === "localhost" || h === "[::1]" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
  } catch {
    return false;
  }
}

export const cloudProvider = (id: string) => CLOUD_PROVIDERS.find((p) => p.id === id) ?? CLOUD_PROVIDERS[0];

/** Test-only overrides, honoured in development builds only (so tests never touch the real services or the user's real keys). */
export const testHooks: { keyPrefix: string; deeplBase?: string; cloudBase: Record<string, string> } = { keyPrefix: "", cloudBase: {} };
const dev = () => !!(import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV;

/** Like `cloudProvider`, with the address of the "custom" provider filled in from the settings. */
export function resolveCloud(ai: AiSettings, id: string = ai.cloud.provider): CloudProviderInfo {
  const p = cloudProvider(id);
  const hooked = dev() ? testHooks.cloudBase[p.id] : undefined;
  if (hooked) return { ...p, baseUrl: hooked, host: hostOf(hooked) || p.host };
  if (p.id !== "custom") return p;
  const baseUrl = normalizeCustomUrl(ai.cloud.customUrl);
  return { ...p, baseUrl, host: hostOf(baseUrl), model: ai.cloud.customModel.trim() };
}

/** The custom provider's address: https unless the user wrote http:// (or it is on this PC), trailing slashes removed. */
export function normalizeCustomUrl(input: string): string {
  let u = input.trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = (/^(localhost|127\.|\[::1\])/i.test(u) ? "http://" : "https://") + u;
  return trimBase(u);
}

/**
 * The network badge a task shows right now. A local LLM server on this PC (or a local model) is "none";
 * a server on another machine or a cloud provider switches the badge to "Uses Internet" and says where the data goes.
 * `fallback` is the registry value, used for tasks that have no AI engine switch.
 */
export function aiNetState(task: AiTask | undefined, ai: AiSettings, fallback: NetState): NetState {
  if (!task) return fallback;
  const e = ai.engines[task];
  const what = task === "transcribe" ? "Your audio" : task === "blurfaces" || task === "removebg" ? "Your images" : "Your text";
  if (e === "cloud") {
    const p = resolveCloud(ai);
    return { network: "required", note: `${what} is sent to ${p.name}${p.host ? ` (${p.host})` : ""}.` };
  }
  if (e === "llm") {
    const url = ai.llm.baseUrl;
    if (url && !isLocalUrl(url)) return { network: "required", note: `${what} is sent to ${hostOf(url)}.` };
    return { network: "none", note: "Runs on the LLM server on this PC; nothing leaves it." };
  }
  if (e === "deepl") return fallback;
  return { network: "none", note: fallback.note };
}

// ------------------------------------------------------------------ errors

export type AiErrorCode = "noserver" | "auth" | "nokey" | "nomodel" | "blocked" | "cancelled" | "offline" | "timeout" | "tls" | "http" | "protocol" | "network" | "unreachable";

export class AiError extends Error {
  code: AiErrorCode;
  status?: number;
  constructor(code: AiErrorCode, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Rust returns errors as `code: message`. */
export function parseBackendError(e: unknown): AiError {
  if (e instanceof AiError) return e;
  const s = e instanceof Error ? e.message : String(e);
  const m = /^(\w+): ([\s\S]*)$/.exec(s);
  if (m) {
    const map: Record<string, AiErrorCode> = { blocked: "blocked", nokey: "nokey", cancelled: "cancelled", offline: "offline", timeout: "timeout", tls: "tls", unreachable: "unreachable", network: "network" };
    return new AiError(map[m[1]] ?? "network", m[2]);
  }
  return new AiError("network", s);
}

/** Words for an HTTP error body from an OpenAI-style or Anthropic-style server. */
export function errorText(body: string): string {
  const j = parseJson(body);
  const msg = at(j, "error", "message") ?? at(j, "error") ?? at(j, "message") ?? at(j, "detail");
  if (typeof msg === "string" && msg) return msg.slice(0, 400);
  if (msg && typeof msg === "object") return JSON.stringify(msg).slice(0, 400);
  return body.trim().slice(0, 200);
}

export function httpError(status: number, body: string, who: string): AiError {
  const text = errorText(body);
  if (status === 401 || status === 403) return new AiError("auth", `${who} refused the API key (HTTP ${status})${text ? `: ${text}` : ""}.`, status);
  if (status === 404) return new AiError("nomodel", `${who} answered "not found"${text ? `: ${text}` : ""}. Check the model name and the server address.`, status);
  if (status === 429) return new AiError("http", `${who} says too many requests or the quota is used up${text ? `: ${text}` : ""}.`, status);
  return new AiError("http", `${who} answered HTTP ${status}${text ? `: ${text}` : ""}.`, status);
}

// ------------------------------------------------------------------ transport

export interface KeyRef {
  /** credential name in Windows Credential Manager */
  key: string;
  header: string;
  prefix: string;
}

export interface HttpReq {
  method: "GET" | "POST" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  key?: KeyRef;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Transport {
  request(r: HttpReq): Promise<{ status: number; body: string }>;
  /** Server-sent events: `onText` gets raw text as it arrives. `body` is only filled for error statuses. */
  stream(r: HttpReq, onText: (s: string) => void): Promise<{ status: number; body: string }>;
}

// ------------------------------------------------------------------ SSE

export interface SseEvent {
  event: string;
  data: string;
}

/** Incremental parser for text/event-stream. */
export class SseParser {
  private buf = "";
  private event = "";
  private data: string[] = [];
  push(text: string): SseEvent[] {
    this.buf += text;
    const out: SseEvent[] = [];
    let i: number;
    while ((i = this.buf.search(/\r\n|\n|\r/)) >= 0) {
      const nl = this.buf[i] === "\r" && this.buf[i + 1] === "\n" ? 2 : 1;
      if (this.buf[i] === "\r" && i + 1 === this.buf.length) break; // maybe half of \r\n
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + nl);
      if (line === "") {
        if (this.data.length) out.push({ event: this.event || "message", data: this.data.join("\n") });
        this.event = "";
        this.data = [];
      } else if (line[0] === ":") {
        /* comment / keep-alive */
      } else {
        const c = line.indexOf(":");
        const field = c < 0 ? line : line.slice(0, c);
        let value = c < 0 ? "" : line.slice(c + 1);
        if (value[0] === " ") value = value.slice(1);
        if (field === "data") this.data.push(value);
        else if (field === "event") this.event = value;
      }
    }
    return out;
  }
  /** Events still pending when the stream ends without a final blank line. */
  end(): SseEvent[] {
    const out = this.push("\n\n");
    return out;
  }
}

// ------------------------------------------------------------------ provider

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  model: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** called with every piece of the answer as it arrives (switches streaming on) */
  onToken?: (piece: string) => void;
  timeoutMs?: number;
}

export interface ChatResult {
  text: string;
  /** tokens per second when the server reports usage (or estimated from the text length) */
  tokensPerSec: number;
  ms: number;
  finish?: string;
}

export interface ProviderConfig {
  api: "openai" | "anthropic";
  baseUrl: string;
  /** Credential Manager name of the API key; undefined = no key */
  keyName?: string;
  who: string;
}

export const trimBase = (u: string) => u.trim().replace(/\/+$/, "");

/** Server root without a trailing `/v1`, for the non-OpenAI info endpoints servers add. */
export const rootOf = (base: string) => trimBase(base).replace(/\/v1$/, "");

/** Accept `localhost:5001`, `http://host:11434/` or `http://host/v1` and return the OpenAI base (…/v1). */
export function normalizeBaseUrl(input: string): string {
  let u = input.trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "http://" + u;
  u = trimBase(u);
  if (!/\/v\d+$/.test(u) && !/\/openai$/.test(u)) u += "/v1";
  return u;
}

export class Provider {
  private cfg: ProviderConfig;
  private tp: Transport;
  constructor(cfg: ProviderConfig, tp: Transport) {
    this.cfg = cfg;
    this.tp = tp;
  }

  private keyRef(): KeyRef | undefined {
    if (!this.cfg.keyName) return undefined;
    return this.cfg.api === "anthropic" ? { key: this.cfg.keyName, header: "x-api-key", prefix: "" } : { key: this.cfg.keyName, header: "Authorization", prefix: "Bearer " };
  }
  private headers(): Record<string, string> {
    return this.cfg.api === "anthropic" ? { "anthropic-version": "2023-06-01", "content-type": "application/json" } : { "content-type": "application/json" };
  }
  private async req(r: Omit<HttpReq, "key" | "headers">): Promise<{ status: number; body: string }> {
    try {
      return await this.tp.request({ ...r, headers: this.headers(), key: this.keyRef() });
    } catch (e) {
      throw this.wrap(e);
    }
  }
  private wrap(e: unknown): AiError {
    const err = parseBackendError(e);
    if (err.code === "unreachable" && isLocalUrl(this.cfg.baseUrl)) return new AiError("noserver", `No server answered at ${hostOf(this.cfg.baseUrl)}. Is it running?`);
    return err;
  }
  private check(r: { status: number; body: string }): string {
    if (r.status < 200 || r.status >= 300) throw httpError(r.status, r.body, this.cfg.who);
    return r.body;
  }

  /** Model ids the server offers. */
  async listModels(signal?: AbortSignal, timeoutMs = 8000): Promise<string[]> {
    const body = this.check(await this.req({ method: "GET", url: `${trimBase(this.cfg.baseUrl)}/models`, signal, timeoutMs }));
    const j = parseJson(body);
    if (j === undefined) throw new AiError("protocol", `${this.cfg.who} did not answer like an OpenAI-compatible server (/models returned something else).`);
    const list = Array.isArray(j) ? j : arr(at(j, "data")).length ? arr(at(j, "data")) : arr(at(j, "models"));
    const ids = list.map((m) => str(m) ?? str(at(m, "id")) ?? str(at(m, "name"))).filter((x): x is string => !!x);
    return [...new Set(ids)].map((id) => id.replace(/^models\//, ""));
  }

  async chat(messages: ChatMessage[], o: ChatOptions): Promise<ChatResult> {
    return this.cfg.api === "anthropic" ? this.chatAnthropic(messages, o) : this.chatOpenAi(messages, o);
  }

  private async chatOpenAi(messages: ChatMessage[], o: ChatOptions): Promise<ChatResult> {
    const stream = !!o.onToken;
    const started = Date.now();
    const body: Record<string, unknown> = { model: o.model, messages, stream };
    if (o.temperature !== undefined) body.temperature = o.temperature;
    if (o.maxTokens) body.max_tokens = o.maxTokens;
    if (stream) body.stream_options = { include_usage: true };
    const url = `${trimBase(this.cfg.baseUrl)}/chat/completions`;
    let text = "";
    let finish: string | undefined;
    let tokens = 0;
    if (!stream) {
      const r = this.check(await this.req({ method: "POST", url, body, signal: o.signal, timeoutMs: o.timeoutMs ?? 300_000 }));
      const j = parseJson(r);
      if (j === undefined) throw new AiError("protocol", `${this.cfg.who} sent an answer that is not JSON.`);
      text = str(at(j, "choices", 0, "message", "content")) ?? str(at(j, "choices", 0, "text")) ?? "";
      if (!text && isObj(j) && j.error) throw new AiError("http", `${this.cfg.who}: ${errorText(JSON.stringify(j))}`);
      finish = str(at(j, "choices", 0, "finish_reason"));
      tokens = num(at(j, "usage", "completion_tokens")) ?? 0;
    } else {
      const sse = new SseParser();
      // A stream error arrives inside the transport's event callback, where a throw would be lost: remember it and raise it once the stream ends.
      let streamError: AiError | undefined;
      const handle = (ev: SseEvent) => {
        if (streamError || ev.data === "[DONE]") return;
        const j = parseJson(ev.data);
        if (!isObj(j)) return;
        if (j.error) {
          streamError = new AiError("http", `${this.cfg.who}: ${errorText(JSON.stringify(j))}`);
          return;
        }
        const piece = str(at(j, "choices", 0, "delta", "content")) ?? str(at(j, "choices", 0, "text")) ?? "";
        if (piece) {
          text += piece;
          o.onToken?.(piece);
        }
        finish = str(at(j, "choices", 0, "finish_reason")) ?? finish;
        tokens = num(at(j, "usage", "completion_tokens")) || tokens;
      };
      let res: { status: number; body: string };
      try {
        res = await this.tp.stream({ method: "POST", url, headers: this.headers(), key: this.keyRef(), body, signal: o.signal, timeoutMs: o.timeoutMs ?? 300_000 }, (t) => sse.push(t).forEach(handle));
      } catch (e) {
        throw this.wrap(e);
      }
      this.check(res);
      sse.end().forEach(handle);
      if (streamError) throw streamError;
    }
    const ms = Date.now() - started;
    if (!tokens) tokens = Math.max(1, Math.round(text.length / 4));
    return { text, tokensPerSec: ms > 0 ? tokens / (ms / 1000) : 0, ms, finish };
  }

  private async chatAnthropic(messages: ChatMessage[], o: ChatOptions): Promise<ChatResult> {
    const stream = !!o.onToken;
    const started = Date.now();
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const body: Record<string, unknown> = { model: o.model, max_tokens: o.maxTokens ?? 4096, messages: messages.filter((m) => m.role !== "system"), stream };
    if (system) body.system = system;
    if (o.temperature !== undefined) body.temperature = o.temperature;
    const url = `${trimBase(this.cfg.baseUrl)}/messages`;
    let text = "";
    let finish: string | undefined;
    let tokens = 0;
    if (!stream) {
      const r = this.check(await this.req({ method: "POST", url, body, signal: o.signal, timeoutMs: o.timeoutMs ?? 300_000 }));
      const j = parseJson(r);
      if (j === undefined) throw new AiError("protocol", `${this.cfg.who} sent an answer that is not JSON.`);
      if (at(j, "type") === "error" || (isObj(j) && j.error)) throw new AiError("http", `${this.cfg.who}: ${str(at(j, "error", "message")) ?? errorText(JSON.stringify(j))}`);
      text = arr(at(j, "content")).filter((b) => at(b, "type") === "text").map((b) => str(at(b, "text")) ?? "").join("");
      finish = str(at(j, "stop_reason"));
      tokens = num(at(j, "usage", "output_tokens")) ?? 0;
    } else {
      const sse = new SseParser();
      let streamError: AiError | undefined;
      const handle = (ev: SseEvent) => {
        if (streamError) return;
        const j = parseJson(ev.data);
        const type = at(j, "type");
        if (type === "error") {
          streamError = new AiError("http", `${this.cfg.who}: ${str(at(j, "error", "message")) ?? "error"}`);
          return;
        }
        if (type === "content_block_delta" && at(j, "delta", "type") === "text_delta") {
          const piece = str(at(j, "delta", "text")) ?? "";
          text += piece;
          o.onToken?.(piece);
        } else if (type === "message_delta") {
          finish = str(at(j, "delta", "stop_reason")) ?? finish;
          tokens = num(at(j, "usage", "output_tokens")) ?? tokens;
        }
      };
      let res: { status: number; body: string };
      try {
        res = await this.tp.stream({ method: "POST", url, headers: this.headers(), key: this.keyRef(), body, signal: o.signal, timeoutMs: o.timeoutMs ?? 300_000 }, (t) => sse.push(t).forEach(handle));
      } catch (e) {
        throw this.wrap(e);
      }
      this.check(res);
      sse.end().forEach(handle);
      if (streamError) throw streamError;
    }
    const ms = Date.now() - started;
    if (!tokens) tokens = Math.max(1, Math.round(text.length / 4));
    return { text, tokensPerSec: ms > 0 ? tokens / (ms / 1000) : 0, ms, finish };
  }

  /** Embeddings through `/embeddings`. Throws when the server has none (most chat-only servers answer 4xx/5xx). */
  async embed(inputs: string[], model: string, signal?: AbortSignal): Promise<number[][]> {
    if (this.cfg.api === "anthropic") throw new AiError("http", "Anthropic has no embeddings endpoint.");
    const r = this.check(await this.req({ method: "POST", url: `${trimBase(this.cfg.baseUrl)}/embeddings`, body: { model, input: inputs }, signal, timeoutMs: 120_000 }));
    const j = parseJson(r);
    if (j === undefined) throw new AiError("protocol", `${this.cfg.who} sent embeddings that are not JSON.`);
    const rows = arr(at(j, "data")).slice().sort((a, b) => (num(at(a, "index")) ?? 0) - (num(at(b, "index")) ?? 0));
    const vecs = rows.map((d) => arr(at(d, "embedding"))).filter((e): e is number[] => e.length > 0 && e.every((x) => typeof x === "number"));
    if (vecs.length !== inputs.length) throw new AiError("protocol", `${this.cfg.who} returned ${vecs.length} embeddings for ${inputs.length} passages.`);
    return vecs;
  }

  /** True when `/embeddings` works for this model (one tiny probe). */
  async hasEmbeddings(model: string, signal?: AbortSignal): Promise<boolean> {
    try {
      await this.embed(["test"], model, signal);
      return true;
    } catch (e) {
      if (e instanceof AiError && (e.code === "cancelled" || e.code === "auth" || e.code === "noserver" || e.code === "offline")) throw e;
      return false;
    }
  }

  /** "Test connection": a tiny prompt, the reply and the speed. */
  async test(model: string, signal?: AbortSignal): Promise<ChatResult> {
    return this.chat([{ role: "user", content: "Reply with the single word: ready" }], { model, maxTokens: 16, temperature: 0, signal, timeoutMs: 120_000 });
  }
}

// ------------------------------------------------------------------ local server discovery

export const LOCAL_SERVERS = [
  { name: "KoboldCpp", port: 5001, start: "https://github.com/LostRuins/koboldcpp/releases", how: "Download koboldcpp.exe, pick a .gguf model, press Launch. It listens on port 5001." },
  { name: "Ollama", port: 11434, start: "https://ollama.com/download", how: "Install Ollama, then run `ollama run llama3.2` once in a terminal. It listens on port 11434." },
  { name: "LM Studio", port: 1234, start: "https://lmstudio.ai", how: "Install LM Studio, download a model, open the Developer tab and Start Server (port 1234)." },
  { name: "llama.cpp server", port: 8080, start: "https://github.com/ggml-org/llama.cpp/releases", how: "Run `llama-server -m model.gguf` (port 8080)." },
  { name: "Jan", port: 1337, start: "https://jan.ai", how: "Install Jan, download a model and turn on the Local API Server (port 1337)." },
] as const;

export interface FoundServer {
  name: string;
  baseUrl: string;
  models: string[];
}

/** Probe the usual ports on 127.0.0.1 (short timeout, all in parallel). Only call this when the user asks for it. */
export async function findLocalServers(tp: Transport, o: { host?: string; timeoutMs?: number; signal?: AbortSignal; servers?: { name: string; port: number }[] } = {}): Promise<FoundServer[]> {
  const host = o.host ?? "127.0.0.1";
  const probes = (o.servers ?? LOCAL_SERVERS).map(async (s) => {
    const baseUrl = `http://${host}:${s.port}/v1`;
    try {
      const models = await new Provider({ api: "openai", baseUrl, who: s.name }, tp).listModels(o.signal, o.timeoutMs ?? 1500);
      return { name: s.name, baseUrl, models } as FoundServer;
    } catch {
      return null;
    }
  });
  return (await Promise.all(probes)).filter((x): x is FoundServer => !!x);
}

/** The context length (tokens) the server says it runs with, or null. */
export async function detectContext(tp: Transport, baseUrl: string, model: string, signal?: AbortSignal): Promise<number | null> {
  const root = rootOf(baseUrl);
  const get = async (path: string, body?: unknown): Promise<unknown> => {
    try {
      const r = await tp.request({ method: body ? "POST" : "GET", url: root + path, headers: { "content-type": "application/json" }, body, signal, timeoutMs: 3000 });
      return r.status >= 200 && r.status < 300 ? parseJson(r.body) : undefined;
    } catch {
      return undefined;
    }
  };
  const ctx = (v: unknown) => {
    const n = num(v);
    return n !== undefined && n >= 256 && n <= 10_000_000 ? Math.round(n) : null;
  };
  // KoboldCpp
  const k = ctx(at(await get("/api/extra/true_max_context_length"), "value"));
  if (k) return k;
  // llama.cpp server
  const p = await get("/props");
  const n = ctx(at(p, "default_generation_settings", "n_ctx")) ?? ctx(at(p, "n_ctx"));
  if (n) return n;
  // LM Studio
  const lm = arr(at(await get("/api/v0/models"), "data")).find((m) => at(m, "id") === model);
  const l = ctx(at(lm, "loaded_context_length")) ?? ctx(at(lm, "max_context_length"));
  if (l) return l;
  // Ollama
  const info = at(await get("/api/show", { model }), "model_info");
  if (isObj(info)) for (const [key, v] of Object.entries(info)) if (key.endsWith(".context_length") && ctx(v)) return ctx(v);
  return null;
}

export const effectiveCtx = (setting: number, detected: number | null) => (setting > 0 ? setting : detected ?? DEFAULT_CTX);

// ------------------------------------------------------------------ chunking

/** Rough token count (≈3.2 characters per token, on the safe side for most tokenizers and languages). */
export const estimateTokens = (s: string) => Math.ceil(s.length / 3.2);

/** Tokens available for input text once the prompt and the answer are accounted for. */
export function inputBudget(ctx: number, promptTokens: number, answerTokens: number): number {
  return Math.max(256, Math.floor((ctx - promptTokens - answerTokens) * 0.9));
}

/** Split text into pieces of at most `maxTokens`, at paragraph, line, sentence, then word boundaries. */
export function chunkText(text: string, maxTokens: number): string[] {
  const maxChars = Math.max(200, Math.floor(maxTokens * 3.2));
  const out: string[] = [];
  let cur = "";
  const flush = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = "";
  };
  const add = (piece: string, sep: string) => {
    if (cur && cur.length + sep.length + piece.length > maxChars) flush();
    cur += (cur ? sep : "") + piece;
  };
  const splitHard = (s: string): string[] => {
    const parts: string[] = [];
    let rest = s;
    while (rest.length > maxChars) {
      let cut = Math.max(rest.lastIndexOf(" ", maxChars), rest.lastIndexOf("\n", maxChars));
      if (cut < maxChars * 0.5) cut = maxChars;
      parts.push(rest.slice(0, cut));
      rest = rest.slice(cut).trimStart();
    }
    if (rest) parts.push(rest);
    return parts;
  };
  for (const para of text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    if (para.length <= maxChars) {
      add(para, "\n\n");
      continue;
    }
    flush();
    for (const sentence of para.split(/(?<=[.!?。！？])\s+|\n/)) {
      for (const piece of sentence.length > maxChars ? splitHard(sentence) : [sentence]) add(piece, " ");
    }
    flush();
  }
  flush();
  return out;
}

// ------------------------------------------------------------------ cloud keys

/** Credential Manager names. The prefix is empty except in tests, which use their own names. */
export const keyName = {
  get llm() { return `${dev() ? testHooks.keyPrefix : ""}llm-server`; },
  get deepl() { return `${dev() ? testHooks.keyPrefix : ""}deepl`; },
  cloud: (provider: string) => `${dev() ? testHooks.keyPrefix : ""}cloud-${provider}`,
};

/** The provider config for the LLM server or the chosen cloud provider. */
export function providerFor(engine: "llm" | "cloud", ai: AiSettings, hasLlmKey: boolean, cloudId: string = ai.cloud.provider): { cfg: ProviderConfig; model: string; ctx: number | null } {
  if (engine === "cloud") {
    const p = resolveCloud(ai, cloudId);
    return { cfg: { api: p.api, baseUrl: p.baseUrl, keyName: keyName.cloud(p.id), who: p.name }, model: p.id === "custom" ? p.model : (cloudId === ai.cloud.provider && ai.cloud.model) || p.model, ctx: null };
  }
  return { cfg: { api: "openai", baseUrl: ai.llm.baseUrl, keyName: hasLlmKey ? keyName.llm : undefined, who: hostOf(ai.llm.baseUrl) || "The LLM server" }, model: ai.llm.model, ctx: ai.llm.ctx > 0 ? ai.llm.ctx : null };
}

/** Hosts the Rust side must allow besides loopback and the fixed cloud hosts. */
export function extraServerHosts(ai: AiSettings): string[] {
  const out: string[] = [];
  const h = hostOf(ai.llm.baseUrl);
  if (h && !isLocalUrl(ai.llm.baseUrl)) out.push(h);
  const c = resolveCloud(ai, "custom");
  if (c.host && !isLocalUrl(c.baseUrl) && !out.includes(c.host)) out.push(c.host);
  return out;
}

// ------------------------------------------------------------------ DeepL

export const deeplBase = (plan: "free" | "pro") => (plan === "pro" ? "https://api.deepl.com" : "https://api-free.deepl.com");

export interface DeeplUsage {
  used: number;
  limit: number;
}

/** "Test key" for DeepL: the usage endpoint answers 200 for a valid key (403 for a wrong key or the wrong plan host). */
export async function deeplUsage(tp: Transport, plan: "free" | "pro", signal?: AbortSignal, over?: { base?: string; key?: string }): Promise<DeeplUsage> {
  let r: { status: number; body: string };
  try {
    r = await tp.request({ method: "GET", url: `${over?.base ?? (dev() ? testHooks.deeplBase : undefined) ?? deeplBase(plan)}/v2/usage`, key: { key: over?.key ?? keyName.deepl, header: "Authorization", prefix: "DeepL-Auth-Key " }, signal, timeoutMs: 15_000 });
  } catch (e) {
    throw parseBackendError(e);
  }
  if (r.status === 403) throw new AiError("auth", `DeepL refused the key. Check it, and that the plan (${plan === "pro" ? "Pro" : "Free"}) matches it; Free keys end in ":fx".`, 403);
  if (r.status === 456) throw new AiError("http", "The DeepL quota is used up for this billing period.", 456);
  if (r.status < 200 || r.status >= 300) throw httpError(r.status, r.body, "DeepL");
  const j = parseJson(r.body);
  const used = num(at(j, "character_count"));
  const limit = num(at(j, "character_limit"));
  if (used === undefined || limit === undefined) throw new AiError("protocol", "DeepL sent an answer Kit does not understand.");
  return { used, limit };
}
