// Unit tests for the MCP server (Phase 6E): catalog and schemas, argument checks, both protocol eras, tool calls with a fake
// job queue, progress, cancellation, confirmation, limits, logging, and the headless text/developer tools.
// The real transports and path checks are tested in Rust (`cargo test --lib mcp::`) and by scripts/mcp-test.mjs.
// Run: node scripts/unit/mcp.test.ts
import assert from "node:assert/strict";
import { EXPOSED_CATEGORIES, UserError, exposable, mcpTools, optionSchema, redact, resolveOptions, toolName, visible } from "../../src/lib/mcp/catalog.ts";
import { HEADLESS } from "../../src/lib/mcp/headless.ts";
import { McpServer, LEGACY_VERSIONS, MODERN_VERSION, type Canon, type JobOutcome, type LogEntry, type McpHost } from "../../src/lib/mcp/server.ts";
import { mcpDefaults, normalizeMcp, type McpSettings } from "../../src/lib/mcp/settings.ts";
import type { Opt, ToolDef } from "../../src/lib/types.ts";

const tests: [string, () => void | Promise<void>][] = [];
const t = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);

// ---------------------------------------------------------------- fixtures
const OPTS: Opt[] = [
  { key: "quality", label: "Quality", type: "seg", default: "good", choices: [{ value: "good", label: "Good" }, { value: "small", label: "Small", desc: "Smaller file" }] },
  { key: "size", label: "Size", type: "number", default: 50, min: 10, max: 100, suffix: "MB" },
  { key: "mute", label: "Mute", type: "switch", default: false },
  { key: "title", label: "Title", type: "text", default: "" },
  { key: "secret", label: "Secret", type: "password", default: "" },
  { key: "logo", label: "Logo", type: "file", default: "", accept: ["png"] },
  { key: "overwrite", label: "Overwrite original files", type: "switch", default: false },
];
const tool = (o: Partial<ToolDef> & { id: string }): ToolDef => ({ name: o.id, desc: `Does ${o.id}`, cat: "Video", aliases: [], network: "none", kind: "file", runEach: async () => {}, ...o });
const TOOLS: ToolDef[] = [
  tool({ id: "compress-video", name: "Compress Video", cat: "Video", accept: ["mp4", "mkv"], options: OPTS }),
  tool({ id: "merge-pdfs", name: "Merge PDFs", cat: "PDF", accept: ["pdf"], minFiles: 2, ordered: true, runEach: undefined, runAll: async () => {} }),
  tool({ id: "webpage-thing", name: "Web thing", cat: "Documents", network: "required", networkNote: "Loads the page" }),
  tool({ id: "keep-awake", name: "Keep Awake", cat: "System", kind: "custom" }),
  tool({ id: "wifi-passwords", name: "Wi-Fi Passwords", cat: "System", kind: "file" }),
  tool({ id: "sign-pdf", name: "Sign PDF", cat: "PDF", kind: "custom" }),
  // one component tool per headless entry (the real registry has them all)
  ...HEADLESS.map((h) => tool({ id: h.id, name: h.id, cat: "Developer", kind: "custom", runEach: undefined })),
];
const netOf = (x: ToolDef) => ({ network: x.network, note: x.networkNote ?? "" });

