// Ask a Document: passages, retrieval (embeddings from the server, else built-in BM25), prompt building and citation parsing.
import { AiError, estimateTokens, inputBudget, type ChatMessage, type Provider } from "./ai.ts";
import { Bm25 } from "./bm25.ts";
import type { DocText } from "./doctext.ts";

export interface Passage {
  id: number;
  doc: number;
  docName: string;
  /** index into `docs[doc].sections` */
  section: number;
  label: string;
  page?: number;
  /** character range inside the section text (the passage view highlights it) */
  start: number;
  end: number;
  text: string;
}

/** Cut one text into ranges of about `target` characters, preferably at blank lines, line ends, sentence ends, then spaces. */
export function cutRanges(text: string, target: number): [number, number][] {
  const out: [number, number][] = [];
  let pos = 0;
  while (pos < text.length) {
    let end = Math.min(text.length, pos + target);
    if (end < text.length) {
      const lo = pos + Math.floor(target * 0.5);
      const win = text.slice(lo, end);
      const at = (re: RegExp) => {
        let last = -1;
        for (const m of win.matchAll(re)) last = m.index! + m[0].length;
        return last;
      };
      const cut = [/\n\s*\n/g, /\n/g, /[.!?。]["')\]]?\s/g, /\s/g].map(at).find((x) => x > 0);
      if (cut) end = lo + cut;
    }
    let s = pos;
    let e = end;
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e > s) out.push([s, e]);
    pos = end;
  }
  return out;
}

export function buildPassages(docs: DocText[], target = 900): Passage[] {
  const out: Passage[] = [];
  docs.forEach((d, di) =>
    d.sections.forEach((s, si) => {
      for (const [start, end] of cutRanges(s.text, target)) out.push({ id: out.length, doc: di, docName: d.name, section: si, label: s.label, page: s.page, start, end, text: s.text.slice(start, end) });
    }),
  );
  return out;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export type RetrievalMode = "embeddings" | "keywords";

export interface IndexOptions {
  provider?: Provider;
  embedModel?: string;
  /** "keywords" never asks the server for embeddings */
  prefer: "auto" | "keywords";
  /** vectors already computed (key: model + passage text), updated in place */
  cache?: Map<string, number[]>;
  signal?: AbortSignal;
  onProgress?(done: number, total: number): void;
}

const FATAL = new Set(["cancelled", "auth", "noserver", "offline", "nokey"]);
const BATCH = 16;

export class Index {
  readonly passages: Passage[];
  readonly mode: RetrievalMode;
  /** why keyword search is used (shown to the user), or the embedding model in use */
  readonly note: string;
  private bm25: Bm25;
  private vecs: number[][] | null;
  private provider: Provider | undefined;
  private embedModel: string;

  private constructor(passages: Passage[], mode: RetrievalMode, note: string, bm25: Bm25, vecs: number[][] | null, provider: Provider | undefined, embedModel: string) {
    this.passages = passages;
    this.mode = mode;
    this.note = note;
    this.bm25 = bm25;
    this.vecs = vecs;
    this.provider = provider;
    this.embedModel = embedModel;
  }

  static async build(passages: Passage[], o: IndexOptions): Promise<Index> {
    const bm25 = new Bm25(passages.map((p) => p.text));
    const kw = (note: string) => new Index(passages, "keywords", note, bm25, null, undefined, "");
    if (o.prefer === "keywords") return kw("Keyword search (BM25), as chosen. No model is used.");
    if (!o.provider || !o.embedModel) return kw("Keyword search (BM25): no embedding model is set.");
    const model = o.embedModel;
    const cache = o.cache ?? new Map<string, number[]>();
    const key = (p: Passage) => `${model}\n${p.text}`;
    try {
      if (!passages.some((p) => cache.has(key(p))) && !(await o.provider.hasEmbeddings(model, o.signal))) {
        return kw(`Keyword search (BM25): the server has no embeddings for “${model}”.`);
      }
      const todo = passages.filter((p) => !cache.has(key(p)));
      for (let i = 0; i < todo.length; i += BATCH) {
        o.onProgress?.(i, todo.length);
        const part = todo.slice(i, i + BATCH);
        const v = await o.provider.embed(part.map((p) => p.text), model, o.signal);
        part.forEach((p, j) => cache.set(key(p), v[j]));
      }
      o.onProgress?.(todo.length, todo.length);
      return new Index(passages, "embeddings", `Embeddings from the server (${model}).`, bm25, passages.map((p) => cache.get(key(p))!), o.provider, model);
    } catch (e) {
      if (e instanceof AiError && FATAL.has(e.code)) throw e;
      return kw(`Keyword search (BM25): embeddings failed (${e instanceof Error ? e.message : String(e)}).`);
    }
  }

  /** The `k` most relevant passages, best first. */
  async search(query: string, k: number, signal?: AbortSignal): Promise<Passage[]> {
    if (this.mode === "embeddings" && this.vecs && this.provider) {
      const [q] = await this.provider.embed([query], this.embedModel, signal);
      return this.vecs
        .map((v, i) => ({ i, s: cosine(q, v) }))
        .sort((a, b) => b.s - a.s || a.i - b.i)
        .slice(0, k)
        .map((x) => this.passages[x.i]);
    }
    return this.bm25.search(query, k).map((h) => this.passages[h.index]);
  }
}

// ---------------------------------------------------------------- prompts

export const NOT_FOUND = "I couldn't find that in the documents.";

export const ASK_SYSTEM =
  "You answer questions about the user's documents using ONLY the numbered passages you are given.\n" +
  "- Cite every passage you use with its number in square brackets, like [1] or [2][3], right after the statement it supports.\n" +
  `- If the passages do not contain the answer, reply exactly: "${NOT_FOUND}" and nothing else. Never guess and never use outside knowledge.\n` +
  "- Be concise and accurate. Answer in the language of the question.";

/** The model said the documents do not contain the answer. */
export const isNotFound = (answer: string) =>
  /^\W*(i\s+)?(couldn['’]?t|could\s+not|can['’]?t|cannot|did\s+not|didn['’]?t|do\s+not|don['’]?t)\s+(find|see)\b/i.test(answer.trim()) ||
  /\b(documents?|passages?|text|files?)\b[^.]{0,30}\b(do|does)(\s+not|n['’]?t)\s+(contain|mention|include|say|cover)/i.test(answer.slice(0, 200)) ||
  /\b(not|isn['’]?t|aren['’]?t|doesn['’]?t|don['’]?t)\b[^.]{0,40}\b(in|contain(ed)?|mentioned in|covered in|found in)\s+(the|these|this)\s+(documents?|passages?|text|files?)/i.test(answer.slice(0, 200));

export interface Turn {
  question: string;
  answer: string;
}

export interface AskPlan {
  messages: ChatMessage[];
  /** the passages in the prompt; citation [n] is `used[n - 1]` */
  used: Passage[];
  answerTokens: number;
  /** how many of the retrieved passages did not fit the context */
  dropped: number;
}

const cut = (s: string, tokens: number) => (estimateTokens(s) <= tokens ? s : s.slice(0, Math.floor(tokens * 3.2)) + "…");

/** Prompt for one question: top passages that fit the context, a short history, the question. */
export function planAsk(question: string, ranked: Passage[], history: Turn[], ctx: number): AskPlan {
  const answerTokens = Math.min(1024, Math.max(128, Math.floor(ctx / 4)));
  const turns = history.slice(-4);
  const histBudget = Math.floor(ctx * 0.2);
  const hist: ChatMessage[] = [];
  let used = 0;
  for (const t of [...turns].reverse()) {
    const q = cut(t.question, 100);
    const a = cut(t.answer.replace(/\[\d+\]/g, ""), 200);
    const cost = estimateTokens(q) + estimateTokens(a);
    if (used + cost > histBudget) break;
    used += cost;
    hist.unshift({ role: "user", content: q }, { role: "assistant", content: a });
  }
  const q = cut(question, Math.floor(ctx / 4));
  const fixed = estimateTokens(ASK_SYSTEM) + estimateTokens(q) + used + 40;
  let budget = inputBudget(ctx, fixed, answerTokens);
  const chosen: Passage[] = [];
  for (const p of ranked) {
    const cost = estimateTokens(p.text) + estimateTokens(`${p.docName}, ${p.label}`) + 12;
    if (cost > budget) {
      if (!chosen.length) chosen.push({ ...p, text: cut(p.text, Math.max(64, budget - 12)) });
      break;
    }
    chosen.push(p);
    budget -= cost;
  }
  const body = chosen.map((p, i) => `[${i + 1}] (${p.docName}, ${p.label})\n${p.text}`).join("\n\n");
  const user = `Passages:\n\n${body || "(none found)"}\n\nQuestion: ${q}`;
  return {
    messages: [{ role: "system", content: ASK_SYSTEM }, ...hist, { role: "user", content: user }],
    used: chosen,
    answerTokens,
    dropped: ranked.length - chosen.length,
  };
}

/** Short follow-ups ("and in 2023?") are searched together with the previous question. */
export function searchQuery(question: string, history: Turn[]): string {
  const words = question.trim().split(/\s+/).length;
  return words < 6 && history.length ? `${history[history.length - 1].question} ${question}` : question;
}

// ---------------------------------------------------------------- citations

export type CiteSeg = { text: string } | { cite: number };

/** Split an answer into text and clickable citations. `[1]`, `[1, 2]` and `[1][2]` work; numbers outside 1..max stay as text. */
export function splitCitations(answer: string, max: number): CiteSeg[] {
  const out: CiteSeg[] = [];
  let last = 0;
  for (const m of answer.matchAll(/\[(\d+(?:\s*[,;]\s*\d+)*)\]/g)) {
    const nums = m[1].split(/[,;]/).map((x) => Number(x.trim()));
    if (!nums.every((n) => n >= 1 && n <= max)) continue;
    if (m.index! > last) out.push({ text: answer.slice(last, m.index) });
    nums.forEach((n) => out.push({ cite: n }));
    last = m.index! + m[0].length;
  }
  if (last < answer.length) out.push({ text: answer.slice(last) });
  return out;
}

export const citedNumbers = (answer: string, max: number): number[] => [...new Set(splitCitations(answer, max).flatMap((s) => ("cite" in s ? [s.cite] : [])))].sort((a, b) => a - b);

/** Default embedding model: the chat model when it looks like one, else a known embedding model of the provider. */
export function guessEmbedModel(models: string[], chatModel: string): string {
  const e = models.find((m) => /embed|bge|e5-|gte-|minilm|nomic|arctic/i.test(m));
  return e ?? chatModel;
}
