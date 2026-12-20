// Ask a Document: the session (documents, chat, index) kept while Kit runs, and the optional copy kept between runs.
// The saved copy holds the file paths and the chat (a few KB in localStorage). Passages and embeddings are rebuilt from the files
// when the next question is asked, so a moved or changed file is never answered from a stale index.
import type { DocText } from "./doctext.ts";
import type { Index, Passage, RetrievalMode } from "./retrieval.ts";

export interface LoadedDoc {
  path: string;
  doc: DocText;
}

export interface Msg {
  id: number;
  q: string;
  a: string;
  /** the passages in the prompt; citation [n] is `used[n - 1]` */
  used: Passage[];
  notFound: boolean;
  mode?: RetrievalMode;
  stopped?: boolean;
}

export interface AskSession {
  docs: LoadedDoc[];
  chat: Msg[];
  index: Index | null;
  /** what the index was built from: documents + retrieval settings */
  indexKey: string;
  /** embedding vectors by model + passage text, so adding a document only embeds the new passages */
  embed: Map<string, number[]>;
}

export const session: AskSession = { docs: [], chat: [], index: null, indexKey: "", embed: new Map() };

export interface SavedSession {
  paths: string[];
  chat: Msg[];
}

const MAX_TURNS = 30;

export function serializeSession(paths: string[], chat: Msg[]): string {
  const s: SavedSession = { paths, chat: chat.filter((m) => m.a && !m.stopped).slice(-MAX_TURNS) };
  return JSON.stringify(s);
}

export function parseSession(raw: string | null): SavedSession {
  try {
    const j: unknown = JSON.parse(raw ?? "");
    if (!j || typeof j !== "object") return { paths: [], chat: [] };
    const o = j as { paths?: unknown; chat?: unknown };
    const paths = Array.isArray(o.paths) ? o.paths.filter((p): p is string => typeof p === "string") : [];
    const chat = Array.isArray(o.chat)
      ? o.chat.filter((m): m is Msg => !!m && typeof m === "object" && typeof (m as Msg).q === "string" && typeof (m as Msg).a === "string" && Array.isArray((m as Msg).used))
      : [];
    return { paths, chat };
  } catch {
    return { paths: [], chat: [] };
  }
}
