// Transcribe keeps its files and results while you visit other tools (e.g. after "Burn into video").
import type { Format, Segment, Transcript } from "./transcribe";

export interface TranscribeItem {
  id: number;
  path: string;
  name: string;
  size: number;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  note: string;
  error: string;
  transcript: Transcript | null;
  live: Segment[];
  lang: string;
  /** bumped by every edit; a saved file is current when its rev matches */
  rev: number;
  saved: Partial<Record<Format, { path: string; rev: number }>>;
}

export const tr = $state<{ items: TranscribeItem[]; sel: number; running: boolean; status: string; outDir: string; nextId: number }>({ items: [], sel: 0, running: false, status: "", outDir: "", nextId: 1 });
export const ctl: { ac: AbortController | null } = { ac: null };

if (import.meta.env.DEV) (window as unknown as { __kitTranscribeStore?: typeof tr }).__kitTranscribeStore = tr;
