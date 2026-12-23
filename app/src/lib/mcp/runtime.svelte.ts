// MCP server at run time (Phase 6E): connects `McpServer` (server.ts) to the transports in Rust (named pipe for kit-mcp.exe,
// optional HTTP), the job queue (agent calls run as normal Kit jobs: they show in the Jobs panel and cancel from there),
// the confirmation prompt, the call log, and Settings.
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { cancelJob, jobs, startJob } from "../jobs.svelte";
import { saveSettings, settings, toolNet } from "../state.svelte";
import { TOOLS } from "../tools";
import type { InFile, Job, ToolDef } from "../types";
import { exposable, type Entry } from "./catalog";
import { HEADLESS } from "./headless";
import { serialQueue } from "./serial";
import { McpServer, type Canon, type ClientInfo, type JobHandle, type JobOutcome, type LogEntry, type McpHost } from "./server";

export interface Prompt {
  id: number;
  client: string;
  tool: string;
  files: number;
  reason: "first" | "batch";
  canAlways: boolean;
  resolve: (a: "once" | "always" | "deny") => void;
}

export const mcp = $state<{ running: boolean; pipe: string; httpPort: number | null; errors: string[]; clients: ClientInfo[]; log: LogEntry[]; prompts: Prompt[]; exe: string }>({
  running: false, pipe: "", httpPort: null, errors: [], clients: [], log: loadLog(), prompts: [], exe: "",
});

const LOG_KEY = "kit.mcp.log.v1";
const LOG_MAX = 300;
function loadLog(): LogEntry[] {
  try {
    const l = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
    return Array.isArray(l) ? l.slice(-LOG_MAX) : [];
  } catch {
    return [];
  }
}
export function clearLog() {
  mcp.log = [];
  localStorage.removeItem(LOG_KEY);
}

const netOf = (t: ToolDef) => toolNet(t);
export const exposableTools = (): Entry[] => exposable(TOOLS, HEADLESS, netOf);

/** Folders an agent may use: the ones the user added, plus Kit's own output folder (so results can be chained). */
export const allowedFolders = () => [...new Set([...settings.mcp.allowedFolders, ...(settings.outputRoot ? [settings.outputRoot] : [])])];

const outcomeOf = (j: Job): JobOutcome => ({
  status: j.status === "done" ? "done" : j.status === "cancelled" ? "cancelled" : "failed",
  outputs: [...j.outputs],
  outDir: j.outDir,
  files: j.files.map((f) => ({ name: f.name, status: f.status, ...(f.error ? { error: f.error } : {}), ...(f.detail ? { detail: f.detail } : {}) })),
  notes: [...j.notes],
  texts: j.texts.map((t) => ({ title: t.title, text: t.text })),
  ...(j.error ? { error: j.error } : {}),
});

let promptSeq = 1;

const host: McpHost = {
  tools: TOOLS,
  headless: HEADLESS,
  netOf,
  version: "",
  settings: () => settings.mcp,
  canonical: async (path) => {
    try {
      const c = await invoke<{ path: string; size: number; is_dir: boolean }>("mcp_canonical", { path, allowed: allowedFolders() });
      return { path: c.path, size: c.size, isDir: c.is_dir } satisfies Canon;
    } catch (e) {
      throw new Error(String(e));
    }
  },
  listFiles: async (dir, limit, accept) => {
    const r = await invoke<{ files: { path: string; size: number; is_dir: boolean }[]; truncated: boolean }>("mcp_list_files", { dir, allowed: allowedFolders(), limit, accept });
    return { files: r.files.map((c) => ({ path: c.path, size: c.size, isDir: false })), truncated: r.truncated };
  },
  startJob: (tool: ToolDef, files: InFile[], opts, o): JobHandle => {
    const job = startJob(tool, files, opts, { outRoot: o.outRoot, origin: o.client });
    const done = new Promise<JobOutcome>((resolve) => {
      const iv = setInterval(() => {
        // the job may have been removed from the list ("clear finished"): look it up by id, keep the last known state
        const j = jobs.find((x) => x.id === job.id) ?? job;
        if (j.status !== "running") {
          clearInterval(iv);
          resolve(outcomeOf(j));
        }
      }, 200);
    });
    return { done, cancel: () => void cancelJob(job.id), progress: () => job.progress, statusText: () => job.statusText };
  },
  confirm: (req) =>
    new Promise((resolve) => {
      mcp.prompts.push({ id: promptSeq++, client: req.client, tool: req.tool, files: req.files, reason: req.reason, canAlways: req.canAlways, resolve });
      void invoke("mcp_focus").catch(() => {});
    }),
  log: (e) => {
    mcp.log.push(e);
    if (mcp.log.length > LOG_MAX) mcp.log.splice(0, mcp.log.length - LOG_MAX);
    try {
      localStorage.setItem(LOG_KEY, JSON.stringify(mcp.log));
    } catch { /* storage full: the log stays in memory */ }
  },
  clients: (list) => (mcp.clients = list),
  now: () => Date.now(),
};

