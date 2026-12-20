// DeepL API client for the Translator. Pure logic: the HTTP transport (Tauri in the app, fetch in tests) is injected.
// Endpoints: /v2/translate, /v2/languages, /v2/glossaries, /v2/document, /v2/usage. Keys live in Credential Manager
// (name `deepl`, sent by Rust as `Authorization: DeepL-Auth-Key …`); the host depends on the plan (Free/Pro).
import { AiError, at, deeplBase, deeplUsage, keyName, parseBackendError, type DeeplUsage, type KeyRef, type Transport } from "./ai.ts";
import { batchTexts } from "./translate-core.ts";

// ------------------------------------------------------------------ config

export interface DeeplCfg {
  base: string;
  key: KeyRef;
  plan: "free" | "pro";
}

/** Debug-only overrides (a loopback mock server and a throw-away credential) so tests never touch the real API or key. */
export interface DeeplOverride {
  base?: string;
  key?: string;
}

export function deeplCfg(plan: "free" | "pro", over?: DeeplOverride): DeeplCfg {
  return { base: (over?.base ?? deeplBase(plan)).replace(/\/+$/, ""), key: { key: over?.key ?? keyName.deepl, header: "Authorization", prefix: "DeepL-Auth-Key " }, plan };
}

export interface DeeplIo {
  tp: Transport;
  form(o: { url: string; fields: Record<string, string>; file: { field: string; path: string; mime: string }; key: KeyRef; timeoutMs?: number; signal?: AbortSignal }): Promise<{ status: number; body: string }>;
  fetchFile(o: { method: "POST"; url: string; body: unknown; key: KeyRef; dest: string; timeoutMs?: number; signal?: AbortSignal }): Promise<number>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

// ------------------------------------------------------------------ errors

const msgOf = (body: string): string => {
  try {
    const j: unknown = JSON.parse(body);
    const m = at(j, "message") ?? at(j, "detail");
    return typeof m === "string" ? m.slice(0, 300) : "";
  } catch {
    return body.trim().slice(0, 200);
  }
};

/** Words for a DeepL HTTP status. 429 and 529 are retried by the client before this is shown. */
export function deeplError(status: number, body: string, plan: "free" | "pro" = "free"): AiError {
  const m = msgOf(body);
  if (status === 403) return new AiError("auth", `DeepL refused the key. Check it in Settings → AI, and that the plan (${plan === "pro" ? "Pro" : "Free"}) matches it; Free keys end in ":fx".`, 403);
  if (status === 456) return new AiError("http", "The DeepL quota for this billing period is used up. Wait for the next period or upgrade the plan; nothing was translated.", 456);
  if (status === 429 || status === 529) return new AiError("http", "DeepL says there are too many requests right now. Kit waited and tried again, but it still refused; try again in a minute.", status);
  if (status === 413) return new AiError("http", "DeepL says this is too large to send in one go.", 413);
  if (status === 400) return new AiError("http", `DeepL could not use this request${m ? `: ${m}` : ""}.`, 400);
  if (status === 404) return new AiError("http", `DeepL could not find that${m ? `: ${m}` : ""}.`, 404);
  if (status >= 500) return new AiError("http", `DeepL had a problem on its side (HTTP ${status}). Try again in a moment.`, status);
  return new AiError("http", `DeepL answered HTTP ${status}${m ? `: ${m}` : ""}.`, status);
}

/** What to show for any error from this client, including "no internet". */
export function deeplErrorText(e: unknown): string {
  const a = e instanceof AiError ? e : parseBackendError(e);
  if (a.code === "offline" || a.code === "unreachable") return "No internet connection. DeepL could not be reached.";
  if (a.code === "nokey") return "No DeepL key yet. Add it in Settings → AI.";
  if (a.code === "cancelled") return "Cancelled.";
  return a.message;
}

export const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000];

// ------------------------------------------------------------------ languages

export interface Lang {
  code: string;
  name: string;
  formality?: boolean;
}