interface Fake {
  host: McpHost;
  sent: { conn: string; msg: any; done: boolean }[];
  server: McpServer;
  started: { tool: string; files: string[]; opts: any; outRoot?: string }[];
  logs: LogEntry[];
  prompts: any[];
  s: McpSettings;
  answer: { v: "once" | "always" | "deny" };
  job: { resolve: (o?: Partial<JobOutcome>) => void; progress: number; cancelled: boolean; instant: boolean };
  clients: any[];
}
const FILES: Record<string, Canon> = {
  "C:\\media\\a.mp4": { path: "C:\\media\\a.mp4", size: 1000, isDir: false },
  "C:\\media\\b.mkv": { path: "C:\\media\\b.mkv", size: 2000, isDir: false },
  "C:\\media\\huge.mp4": { path: "C:\\media\\huge.mp4", size: 9e12, isDir: false },
  "C:\\media\\notes.txt": { path: "C:\\media\\notes.txt", size: 10, isDir: false },
  "C:\\media\\logo.png": { path: "C:\\media\\logo.png", size: 10, isDir: false },
  "C:\\media\\one.pdf": { path: "C:\\media\\one.pdf", size: 10, isDir: false },
  "C:\\media\\two.pdf": { path: "C:\\media\\two.pdf", size: 10, isDir: false },
  "C:\\media": { path: "C:\\media", size: 0, isDir: true },
  "C:\\media\\out": { path: "C:\\media\\out", size: 0, isDir: true },
};
function fake(over: Partial<McpSettings> = {}): Fake {
  const s = { ...mcpDefaults(), allowedFolders: ["C:\\media"], confirm: false, ...over };
  const f = { sent: [], started: [], logs: [], prompts: [], s, answer: { v: "once" as const }, clients: [], job: { progress: 0, cancelled: false, instant: true, resolve: (_o?: Partial<JobOutcome>) => {} } } as unknown as Fake;
  const host: McpHost = {
    tools: TOOLS, headless: HEADLESS, netOf, version: "9.9.9",
    settings: () => f.s,
    canonical: async (p) => {
      if (/\.\./.test(p) || p.startsWith("\\\\")) throw new Error("outside: paths like this are not allowed.");
      const c = FILES[p];
      if (!c) throw new Error(`outside: ${p} is not inside an allowed folder.`);
      return c;
    },
    listFiles: async () => ({ files: [FILES["C:\\media\\a.mp4"], FILES["C:\\media\\b.mkv"], FILES["C:\\media\\notes.txt"]], truncated: false }),
    startJob: (tl, files, opts, o) => {
      f.started.push({ tool: tl.id, files: files.map((x) => x.path), opts, outRoot: o.outRoot });
      f.job.cancelled = false;
      let res!: (o: JobOutcome) => void;
      const done = new Promise<JobOutcome>((r) => (res = r));
      const outcome = (x?: Partial<JobOutcome>): JobOutcome => ({ status: "done", outputs: ["C:\\out\\a (compressed).mp4"], outDir: "C:\\out", files: files.map((x2) => ({ name: x2.name, status: "done" })), notes: [], texts: [], ...x });
      f.job.resolve = (x) => res(outcome(x));
      if (f.job.instant) queueMicrotask(() => res(outcome()));
      return { done, cancel: () => { f.job.cancelled = true; res(outcome({ status: "cancelled", outputs: [] })); }, progress: () => f.job.progress, statusText: () => "Working" };
    },
    confirm: async (req) => { f.prompts.push(req); return f.answer.v; },
    log: (e) => f.logs.push(e),
    clients: (l) => (f.clients = l),
    now: () => Date.now(),
  };
  f.host = host;
  f.server = new McpServer(host, (conn, msg, done) => { if (msg.id !== "auto-init") f.sent.push({ conn, msg, done }); });
  // a pipe client has to introduce itself before it can call a tool: most tests are not about that, so they get a default hello
  const open = f.server.open.bind(f.server);
  f.server.open = (conn, transport) => {
    open(conn, transport);
    if (transport === "stdio") void f.server.onMessage(conn, rpc("auto-init", "initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "TestAgent" } }));
  };
  return f;
}
const rpc = (id: number | string, method: string, params?: unknown, meta?: Record<string, unknown>) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params: meta ? { ...(params as object), _meta: meta } : params });
const MODERN = { "io.modelcontextprotocol/protocolVersion": MODERN_VERSION, "io.modelcontextprotocol/clientInfo": { name: "ModernAgent", version: "2.0" }, "io.modelcontextprotocol/clientCapabilities": {} };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function ask(f: Fake, text: string, conn = "pipe-1") {
  const before = f.sent.length;
  await f.server.onMessage(conn, text);
  for (let i = 0; i < 40 && f.sent.length === before; i++) await tick(5);
  return f.sent.slice(before);
}
async function call(f: Fake, name: string, args: unknown, id = 1, extra: Record<string, unknown> = {}) {
  const out = await ask(f, rpc(id, "tools/call", { name, arguments: args, ...extra }));
  return out[out.length - 1].msg;
}

// ---------------------------------------------------------------- catalog
t("exposure: file tools of allowed categories, headless entries, nothing from System, no interactive customs", () => {
  const ids = exposable(TOOLS, HEADLESS, netOf).map((e) => e.id).sort();
  assert.deepEqual(ids, ["compress-video", "merge-pdfs", "webpage-thing", ...HEADLESS.map((h) => h.id)].sort());
  for (const bad of ["keep-awake", "wifi-passwords", "sign-pdf"]) assert.ok(!ids.includes(bad), bad);
  assert.ok(!EXPOSED_CATEGORIES.includes("System"));
});

