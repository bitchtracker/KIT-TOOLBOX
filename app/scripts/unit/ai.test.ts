// Unit tests for the shared AI infrastructure (src/lib/ai.ts) against a small mock OpenAI-compatible server.
// Run: node scripts/unit/ai.test.ts
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  AiError, CLOUD_PROVIDERS, Provider, normalizeCustomUrl, resolveCloud, SseParser, aiDefaults, aiNetState, chunkText, detectContext, effectiveCtx, estimateTokens, findLocalServers,
  inputBudget, isLocalUrl, normalizeAi, normalizeBaseUrl, providerFor, extraServerHosts, httpError, type HttpReq, type Transport,
} from "../../src/lib/ai.ts";

// ---------------------------------------------------------------- Node transport (same contract as the Tauri one)
async function go(r: HttpReq, onText?: (s: string) => void) {
  const headers: Record<string, string> = { ...(r.headers ?? {}) };
  if (r.key) headers[r.key.header] = r.key.prefix + (secrets[r.key.key] ?? "");
  let res: Response;
  try {
    res = await fetch(r.url, { method: r.method, headers, body: r.body === undefined ? undefined : JSON.stringify(r.body), signal: r.signal ?? AbortSignal.timeout(r.timeoutMs ?? 5000) });
  } catch (e) {
    if (r.signal?.aborted) throw new AiError("cancelled", "Cancelled.");
    throw new AiError("unreachable", String(e));
  }
  if (!onText || res.status >= 400) return { status: res.status, body: await res.text() };
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onText(dec.decode(value, { stream: true }));
    }
  } catch (e) {
    if (r.signal?.aborted) throw new AiError("cancelled", "Cancelled.");
    throw new AiError("network", String(e));
  }
  return { status: res.status, body: "" };
}
const tp: Transport = { request: (r) => go(r), stream: (r, f) => go(r, f) };
const secrets: Record<string, string> = { "llm-server": "sk-local", "cloud-anthropic": "ant-key" };

// ---------------------------------------------------------------- mock servers
interface Mock { url: string; base: string; close(): Promise<void>; seen: { path: string; auth?: string; xkey?: string; body?: Record<string, unknown> }[]; }
function serve(opts: { embeddings: boolean; requireKey?: string; kobold?: number; models?: unknown }): Promise<Mock> {
  const seen: Mock["seen"] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ path: req.url!, auth: req.headers.authorization, xkey: req.headers["x-api-key"] as string | undefined, body });
    const json = (code: number, o: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (opts.requireKey && req.headers.authorization !== `Bearer ${opts.requireKey}`) return json(401, { error: { message: "Incorrect API key provided" } });
    if (req.url === "/v1/models") return json(200, opts.models ?? { data: [{ id: "tiny-model" }, { id: "other" }] });
    if (req.url === "/api/extra/true_max_context_length" && opts.kobold) return json(200, { value: opts.kobold });
    if (req.url === "/v1/embeddings") {
      if (!opts.embeddings) return json(404, { error: { message: "embeddings not supported" } });
      const inputs: string[] = body.input;
      return json(200, { data: inputs.map((t, i) => ({ index: i, embedding: [t.length, 1, 0] })).reverse() });
    }
    if (req.url === "/v1/chat/completions") {
      if (body.model === "missing") return json(404, { error: { message: "model 'missing' not found" } });
      if (!body.stream) return json(200, { choices: [{ message: { content: "ready" }, finish_reason: "stop" }], usage: { completion_tokens: 2 } });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const frames = ["Hel", "lo ", "wörld"].map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      frames.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { completion_tokens: 3 } })}\n\n`, "data: [DONE]\n\n");
      // split the byte stream at awkward places (inside a frame and inside the multi-byte "ö")
      const all = Buffer.from(frames.join(""));
      const cut = all.indexOf(Buffer.from("w")) + 2;
      res.write(all.subarray(0, 25));
      await new Promise((r) => setTimeout(r, 15));
      res.write(all.subarray(25, cut));
      await new Promise((r) => setTimeout(r, 15));
      res.end(all.subarray(cut));
      return;
    }
    json(404, { error: { message: "nope" } });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as AddressInfo).port;
    resolve({ url: `http://127.0.0.1:${port}`, base: `http://127.0.0.1:${port}/v1`, seen, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) });
  }));
}
const cfg = (base: string, keyName?: string) => ({ api: "openai" as const, baseUrl: base, keyName, who: "Mock" });

