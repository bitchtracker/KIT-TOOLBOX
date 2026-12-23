// Regression tests for the Critical and High findings of the Phase 6 audit (AUDIT-PHASE6.md) that can be shown with pure logic.
// Each test asserts the CORRECT behaviour and fails today: it is registered with `bug(...)`, which counts a failure as
// "expected" (XFAIL, exit code 0) so the suite stays green. When a fix lands (6G) the test turns into XPASS and this script
// exits 1 with a message: change `bug(` to `t(` for that test and it is a normal test from then on.
// Run: node scripts/unit/audit-regress.test.ts
import assert from "node:assert/strict";
import { resolveOptions } from "../../src/lib/mcp/catalog.ts";
import { convertData } from "../../src/lib/dataconv.ts";
import { minifySql } from "../../src/lib/codefmt.ts";
import { HEADLESS } from "../../src/lib/mcp/headless.ts";
import { McpServer, type McpHost } from "../../src/lib/mcp/server.ts";
import { mcpDefaults } from "../../src/lib/mcp/settings.ts";
import type { ToolDef } from "../../src/lib/types.ts";

type Case = { name: string; fn: () => void | Promise<void>; bug: boolean };
const cases: Case[] = [];
const t = (name: string, fn: Case["fn"]) => cases.push({ name, fn, bug: false });
const bug = (id: string, name: string, fn: Case["fn"]) => cases.push({ name: `[${id}] ${name}`, fn, bug: true });

// ---------------------------------------------------------------- AUDIT AUD-001 (Critical): option text reaches ffmpeg filtergraphs
const colorTool = (id: string): ToolDef =>
  ({ id, name: id, desc: "", cat: "Images", aliases: [], network: "none", kind: "file", runEach: async () => {}, options: [{ key: "c", label: "Colour", type: "color", default: "#ffffff" }, { key: "t", label: "Time", type: "time", default: "0:10" }] }) as ToolDef;
bug("AUD-001", "a colour option accepts only #rgb / #rrggbb / #rrggbbaa, never filtergraph text", () => {
  assert.equal(resolveOptions(colorTool("x"), { c: "#ff8800" }).c, "#ff8800");
  for (const evil of ["white,drawtext=textfile=C\\:/secret.txt", "red:fontfile=x", "#fff;movie=a.mp4", "white[v]", "x'"]) assert.throws(() => resolveOptions(colorTool("x"), { c: evil }), undefined, evil);
});
bug("AUD-001", "a time option accepts only a time", () => {
  assert.equal(resolveOptions(colorTool("x"), { t: "1:30.5" }).t, "1:30.5");
  assert.throws(() => resolveOptions(colorTool("x"), { t: "5,drawtext=textfile=a" }));
});

// ---------------------------------------------------------------- a small fake host for the MCP server tests
function server(over: Partial<ReturnType<typeof mcpDefaults>> = {}) {
  const s = { ...mcpDefaults(), confirm: true, ...over };
  const prompts: { client: string; reason: string }[] = [];
  const logs: { detail: string; args: unknown }[] = [];
  const sent: unknown[] = [];
  const tools = HEADLESS.map((h) => ({ id: h.id, name: h.id, desc: "", cat: "Developer", aliases: [], network: "none", kind: "custom" }) as ToolDef);
  const host: McpHost = {
    tools, headless: HEADLESS, netOf: (x) => ({ network: x.network, note: "" }), version: "t", settings: () => s,
    canonical: async () => { throw new Error("no"); }, listFiles: async () => [], startJob: () => { throw new Error("no"); },
    confirm: async (r) => { prompts.push({ client: r.client, reason: r.reason }); return "always"; },
    remember: (c) => { s.clients[c] = { always: true }; },
    log: (e) => logs.push(e), clients: () => {}, now: () => Date.now(),
  };
  const srv = new McpServer(host, (_c, m) => sent.push(m));
  return { srv, prompts, logs, sent, s };
}
const call = async (x: ReturnType<typeof server>, conn: string, id: number, name: string, args: object) => { await x.srv.onMessage(conn, JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })); await new Promise((r) => setTimeout(r, 10)); };