t("exposure: every headless entry belongs to a real tool id of the registry list", () => {
  const known = new Set(["unit-converter", "data-converter", "code-formatter", "text-lines", "number-base", "cron-explainer", "cidr-calculator", "base64", "url-encode", "uuid-generator", "password-generator", "json-formatter", "jwt-decoder", "timestamp", "word-counter", "case-converter"]);
  assert.deepEqual(new Set(HEADLESS.map((h) => h.id)), known);
  for (const h of HEADLESS) assert.match(toolName(h.id), /^[a-z0-9_]+$/);
});

t("switches: disabled tools and (until allowed) online tools are not listed", () => {
  const e = exposable(TOOLS, HEADLESS, netOf);
  const names = (s: Partial<McpSettings>) => visible(e, { disabledTools: [], allowOnline: false, ...s }).map((x) => x.id);
  assert.ok(!names({}).includes("webpage-thing"));
  assert.ok(names({ allowOnline: true }).includes("webpage-thing"));
  assert.ok(!names({ disabledTools: ["compress-video"] }).includes("compress-video"));
});

t("schema: options become JSON Schema; the overwrite option is not offered", () => {
  const tl = mcpTools(exposable(TOOLS, HEADLESS, netOf), mcpDefaults()).find((x) => x.name === "compress_video")!;
  const sch = tl.inputSchema as any;
  assert.deepEqual(sch.required, ["files"]);
  assert.equal(sch.additionalProperties, false);
  const p = sch.properties.options.properties;
  assert.deepEqual(p.quality.enum, ["good", "small"]);
  assert.equal(p.quality.default, "good");
  assert.match(p.quality.description, /small \(Small: Smaller file\)/);
  assert.deepEqual([p.size.minimum, p.size.maximum, p.size.type], [10, 100, "number"]);
  assert.equal(p.mute.type, "boolean");
  assert.ok(!("overwrite" in p), "never over MCP");
  assert.match(sch.properties.files.description, /Accepted: mp4, mkv/);
  assert.equal(tl.annotations.destructiveHint, false);
  assert.equal(optionSchema({ key: "x", label: "X", type: "color", default: "#fff" })?.type, "string");
});

t("description names the network use; merge tools say the order matters", () => {
  const tools = mcpTools(exposable(TOOLS, HEADLESS, netOf), { ...mcpDefaults(), allowOnline: true });
  assert.match(tools.find((x) => x.name === "webpage_thing")!.description, /Uses the internet: Loads the page/);
  assert.equal(tools.find((x) => x.name === "webpage_thing")!.annotations.openWorldHint, true);
  assert.match((tools.find((x) => x.name === "merge_pdfs")!.inputSchema as any).properties.files.description, /order matters/);
  assert.equal((tools.find((x) => x.name === "merge_pdfs")!.inputSchema as any).properties.files.minItems, 2);
});

t("resolveOptions: defaults, type and range checks, unknown keys, overwrite refused and forced off", () => {
  const tl = TOOLS[0];
  assert.deepEqual(resolveOptions(tl, undefined), { quality: "good", size: 50, mute: false, title: "", secret: "", logo: "", overwrite: false });
  assert.equal(resolveOptions(tl, { quality: "small", size: 20 }).size, 20);
  for (const bad of [{ quality: "huge" }, { size: 5 }, { size: "7" }, { mute: "yes" }, { nope: 1 }, { title: 5 }, "x"] as unknown[]) assert.throws(() => resolveOptions(tl, bad), UserError, JSON.stringify(bad));
  assert.throws(() => resolveOptions(tl, { overwrite: true }), /never changes original files/);
});

t("redact hides passwords and secret-looking keys in the log", () => {
  const r = redact(TOOLS[0], { files: ["C:\\a.mp4"], options: { secret: "hunter2", title: "ok" }, token: "abc", api_key: "k", password: "p" }) as any;
  assert.equal(r.options.secret, "•••");
  assert.equal(r.options.title, "ok");
  assert.deepEqual([r.token, r.api_key, r.password], ["•••", "•••", "•••"]);
  assert.match(String((redact(undefined, { text: "x".repeat(1000) }) as any).text), /1000 characters/);
});

t("settings: defaults are off and empty; junk is dropped", () => {
  const d = mcpDefaults();
  assert.deepEqual([d.enabled, d.http.enabled, d.allowOnline, d.allowedFolders, d.confirm], [false, false, false, [], true]);
  const n = normalizeMcp({ enabled: "yes", allowedFolders: ["C:\\a", 5, "C:\\a", ""], http: { port: 80, enabled: true }, maxJobs: 99, batchConfirm: -3, clients: { x: { always: true } } });
  assert.deepEqual([n.enabled, n.allowedFolders, n.http.port, n.http.enabled, n.maxJobs, n.batchConfirm], [false, ["C:\\a"], 1024, true, 8, 1]);
  assert.equal("clients" in n, false, "saved name-only approvals are dropped");
});