/** Answer the prompt on top of the queue (the buttons of McpPrompt.svelte). */
export function answerPrompt(id: number, a: "once" | "always" | "deny") {
  const i = mcp.prompts.findIndex((p) => p.id === id);
  if (i < 0) return;
  const [p] = mcp.prompts.splice(i, 1);
  p.resolve(a);
}

let server: McpServer | null = null;
let unlisten: UnlistenFn[] = [];

const send = (conn: string, message: object, done: boolean) => void invoke("mcp_send", { conn, data: JSON.stringify(message), done }).catch(() => {});

async function attach() {
  if (server) return server;
  host.version = await getVersion().catch(() => "");
  server = new McpServer(host, send);
  unlisten = await Promise.all([
    listen<{ conn: string; transport: string }>("mcp-open", (e) => server?.open(e.payload.conn, e.payload.transport)),
    listen<{ conn: string; data: string }>("mcp-msg", (e) => void server?.onMessage(e.payload.conn, e.payload.data)),
    listen<{ conn: string }>("mcp-close", (e) => server?.close(e.payload.conn)),
  ]);
  return server;
}

/** Start/stop requests run one after the other: two overlapping ones (port changed twice, HTTP toggled while starting) must not race on the pipe name and the port. */
const queued = serialQueue();

/** (Re)start or stop the server to match Settings. Safe to call whenever a switch changes; each call looks at the Settings as they are when its turn comes. */
export const applyMcp = () => queued(applyNow);

async function applyNow() {
  const s = settings.mcp;
  if (!s.enabled) {
    await stopNow();
    return;
  }
  await attach();
  try {
    const info = await invoke<{ pipe: string; http: number | null; errors: string[] }>("mcp_start", { httpPort: s.http.enabled ? s.http.port : null });
    Object.assign(mcp, { running: true, pipe: info.pipe, httpPort: info.http, errors: info.errors.map((x) => x.replace(/^\w+: /, "")) });
  } catch (e) {
    Object.assign(mcp, { running: false, pipe: "", httpPort: null, errors: [String(e).replace(/^\w+: /, "")] });
  }
}

export const stopMcp = () => queued(stopNow);

async function stopNow() {
  server?.stop();
  await invoke("mcp_stop").catch(() => {});
  Object.assign(mcp, { running: false, pipe: "", httpPort: null, errors: [], clients: [] });
  for (const p of mcp.prompts.splice(0)) p.resolve("deny");
}

/** Called once at startup. */
let inited = false;
export async function initMcp() {
  if (inited) return;
  inited = true;
  mcp.exe = await invoke<string>("mcp_exe_path").catch(() => "");
  if (settings.mcp.enabled) await applyMcp();
}

export const mcpToken = (regenerate = false) => invoke<string>("mcp_token", { regenerate });

// ---------------------------------------------------------------- ready-to-paste client configs

export interface ClientConfig {
  id: string;
  name: string;
  where: string;
  text: string;
}
const json = (o: unknown) => `${JSON.stringify(o, null, 2)}\n`;
export function clientConfigs(exe: string): ClientConfig[] {
  const cmd = { command: exe, args: [] as string[] };
  return [
    { id: "hermes", name: "Hermes Agent", where: "~/.hermes/config.yaml", text: `mcp_servers:\n  kit:\n    command: ${JSON.stringify(exe)}\n    args: []\n` },
    { id: "claude", name: "Claude Desktop", where: "claude_desktop_config.json (Settings → Developer → Edit Config)", text: json({ mcpServers: { kit: cmd } }) },
    { id: "cursor", name: "Cursor", where: "~/.cursor/mcp.json, or .cursor/mcp.json in a project", text: json({ mcpServers: { kit: cmd } }) },
    { id: "vscode", name: "VS Code", where: ".vscode/mcp.json (or the command “MCP: Add Server”)", text: json({ servers: { kit: { type: "stdio", ...cmd } } }) },
  ];
}
/** For clients that connect to a URL instead of starting a program. */
export const httpConfig = (port: number, token: string) => json({ mcpServers: { kit: { url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: `Bearer ${token}` } } } });