const L = (code: string, name: string, formality?: boolean): Lang => ({ code, name, formality });
export const FALLBACK_TARGETS: Lang[] = [
  L("AR", "Arabic"), L("BG", "Bulgarian"), L("CS", "Czech"), L("DA", "Danish"), L("DE", "German", true), L("EL", "Greek"), L("EN-GB", "English (British)"),
  L("EN-US", "English (American)"), L("ES", "Spanish", true), L("ET", "Estonian"), L("FI", "Finnish"), L("FR", "French", true), L("HU", "Hungarian"),
  L("ID", "Indonesian"), L("IT", "Italian", true), L("JA", "Japanese", true), L("KO", "Korean"), L("LT", "Lithuanian"), L("LV", "Latvian"),
  L("NB", "Norwegian (Bokmål)"), L("NL", "Dutch", true), L("PL", "Polish", true), L("PT-BR", "Portuguese (Brazilian)", true), L("PT-PT", "Portuguese (European)", true),
  L("RO", "Romanian"), L("RU", "Russian", true), L("SK", "Slovak"), L("SL", "Slovenian"), L("SV", "Swedish"), L("TR", "Turkish"), L("UK", "Ukrainian"),
  L("ZH-HANS", "Chinese (simplified)"), L("ZH-HANT", "Chinese (traditional)"),
];
export const FALLBACK_SOURCES: Lang[] = [
  L("AR", "Arabic"), L("BG", "Bulgarian"), L("CS", "Czech"), L("DA", "Danish"), L("DE", "German"), L("EL", "Greek"), L("EN", "English"), L("ES", "Spanish"),
  L("ET", "Estonian"), L("FI", "Finnish"), L("FR", "French"), L("HU", "Hungarian"), L("ID", "Indonesian"), L("IT", "Italian"), L("JA", "Japanese"), L("KO", "Korean"),
  L("LT", "Lithuanian"), L("LV", "Latvian"), L("NB", "Norwegian (Bokmål)"), L("NL", "Dutch"), L("PL", "Polish"), L("PT", "Portuguese"), L("RO", "Romanian"),
  L("RU", "Russian"), L("SK", "Slovak"), L("SL", "Slovenian"), L("SV", "Swedish"), L("TR", "Turkish"), L("UK", "Ukrainian"), L("ZH", "Chinese"),
];

export function parseLanguages(body: string): Lang[] {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  if (!Array.isArray(j)) return [];
  const out: Lang[] = [];
  for (const e of j) {
    const code = at(e, "language");
    const name = at(e, "name");
    if (typeof code === "string" && typeof name === "string") out.push({ code: code.toUpperCase(), name, formality: at(e, "supports_formality") === true });
  }
  return out;
}

export const baseLang = (code: string) => code.split("-")[0].toUpperCase();

/** Name for a code from DeepL's `detected_source_language` ("EN" → "English"). */
export function langName(code: string, list: Lang[] = FALLBACK_SOURCES): string {
  const c = code.toUpperCase();
  return (list.find((l) => l.code === c) ?? list.find((l) => baseLang(l.code) === baseLang(c)))?.name.replace(/ \(.*\)$/, "") ?? c;
}

// ------------------------------------------------------------------ glossaries

export interface Glossary {
  id: string;
  name: string;
  source: string;
  target: string;
  entries: number;
  ready: boolean;
}

export interface TsvResult {
  entries: [string, string][];
  /** 1-based line numbers that are not "source<TAB>target" */
  bad: number[];
}

/** Glossary entries as TSV: one `source<TAB>target` pair per line. */
export function parseTsv(text: string): TsvResult {
  const entries: [string, string][] = [];
  const bad: number[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === "") return;
    const p = line.split("\t");
    const a = p[0]?.trim();
    const b = p[1]?.trim();
    if (p.length !== 2 || !a || !b) bad.push(i + 1);
    else entries.push([a, b]);
  });
  return { entries, bad };
}

export const toTsv = (e: [string, string][]) => e.map(([a, b]) => `${a}\t${b}`).join("\n");

// ------------------------------------------------------------------ documents

export const DOC_EXT: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
  html: "text/html",
  htm: "text/html",
};