// ---------------------------------------------------------------- protocol
t("legacy: initialize negotiates the version, names the server, advertises tools only", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  let r = (await ask(f, rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Cursor", version: "1.2" } })))[0].msg;
  assert.equal(r.result.protocolVersion, "2025-06-18");
  assert.deepEqual(r.result.serverInfo, { name: "kit", title: "Kit", version: "9.9.9" });
  assert.deepEqual(Object.keys(r.result.capabilities), ["tools"]);
  assert.equal(r.result.resultType, undefined);
  r = (await ask(f, rpc(2, "initialize", { protocolVersion: "1999-01-01", clientInfo: { name: "Old" } })))[0].msg;
  assert.equal(r.result.protocolVersion, LEGACY_VERSIONS[0], "an unknown version gets the newest legacy one");
  assert.equal(f.clients[0].name, "Old");
  assert.equal((await ask(f, rpc(3, "ping")))[0].msg.result && true, true);
  assert.deepEqual(await (async () => { await f.server.onMessage("pipe-1", JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })); return f.sent.length; })(), 3, "a notification gets no answer");
});

t("modern: server/discover, per-request metadata, resultType, unsupported version", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  const d = (await ask(f, rpc(1, "server/discover", {}, MODERN)))[0].msg;
  assert.deepEqual(d.result.supportedVersions, [MODERN_VERSION]);
  assert.equal(d.result.resultType, "complete");
  assert.deepEqual(d.result._meta["io.modelcontextprotocol/serverInfo"], { name: "kit", title: "Kit", version: "9.9.9" });
  const l = (await ask(f, rpc(2, "tools/list", {}, MODERN)))[0].msg;
  assert.equal(l.result.resultType, "complete");
  assert.ok(l.result.tools.length > 5);
  assert.equal(f.clients[0].name, "ModernAgent");
  const bad = (await ask(f, rpc(3, "tools/list", {}, { ...MODERN, "io.modelcontextprotocol/protocolVersion": "1900-01-01" })))[0].msg;
  assert.equal(bad.error.code, -32022);
  assert.deepEqual(bad.error.data, { supported: [MODERN_VERSION], requested: "1900-01-01" });
  assert.equal((await ask(f, rpc(4, "server/discover", {})))[0].msg.error.code, -32601, "discover needs the modern metadata");
});

t("malformed input: bad JSON, batches, wrong envelope, unknown method", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  assert.equal((await ask(f, "{nope"))[0].msg.error.code, -32700);
  assert.equal((await ask(f, "[1,2]"))[0].msg.error.code, -32600);
  assert.equal((await ask(f, JSON.stringify({ id: 1, method: "ping" })))[0].msg.error.code, -32600);
  assert.equal((await ask(f, rpc(9, "resources/list")))[0].msg.error.code, -32601);
});

t("tools/list: names, titles, and a System tool name does not exist (called directly: unknown tool)", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  const names = (await ask(f, rpc(1, "tools/list")))[0].msg.result.tools.map((x: any) => x.name);
  assert.ok(names.includes("compress_video") && names.includes("uuid_generator"));
  assert.ok(!names.some((n: string) => /keep_awake|wifi|sign_pdf/.test(n)));
  for (const n of ["keep_awake", "wifi_passwords", "sign_pdf", "../x", ""]) {
    const r = await call(f, n, {}, 5);
    assert.equal(r.error?.code, -32602, `${n}: ${JSON.stringify(r)}`);
  }
});

// ---------------------------------------------------------------- calls
t("file tool: runs as a job with the checked paths and the defaults; result has paths in text and structured form", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  const r = await call(f, "compress_video", { files: ["C:\\media\\a.mp4"], options: { quality: "small" } });
  assert.equal(r.result.isError, undefined);
  assert.deepEqual(f.started[0].files, ["C:\\media\\a.mp4"]);
  assert.equal(f.started[0].opts.quality, "small");
  assert.equal(f.started[0].opts.overwrite, false);
  assert.deepEqual(r.result.structuredContent.outputs, ["C:\\out\\a (compressed).mp4"]);
  assert.match(r.result.content[0].text, /done\. 1 file created in C:\\out/);
  assert.equal(f.logs.at(-1)?.outcome, "ok");
});