// ---------------------------------------------------------------- SSE parser
{
  const p = new SseParser();
  const ev = [...p.push("data: a\r\n\r\ndata: b\ndata: c\n\n: keep-alive\n\nevent: x\ndata: {\"k\":1}"), ...p.push("\n\n"), ...p.push("data: split"), ...p.push("\r"), ...p.push("\n\r\n")];
  assert.deepEqual(ev.map((e) => [e.event, e.data]), [["message", "a"], ["message", "b\nc"], ["x", '{"k":1}'], ["message", "split"]]);
  const q = new SseParser();
  q.push("data: tail");
  assert.deepEqual(q.end().map((e) => e.data), ["tail"], "stream ended without a blank line");
}

// ---------------------------------------------------------------- URLs and network badge
assert.equal(normalizeBaseUrl("localhost:5001"), "http://localhost:5001/v1");
assert.equal(normalizeBaseUrl("http://host:11434/"), "http://host:11434/v1");
assert.equal(normalizeBaseUrl("http://host/v1/"), "http://host/v1");
assert.equal(normalizeBaseUrl("https://generativelanguage.googleapis.com/v1beta/openai"), "https://generativelanguage.googleapis.com/v1beta/openai");
assert.equal(normalizeBaseUrl("  "), "");
assert.ok(isLocalUrl("http://127.0.0.1:5001/v1") && isLocalUrl("http://localhost:1234/v1") && isLocalUrl("http://[::1]:8080/v1"));
assert.ok(!isLocalUrl("http://192.168.1.20:5001/v1") && !isLocalUrl("http://127.0.0.1.evil.com/v1") && !isLocalUrl("nonsense"));
{
  const ai = normalizeAi({ llm: { baseUrl: "http://127.0.0.1:5001/v1", model: "m" } });
  const fb = { network: "optional" as const, note: "" };
  assert.equal(aiNetState("summarize", ai, fb).network, "none", "localhost server counts as local");
  ai.llm.baseUrl = "http://192.168.1.20:5001/v1";
  const lan = aiNetState("summarize", ai, fb);
  assert.equal(lan.network, "required");
  assert.match(lan.note, /192\.168\.1\.20:5001/);
  assert.deepEqual(extraServerHosts(ai), ["192.168.1.20:5001"]);
  ai.engines.summarize = "cloud";
  ai.cloud.provider = "anthropic";
  const cl = aiNetState("summarize", ai, fb);
  assert.equal(cl.network, "required");
  assert.match(cl.note, /Anthropic/);
  assert.equal(aiNetState("transcribe", aiDefaults(), { network: "none", note: "" }).network, "none");
  ai.engines.transcribe = "cloud";
  assert.match(aiNetState("transcribe", ai, fb).note, /audio/);
  assert.equal(aiNetState("translate", aiDefaults(), { network: "required", note: "DeepL" }).network, "required");
  assert.equal(aiNetState(undefined, ai, fb), fb);
}
// settings: junk and cloud engines for local-only tasks are rejected
{
  const n = normalizeAi({ engines: { blurfaces: "cloud", summarize: "bogus", tts: "windows" }, gpu: "x", llm: { ctx: -5 }, cloud: { provider: "nope" } });
  assert.equal(n.engines.blurfaces, "local", "Blur Faces never gets a cloud engine");
  assert.equal(n.engines.summarize, "llm");
  assert.equal(n.engines.tts, "windows");
  assert.equal(n.gpu, "auto");
  assert.equal(n.llm.ctx, 0);
  assert.equal(n.cloud.provider, "openai");
  assert.deepEqual(normalizeAi(undefined), aiDefaults());
}

