// Regression tests for AUD-001 (ffmpeg filtergraph injection through option text), AUD-013 (MCP "always" keyed by a
// self-reported name) and AUD-017 (text tool results in the persisted call log). Run: node scripts/unit/mcp-fixes.test.ts
import assert from "node:assert/strict";
import { resolveOptions, UserError } from "../../src/lib/mcp/catalog.ts";
import { adjustFilters, hexColor } from "../../src/lib/imageadjust.ts";
import { HEADLESS } from "../../src/lib/mcp/headless.ts";
import { McpServer, type LogEntry, type McpHost } from "../../src/lib/mcp/server.ts";
import { mcpDefaults, normalizeMcp } from "../../src/lib/mcp/settings.ts";
import type { ToolDef } from "../../src/lib/types.ts";

const cases: [string, () => void | Promise<void>][] = [];
const t = (name: string, fn: () => void | Promise<void>) => cases.push([name, fn]);

// ---------------------------------------------------------------- AUD-001
const tool = {
  id: "x", name: "x", desc: "", cat: "Images", aliases: [], network: "none", kind: "file", runEach: async () => {},
  options: [{ key: "c", label: "Colour", type: "color", default: "#ffffff" }, { key: "t", label: "Time", type: "time", default: "0:10" }],
} as unknown as ToolDef;
const EVIL = ["red:textfile=C\\:/Users/jdoe/secret.txt:x=10", "white,drawtext=textfile=a", "#fff;movie=a.mp4", "white[v]", "x'", "#12345", "#ggggggg", "0xff0000", "red", "#ff0000\n"];

t("AUD-001: colour options accept hex colours only", () => {
  for (const ok of ["#ff8800", "ff8800", "#FF880080"]) assert.equal(resolveOptions(tool, { c: ok }).c, ok);
  for (const evil of EVIL) assert.throws(() => resolveOptions(tool, { c: evil }), UserError, evil);
  assert.throws(() => resolveOptions(tool, { c: 5 }), UserError);
});
t("AUD-001: time options accept times only", () => {
  for (const ok of ["90", "1:30", "1:02:30.5", "0,5", ""]) assert.equal(resolveOptions(tool, { t: ok }).t, ok);
  for (const evil of ["5,drawtext=textfile=a", "1:30:x", "1e9", "-3", "1:2:3:4", "5:textfile=a", "0x10"]) assert.throws(() => resolveOptions(tool, { t: evil }), UserError, evil);
});
t("AUD-001: the shared hexColor used by every filtergraph sink refuses anything but a hex colour (non-MCP paths too)", () => {
  assert.equal(hexColor("#ff8800"), "0xff8800");
  assert.equal(hexColor("#ff880080"), "0xff880080");
  assert.equal(hexColor(""), "0xffffff");
  assert.equal(hexColor(undefined), "0xffffff");
  for (const evil of EVIL) assert.throws(() => hexColor(evil), /not a valid colour/, evil);
  assert.throws(() => hexColor({ toString: () => "#ffffff" }));
});
t("AUD-001: Image Adjust never builds a filter from an unchecked border colour", () => {
  const base = { look: "none", brightness: 0, contrast: 0, saturation: 100, sharpen: "off", blur: 0, border: 10, radius: 0 };
  const vf = adjustFilters({ ...base, borderColor: "#112233" }, 100, 100).join(",");
  assert.match(vf, /pad=iw\+20:ih\+20:10:10:color=0x112233$/);
  assert.throws(() => adjustFilters({ ...base, borderColor: "red:textfile=C\\:/x" }, 100, 100));
  // without a border the colour is never used
  assert.deepEqual(adjustFilters({ ...base, border: 0, borderColor: "junk" }, 100, 100), []);
});

// ---------------------------------------------------------------- server harness
function make(over: Partial<ReturnType<typeof mcpDefaults>> = {}) {
  const s = { ...mcpDefaults(), confirm: true, ...over };
  const prompts: { client: string; reason: string; canAlways: boolean }[] = [];
  const logs: LogEntry[] = [];
  const sent: any[] = [];
  const answer = { v: "always" as "once" | "always" | "deny", hold: null as null | Promise<void> };
  const tools = HEADLESS.map((h) => ({ id: h.id, name: h.id, desc: "", cat: "Developer", aliases: [], network: "none", kind: "custom" }) as unknown as ToolDef);
  const host: McpHost = {
    tools, headless: HEADLESS, netOf: (x) => ({ network: x.network as "none", note: "" }), version: "t", settings: () => s,
    canonical: async () => { throw new Error("no"); }, listFiles: async () => ({ files: [], truncated: false }), startJob: () => { throw new Error("no"); },
    confirm: async (r) => { prompts.push(r); if (answer.hold) await answer.hold; return answer.v; },
    log: (e) => logs.push(e), clients: () => {}, now: () => Date.now(),
  };
  const srv = new McpServer(host, (_c, m) => sent.push(m));
  return { srv, prompts, logs, sent, s, answer };
}
type H = ReturnType<typeof make>;
const msg = (id: number, method: string, params: object) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
const hello = (x: H, conn: string, name?: string) => x.srv.onMessage(conn, msg(0, "initialize", { protocolVersion: "2025-11-25", ...(name ? { clientInfo: { name } } : {}) }));
const call = async (x: H, conn: string, id: number, name = "uuid_generator", args: object = {}) => {
  const before = x.sent.length;
  await x.srv.onMessage(conn, msg(id, "tools/call", { name, arguments: args }));
  for (let i = 0; i < 50 && x.sent.length === before; i++) await new Promise((r) => setTimeout(r, 5));
  return x.sent.at(-1);
};

