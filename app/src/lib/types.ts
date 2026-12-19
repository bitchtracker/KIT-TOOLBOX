import type { Component } from "svelte";

export const CATEGORIES = ["Video", "Audio", "Images", "PDF", "Documents", "Files", "Developer", "System"] as const;
export type Category = (typeof CATEGORIES)[number];

export interface InFile {
  path: string;
  name: string;
  size: number;
}

export interface Choice {
  value: string;
  label: string;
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
  addOutput(path: string): void;
  addText(title: string, text: string): void;
  note(msg: string): void;
  isCancelled(): boolean;
}

export interface ToolDef {
  id: string;
  name: string;
  desc: string;
  cat: Category;
  icon?: string;
  keywords?: string;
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
}

export interface JobFile {
  name: string;
  path: string;
  size: number;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  error?: string;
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
}
