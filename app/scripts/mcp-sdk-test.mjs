// Phase 6E: the official MCP TypeScript SDK as the client (a real third-party implementation of the protocol, which also
// validates every result against the protocol's schemas and our outputSchema): stdio through kit-mcp.exe and Streamable HTTP.
// Needs `tauri dev` (KIT_NO_SETUP=1) and `node scripts/build-mcp.mjs`. Settings are snapshotted and restored.
// Run: node scripts/mcp-sdk-test.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { connect, freePort, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const ALLOWED = join(ROOT, "test", "out", "mcp-sdk-allowed");
const EXE = join(ROOT, "src-tauri", "bin", "kit-mcp.exe");
const J = JSON.stringify;
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : detail ? `  → ${String(detail).slice(0, 300)}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(ALLOWED, { recursive: true, force: true });
mkdirSync(ALLOWED, { recursive: true });
copyFileSync(join(ROOT, "test", "fixtures", "photo-rotated.jpg"), join(ALLOWED, "photo.jpg"));
const mk = spawnSync(join(ROOT, "src-tauri", "bin", "ffmpeg.exe"), ["-hide_banner", "-y", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30", "-t", "90", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(ALLOWED, "long.mp4")]);
if (mk.status !== 0) throw new Error("no test clip");

const k = await connect();
const ev = k.evaluate;
const S = "window.__kit.state.settings";
const M = "window.__kit.mcp";
const prev = await useTestSettings(k, join(ROOT, "test", "out"));
const snap = await ev(`JSON.stringify(${S}.mcp)`).then(JSON.parse);
const PORT = await freePort();
const clients = [];
try {
  await ev(`(async () => { Object.assign(${S}.mcp, { enabled: true, allowedFolders: [${J(ALLOWED)}], confirm: false, allowOnline: false, disabledTools: [], clients: {}, http: { enabled: true, port: ${PORT} } }); await ${M}.applyMcp(); return 1; })()`);
  const token = await ev(`${M}.mcpToken(false)`);

  const variants = [
    ["stdio (kit-mcp.exe)", () => new StdioClientTransport({ command: EXE, args: [] })],
    ["Streamable HTTP", () => new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } })],
  ];
  for (const [label, make] of variants) {
    const client = new Client({ name: `sdk-${label.split(" ")[0]}`, version: "1.0.0" });
    clients.push(client);
    await client.connect(make());
    const info = client.getServerVersion();
    check(`${label}: connects, server is "kit"`, info?.name === "kit", J(info));
    check(`${label}: the server advertises tools only`, !!client.getServerCapabilities()?.tools && !client.getServerCapabilities()?.resources && !client.getServerCapabilities()?.prompts);
    const { tools } = await client.listTools();
    check(`${label}: tools/list parses with the SDK's schema (${tools.length} tools)`, tools.length > 50 && tools.every((t) => t.inputSchema.type === "object"));
    const uuid = await client.callTool({ name: "uuid_generator", arguments: { count: 2 } });
    check(`${label}: text tool call`, !uuid.isError && uuid.structuredContent.uuids.length === 2);
    const bad = await client.callTool({ name: "rotate_images", arguments: { files: ["C:\\Windows\\win.ini"] } });
    check(`${label}: a path outside the allowed folders is an error result`, bad.isError === true && /allowed/.test(bad.content[0].text), J(bad));
    const rot = await client.callTool({ name: "rotate_images", arguments: { files: [join(ALLOWED, "photo.jpg")] } });
    check(`${label}: file tool call; result validates against the tool's outputSchema`, !rot.isError && rot.structuredContent.status === "done" && rot.structuredContent.outputs.length === 1, J(rot));
    // progress + cancel through the SDK's own request options
    const seen = [];
    const ac = new AbortController();
    const long = client.callTool({ name: "compress_video", arguments: { files: [join(ALLOWED, "long.mp4")] } }, undefined, { onprogress: (p) => { seen.push(p.progress); if (seen.length === 2) ac.abort(); }, signal: ac.signal, timeout: 120000 });
    const outcome = await long.then(() => "finished", (e) => `rejected: ${e?.message ?? e}`);
    check(`${label}: progress arrives, and aborting the request ends it`, seen.length >= 2 && /rejected/.test(outcome), `${seen.length} progress events, ${outcome}`);
    check(`${label}: the aborted job is cancelled in Kit`, await (async () => { for (let i = 0; i < 100; i++) { if (await ev(`window.__kit.jobs.at(-1)?.toolId === "compress-video" && window.__kit.jobs.at(-1)?.status === "cancelled"`)) return true; await sleep(200); } return false; })());
    await client.close();
  }
} catch (e) {
  fail++;
  console.log(`FAIL  crashed: ${e?.stack ?? e}`);
} finally {
  for (const c of clients) await c.close().catch(() => {});
  await ev(`(async () => { ${S}.mcp = ${J(snap)}; await ${M}.applyMcp(); window.__kit.state.saveSettings(); return 1; })()`).catch(() => {});
  await restoreSettings(k, prev).catch(() => {});
  rmSync(ALLOWED, { recursive: true, force: true });
  k.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