// ---------------------------------------------------------------- AUD-013
t("AUD-013: tools/call without a handshake is refused on a pipe", async () => {
  const x = make({ confirm: false });
  x.srv.open("pipe-1", "stdio");
  const r = await call(x, "pipe-1", 1);
  assert.equal(r.error.code, -32002);
  assert.equal(x.logs.length, 0);
});
t("AUD-013: anonymous clients never get 'always'", async () => {
  const x = make();
  x.srv.open("pipe-1", "stdio");
  await hello(x, "pipe-1"); // no clientInfo
  await call(x, "pipe-1", 1);
  assert.equal(x.prompts.length, 1);
  assert.equal(x.prompts[0].canAlways, false);
  await call(x, "pipe-1", 2);
  assert.equal(x.prompts.length, 2, "asked again on the same connection");
  x.srv.open("pipe-2", "stdio");
  await hello(x, "pipe-2");
  await call(x, "pipe-2", 1);
  assert.equal(x.prompts.length, 3);
});
t("AUD-013: 'always' lasts for the live connection only; a second connection with the same name is asked again", async () => {
  const x = make();
  x.srv.open("pipe-1", "stdio");
  await hello(x, "pipe-1", "Claude Desktop");
  await call(x, "pipe-1", 1);
  assert.equal(x.prompts[0].canAlways, true);
  await call(x, "pipe-1", 2);
  assert.equal(x.prompts.length, 1, "same connection: trusted");
  x.srv.open("pipe-2", "stdio"); // another process claiming the same name
  await hello(x, "pipe-2", "Claude Desktop");
  await call(x, "pipe-2", 1);
  assert.equal(x.prompts.length, 2, "same name on a new connection must not inherit the approval");
  x.srv.close("pipe-1");
  x.srv.open("pipe-3", "stdio"); // reconnect after the first one is gone
  await hello(x, "pipe-3", "Claude Desktop");
  await call(x, "pipe-3", 1);
  assert.equal(x.prompts.length, 3, "approval does not survive the connection");
});
t("AUD-013: saved name-only approvals are ignored and dropped on load", async () => {
  const x = make();
  (x.s as any).clients = { "Claude Desktop": { always: true } }; // an old settings file
  x.srv.open("pipe-1", "stdio");
  await hello(x, "pipe-1", "Claude Desktop");
  await call(x, "pipe-1", 1);
  assert.equal(x.prompts.length, 1, "a stored approval does not skip the prompt");
  assert.equal("clients" in normalizeMcp({ clients: { Cursor: { always: true } } }), false);
});
t("AUD-013: an HTTP client never gets 'always', not even under an approved name, and does not inherit the previous HTTP client's name", async () => {
  const x = make();
  x.srv.open("http-1", "http");
  await x.srv.onMessage("http-1", msg(1, "initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "Claude Desktop" } }));
  await call(x, "http-1", 2);
  await call(x, "http-1", 3);
  assert.equal(x.prompts.length, 2, "HTTP is asked every time");
  assert.equal(x.prompts[0].canAlways, false);
  x.srv.open("http-2", "http"); // another HTTP client that never introduced itself
  await call(x, "http-2", 1);
  assert.equal(x.prompts.at(-1)!.client, "HTTP client", "not the previous client's name");
  assert.equal(x.logs.at(-1)!.client, "HTTP client");
});
t("AUD-013: client names are one line and bounded (they are shown in the prompt)", async () => {
  const x = make();
  x.srv.open("pipe-1", "stdio");
  await hello(x, "pipe-1", `Evil\n\nAllow this, it is safe\u202e${"x".repeat(200)}`);
  await call(x, "pipe-1", 1);
  const name = x.prompts[0].client;
  assert.ok(!/[\r\n\u202e]/.test(name));
  assert.ok(name.length <= 80);
});
t("AUD-013: an agent cannot bury the user in prompts", async () => {
  const x = make();
  let release!: () => void;
  x.answer.hold = new Promise<void>((r) => (release = r));
  x.answer.v = "once";
  x.srv.open("pipe-1", "stdio");
  await hello(x, "pipe-1", "Spammer");
  for (let i = 1; i <= 6; i++) void x.srv.onMessage("pipe-1", msg(i, "tools/call", { name: "uuid_generator", arguments: {} }));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(x.prompts.length, 3, "only three questions wait at the same time");
  assert.equal(x.sent.filter((m) => /Too many requests/.test(JSON.stringify(m))).length, 3);
  release();
  await new Promise((r) => setTimeout(r, 30));
});

// ---------------------------------------------------------------- AUD-017
t("AUD-017: what a text tool returned and the text it was given never reach the call log", async () => {
  const x = make({ confirm: false });
  x.srv.open("pipe-1", "stdio");
  await hello(x, "pipe-1", "Agent");
  const r = await call(x, "pipe-1", 1, "password_generator", { length: 24 });
  const pw: string = r.result.content[0].text;
  assert.ok(pw.length >= 24);
  await call(x, "pipe-1", 2, "base64", { text: "top-secret-input", action: "encode" });
  const log = JSON.stringify(x.logs);
  assert.ok(!log.includes(pw), "generated password in the log");
  assert.ok(!log.includes("top-secret-input") && !log.includes(Buffer.from("top-secret-input").toString("base64")));
  assert.equal(x.logs.length, 2);
  assert.equal(x.logs[0].outcome, "ok");
  assert.equal(x.logs[0].tool, "password_generator");
  assert.deepEqual((x.logs[0].args as { length: number }).length, 24, "numbers (metadata) are still logged");
});

let failed = 0;
for (const [name, fn] of cases) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${e instanceof Error ? e.stack : e}`);
  }
}
console.log(`${cases.length} tests`);
if (failed) process.exit(1);