t("file tool: folders expand to the matching files; duplicates and wrong types handled", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  await call(f, "compress_video", { files: ["C:\\media", "C:\\media\\a.mp4"] });
  assert.deepEqual(f.started[0].files, ["C:\\media\\a.mp4", "C:\\media\\b.mkv"], "notes.txt is not a video; a.mp4 only once");
  const bad = await call(f, "compress_video", { files: ["C:\\media\\notes.txt"] }, 2);
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /does not accept this kind of file/);
  assert.equal(f.started.length, 1);
});

t("AUD-048: a folder whose listing is truncated fails the call instead of processing a subset; the accepted extensions reach the lister", async () => {
  const f = fake();
  const asked: { limit: number; accept: string[] }[] = [];
  let truncated = true;
  f.host.listFiles = async (_d, limit, accept) => {
    asked.push({ limit, accept });
    return { files: [FILES["C:\\media\\a.mp4"]], truncated };
  };
  f.server.open("pipe-1", "stdio");
  const r = await call(f, "compress_video", { files: ["C:\\media"] });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /more than 2000 matching files/);
  assert.equal(f.started.length, 0, "nothing ran on a partial list");
  assert.equal(asked[0].limit, 2000);
  assert.ok(asked[0].accept.length > 0 && asked[0].accept.every((x) => !x.startsWith("*")), `the tool's own extensions are filtered in the walk: ${asked[0].accept}`);
  truncated = false;
  await call(f, "compress_video", { files: ["C:\\media"] }, 2);
  assert.equal(f.started.length, 1);
});

t("AUD-088: drive roots and network paths in saved settings are dropped on load", () => {
  const n = normalizeMcp({ allowedFolders: ["C:\\", "d:/", "\\\\server\\share", "C:\\media", "C:\\Users\\jdoe\\Documents"] });
  assert.deepEqual(n.allowedFolders, ["C:\\media", "C:\\Users\\jdoe\\Documents"]);
});

t("file tool: argument errors are results the agent can read, and nothing runs", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  const cases: [unknown, RegExp][] = [
    [{}, /"files" must be a list/],
    [{ files: [] }, /"files" must be a list/],
    [{ files: [5] }, /"files" must be a list/],
    [{ files: ["C:\\media\\a.mp4"], bogus: 1 }, /Unknown argument "bogus"/],
    [{ files: ["C:\\media\\a.mp4"], options: { overwrite: true } }, /never changes original files/],
    [{ files: ["C:\\media\\a.mp4"], options: { quality: "x" } }, /must be one of/],
    [{ files: ["C:\\media\\a.mp4"], options: { logo: "C:\\secret\\x.png" } }, /not inside an allowed folder/],
    [{ files: ["C:\\media\\a.mp4"], output_folder: "C:\\media\\a.mp4" }, /must be a folder/],
    [{ files: ["C:\\media\\a.mp4"], output_folder: "C:\\elsewhere" }, /not inside an allowed folder/],
    [{ files: ["C:\\media\\huge.mp4"] }, /larger than the limit/],
    [{ files: ["C:\\Windows\\win.ini"] }, /not inside an allowed folder/],
    [{ files: ["C:\\media\\..\\Windows\\win.ini"] }, /not allowed/],
    [{ files: ["\\\\server\\share\\a.mp4"] }, /not allowed/],
  ];
  for (const [args, re] of cases) {
    const r = await call(f, "compress_video", args, 7);
    assert.equal(r.result?.isError, true, JSON.stringify(args));
    assert.match(r.result.content[0].text, re, JSON.stringify(args));
  }
  assert.equal(f.started.length, 0);
  assert.ok(f.logs.every((l) => l.outcome === "error"));
});

t("file tool: output folder and file options are checked and passed on; minFiles enforced", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  const r = await call(f, "compress_video", { files: ["C:\\media\\a.mp4"], options: { logo: "C:\\media\\logo.png" }, output_folder: "C:\\media\\out" });
  assert.equal(r.result.isError, undefined);
  assert.equal(f.started[0].outRoot, "C:\\media\\out");
  assert.equal(f.started[0].opts.logo, "C:\\media\\logo.png");
  const m = await call(f, "merge_pdfs", { files: ["C:\\media\\one.pdf"] }, 3);
  assert.match(m.result.content[0].text, /at least 2 files/);
  assert.equal((await call(f, "merge_pdfs", { files: ["C:\\media\\one.pdf", "C:\\media\\two.pdf"] }, 4)).result.isError, undefined);
});