/** DeepL bills at least 50,000 characters per document. A rough character estimate from the file size (the real count is only known to DeepL). */
export function estimateDocChars(ext: string, bytes: number): { chars: number; billed: number } {
  const per: Record<string, number> = { docx: 1.2, pptx: 1.0, xlsx: 1.0, pdf: 1.5, html: 0.6, htm: 0.6 };
  const chars = Math.round(bytes * (per[ext.toLowerCase()] ?? 1));
  return { chars, billed: Math.max(chars, 50_000) };
}

export interface DocStatus {
  status: "queued" | "translating" | "done" | "error";
  secondsRemaining?: number;
  billed?: number;
  error?: string;
}

// ------------------------------------------------------------------ client

export interface TranslateOpts {
  target: string;
  source?: string;
  /** "more" / "less" use DeepL's prefer_* so unsupported targets never error */
  formality?: "default" | "more" | "less";
  glossaryId?: string;
  /** "xml": placeholders `<x i="n"/>` survive; undefined: plain text */
  tags?: "xml";
  signal?: AbortSignal;
  onProgress?(done: number, total: number): void;
  onRetry?(attempt: number, waitMs: number): void;
}

export class Deepl {
  readonly io: DeeplIo;
  readonly cfg: DeeplCfg;
  constructor(io: DeeplIo, cfg: DeeplCfg) {
    this.io = io;
    this.cfg = cfg;
  }

  private async send(method: "GET" | "POST" | "DELETE", path: string, body: unknown, signal?: AbortSignal, onRetry?: (attempt: number, waitMs: number) => void, timeoutMs = 60_000): Promise<{ status: number; body: string }> {
    for (let attempt = 0; ; attempt++) {
      let r: { status: number; body: string };
      try {
        r = await this.io.tp.request({ method, url: this.cfg.base + path, body, key: this.cfg.key, signal, timeoutMs });
      } catch (e) {
        throw parseBackendError(e);
      }
      if ((r.status === 429 || r.status === 529) && attempt < BACKOFF_MS.length) {
        onRetry?.(attempt + 1, BACKOFF_MS[attempt]);
        await this.io.sleep(BACKOFF_MS[attempt], signal);
        continue;
      }
      if (r.status < 200 || r.status >= 300) throw deeplError(r.status, r.body, this.cfg.plan);
      return r;
    }
  }

  usage(signal?: AbortSignal): Promise<DeeplUsage> {
    return deeplUsage(this.io.tp, this.cfg.plan, signal, { base: this.cfg.base, key: this.cfg.key.key });
  }

  async languages(kind: "source" | "target", signal?: AbortSignal): Promise<Lang[]> {
    const r = await this.send("GET", `/v2/languages?type=${kind}`, undefined, signal);
    const l = parseLanguages(r.body);
    if (!l.length) throw new AiError("protocol", "DeepL sent a language list Kit does not understand.");
    return l;
  }

  /** Translate texts in as many requests as DeepL's limits (50 texts, 128 KiB) need. Answers keep the order of `texts`. */
  async translate(texts: string[], o: TranslateOpts): Promise<{ texts: string[]; detected: string[]; requests: number }> {
    const out: string[] = new Array(texts.length).fill("");
    const detected: string[] = new Array(texts.length).fill("");
    let batches: number[][];
    try {
      batches = batchTexts(texts);
    } catch (e) {
      throw new AiError("http", e instanceof Error ? e.message : String(e), 413);
    }
    let done = 0;
    for (const idx of batches) {
      if (o.signal?.aborted) throw new AiError("cancelled", "Cancelled.");
      const body: Record<string, unknown> = { text: idx.map((i) => texts[i]), target_lang: o.target };
      if (o.source) body.source_lang = o.source;
      if (o.formality === "more") body.formality = "prefer_more";
      if (o.formality === "less") body.formality = "prefer_less";
      if (o.glossaryId) body.glossary_id = o.glossaryId;
      if (o.tags === "xml") {
        body.tag_handling = "xml";
        body.non_splitting_tags = ["x"];
        body.outline_detection = false;
        body.split_sentences = "nonewlines";
      } else body.preserve_formatting = true;
      const r = await this.send("POST", "/v2/translate", body, o.signal, o.onRetry);
      let j: unknown;
      try {
        j = JSON.parse(r.body);
      } catch {
        j = undefined;
      }
      const tr = at(j, "translations");
      if (!Array.isArray(tr) || tr.length !== idx.length) throw new AiError("protocol", "DeepL sent an answer Kit does not understand.");
      idx.forEach((i, k) => {
        const t = at(tr[k], "text");
        if (typeof t !== "string") throw new AiError("protocol", "DeepL sent an answer Kit does not understand.");
        out[i] = t;
        const d = at(tr[k], "detected_source_language");
        detected[i] = typeof d === "string" ? d : "";
      });
      done += idx.length;
      o.onProgress?.(done, texts.length);
    }
    return { texts: out, detected, requests: batches.length };
  }

