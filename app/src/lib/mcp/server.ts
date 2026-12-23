// The MCP server (Phase 6E): protocol, tool calls and the safety rules. Transport-agnostic and free of Tauri, so it is
// unit-tested under node; `runtime.svelte.ts` plugs it into the named pipe / HTTP endpoint (Rust) and the job queue.
//
// Protocol: both eras of the Model Context Protocol are served.
//   * 2026-07-28 ("modern"): no handshake; every request carries `_meta["io.modelcontextprotocol/protocolVersion"]`,
//     client info and capabilities; `server/discover`; results carry `resultType: "complete"`.
//   * 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05 ("legacy"): `initialize` → `notifications/initialized`.
// Tools only (no resources, prompts, sampling or elicitation). Progress (`notifications/progress` for a `progressToken`)
// and cancellation (`notifications/cancelled`, or closing the HTTP stream) are supported.
import type { InFile, ToolDef } from "../types.ts";
import { UserError, exposable, fileOptionKeys, mcpTools, redact, redactText, resolveOptions, toolName, visible, SERVER_INSTRUCTIONS, type Entry, type NetOf } from "./catalog.ts";
import { HeadlessError, type Headless } from "./headless.ts";
import { isTrustableClient, type McpSettings } from "./settings.ts";

export const MODERN_VERSION = "2026-07-28";
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META = "io.modelcontextprotocol/";

export interface Canon {
  path: string;
  size: number;
  isDir: boolean;
}
export interface JobOutcome {
  status: "done" | "failed" | "cancelled";
  outputs: string[];
  outDir: string;
  files: { name: string; status: string; error?: string; detail?: string }[];
  notes: string[];
  texts: { title: string; text: string }[];
  error?: string;
}
export interface JobHandle {
  /** resolves when the job has ended (never rejects) */
  done: Promise<JobOutcome>;
  cancel(): void;
  /** 0..1 */
  progress(): number;
  statusText(): string;
}
export interface LogEntry {
  t: number;
  client: string;
  transport: string;
  tool: string;
  args: unknown;
  outcome: "ok" | "error" | "denied" | "cancelled" | "refused";
  detail: string;
  ms: number;
}
export interface ClientInfo {
  conn: string;
  name: string;
  version: string;
  transport: string;
  since: number;
  calls: number;
  era: "legacy" | "modern" | "";
  /** the user answered "always" on THIS connection; lives and dies with it, never saved, never shared by name */
  trusted?: boolean;
}

export interface McpHost {
  tools: ToolDef[];
  headless: Headless[];
  netOf: NetOf;
  version: string;
  settings(): McpSettings;
  /** resolves a path; throws Error("outside: …") unless it is inside an allowed folder (or Kit's output folder) */
  canonical(path: string): Promise<Canon>;
  /** Files below `dir` whose extension is in `accept` (empty or "*" = all); `truncated` = there are more than `limit` of them or the folder was too big to scan. */
  listFiles(dir: string, limit: number, accept: string[]): Promise<{ files: Canon[]; truncated: boolean }>;
  startJob(tool: ToolDef, files: InFile[], opts: Record<string, unknown>, o: { outRoot?: string; client: string }): JobHandle;
  /** `canAlways`: the client can be told apart safely, so "always" may be offered for this connection (see `canTrust`). */
  confirm(req: { client: string; tool: string; title: string; files: number; reason: "first" | "batch"; canAlways: boolean }): Promise<"once" | "always" | "deny">;
  log(e: LogEntry): void;
  clients(list: ClientInfo[]): void;
  now(): number;
}

type Id = string | number;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

export type Send = (conn: string, message: Obj, done: boolean) => void;

const textResult = (text: string, isError = false, structured?: Obj) => ({ content: [{ type: "text", text }], ...(structured ? { structuredContent: structured } : {}), ...(isError ? { isError: true } : {}) });

export class McpServer {
  private conns = new Map<string, ClientInfo>();
  private inflight = new Map<string, AbortController>();
  private byConn = new Map<string, Set<string>>();
  /** answers the user has not given yet: per connection and in total (an agent must not be able to bury the user in prompts) */
  private waiting = new Map<string, number>();
  private waitingTotal = 0;
  private running = 0;