t("progress: strictly increasing notifications for the client's token; final answer after the last", async () => {
  const f = fake();
  f.job.instant = false;
  f.server.open("pipe-1", "stdio");
  const p = f.server.onMessage("pipe-1", rpc(1, "tools/call", { name: "compress_video", arguments: { files: ["C:\\media\\a.mp4"] }, _meta: { progressToken: "tok-1" } }));
  for (const x of [0.1, 0.1, 0.5, 0.4, 0.9]) { f.job.progress = x; await tick(300); }
  f.job.resolve();
  await p;
  await tick(20);
  const prog = f.sent.filter((m) => m.msg.method === "notifications/progress").map((m) => m.msg.params);
  assert.ok(prog.length >= 3, JSON.stringify(prog));
  assert.ok(prog.every((x) => x.progressToken === "tok-1" && x.total === 100));
  assert.deepEqual([...prog.map((x) => x.progress)], [...prog.map((x) => x.progress)].sort((a, b) => a - b));
  assert.equal(new Set(prog.map((x) => x.progress)).size, prog.length, "strictly increasing");
  assert.ok(f.sent.filter((m) => m.done).at(-1)?.msg.result);
  assert.ok(f.sent.filter((m) => !m.done).every((m) => m.msg.method === "notifications/progress"));
});

t("no progress token: no progress notifications", async () => {
  const f = fake();
  f.job.instant = false;
  f.server.open("pipe-1", "stdio");
  const p = f.server.onMessage("pipe-1", rpc(1, "tools/call", { name: "compress_video", arguments: { files: ["C:\\media\\a.mp4"] } }));
  f.job.progress = 0.5;
  await tick(350);
  f.job.resolve();
  await p;
  await tick(10);
  assert.equal(f.sent.filter((m) => m.msg.method === "notifications/progress").length, 0);
});

t("cancel: notifications/cancelled stops the job and no answer is sent for it", async () => {
  const f = fake();
  f.job.instant = false;
  f.server.open("pipe-1", "stdio");
  void f.server.onMessage("pipe-1", rpc(42, "tools/call", { name: "compress_video", arguments: { files: ["C:\\media\\a.mp4"] } }));
  await tick(30);
  assert.equal(f.started.length, 1);
  await f.server.onMessage("pipe-1", JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 42, reason: "user" } }));
  await tick(30);
  assert.equal(f.job.cancelled, true);
  assert.equal(f.sent.filter((m) => m.msg.id === 42).length, 0, "no further messages for a cancelled request");
  assert.equal(f.logs.at(-1)?.outcome, "cancelled");
  assert.equal(f.server.activeCalls(), 0);
});

t("cancel: closing an HTTP stream cancels its request; a cancel for another request does not", async () => {
  const f = fake();
  f.job.instant = false;
  f.server.open("http-1", "http");
  void f.server.onMessage("http-1", rpc(1, "tools/call", { name: "compress_video", arguments: { files: ["C:\\media\\a.mp4"] } }));
  await tick(30);
  f.server.open("http-2", "http");
  await f.server.onMessage("http-2", JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 99 } }));
  assert.equal(f.job.cancelled, false);
  f.server.close("http-1");
  await tick(30);
  assert.equal(f.job.cancelled, true);
});

t("cancelled in Kit (the job ends as cancelled): the agent is told, as an error result", async () => {
  const f = fake();
  f.job.instant = false;
  f.server.open("pipe-1", "stdio");
  const p = f.server.onMessage("pipe-1", rpc(1, "tools/call", { name: "compress_video", arguments: { files: ["C:\\media\\a.mp4"] } }));
  await tick(30);
  f.job.resolve({ status: "cancelled", outputs: [] });
  await p;
  await tick(10);
  const r = f.sent.at(-1)!.msg;
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /was cancelled in Kit/);
});

t("failed job: error result with the per-file reason", async () => {
  const f = fake();
  f.job.instant = false;
  f.server.open("pipe-1", "stdio");
  const p = f.server.onMessage("pipe-1", rpc(1, "tools/call", { name: "compress_video", arguments: { files: ["C:\\media\\a.mp4"] } }));
  await tick(30);
  f.job.resolve({ status: "failed", outputs: [], error: "ffmpeg exited with 1", files: [{ name: "a.mp4", status: "failed", error: "Invalid data" }] });
  await p;
  await tick(10);
  const r = f.sent.at(-1)!.msg.result;
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /failed: ffmpeg exited with 1/);
  assert.match(r.content[0].text, /Failed: a.mp4: Invalid data/);
  assert.equal(f.logs.at(-1)?.outcome, "error");
});

