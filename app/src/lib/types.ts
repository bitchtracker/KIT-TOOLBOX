import type { Component } from "svelte";
import type { AiTask } from "./ai";

export const CATEGORIES = ["Video", "Audio", "Images", "PDF", "Documents", "Files", "AI Tools", "Converters", "Developer", "System"] as const;
export type Category = (typeof CATEGORIES)[number];

export interface InFile {
  path: string;
  name: string;
  size: number;
}

export interface Choice {
  value: string;
  label: string;
  /** short explanation (shown by "cards" options) */
  desc?: string;
}

interface OptBase {
  key: string;
  label: string;
  help?: string;
  /** Only show (and use) this option when the predicate holds. */
  show?: (o: Record<string, any>) => boolean;
}
export type Opt =
  | (OptBase & { type: "seg"; choices: Choice[]; default: string })
  | (OptBase & { type: "select"; choices: Choice[]; default: string })
  /** one choice out of a few, each shown as a card with its explanation */
  | (OptBase & { type: "cards"; choices: Choice[]; default: string })
  | (OptBase & { type: "switch"; default: boolean })
  | (OptBase & { type: "number"; default: number; min?: number; max?: number; step?: number; suffix?: string })
  | (OptBase & { type: "text"; default: string; placeholder?: string })
  | (OptBase & { type: "password"; default: string; placeholder?: string })
  | (OptBase & { type: "time"; default: string; placeholder?: string })
  | (OptBase & { type: "color"; default: string })
  /** pick one extra file (subtitle, watermark image, audio track); value is the path or "" */
  | (OptBase & { type: "file"; default: string; accept: string[]; placeholder?: string });

export interface RunCtx {
  opts: Record<string, any>;
  outDir: string;
  /** progress of the current unit of work, 0..1 */
  progress(f: number): void;
  status(s: string): void;
  /** unique output path in the output folder */
  out(name: string): Promise<string>;
  /** temporary file path (deleted after the job) */
  tmp(name: string): Promise<string>;
  ffmpeg(args: string[], durationSec?: number, range?: [number, number]): Promise<void>;
  exec(program: string, args: string[], onLine?: (l: string, s: "out" | "err") => void, cwd?: string): Promise<import("./backend").ProcResult>;
  /** run the bundled ExifTool (argument file, cancellable); `aiTags` loads the built-in AI PNG tag config */
  exiftool(args: string[], o?: { timeout?: number; aiTags?: boolean }): Promise<{ code: number; stdout: string; stderr: string }>;
  /** record the verified outcome of the current file (shown in the job view; `data` is kept for `summarize`) */
  fileResult(r: { outcome: "ok" | "partial"; detail?: string; data?: unknown }): void;
  addOutput(path: string): void;
  addText(title: string, text: string): void;
  note(msg: string): void;
  isCancelled(): boolean;
}

export type NetworkMode = "none" | "optional" | "required";

export interface ToolDef {
  id: string;
  name: string;
  desc: string;
  cat: Category;
  icon?: string;
  keywords?: string;
  /** Extra names the search and command palette should find (old names, common nicknames). */
  aliases: string[];
  /** none: never touches the network. optional: online features, works offline. required: needs the internet. */
  network: NetworkMode;
  networkNote?: string;
  /** AI tool: shows the "AI" pill and is found by the alias "ai" */
  ai?: boolean;
  /** AI tool whose engine choice in Settings → AI decides the network badge */
  aiTask?: AiTask;
  /** file: drop files → options → Start. custom: own component (text tools, downloader). */
  kind: "file" | "custom";
  accept?: string[];
  /** each: every file is processed separately. all: one job over all files (merge). */
  batch?: "each" | "all";
  minFiles?: number;
  options?: Opt[];
  /** Ordered list matters (merge tools show reorder buttons). */
  ordered?: boolean;
  validate?(files: InFile[], opts: Record<string, any>): string | null;
  runEach?(f: InFile, ctx: RunCtx): Promise<void>;
  runAll?(files: InFile[], ctx: RunCtx): Promise<void>;
  component?: Component<any>;
  /** file tools: live preview shown under the file list (gets `files` and the bindable `opts`) */
  preview?: Component<{ files: InFile[]; opts: Record<string, any> }>;
  /** custom tools that take dropped files/folders (delivered as a "kit-drop" window event) */
  acceptsDrop?: boolean;
  /** short hint shown under the options */
  note?: string;
  /** file tools: show an "Add folder" button (every matching file inside is added) */
  folders?: boolean;
  /** file tools: the job changes the input files in place (no output folder is created) */
  inPlace?(opts: Record<string, any>): boolean;
  /** file tools: completion summary shown when the job ends */
  summarize?(job: Job, opts: Record<string, any>): JobReport;
}

export interface JobReport {
  stats: { label: string; value: string; tone?: "ok" | "warn" | "bad" }[];
  sections: { title: string; items: string[]; tone?: "ok" | "warn" | "bad" }[];
}

export interface JobFile {
  name: string;
  path: string;
  size: number;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  error?: string;
  /** verified result of a finished file: ok, or only partly done */
  outcome?: "ok" | "partial";
  detail?: string;
  data?: unknown;
}

export interface Job {
  id: string;
  toolId: string;
  toolName: string;
  status: "running" | "done" | "failed" | "cancelled";
  files: JobFile[];
  progress: number;
  statusText: string;
  outDir: string;
  outputs: string[];
  texts: { title: string; text: string }[];
  notes: string[];
  inBytes: number;
  outBytes: number;
  startedAt: number;
  endedAt?: number;
  error?: string;
  report?: JobReport;
}