  private host: McpHost;
  private send: Send;
  constructor(host: McpHost, send: Send) {
    this.host = host;
    this.send = send;
  }

  private entries(): Entry[] {
    return exposable(this.host.tools, this.host.headless, this.host.netOf);
  }

  // ---------------------------------------------------------------- connections

  open(conn: string, transport: string) {
    this.conns.set(conn, { conn, name: transport === "http" ? "HTTP client" : "Unknown client", version: "", transport, since: this.host.now(), calls: 0, era: "" });
    this.publish();
  }

  close(conn: string) {
    for (const key of this.byConn.get(conn) ?? []) this.inflight.get(key)?.abort(); // closing the stream is the cancel signal
    this.byConn.delete(conn);
    this.conns.delete(conn);
    this.publish();
  }

  /** Stop everything (the server is being switched off). */
  stop() {
    for (const c of this.inflight.values()) c.abort();
    this.conns.clear();
    this.publish();
  }

  private publish() {
    this.host.clients([...this.conns.values()].filter((c) => c.transport !== "http" || c.calls > 0 || this.inflight.size > 0));
  }

  activeCalls = () => this.running;

  // ---------------------------------------------------------------- messages

  async onMessage(conn: string, text: string): Promise<void> {
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return this.fail(conn, null, -32700, "Parse error");
    }
    if (Array.isArray(msg)) return this.fail(conn, null, -32600, "Batches are not supported: send one JSON-RPC message at a time.");
    if (!isObj(msg) || msg.jsonrpc !== "2.0") return this.fail(conn, null, -32600, "Invalid Request");
    const method = msg.method;
    const hasId = msg.id !== undefined && msg.id !== null;
    if (typeof method !== "string") return; // a response to something we never asked: ignore
    if (!hasId) return this.notification(conn, method, isObj(msg.params) ? msg.params : {});
    void this.request(conn, msg.id as Id, method, isObj(msg.params) ? msg.params : {});
  }

  private reply(conn: string, id: Id | null, result: Obj, modern: boolean) {
    this.send(conn, { jsonrpc: "2.0", id, result: modern ? { resultType: "complete", ...result } : result }, true);
  }
  private fail(conn: string, id: Id | null, code: number, message: string, data?: unknown) {
    this.send(conn, { jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } }, true);
  }

  private scope(conn: string) {
    return this.conns.get(conn)?.transport === "http" ? "http" : conn;
  }

  private notification(conn: string, method: string, params: Obj) {
    if (method === "notifications/cancelled") {
      const rid = params.requestId;
      if (typeof rid === "string" || typeof rid === "number") this.inflight.get(`${this.scope(conn)}|${rid}`)?.abort();
    }
    // notifications/initialized and everything else: nothing to do
  }

  private async request(conn: string, id: Id, method: string, params: Obj) {
    const c = this.conns.get(conn) ?? { conn, name: "Unknown client", version: "", transport: "?", since: this.host.now(), calls: 0, era: "" as const };
    const meta = isObj(params._meta) ? params._meta : {};
    const pv = meta[`${META}protocolVersion`];
    const modern = typeof pv === "string";
    try {
      if (method === "initialize") return this.initialize(conn, c, id, params);
      if (method === "ping") return this.reply(conn, id, {}, modern);
      if (modern) {
        if (pv !== MODERN_VERSION) return this.fail(conn, id, -32022, "Unsupported protocol version", { supported: [MODERN_VERSION], requested: pv });
        const ci = meta[`${META}clientInfo`];
        if (isObj(ci) && typeof ci.name === "string") this.setClient(conn, c, ci.name, typeof ci.version === "string" ? ci.version : "", "modern");
        else (this.conns.get(conn) ?? c).era = "modern";
      }
      switch (method) {
        case "server/discover":
          if (!modern) return this.fail(conn, id, -32601, "Method not found");
          return this.reply(conn, id, { supportedVersions: [MODERN_VERSION], capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS, ttlMs: 60_000, cacheScope: "private", _meta: { [`${META}serverInfo`]: this.serverInfo() } }, true);
        case "tools/list":
          return this.reply(conn, id, { tools: mcpTools(this.entries(), this.host.settings()) }, modern);
        case "tools/call":
          // a pipe connection is one client for its whole life, so it has to introduce itself first; HTTP requests are separate
          // connections (legacy clients cannot be recognised there), so they are never trusted by name instead (see trustKey)
          if (c.transport !== "http" && c.era === "") return this.fail(conn, id, -32002, "Not initialized: send \"initialize\" (or the 2026-07-28 client info) before calling tools.");
          return await this.call(conn, c, id, params, modern);
        default:
          return this.fail(conn, id, -32601, `Method not found: ${method}`);
      }
    } catch (e) {
      this.fail(conn, id, -32603, `Internal error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private serverInfo() {
    return { name: "kit", title: "Kit", version: this.host.version };
  }

  private setClient(conn: string, c: ClientInfo, name: string, version: string, era: "legacy" | "modern") {
    const real = this.conns.get(conn);
    const target = real ?? c;
    // the name is only a label the client chose: no control characters or line breaks (it is shown in the prompt and log)
    target.name = name.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 80) || (target.transport === "http" ? "HTTP client" : "Unknown client");
    target.version = version.replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 40);
    target.era = era;
    if (real) this.publish();
  }

  private initialize(conn: string, c: ClientInfo, id: Id, params: Obj) {
    const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const version = LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0];
    const ci = params.clientInfo;
    if (isObj(ci) && typeof ci.name === "string") this.setClient(conn, c, ci.name, typeof ci.version === "string" ? ci.version : "", "legacy");
    else (this.conns.get(conn) ?? c).era = "legacy"; // introduced without a name: stays "Unknown client", never trusted
    this.reply(conn, id, { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: this.serverInfo(), instructions: SERVER_INSTRUCTIONS }, false);
  }

  // ---------------------------------------------------------------- tools/call

  private async call(conn: string, c: ClientInfo, id: Id, params: Obj, modern: boolean) {
    const name = params.name;
    if (typeof name !== "string") return this.fail(conn, id, -32602, "Invalid params: \"name\" is missing.");
    const entry = this.entries().find((e) => toolName(e.id) === name);
    if (!entry) return this.fail(conn, id, -32602, `Unknown tool: ${name.slice(0, 80)}`);
    const live = this.conns.get(conn) ?? c;
    live.calls++;
    const client = live.name;
    const started = this.host.now();
    const s = this.host.settings();
    const args = params.arguments === undefined ? {} : params.arguments;
    const meta = isObj(params._meta) ? params._meta : {};
    const token = typeof meta.progressToken === "string" || typeof meta.progressToken === "number" ? meta.progressToken : undefined;
    const key = `${this.scope(conn)}|${id}`;
    const ac = new AbortController();
    this.inflight.set(key, ac);
    (this.byConn.get(conn) ?? this.byConn.set(conn, new Set()).get(conn)!).add(key);
    let outcome: LogEntry["outcome"] = "ok";
    let detail = "";
    let result: Obj;
    try {
      if (s.disabledTools.includes(entry.id)) throw new Refused(`${entry.name} is switched off for agents in Kit (Settings → MCP server).`);
      if (!s.allowOnline && entry.net.network !== "none") throw new Refused(`${entry.name} uses the internet, and online tools are off for agents. The user can allow them in Kit (Settings → MCP server → "Allow online tools").`);
      if (!isObj(args)) throw new UserError("\"arguments\" must be an object.");
      const r = entry.kind === "headless" ? await this.runHeadless(entry, args, live, ac.signal) : await this.runFile(entry, args, live, token, conn, id, ac.signal, modern);
      result = r.result;
      outcome = r.outcome;
      detail = r.detail;
    } catch (e) {
      if (e instanceof Refused) {
        outcome = e.denied ? "denied" : "refused";
        detail = e.message;
      } else if (ac.signal.aborted) {
        outcome = "cancelled";
        detail = "Cancelled";
      } else {
        outcome = "error";
        detail = e instanceof UserError || e instanceof HeadlessError ? e.message : `Unexpected error: ${e instanceof Error ? e.message : String(e)}`;
      }
      result = textResult(detail, true);
    } finally {
      this.inflight.delete(key);
      this.byConn.get(conn)?.delete(key);
    }
    this.host.log({ t: started, client, transport: live.transport, tool: name, args: entry.kind === "headless" ? redactText(args) : redact(entry.tool, args), outcome, detail: detail.slice(0, 500), ms: this.host.now() - started });
    this.publish();
    // a cancelled request gets no answer (the client asked to stop and the spec says nothing more is sent)
    if (ac.signal.aborted && outcome === "cancelled") return;
    this.reply(conn, id, result, modern);
  }

  /** Whether "always" may be offered on this connection. It only ever lasts as long as the connection (`ClientInfo.trusted`):
   *  the name is chosen by the client, so it is never a key that another connection or a saved setting could inherit. Only a
   *  pipe connection that introduced itself gets it; HTTP requests are separate connections and anonymous clients cannot be
   *  told apart, so they are asked every time. */
  private canTrust(c: ClientInfo): boolean {
    return c.transport === "stdio" && c.era !== "" && isTrustableClient(c.name);
  }

  private async confirm(c: ClientInfo, entry: Entry, files: number): Promise<void> {
    const s = this.host.settings();
    if (!s.confirm) return;
    const client = c.name;
    const can = this.canTrust(c);
    const big = files > s.batchConfirm;
    if (can && c.trusted === true && !big) return;
    const mine = this.waiting.get(c.conn) ?? 0;
    if (mine >= 3 || this.waitingTotal >= 10) throw new Refused("Too many requests are already waiting for the user's answer in Kit. Wait until they are answered.");
    this.waiting.set(c.conn, mine + 1);
    this.waitingTotal++;
    let a: "once" | "always" | "deny";
    try {
      a = await this.host.confirm({ client, tool: entry.name, title: entry.name, files, reason: big ? "batch" : "first", canAlways: can && !big });
    } finally {
      this.waitingTotal--;
      const left = (this.waiting.get(c.conn) ?? 1) - 1;
      if (left > 0) this.waiting.set(c.conn, left);
      else this.waiting.delete(c.conn);
    }
    if (a === "deny") throw new Refused(`The user denied this in Kit: ${client} wants to run ${entry.name}${files ? ` on ${files} file${files === 1 ? "" : "s"}` : ""}.`, true);
    if (a === "always" && can && !big) c.trusted = true;
  }

  private async runHeadless(entry: Entry, args: Obj, client: ClientInfo, signal: AbortSignal) {
    await this.confirm(client, entry, 0);
    if (signal.aborted) throw new Error("cancelled");
    const r = await entry.headless!.run(args);
    // the log is stored on disk: what a text tool returned (generated passwords, decoded tokens, the user's text) stays out of it
    return { result: textResult(r.text, false, r.data), outcome: "ok" as const, detail: `Returned text (${r.text.length} characters, not logged)` };
  }

  private async runFile(entry: Entry, args: Obj, client: ClientInfo, token: string | number | undefined, conn: string, id: Id, signal: AbortSignal, modern: boolean) {
    const tool = entry.tool!;
    const s = this.host.settings();
    for (const k of Object.keys(args)) if (!["files", "options", "output_folder"].includes(k)) throw new UserError(`Unknown argument "${k}". Use "files", "options" and "output_folder".`);
    if (!Array.isArray(args.files) || args.files.length === 0 || args.files.some((f) => typeof f !== "string")) throw new UserError("\"files\" must be a list of full file paths (at least one).");
    if (args.files.length > 2000) throw new UserError("\"files\" has more than 2000 entries.");
    const opts = resolveOptions(tool, args.options);
    // every path the agent names is resolved and checked before anything runs
    const files: InFile[] = [];
    const seen = new Set<string>();
    const accept = (tool.accept ?? []).map((x) => x.toLowerCase().replace(/^\./, ""));
    const wanted = (p: string) => accept.length === 0 || accept.includes("*") || accept.includes(p.slice(p.lastIndexOf(".") + 1).toLowerCase());
    const add = (c: Canon) => {
      const k = c.path.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      if (c.size > s.maxFileMb * 1024 * 1024) throw new UserError(`${c.path} is larger than the limit of ${s.maxFileMb} MB set in Kit (Settings → MCP server).`);
      files.push({ path: c.path, name: c.path.slice(c.path.lastIndexOf("\\") + 1), size: c.size });
    };
    for (const p of args.files as string[]) {
      const c = await this.resolve(p);
      if (c.isDir) {
        const listing = await this.host.listFiles(c.path, 2000, accept);
        if (listing.truncated) throw new UserError(`${c.path} holds more than 2000 matching files (or is too large to scan completely), so Kit would process only part of it. Use a smaller folder, or split the work.`);
        for (const f of listing.files) if (wanted(f.path)) add(f);
      } else if (!wanted(c.path)) throw new UserError(`${tool.name} does not accept this kind of file: ${c.path} (accepted: ${accept.join(", ")}).`);
      else add(c);
      if (files.length > 2000) throw new UserError("More than 2000 files: use fewer, or split the work.");
    }
    if (files.length === 0) throw new UserError("No matching input files were found.");
    if (files.length < (tool.minFiles ?? 1)) throw new UserError(`${tool.name} needs at least ${tool.minFiles} files.`);
    for (const k of fileOptionKeys(tool)) {
      const v = opts[k];
      if (typeof v === "string" && v !== "") opts[k] = (await this.resolve(v)).path;
    }
    let outRoot: string | undefined;
    if (args.output_folder !== undefined) {
      if (typeof args.output_folder !== "string") throw new UserError("\"output_folder\" must be a folder path.");
      const o = await this.resolve(args.output_folder);
      if (!o.isDir) throw new UserError("\"output_folder\" must be a folder.");
      outRoot = o.path;
    }
    const msg = tool.validate?.(files, opts);
    if (msg) throw new UserError(msg);

    await this.confirm(client, entry, files.length);
    if (signal.aborted) throw new Error("cancelled");
    if (this.running >= s.maxJobs) throw new Refused(`Kit is already running ${this.running} agent job${this.running === 1 ? "" : "s"} (the limit in Settings → MCP server). Try again when one has finished.`);
    this.running++;
    try {
      const job = this.host.startJob(tool, files, opts, { outRoot, client: client.name });
      const onAbort = () => job.cancel();
      signal.addEventListener("abort", onAbort, { once: true });
      let last = 0;
      const timer = setInterval(() => {
        const p = Math.round(job.progress() * 100);
        if (token !== undefined && p > last) {
          last = p;
          this.send(conn, { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: p, total: 100, message: job.statusText() } }, false);
        }
      }, 250);
      let out: JobOutcome;
      try {
        out = await job.done;
      } finally {
        clearInterval(timer);
        signal.removeEventListener("abort", onAbort);
      }
      if (signal.aborted) throw new Error("cancelled");
      return this.fileResult(tool, out, modern, id);
    } finally {
      this.running--;
    }
  }

  private async resolve(path: string): Promise<Canon> {
    try {
      return await this.host.canonical(path);
    } catch (e) {
      const m = String(e instanceof Error ? e.message : e).replace(/^(outside|path): /, "");
      throw new UserError(m);
    }
  }

  private fileResult(tool: ToolDef, o: JobOutcome, _modern: boolean, _id: Id) {
    const data: Obj = { status: o.status, outputs: o.outputs, output_folder: o.outDir, files: o.files, notes: o.notes, texts: o.texts };
    const lines: string[] = [];
    if (o.status === "done") lines.push(`${tool.name}: done. ${o.outputs.length} file${o.outputs.length === 1 ? "" : "s"} created${o.outDir ? ` in ${o.outDir}` : ""}.`);
    else if (o.status === "cancelled") lines.push(`${tool.name} was cancelled in Kit.`);
    else lines.push(`${tool.name} failed${o.error ? `: ${o.error}` : "."}`);
    for (const p of o.outputs) lines.push(`- ${p}`);
    for (const f of o.files.filter((x) => x.status === "failed")) lines.push(`Failed: ${f.name}: ${f.error ?? "error"}`);
    for (const n of o.notes.slice(0, 10)) lines.push(`Note: ${n}`);
    for (const t of o.texts.slice(0, 5)) lines.push(`${t.title}:\n${t.text.slice(0, 4000)}`);
    const bad = o.status !== "done" || o.files.every((f) => f.status === "failed");
    return { result: textResult(lines.join("\n"), bad, data), outcome: (o.status === "done" ? "ok" : o.status === "cancelled" ? "cancelled" : "error") as LogEntry["outcome"], detail: lines[0] };
  }
}

class Refused extends Error {
  denied: boolean;
  constructor(message: string, denied = false) {
    super(message);
    this.denied = denied;
  }
}

export { visible };