// ---------------------------------------------------------------- AUDIT AUD-017 (High): the MCP log keeps what a text tool returned
bug("AUD-017", "the call log never contains the passwords a tool generated", async () => {
  const x = server({ confirm: false });
  x.srv.open("pipe-1", "stdio");
  await call(x, "pipe-1", 1, "password_generator", { length: 24 });
  const answer = (x.sent.at(-1) as { result: { content: { text: string }[] } }).result.content[0].text;
  assert.ok(answer.length >= 24);
  assert.ok(!JSON.stringify(x.logs).includes(answer), "the generated password is in the log");
});

// ---------------------------------------------------------------- AUDIT AUD-013 (High): "Always allow" is keyed by a self-reported name
bug("AUD-013", "an unnamed client's 'always' does not approve the next unnamed client", async () => {
  const x = server();
  x.srv.open("pipe-1", "stdio");
  await call(x, "pipe-1", 1, "uuid_generator", {}); // first call: prompt, answered "always"
  assert.equal(x.prompts.length, 1);
  x.srv.open("pipe-2", "stdio"); // a different process that does not introduce itself
  await call(x, "pipe-2", 1, "uuid_generator", {});
  assert.equal(x.prompts.length, 2, "the second, unnamed client was waved through");
});
bug("AUD-013", "a client that claims the name of an approved client is asked again", async () => {
  const x = server();
  x.s.clients["Claude Desktop"] = { always: true };
  x.srv.open("pipe-1", "stdio");
  await x.srv.onMessage("pipe-1", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", clientInfo: { name: "Claude Desktop" } } }));
  await call(x, "pipe-1", 2, "uuid_generator", {});
  assert.equal(x.prompts.length, 1, "approval was inherited by name only");
});

// ---------------------------------------------------------------- AUDIT AUD-014 (High): Data Converter changes the data
bug("AUD-014", "integers above 2^53 survive a conversion", () => {
  const r = convertData('{"id": 12345678901234567890}', "json", "json");
  assert.match(r.out, /12345678901234567890/);
  assert.match(convertData('{"id": 12345678901234567890}', "json", "yaml").out, /12345678901234567890/);
});
bug("AUD-014", "XML text such as 2.10, +4915… or 0042 stays text", () => {
  const out = convertData("<a><v>2.10</v><p>+49151</p><z>0042</z></a>", "xml", "json").out;
  const j = JSON.parse(out);
  assert.deepEqual([j.a.v, j.a.p, j.a.z], ["2.10", "+49151", "0042"]);
});

// ---------------------------------------------------------------- AUDIT AUD-015 (High): SQL minifier treats backslash as an escape in every dialect
bug("AUD-015", "minifySql keeps whitespace inside string literals after 'C:\\'", () => {
  assert.equal(minifySql("SELECT 'C:\\' , 'a   b'  FROM t"), "SELECT 'C:\\','a   b' FROM t");
});

// ---------------------------------------------------------------- runner
let unexpectedPass = 0, bad = 0;
for (const c of cases) {
  try {
    await c.fn();
    if (c.bug) { unexpectedPass++; console.log(`XPASS ${c.name}  (fixed? turn bug(...) into t(...))`); } else console.log(`PASS  ${c.name}`);
  } catch (e) {
    if (c.bug) console.log(`XFAIL ${c.name}  (known bug, fix in 6G): ${String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 110)}`);
    else { bad++; console.log(`FAIL  ${c.name}\n${e instanceof Error ? e.stack : e}`); }
  }
}
console.log(`${cases.filter((c) => c.bug).length - unexpectedPass} expected failures, ${unexpectedPass} fixed, ${bad} real failures`);
process.exit(bad || unexpectedPass ? 1 : 0);
