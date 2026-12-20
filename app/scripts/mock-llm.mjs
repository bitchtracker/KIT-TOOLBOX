// Small mock OpenAI-compatible server for tests (chat, SSE streaming, models, embeddings on/off, KoboldCpp context endpoint).
import http from "node:http";

/**
 * @param {{port?: number, embeddings?: boolean, kobold?: number, requireKey?: string, models?: string[], reply?: (body: any) => string, delayMs?: number}} o
 */
export function startMock(o = {}) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ path: req.url, auth: req.headers.authorization, xkey: req.headers["x-api-key"], body });
    const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (o.requireKey && req.headers.authorization !== `Bearer ${o.requireKey}`) return json(401, { error: { message: "Incorrect API key provided" } });
    // Anthropic Messages API (non-streaming), for the cloud-provider tests of the first-run setup
    if (req.url === "/v1/messages") {
      if (o.requireKey && req.headers["x-api-key"] !== o.requireKey) return json(401, { error: { type: "authentication_error", message: "invalid x-api-key" } });
      const text = o.reply ? o.reply(body) : "ready";
      return json(200, { content: [{ type: "text", text }], stop_reason: "end_turn", usage: { output_tokens: Math.ceil(text.length / 4) } });
    }
    if (req.url === "/v1/models") return json(200, { data: (o.models ?? ["mock-model"]).map((id) => ({ id })) });
    if (req.url === "/api/extra/true_max_context_length" && o.kobold) return json(200, { value: o.kobold });
    if (req.url === "/v1/embeddings") {
      if (!o.embeddings) return json(404, { error: { message: "embeddings not supported" } });
      // bag-of-letters vectors: texts sharing words are close
      const vec = (t) => { const v = new Array(26).fill(0); for (const ch of t.toLowerCase()) { const i = ch.charCodeAt(0) - 97; if (i >= 0 && i < 26) v[i]++; } return v; };
      return json(200, { data: body.input.map((t, index) => ({ index, embedding: vec(t) })) });
    }
    if (req.url === "/v1/chat/completions") {
      const text = o.reply ? o.reply(body) : "ready";
      if (!body.stream) return json(200, { choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { completion_tokens: Math.ceil(text.length / 4) } });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const words = text.match(/\S+\s*/g) ?? [""];
      for (const w of words) {
        if (res.destroyed) return;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, o.delayMs ?? 5));
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { completion_tokens: words.length } })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    }
    json(404, { error: { message: "not found" } });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port ?? 0, "127.0.0.1", () => resolve({
      port: server.address().port,
      base: `http://127.0.0.1:${server.address().port}/v1`,
      seen,
      close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
    }));
  });
}
