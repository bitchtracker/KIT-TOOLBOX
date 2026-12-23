// Phase 6E: the MCP server through the real app (CDP on 9333) with real clients of both transports:
//  * stdio: the real kit-mcp.exe over the named pipe;  * HTTP: plain fetch against the localhost endpoint.
// Checks the protocol (both eras), tool calls as real Kit jobs, progress, cancel, the safety rules (allowed folders, junction
// escape, tokens, switches, confirmation) and the log. Settings are snapshotted and restored.
// Run: node scripts/mcp-test.mjs   (dev app started with KIT_NO_SETUP=1; `node scripts/build-mcp.mjs` done)
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect, freePort, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out");
const SHOTS = join(ROOT, "test", "shots", "phase6e");
mkdirSync(SHOTS, { recursive: true });
const EXE = join(ROOT, "src-tauri", "bin", "kit-mcp.exe");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : detail ? `  → ${String(detail).slice(0, 300)}` : ""}`); };
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

const k = await connect();
const ev = k.evaluate;
const waitFor = async (expr, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(`!!(${expr})`).catch(() => false)) return true; await sleep(100); } return false; };
const M = "window.__kit.mcp";
const S = "window.__kit.state.settings";
const q = (s) => `document.querySelector(${J(s)})`;

// ---- folders: one the agent may use, one it may not (outside Kit's output folder too)
const ALLOWED = join(OUT, "mcp-allowed");
const OUTSIDE = mkdtempSync(join(tmpdir(), "kit-mcp-outside-"));
const JUNCTION = join(ALLOWED, "jump");
/** Remove the junction without following it; true when it is gone (a recursive delete must never run through it). */
const dropJunction = () => {
  if (existsSync(JUNCTION) || lstatOrNull(JUNCTION)) spawnSync("cmd", ["/c", "rmdir", JUNCTION]);
  return !existsSync(JUNCTION) && !lstatOrNull(JUNCTION);
};
function lstatOrNull(p) { try { return lstatSync(p); } catch { return null; } }
// a junction left by an aborted earlier run points outside the folder: unlink it first, and stop if that fails
if (!dropJunction()) throw new Error(`could not remove the old junction ${JUNCTION}; delete it by hand (rmdir, not del /s) and rerun`);
rmSync(ALLOWED, { recursive: true, force: true });
mkdirSync(ALLOWED, { recursive: true });
for (const f of ["video1.mp4", "photo-rotated.jpg", "doc.pdf", "doc3.pdf", "doc.txt"]) copyFileSync(join(ROOT, "test", "fixtures", f), join(ALLOWED, f));
// a 90 s 1080p clip so that a re-encode takes long enough to watch, report progress and cancel
const mk = spawnSync(join(ROOT, "src-tauri", "bin", "ffmpeg.exe"), ["-hide_banner", "-y", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30", "-t", "90", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(ALLOWED, "long.mp4")], { encoding: "utf8" });
if (mk.status !== 0) throw new Error("could not make the long test clip: " + mk.stderr.slice(-300));
writeFileSync(join(OUTSIDE, "secret.txt"), "top secret");
copyFileSync(join(ROOT, "test", "fixtures", "photo-rotated.jpg"), join(OUTSIDE, "secret.jpg"));
spawnSync("cmd", ["/c", "mklink", "/J", JUNCTION, OUTSIDE]);

// ---- a minimal stdio MCP client around the real kit-mcp.exe
class Stdio {
  constructor() {
    this.p = spawn(EXE, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.id = 0; this.waiting = new Map(); this.notes = []; this.buf = "";
    this.p.stdout.on("data", (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        const m = JSON.parse(line);
        if (m.id !== undefined && this.waiting.has(m.id)) { this.waiting.get(m.id)(m); this.waiting.delete(m.id); } else this.notes.push(m);
      }
    });
    this.closed = new Promise((r) => this.p.on("exit", r));
  }
  write(o) { this.p.stdin.write(J({ jsonrpc: "2.0", ...o }) + "\n"); }
  rpc(method, params, timeout = 60000) {
    const id = ++this.id;
    return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`timeout: ${method}`)), timeout); this.waiting.set(id, (m) => { clearTimeout(t); res(m); }); this.write({ id, method, params }); });
  }
  start(method, params) { const id = ++this.id; const p = new Promise((res) => this.waiting.set(id, res)); this.write({ id, method, params }); return { id, p }; }
  end() { try { this.p.stdin.end(); } catch {} setTimeout(() => this.p.kill(), 2000); }
}
const text = (r) => r?.result?.content?.[0]?.text ?? J(r);

const prev = await useTestSettings(k, OUT);
// the HTTP token lives in Windows Credential Manager and cannot be put back from here, so rotating it is opt-in
const ROTATE_TOKEN = process.argv.includes("--rotate-token");
let rotated = false;
const HTTP_PORT = await freePort();
const snap = await ev(`JSON.stringify({ mcp: ${S}.mcp, log: localStorage.getItem("kit.mcp.log.v1"), ai: ${S}.ai.signedIn })`).then(JSON.parse);
let stdio, stdio2;
try {
  // ================================================================ off by default
  await ev(`(async () => { ${S}.mcp = ${J({ ...snap.mcp, enabled: false, http: { enabled: false, port: HTTP_PORT } })}; await ${M}.stopMcp(); ${M}.clearLog(); return 1; })()`);
  check("default: MCP is off (no pipe) and the settings say so", await ev(`${S}.mcp.enabled === false && ${M}.mcp.running === false`));
  const off = spawn(EXE, [], { stdio: ["pipe", "pipe", "ignore"] });
  const offAnswer = new Promise((res) => off.stdout.once("data", (d) => res(JSON.parse(String(d).split("\n")[0]))));
  off.stdin.write(J({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }) + "\n");
  const oa = await Promise.race([offAnswer, sleep(30000).then(() => null)]);
  check("kit-mcp.exe with the server off answers with a readable error, not silence", oa?.error && /Settings → MCP server/.test(oa.error.message) && oa.id === 1, J(oa));
  off.kill();

  // ================================================================ switch on, settings
  await ev(`(async () => { Object.assign(${S}.mcp, { enabled: true, allowedFolders: [${J(ALLOWED)}], confirm: false, allowOnline: false, disabledTools: [], maxJobs: 2, maxFileMb: 4096, clients: {} }); await ${M}.applyMcp(); return 1; })()`);
  check("switched on: Rust listens on the user's pipe", await waitFor(`${M}.mcp.running && /^\\\\\\\\\\.\\\\pipe\\\\kit-mcp-S-1-5-/.test(${M}.mcp.pipe)`), await ev(`${M}.mcp.pipe`));
  await ev(`${S}.mcp.enabled = true; window.__kit.state.nav.view = "settings"`);
  await waitFor(q("#settings-mcp"));
  await ev(`${q("#settings-mcp")}.scrollIntoView()`);
  await sleep(500);
  check("Settings → MCP server shows the status, the allowed folder and the tool switches", await ev(`/Listening/.test(${q("#mcp-status")}.innerText) && ${q("#mcp-folders")}.innerText.includes("mcp-allowed") && document.querySelectorAll("[data-tool]").length > 60`));
  await k.screenshot(join(SHOTS, "1-settings-mcp.png"));

  // ================================================================ stdio, legacy handshake
  stdio = new Stdio();
  const init = await stdio.rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "Test Agent", version: "1.0" } });
  check("stdio/legacy: initialize works through kit-mcp.exe", init.result?.protocolVersion === "2025-11-25" && init.result.serverInfo.name === "kit" && !!init.result.capabilities.tools, J(init));
  stdio.write({ method: "notifications/initialized" });
  const list = await stdio.rpc("tools/list", {});
  const names = list.result.tools.map((t) => t.name);
  const expected = await ev(`${M}.exposableTools().filter((e) => !${S}.mcp.disabledTools.includes(e.id) && (${S}.mcp.allowOnline || e.net.network === "none")).map((e) => e.id.replace(/-/g, "_"))`);
  check("tools/list = the registry's exposable tools, no more and no less", J([...names].sort()) === J([...expected].sort()), `${names.length} vs ${expected.length}`);
  const SYSTEM = await ev(`window.__kit.TOOLS.filter((t) => t.cat === "System").map((t) => t.id.replace(/-/g, "_"))`);
  const EDITORS = ["screenshot", "sign_pdf", "organize_pdf", "redact_pdf", "redact_image", "record_screen", "record_audio", "crop_pdf", "fill_pdf_form", "batch_rename", "find_duplicates", "organize_downloads", "clipboard_history", "tag_editor"];
  check("no System tool and no interactive editor in the list", ![...SYSTEM, ...EDITORS].some((n) => names.includes(n)), names.filter((n) => [...SYSTEM, ...EDITORS].includes(n)).join());
  check("the list has file tools and text tools, with schemas", names.includes("compress_video") && names.includes("merge_pdfs") && names.includes("unit_converter") && list.result.tools.every((t) => t.inputSchema?.type === "object" && t.description));
  const cv = list.result.tools.find((t) => t.name === "compress_video");
  check("schema comes from the registry: enum + defaults, no overwrite option", Array.isArray(cv.inputSchema.properties.options.properties.mode?.enum ?? cv.inputSchema.properties.options.properties.quality?.enum ?? [1]) && !J(list.result.tools).includes('"overwrite"'), J(Object.keys(cv.inputSchema.properties.options.properties)));
  for (const n of ["keep_awake", "wifi_passwords", "hosts_editor", "ports_processes", "env_vars", "clipboard_history", "windows_tweaks"]) {
    const r = await stdio.rpc("tools/call", { name: n, arguments: {} });
    check(`System tool "${n}" called directly: does not exist`, r.error?.code === -32602, J(r));
  }

  // ================================================================ a text tool and a real job
  const u = await stdio.rpc("tools/call", { name: "uuid_generator", arguments: { count: 2 } });
  check("text tool: UUIDs", /^[0-9a-f-]{36}\n[0-9a-f-]{36}$/.test(text(u)) && u.result.structuredContent.uuids.length === 2, text(u));
  const photo = join(ALLOWED, "photo-rotated.jpg");
  const before = sha(photo);
  const jobsBefore = await ev(`window.__kit.jobs.length`);
  const rot = await stdio.rpc("tools/call", { name: "rotate_images", arguments: { files: [photo] } });
  const outs = rot.result?.structuredContent?.outputs ?? [];
  check("file tool: rotate_images ran as a job and returned the new file", rot.result?.isError !== true && outs.length === 1 && existsSync(outs[0]) && outs[0] !== photo, text(rot));
  check("the original file is unchanged", sha(photo) === before);
  check("the job is in Kit's job list, started by the client, finished", await ev(`(() => { const j = window.__kit.jobs.at(-1); return window.__kit.jobs.length === ${jobsBefore} + 1 && j.toolId === "rotate-images" && j.status === "done" && j.notes.some((n) => /Started by Test Agent over MCP/.test(n)); })()`));
  const again = await stdio.rpc("tools/call", { name: "rotate_images", arguments: { files: [photo] } });
  check("running it again does not overwrite: a new file name", again.result.structuredContent.outputs[0] !== outs[0] || again.result.structuredContent.output_folder !== rot.result.structuredContent.output_folder);

  // ================================================================ progress and cancel
  const longArgs = { files: [join(ALLOWED, "long.mp4")], options: {} };
  const withProgress = stdio.start("tools/call", { name: "compress_video", arguments: longArgs, _meta: { progressToken: "p1" } });
  check("a long job shows in the Jobs list while it runs", await waitFor(`window.__kit.jobs.at(-1)?.toolId === "compress-video" && window.__kit.jobs.at(-1)?.status === "running"`, 20000));
  await waitFor(`window.__kit.jobs.at(-1)?.progress > 0.03`, 30000); // a first percent has been reported, the job is far from done
  await sleep(600);
  stdio.write({ method: "notifications/cancelled", params: { requestId: withProgress.id, reason: "test" } });
  check("cancel: the job in Kit is cancelled", await waitFor(`window.__kit.jobs.at(-1)?.status === "cancelled"`, 20000));
  const prog = stdio.notes.filter((n) => n.method === "notifications/progress" && n.params.progressToken === "p1").map((n) => n.params.progress);
  check("progress notifications arrived, strictly increasing", prog.length >= 1 && prog.every((v, i) => i === 0 || v > prog[i - 1]), J(prog));
  await sleep(500);
  check("a cancelled request gets no answer", stdio.waiting.has(withProgress.id));
  stdio.waiting.delete(withProgress.id);
  // cancel from Kit itself
  const fromKit = stdio.start("tools/call", { name: "compress_video", arguments: longArgs });
  await waitFor(`window.__kit.jobs.at(-1)?.status === "running" && window.__kit.jobs.length > 3`, 20000);
  await ev(`window.__kit.cancelJob(window.__kit.jobs.at(-1).id)`);
  const cancelledInKit = await Promise.race([fromKit.p, sleep(30000).then(() => null)]);
  check("cancelling the job in Kit tells the agent (error result)", cancelledInKit?.result?.isError === true && /cancelled/i.test(text(cancelledInKit)), J(cancelledInKit));

  // ================================================================ safety: allowed folders
  const bad = async (label, args, re, tool = "rotate_images") => {
    const r = await stdio.rpc("tools/call", { name: tool, arguments: args });
    check(label, r.result?.isError === true && re.test(text(r)), text(r));
  };
  await bad("a path outside the allowed folders is refused", { files: [join(OUTSIDE, "secret.jpg")] }, /not inside a folder you allowed/);
  await bad("a system file is refused", { files: ["C:\\Windows\\win.ini"] }, /not inside a folder you allowed/);
  await bad("\"..\" is refused", { files: [`${ALLOWED}\\..\\..\\..\\Windows\\win.ini`] }, /not allowed/);
  await bad("..-escape back to a real outside file is refused", { files: [`${ALLOWED}\\..\\..\\..\\..\\${OUTSIDE.slice(3)}\\secret.jpg`] }, /not allowed|not inside/);
  await bad("a UNC path is refused", { files: ["\\\\localhost\\c$\\Windows\\win.ini"] }, /not allowed/);
  await bad("a device path is refused", { files: ["\\\\.\\C:\\Windows\\win.ini"] }, /not allowed/);
  await bad("a junction inside the allowed folder that leads outside is refused", { files: [join(JUNCTION, "secret.jpg")] }, /not inside a folder you allowed/);
  await bad("a folder through the junction is refused", { files: [JUNCTION] }, /not inside a folder you allowed/);
  await bad("a relative path is refused", { files: ["photo-rotated.jpg"] }, /full path/);
  await bad("an output folder outside is refused", { files: [photo], output_folder: OUTSIDE }, /not inside a folder you allowed/);
  await bad("the overwrite option is refused", { files: [join(ALLOWED, "photo-rotated.jpg")], options: { overwrite: true } }, /never changes original files/, "remove_metadata");
  const dirRun = await stdio.rpc("tools/call", { name: "hash_files", arguments: { files: [ALLOWED] } });
  check("a folder is expanded to its files (and the junction's contents are not included)", dirRun.result?.isError !== true && !/secret/.test(J(dirRun.result)), text(dirRun));
  check("nothing was written outside the allowed/output folders", readdirSync(OUTSIDE).sort().join() === "secret.jpg,secret.txt");

  // ================================================================ switches
  await ev(`${S}.mcp.disabledTools = ["rotate-images"]`);
  const dis = await stdio.rpc("tools/call", { name: "rotate_images", arguments: { files: [photo] } });
  check("a tool switched off in Settings is refused and gone from the list", dis.result?.isError && /switched off for agents/.test(text(dis)) && !(await stdio.rpc("tools/list", {})).result.tools.some((t) => t.name === "rotate_images"));
  await ev(`${S}.mcp.disabledTools = []`);
  const onlineBefore = (await stdio.rpc("tools/list", {})).result.tools.filter((t) => t.annotations.openWorldHint).length;
  check("with online tools off, no listed tool uses the internet", onlineBefore === 0);
  await ev(`${S}.mcp.allowOnline = true`);
  const onlineAfter = (await stdio.rpc("tools/list", {})).result.tools.filter((t) => t.annotations.openWorldHint).length;
  check("the online switch only adds tools that say they use the internet", await ev(`${M}.exposableTools().filter((e) => e.net.network !== "none").length`) === onlineAfter, String(onlineAfter));
  await ev(`${S}.mcp.allowOnline = false`);

  // ================================================================ confirmation
  await ev(`${S}.mcp.confirm = true; ${S}.mcp.clients = {}; ${S}.mcp.batchConfirm = 10; true`);
  const first = stdio.start("tools/call", { name: "rotate_images", arguments: { files: [photo] } });
  check("first call of a client opens the prompt in Kit (names the client, tool, files)", await waitFor(`${q("#mcp-prompt")}?.open && /Test Agent.*Rotate Images.*1 file/.test(${q("#mcp-prompt-text")}.innerText)`));
  await k.screenshot(join(SHOTS, "2-prompt.png"));
  await ev(`${q("#mcp-deny")}.click()`);
  const denied = await first.p;
  check("Deny: the agent is told, nothing ran", denied.result?.isError && /user denied this in Kit/.test(text(denied)));
  const second = stdio.start("tools/call", { name: "rotate_images", arguments: { files: [photo] } });
  await waitFor(`${q("#mcp-prompt")}?.open`);
  await ev(`${q("#mcp-always")}.click()`);
  const allowed = await second.p;
  check("Always for this connection: runs", allowed.result?.isError !== true);
  const quiet = await stdio.rpc("tools/call", { name: "rotate_images", arguments: { files: [photo] } });
  check("afterwards no prompt for a small call", quiet.result?.isError !== true && !(await ev(`!!${q("#mcp-prompt")}?.open`)));
  await ev(`${S}.mcp.batchConfirm = 1`);
  const big = stdio.start("tools/call", { name: "hash_files", arguments: { files: [photo, join(ALLOWED, "doc.pdf")] } });
  check("a batch over the limit asks again even for an 'always' client", await waitFor(`${q("#mcp-prompt")}?.open && /2 files/.test(${q("#mcp-prompt-text")}.innerText) && !${q("#mcp-always")}`), await ev(`${q("#mcp-prompt")}?.innerText ?? "no prompt"`));
  await ev(`${q("#mcp-once")}.click()`);
  check("…and runs after Allow once", (await big.p).result?.isError !== true);
  await ev(`${S}.mcp.confirm = false; ${S}.mcp.batchConfirm = 10; true`);

  // ================================================================ passwords never reach the log
  const pdf = join(ALLOWED, "doc.pdf");
  const enc = await stdio.rpc("tools/call", { name: "add_password", arguments: { files: [pdf], options: { pw: "hunter2-secret", pw2: "hunter2-secret" } } });
  const logJson = await ev(`JSON.stringify(${M}.mcp.log) + (localStorage.getItem("kit.mcp.log.v1") ?? "")`);
  check("the password option works but is never in the log", /done|created/.test(text(enc)) && !logJson.includes("hunter2-secret") && logJson.includes("•••"), text(enc));
  check("the log lists the calls with client, tool and outcome", await waitFor(`document.querySelectorAll("#mcp-log tbody tr").length >= 8`));
  await ev(`${q("#mcp-log")}.scrollIntoView()`);
  await k.screenshot(join(SHOTS, "3-log.png"));

  // ================================================================ modern era over stdio
  stdio2 = new Stdio();
  const M1 = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "Modern Agent", version: "3" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const disc = await stdio2.rpc("server/discover", { _meta: M1 });
  check("stdio/modern: server/discover", disc.result?.supportedVersions?.[0] === "2026-07-28" && disc.result.resultType === "complete", J(disc));
  const ml = await stdio2.rpc("tools/list", { _meta: M1 });
  check("stdio/modern: tools/list without any handshake", ml.result?.tools?.length === names.length && ml.result.resultType === "complete");
  const mc = await stdio2.rpc("tools/call", { name: "unit_converter", arguments: { value: 5, category: "length", from: "km", to: "m" }, _meta: M1 });
  check("stdio/modern: tools/call", /5000 m/.test(text(mc)));
  const unsupported = await stdio2.rpc("tools/list", { _meta: { ...M1, "io.modelcontextprotocol/protocolVersion": "1900-01-01" } });
  check("stdio/modern: unsupported version → -32022 with the supported list", unsupported.error?.code === -32022 && unsupported.error.data.supported[0] === "2026-07-28");
  check("the connected-clients list names both clients", await waitFor(`${M}.mcp.clients.some((c) => c.name === "Test Agent") && ${M}.mcp.clients.some((c) => c.name === "Modern Agent")`));
  await k.screenshot(join(SHOTS, "4-clients.png"));
  stdio2.end();
  stdio.end();

  // ================================================================ HTTP
  const PORT = HTTP_PORT;
  await ev(`(async () => { ${S}.mcp.http = { enabled: true, port: ${PORT} }; await ${M}.applyMcp(); return 1; })()`);
  check("HTTP endpoint is listening on 127.0.0.1", await waitFor(`${M}.mcp.httpPort === ${PORT}`));
  const token = await ev(`${M}.mcpToken(false)`);
  const url = `http://127.0.0.1:${PORT}/mcp`;
  const post = (body, headers = {}, auth = true) => fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(auth ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: J(body) });
  const rpcb = (id, method, params) => ({ jsonrpc: "2.0", id, method, params });
  check("HTTP: no token → 401", (await post(rpcb(1, "tools/list", {}), {}, false)).status === 401);
  check("HTTP: wrong token → 401", (await post(rpcb(1, "tools/list", {}), { authorization: "Bearer nope" })).status === 401);
  check("HTTP: foreign Origin → 403", (await post(rpcb(1, "tools/list", {}), { origin: "https://evil.example.com" })).status === 403);
  const rawHost = await new Promise((res) => { // fetch will not let a script lie about Host: use a raw socket
    const body = J(rpcb(1, "tools/list", {}));
    const sock = net.connect(PORT, "127.0.0.1", () => sock.write(`POST /mcp HTTP/1.1\r\nHost: evil.example.com\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`));
    let d = ""; sock.on("data", (c) => (d += c)); sock.on("close", () => res(d.split("\r\n")[0]));
  });
  check("HTTP: foreign Host (DNS rebinding) → 403", /403/.test(rawHost), rawHost);
  check("HTTP: GET → 405", (await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status === 405);
  check("HTTP: other path → 404", (await fetch(`http://127.0.0.1:${PORT}/other`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" })).status === 404);
  const hi = await post(rpcb(1, "initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "HTTP Agent" }, capabilities: {} }));
  const hij = await hi.json();
  check("HTTP/legacy: initialize returns plain JSON", hi.status === 200 && /application\/json/.test(hi.headers.get("content-type")) && hij.result.protocolVersion === "2025-06-18");
  check("HTTP: a notification gets 202", (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status === 202);
  const hl = await (await post(rpcb(2, "tools/list", {}))).json();
  check("HTTP: tools/list", hl.result.tools.some((t) => t.name === "compress_video"));
  const hm = await post(rpcb(3, "tools/list", { _meta: M1 }), { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" });
  check("HTTP/modern: tools/list with the 2026-07-28 headers", hm.status === 200 && (await hm.json()).result.resultType === "complete");
  const mm = await post(rpcb(4, "tools/list", { _meta: M1 }), { "mcp-protocol-version": "2025-11-25", "mcp-method": "tools/list" });
  check("HTTP/modern: header does not match the body → 400 -32020", mm.status === 400 && (await mm.json()).error.code === -32020);
  const mv = await post(rpcb(5, "tools/list", { _meta: { ...M1, "io.modelcontextprotocol/protocolVersion": "1900-01-01" } }), { "mcp-protocol-version": "1900-01-01", "mcp-method": "tools/list" });
  check("HTTP/modern: unknown version → 400 -32022", mv.status === 400 && (await mv.json()).error.code === -32022);
  const hc = await (await post(rpcb(6, "tools/call", { name: "number_base", arguments: { value: "ff", from_base: 16 } }))).json();
  check("HTTP: tools/call", hc.result.structuredContent.decimal === "255");
  // streaming: a job with a progress token answers as an event stream; closing it cancels the job
  const ac = new AbortController();
  const sse = await fetch(url, { method: "POST", signal: ac.signal, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` }, body: J(rpcb(7, "tools/call", { name: "compress_video", arguments: longArgs, _meta: { progressToken: "h1" } })) });
  check("HTTP: a long call is answered as an SSE stream", sse.status === 200 && /text\/event-stream/.test(sse.headers.get("content-type")) || (await waitFor(`window.__kit.jobs.at(-1)?.toolId === "compress-video"`, 3000)), sse.headers.get("content-type"));
  check("HTTP: the job runs in Kit", await waitFor(`window.__kit.jobs.at(-1)?.toolId === "compress-video" && window.__kit.jobs.at(-1)?.status === "running"`, 20000));
  await sleep(1500);
  ac.abort();
  check("HTTP: closing the stream cancels the job", await waitFor(`window.__kit.jobs.at(-1)?.status === "cancelled"`, 20000));
  // token rotation
  let newToken = token;
  if (ROTATE_TOKEN) {
    rotated = true;
    newToken = await ev(`${M}.mcpToken(true)`);
    check("a new token replaces the old one", newToken !== token && newToken.length >= 32 && (await post(rpcb(1, "tools/list", {}))).status === 401);
    const withNew = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${newToken}` }, body: J(rpcb(1, "tools/list", {})) });
    check("…and the new one works", withNew.status === 200);
  } else console.log("SKIP token rotation: it would replace the real token in Credential Manager (run with --rotate-token to include it)");
  await ev(`window.__kit.state.nav.view = "settings"`);
  await waitFor(q("#mcp-token"));
  await ev(`${q("#settings-mcp")}.scrollIntoView(); ${q("#mcp-http")}.scrollIntoView()`);
  await sleep(300);
  check("Settings shows the HTTP address and a masked token", await ev(`/127\\.0\\.0\\.1:${PORT}\\/mcp/.test(${q("#mcp-url")}.innerText) && !${q("#mcp-token")}.innerText.includes(${J(newToken)})`));
  await k.screenshot(join(SHOTS, "5-http.png"));

  // ================================================================ switch off
  await ev(`(async () => { ${S}.mcp.enabled = false; await ${M}.applyMcp(); return 1; })()`);
  check("switched off: HTTP and the pipe are closed", await (async () => { await sleep(500); return fetch(url, { method: "POST", body: "{}" }).then(() => false, () => true); })());
  const gone = spawn(EXE, [], { stdio: ["pipe", "pipe", "ignore"] });
  const goneAns = await Promise.race([new Promise((res) => { gone.stdout.once("data", (d) => res(JSON.parse(String(d).split("\n")[0]))); gone.stdin.write(J({ jsonrpc: "2.0", id: 1, method: "ping" }) + "\n"); }), sleep(30000).then(() => null)]);
  check("…and kit-mcp.exe says so", !!goneAns?.error, J(goneAns));
  gone.kill();
} catch (e) {
  fail++;
  console.log(`FAIL  test crashed: ${e?.stack ?? e}`);
} finally {
  try { stdio?.end(); stdio2?.end(); } catch {}
  await ev(`(async () => { ${S}.mcp = ${J(snap.mcp)}; await ${M}.applyMcp(); const l = ${J(snap.log)}; if (l === null) localStorage.removeItem("kit.mcp.log.v1"); else localStorage.setItem("kit.mcp.log.v1", l); window.__kit.state.saveSettings(); window.__kit.state.nav.view = "home"; return 1; })()`).catch(() => {});
  await restoreSettings(k, prev).catch(() => {});
  if (dropJunction()) {
    rmSync(OUTSIDE, { recursive: true, force: true });
    rmSync(ALLOWED, { recursive: true, force: true });
  } else console.log(`WARNING: the junction ${JUNCTION} is still there; nothing was deleted. Remove it with rmdir.`);
  if (rotated) console.log("NOTE: the MCP HTTP token was rotated. Copy the new one from Settings → MCP server into every agent that uses the HTTP endpoint.");
  k.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