  async glossaries(signal?: AbortSignal): Promise<Glossary[]> {
    const r = await this.send("GET", "/v2/glossaries", undefined, signal);
    return parseGlossaries(r.body);
  }

  async createGlossary(name: string, source: string, target: string, entries: [string, string][], signal?: AbortSignal): Promise<Glossary> {
    const r = await this.send("POST", "/v2/glossaries", { name, source_lang: source.toLowerCase(), target_lang: target.toLowerCase(), entries: toTsv(entries), entries_format: "tsv" }, signal);
    const g = parseGlossaries(JSON.stringify({ glossaries: [JSON.parse(r.body)] }))[0];
    if (!g) throw new AiError("protocol", "DeepL sent an answer Kit does not understand.");
    return g;
  }

  async glossaryEntries(id: string, signal?: AbortSignal): Promise<string> {
    const r = await this.send("GET", `/v2/glossaries/${encodeURIComponent(id)}/entries`, undefined, signal);
    return r.body;
  }

  async deleteGlossary(id: string, signal?: AbortSignal): Promise<void> {
    await this.send("DELETE", `/v2/glossaries/${encodeURIComponent(id)}`, undefined, signal);
  }

  // ---- documents

  async uploadDocument(path: string, o: { target: string; source?: string; formality?: "default" | "more" | "less"; glossaryId?: string; signal?: AbortSignal; onRetry?: (attempt: number, waitMs: number) => void }): Promise<{ id: string; key: string }> {
    const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "";
    const mime = DOC_EXT[ext];
    if (!mime) throw new AiError("http", `DeepL translates ${Object.keys(DOC_EXT).join(", ")} documents; .${ext} is not one of them.`);
    const fields: Record<string, string> = { target_lang: o.target };
    if (o.source) fields.source_lang = o.source;
    if (o.formality === "more") fields.formality = "prefer_more";
    if (o.formality === "less") fields.formality = "prefer_less";
    if (o.glossaryId) fields.glossary_id = o.glossaryId;
    for (let attempt = 0; ; attempt++) {
      let r: { status: number; body: string };
      try {
        r = await this.io.form({ url: `${this.cfg.base}/v2/document`, fields, file: { field: "file", path, mime }, key: this.cfg.key, signal: o.signal });
      } catch (e) {
        throw parseBackendError(e);
      }
      if ((r.status === 429 || r.status === 529) && attempt < BACKOFF_MS.length) {
        o.onRetry?.(attempt + 1, BACKOFF_MS[attempt]);
        await this.io.sleep(BACKOFF_MS[attempt], o.signal);
        continue;
      }
      if (r.status < 200 || r.status >= 300) throw deeplError(r.status, r.body, this.cfg.plan);
      let j: unknown;
      try {
        j = JSON.parse(r.body);
      } catch {
        j = undefined;
      }
      const id = at(j, "document_id");
      const key = at(j, "document_key");
      if (typeof id !== "string" || typeof key !== "string") throw new AiError("protocol", "DeepL sent an answer Kit does not understand.");
      return { id, key };
    }
  }