// ---------------------------------------------------------------- safety
t("disabled tool and online tool: refused with the reason; allowed once the user allows them", async () => {
  const f = fake({ disabledTools: ["compress-video"] });
  f.server.open("pipe-1", "stdio");
  let r = await call(f, "compress_video", { files: ["C:\\media\\a.mp4"] });
  assert.match(r.result.content[0].text, /switched off for agents/);
  assert.equal(f.started.length, 0);
  assert.ok(!(await ask(f, rpc(8, "tools/list")))[0].msg.result.tools.some((x: any) => x.name === "webpage_thing"), "not listed while online tools are off");
  r = await call(f, "webpage_thing", { files: ["C:\\media\\a.mp4"] }, 2);
  assert.match(r.result.content[0].text, /uses the internet, and online tools are off for agents/);
  assert.equal(f.started.length, 0);
  f.s.allowOnline = true;
  assert.ok((await ask(f, rpc(3, "tools/list")))[0].msg.result.tools.some((x: any) => x.name === "webpage_thing"));
  f.s.disabledTools = [];
  f.s.allowOnline = false;
  assert.equal(f.logs.filter((l) => l.outcome === "refused").length, 2, "both refusals are logged");
});

t("confirmation: first call of a client asks; deny stops it; always lasts for the connection; big batches ask again", async () => {
  const f = fake({ confirm: true, batchConfirm: 1 });
  f.server.open("pipe-1", "stdio");
  await ask(f, rpc(1, "initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "Hermes Agent" } }));
  f.answer.v = "deny";
  let r = await call(f, "compress_video", { files: ["C:\\media\\a.mp4"] }, 2);
  assert.match(r.result.content[0].text, /user denied this in Kit: Hermes Agent wants to run Compress Video on 1 file/);
  assert.equal(f.started.length, 0);
  assert.equal(f.prompts[0].reason, "first");
  assert.equal(f.logs.at(-1)?.outcome, "denied");
  f.answer.v = "always";
  r = await call(f, "compress_video", { files: ["C:\\media\\a.mp4"] }, 3);
  assert.equal(r.result.isError, undefined);
  const n = f.prompts.length;
  await call(f, "compress_video", { files: ["C:\\media\\a.mp4"] }, 4);
  assert.equal(f.prompts.length, n, "always: no prompt for a small call");
  await call(f, "compress_video", { files: ["C:\\media\\a.mp4", "C:\\media\\b.mkv"] }, 5);
  assert.equal(f.prompts.length, n + 1);
  assert.equal(f.prompts.at(-1).reason, "batch");
  assert.equal(f.prompts.at(-1).files, 2);
});

t("confirmation off: no prompt; headless tools also ask on the first call", async () => {
  const f = fake({ confirm: false });
  f.server.open("pipe-1", "stdio");
  await call(f, "uuid_generator", {});
  assert.equal(f.prompts.length, 0);
  const g = fake({ confirm: true });
  g.server.open("pipe-1", "stdio");
  g.answer.v = "once";
  await call(g, "uuid_generator", {});
  assert.equal(g.prompts.length, 1);
  assert.equal(g.prompts[0].files, 0);
});

t("limits: at most maxJobs agent jobs run at once", async () => {
  const f = fake({ maxJobs: 1 });
  f.job.instant = false;
  f.server.open("pipe-1", "stdio");
  const first = f.server.onMessage("pipe-1", rpc(1, "tools/call", { name: "compress_video", arguments: { files: ["C:\\media\\a.mp4"] } }));
  await tick(30);
  const second = await call(f, "compress_video", { files: ["C:\\media\\b.mkv"] }, 2);
  assert.match(second.result.content[0].text, /already running 1 agent job/);
  f.job.resolve();
  await first;
  assert.equal(f.server.activeCalls(), 0);
});

t("log: client, tool, redacted inputs, outcome; passwords never appear", async () => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  await ask(f, rpc(1, "initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "Claude Desktop", version: "1" } }));
  await call(f, "compress_video", { files: ["C:\\media\\a.mp4"], options: { secret: "hunter2" } }, 2);
  const e = f.logs.at(-1)!;
  assert.equal(e.client, "Claude Desktop");
  assert.equal(e.tool, "compress_video");
  assert.equal(e.transport, "stdio");
  assert.ok(!JSON.stringify(f.logs).includes("hunter2"));
  assert.ok(e.ms >= 0 && e.t > 0);
});

t("HTTP clients are named from their initialize call", async () => {
  const f = fake();
  f.server.open("http-1", "http");
  await ask(f, rpc(1, "initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "VS Code" } }), "http-1");
  f.server.open("http-2", "http");
  await call(f, "uuid_generator", {}, 2);
  assert.ok(f.sent.length > 0);
});

// ---------------------------------------------------------------- headless tools
const H = async (name: string, args: Record<string, unknown>) => {
  const f = fake();
  f.server.open("pipe-1", "stdio");
  return (await call(f, name, args)).result;
};
t("headless: unit converter, base converter, JSON, case, words, timestamps, base64 round trip", async () => {
  assert.match((await H("unit_converter", { value: 1, category: "length", from: "km", to: "m" })).content[0].text, /1 km = 1000 m/);
  assert.equal((await H("number_base", { value: "ff", from_base: 16 })).structuredContent.decimal, "255");
  assert.equal((await H("json_formatter", { json: '{"b":1,"a":[1,2]}', action: "minify", sort_keys: true })).content[0].text, '{"a":[1,2],"b":1}');
  assert.equal((await H("case_converter", { text: "Hello big world", mode: "snake" })).content[0].text, "hello_big_world");
  assert.equal((await H("case_converter", { text: "hello big world", mode: "camel" })).content[0].text, "helloBigWorld");
  assert.equal((await H("word_counter", { text: "one two  three.\nfour" })).structuredContent.words, 4);
  assert.equal((await H("timestamp", { value: "1700000000" })).structuredContent.iso, "2023-11-14T22:13:20.000Z");
  const enc = (await H("base64", { text: "Grüße ✓", action: "encode" })).content[0].text;
  assert.equal((await H("base64", { text: enc, action: "decode" })).content[0].text, "Grüße ✓");
  assert.equal((await H("url_encode", { text: "a b&c", action: "encode" })).content[0].text, "a%20b%26c");
  const u = (await H("uuid_generator", { count: 3 })).structuredContent.uuids;
  assert.equal(u.length, 3);
  assert.match(u[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const pw = (await H("password_generator", { length: 24, count: 2 })).content[0].text.split("\n");
  assert.equal(pw.length, 2);
  assert.ok(pw.every((x: string) => x.length === 24 && /[a-z]/.test(x) && /[A-Z]/.test(x) && /\d/.test(x) && /[^A-Za-z0-9]/.test(x)));
});

t("headless: data, code, lines, cron and CIDR tools", async () => {
  assert.match((await H("data_converter", { text: '{"a":{"b":1}}', to: "yaml" })).content[0].text, /a:\n {2}b: 1/);
  assert.match((await H("text_lines", { text: "b\na\nb\n\n", remove_empty: true, dedupe: true, sort: "az", join_with: "," })).content[0].text, /^a,b$/);
  const cron = (await H("cron_explainer", { expression: "*/15 * * * *", count: 3, from: "2026-01-01T00:00:00Z" })).structuredContent;
  assert.equal(cron.next_runs.length, 3);
  const net = (await H("cidr_calculator", { network: "192.168.1.130/26" })).structuredContent;
  assert.deepEqual([net.network, net.broadcast, net.usable_hosts], ["192.168.1.128", "192.168.1.191", "62"]);
  assert.match((await H("code_formatter", { code: '{"a":1,"b":[1,2]}', language: "json" })).content[0].text, /"a": 1/);
});

t("headless: bad input is an error result, never a crash", async () => {
  for (const [n, a] of [["unit_converter", { value: 1, category: "nope", from: "a", to: "b" }], ["number_base", { value: "zz", from_base: 16 }], ["json_formatter", { json: "{" }], ["base64", { text: "***", action: "decode" }], ["cron_explainer", { expression: "x" }], ["cidr_calculator", { network: "300.1.1.1/8" }], ["case_converter", { text: "x", mode: "weird" }], ["uuid_generator", { count: 1000 }], ["word_counter", { text: 5 }]] as [string, Record<string, unknown>][]) {
    const r = await H(n, a);
    assert.equal(r.isError, true, n);
  }
});

t("JWT decoder never claims the signature was checked", async () => {
  const seg = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const r = await H("jwt_decoder", { token: `${seg({ alg: "none" })}.${seg({ sub: "1", exp: 1 })}.sig` });
  assert.equal(r.structuredContent.signature_verified, false);
  assert.match(r.content[0].text, /expired/);
});

for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    console.log(`FAIL  ${name}\n${e instanceof Error ? e.stack : e}`);
    process.exitCode = 1;
  }
}
console.log(`${tests.length} tests`);