// ---------------------------------------------------------------- provider against the mock
{
  const m = await serve({ embeddings: true, requireKey: "sk-local" });
  const p = new Provider(cfg(m.base, "llm-server"), tp);
  assert.deepEqual(await p.listModels(), ["tiny-model", "other"]);
  assert.equal(m.seen[0].auth, "Bearer sk-local", "key sent as a bearer token");

  const r = await p.test("tiny-model");
  assert.equal(r.text, "ready");
  assert.ok(r.tokensPerSec > 0);

  const pieces: string[] = [];
  const s = await p.chat([{ role: "user", content: "hi" }], { model: "tiny-model", onToken: (t) => pieces.push(t) });
  assert.equal(s.text, "Hello wörld", "streamed text, multi-byte split across chunks");
  assert.deepEqual(pieces, ["Hel", "lo ", "wörld"]);
  assert.equal(s.finish, "stop");
  assert.deepEqual(m.seen.at(-1)!.body!.stream, true);

  assert.deepEqual(await p.embed(["a", "bbb"], "e"), [[1, 1, 0], [3, 1, 0]], "restored to input order");
  assert.equal(await p.hasEmbeddings("e"), true);

  await assert.rejects(p.chat([{ role: "user", content: "x" }], { model: "missing" }), (e: AiError) => e.code === "nomodel" && /not found/.test(e.message));

  const bad = new Provider(cfg(m.base, undefined), tp);
  await assert.rejects(bad.listModels(), (e: AiError) => e.code === "auth" && /refused the API key/.test(e.message));
  await assert.rejects(bad.chat([{ role: "user", content: "x" }], { model: "m", onToken: () => {} }), (e: AiError) => e.code === "auth", "streaming error status is reported");

  // cancel a stream
  const ac = new AbortController();
  const cancelled = p.chat([{ role: "user", content: "x" }], { model: "tiny-model", signal: ac.signal, onToken: () => ac.abort() });
  await assert.rejects(cancelled, (e: AiError) => e.code === "cancelled");
  await m.close();
}
// embeddings off, models in other shapes
{
  const m = await serve({ embeddings: false, models: { models: [{ name: "llama3:8b" }, "x"] } });
  const p = new Provider(cfg(m.base), tp);
  assert.equal(await p.hasEmbeddings("e"), false, "no embeddings endpoint: keyword fallback");
  await assert.rejects(p.embed(["a"], "e"), (e: AiError) => e.code === "nomodel");
  assert.deepEqual(await p.listModels(), ["llama3:8b", "x"]);
  await m.close();
}
// no server running
{
  const m = await serve({ embeddings: true });
  const base = m.base;
  await m.close();
  const p = new Provider(cfg(base), tp);
  await assert.rejects(p.listModels(), (e: AiError) => e.code === "noserver" && /Is it running/.test(e.message));
  await assert.rejects(p.chat([{ role: "user", content: "x" }], { model: "m", onToken: () => {} }), (e: AiError) => e.code === "noserver");
  assert.deepEqual(await findLocalServers(tp, { timeoutMs: 300, servers: [{ name: "Dead", port: Number(new URL(base).port) }] }), []);
}
// discovery + context length
{
  const k = await serve({ embeddings: false, kobold: 8192 });
  const port = Number(new URL(k.base).port);
  const found = await findLocalServers(tp, { timeoutMs: 800, servers: [{ name: "KoboldCpp", port }, { name: "Nothing", port: 1 }] });
  assert.equal(found.length, 1);
  assert.equal(found[0].name, "KoboldCpp");
  assert.deepEqual(found[0].models, ["tiny-model", "other"]);
  assert.equal(await detectContext(tp, k.base, "tiny-model"), 8192);
  await k.close();
  const plain = await serve({ embeddings: false });
  assert.equal(await detectContext(tp, plain.base, "x"), null);
  await plain.close();
  assert.equal(effectiveCtx(0, 8192), 8192);
  assert.equal(effectiveCtx(16000, 8192), 16000, "user setting wins");
  assert.equal(effectiveCtx(0, null), 4096);
}