  async documentStatus(id: string, key: string, signal?: AbortSignal): Promise<DocStatus> {
    const r = await this.send("POST", `/v2/document/${encodeURIComponent(id)}`, { document_key: key }, signal);
    let j: unknown;
    try {
      j = JSON.parse(r.body);
    } catch {
      j = undefined;
    }
    const s = at(j, "status");
    if (s !== "queued" && s !== "translating" && s !== "done" && s !== "error") throw new AiError("protocol", "DeepL sent an answer Kit does not understand.");
    const sec = at(j, "seconds_remaining");
    const billed = at(j, "billed_characters");
    const err = at(j, "error_message");
    return { status: s, secondsRemaining: typeof sec === "number" ? sec : undefined, billed: typeof billed === "number" ? billed : undefined, error: typeof err === "string" ? err : undefined };
  }

  /** Upload, wait, download to `dest`. Returns the characters DeepL billed. */
  async translateDocument(path: string, dest: string, o: { target: string; source?: string; formality?: "default" | "more" | "less"; glossaryId?: string; signal?: AbortSignal; onStatus?: (s: DocStatus | { status: "uploading" | "downloading" }) => void; onRetry?: (attempt: number, waitMs: number) => void; pollMs?: number }): Promise<{ billed: number }> {
    o.onStatus?.({ status: "uploading" });
    const { id, key } = await this.uploadDocument(path, o);
    let st: DocStatus;
    for (;;) {
      st = await this.documentStatus(id, key, o.signal);
      o.onStatus?.(st);
      if (st.status === "done") break;
      if (st.status === "error") throw new AiError("http", `DeepL could not translate this document${st.error ? `: ${st.error}` : ""}.`);
      const wait = o.pollMs ?? Math.min(Math.max((st.secondsRemaining ?? 2) * 1000, 1000), 5000);
      await this.io.sleep(wait, o.signal);
    }
    o.onStatus?.({ status: "downloading" });
    try {
      await this.io.fetchFile({ method: "POST", url: `${this.cfg.base}/v2/document/${encodeURIComponent(id)}/result`, body: { document_key: key }, key: this.cfg.key, dest, signal: o.signal });
    } catch (e) {
      const a = parseBackendError(e);
      const m = /^(\d{3})\s*([\s\S]*)$/.exec(a.message);
      if (a.code === "http" && m) throw deeplError(Number(m[1]), m[2], this.cfg.plan);
      throw a;
    }
    return { billed: st.billed ?? 0 };
  }
}

export function parseGlossaries(body: string): Glossary[] {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  const list = at(j, "glossaries");
  if (!Array.isArray(list)) return [];
  const out: Glossary[] = [];
  for (const g of list) {
    const id = at(g, "glossary_id");
    const name = at(g, "name");
    const s = at(g, "source_lang");
    const t = at(g, "target_lang");
    if (typeof id !== "string" || typeof name !== "string" || typeof s !== "string" || typeof t !== "string") continue;
    const n = at(g, "entry_count");
    out.push({ id, name, source: s.toUpperCase(), target: t.toUpperCase(), entries: typeof n === "number" ? n : 0, ready: at(g, "ready") !== false });
  }
  return out;
}

/** A glossary can be used when its target language is the same base language as the chosen target. */
export const glossaryFits = (g: Glossary, target: string, source?: string) => baseLang(g.target) === baseLang(target) && (!source || baseLang(g.source) === baseLang(source));

// ------------------------------------------------------------------ live translate

/** Characters above which live translate pauses and asks first ("show characters before sending"). */
export const CONFIRM_CHARS = 5_000;

export const countChars = (s: string) => [...s].length;

/** Split long plain text into pieces below DeepL's request limit, at line breaks. */
export function splitPlain(text: string, maxBytes = 100_000): string[] {
  const enc = new TextEncoder();
  if (enc.encode(text).length <= maxBytes) return [text];
  const out: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    const add = (cur ? "\n" : "") + line;
    if (cur && enc.encode(cur + add).length > maxBytes) {
      out.push(cur);
      cur = line;
    } else cur += add;
  }
  if (cur) out.push(cur);
  return out;
}