// ---------------------------------------------------------------- Anthropic adapter (Messages API)
{
  const seen: { path: string; headers: http.IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || "{}");
    seen.push({ path: req.url!, headers: req.headers, body });
    if (req.url === "/v1/messages" && body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [ev, d] of [["message_start", { type: "message_start" }], ["content_block_delta", { type: "content_block_delta", delta: { type: "text_delta", text: "Hi " } }], ["content_block_delta", { type: "content_block_delta", delta: { type: "text_delta", text: "there" } }], ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }]] as const)
        res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`);
      return res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url === "/v1/models" ? { data: [{ id: "claude-x" }] } : { content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { output_tokens: 1 } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const p = new Provider({ api: "anthropic", baseUrl: base, keyName: "cloud-anthropic", who: "Anthropic" }, tp);
  const out = await p.chat([{ role: "system", content: "be brief" }, { role: "user", content: "hi" }], { model: "claude-x", onToken: () => {} });
  assert.equal(out.text, "Hi there");
  assert.equal(out.finish, "end_turn");
  assert.equal(seen[0].headers["x-api-key"], "ant-key");
  assert.equal(seen[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(seen[0].body.system, "be brief", "system prompt goes to the top-level field");
  assert.deepEqual(seen[0].body.messages, [{ role: "user", content: "hi" }]);
  assert.equal((await p.chat([{ role: "user", content: "hi" }], { model: "claude-x" })).text, "ok");
  assert.deepEqual(await p.listModels(), ["claude-x"]);
  await assert.rejects(p.embed(["a"], "m"), (e: AiError) => e.code === "http");
  server.closeAllConnections();
  server.close();
}

// ---------------------------------------------------------------- error text
assert.equal(httpError(401, "", "OpenAI").code, "auth");
assert.equal(httpError(429, '{"error":{"message":"quota"}}', "OpenAI").message.includes("quota"), true);
assert.equal(httpError(500, "<html>boom</html>", "X").code, "http");

// ---------------------------------------------------------------- providers/cloud config
for (const c of CLOUD_PROVIDERS.filter((p) => p.id !== "custom")) assert.ok(c.baseUrl.startsWith("https://") && c.baseUrl.includes(c.host), c.id);
{
  // xAI is an OpenAI-compatible provider; "custom" gets its address and model from the settings.
  const xai = CLOUD_PROVIDERS.find((p) => p.id === "xai")!;
  assert.deepEqual([xai.api, xai.baseUrl, xai.host], ["openai", "https://api.x.ai/v1", "api.x.ai"]);
  const ai = aiDefaults();
  ai.cloud.provider = "custom";
  assert.equal(resolveCloud(ai).baseUrl, "", "custom without an address");
  ai.cloud.customUrl = "api.example.com/v1/";
  ai.cloud.customModel = " my-model ";
  const r = resolveCloud(ai);
  assert.deepEqual([r.baseUrl, r.host, r.model], ["https://api.example.com/v1", "api.example.com", "my-model"]);
  assert.equal(normalizeCustomUrl("localhost:8080/v1"), "http://localhost:8080/v1", "this PC defaults to http");
  assert.equal(normalizeCustomUrl("http://10.0.0.5/v1"), "http://10.0.0.5/v1", "an explicit http stays");
  const pc = providerFor("cloud", ai, false);
  assert.deepEqual([pc.cfg.keyName, pc.cfg.baseUrl, pc.model], ["cloud-custom", "https://api.example.com/v1", "my-model"]);
  assert.deepEqual(extraServerHosts(ai), ["api.example.com"], "the custom host is allowed in Rust");
  ai.cloud.customUrl = "http://127.0.0.1:9999/v1";
  assert.deepEqual(extraServerHosts(ai), [], "loopback needs no entry");
  assert.match(aiNetState("summarize", { ...ai, engines: { ...ai.engines, summarize: "cloud" } }, { network: "optional", note: "" }).note, /Custom/);
  // another provider's key can be tested while a different one is chosen: it uses that provider's own address and default model
  ai.cloud.provider = "openai";
  ai.cloud.model = "gpt-x";
  const other = providerFor("cloud", ai, false, "xai");
  assert.deepEqual([other.cfg.keyName, other.model], ["cloud-xai", "grok-3-mini"]);
  assert.equal(providerFor("cloud", ai, false).model, "gpt-x");
  const n = normalizeAi({ cloud: { provider: "xai", customUrl: "https://a.b/v1", customModel: "m" } });
  assert.deepEqual([n.cloud.provider, n.cloud.customUrl, n.cloud.customModel], ["xai", "https://a.b/v1", "m"]);
  assert.equal(normalizeAi({ cloud: { provider: "nope" } }).cloud.provider, "openai");
}
{
  const ai = aiDefaults();
  ai.engines.summarize = "cloud";
  ai.cloud.provider = "google";
  const pc = providerFor("cloud", ai, false);
  assert.equal(pc.cfg.keyName, "cloud-google");
  assert.equal(pc.model, "gemini-2.0-flash", "provider default model");
  ai.llm = { baseUrl: "http://127.0.0.1:5001/v1", model: "m", ctx: 8000 };
  const lc = providerFor("llm", ai, false);
  assert.equal(lc.cfg.keyName, undefined);
  assert.equal(lc.ctx, 8000);
  assert.equal(providerFor("llm", ai, true).cfg.keyName, "llm-server");
}

// ---------------------------------------------------------------- chunking
{
  const para = (n: number) => Array.from({ length: n }, (_, i) => `Sentence number ${i} is here.`).join(" ");
  const text = [para(30), para(30), para(30)].join("\n\n");
  const chunks = chunkText(text, 300);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) assert.ok(estimateTokens(c) <= 300, `chunk of ${estimateTokens(c)} tokens`);
  assert.equal(chunks.join(" ").replace(/\s+/g, " "), text.replace(/\s+/g, " "), "no text lost or duplicated");
  const word = "x".repeat(5000);
  const hard = chunkText(word, 200);
  assert.ok(hard.every((c) => c.length <= 640) && hard.join("") === word, "unbroken text is cut hard");
  assert.deepEqual(chunkText("", 200), []);
  assert.deepEqual(chunkText("short", 200), ["short"]);
  assert.ok(inputBudget(4096, 300, 800) < 4096 - 1100, "leaves room for prompt and answer");
  assert.ok(inputBudget(100, 300, 800) >= 256, "never below a floor");
}

console.log("ai tests passed");
