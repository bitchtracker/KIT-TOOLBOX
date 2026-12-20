// Unit tests for Summarize: planning, map-reduce with a tiny fake context, prompts, Stop, no server. Run: node scripts/unit/summarize.test.ts
import assert from "node:assert/strict";
import { AiError, Provider, estimateTokens, type HttpReq, type Transport } from "../../src/lib/ai.ts";
import { planSummary, runSummary, systemPrompt, type SumOptions } from "../../src/lib/summarize.ts";
import { startMock } from "../mock-llm.mjs";

async function go(r: HttpReq, onText?: (s: string) => void) {
  let res: Response;
  try {
    res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body === undefined ? undefined : JSON.stringify(r.body), signal: r.signal ?? AbortSignal.timeout(r.timeoutMs ?? 5000) });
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

interface ChatBody { messages: { role: string; content: string }[]; stream: boolean; max_tokens?: number }
const stageOf = (b: ChatBody) => (/one part of a longer document/.test(b.messages[0].content) ? "part" : /summaries of consecutive parts/.test(b.messages[0].content) ? "combine" : "single");
const reqTokens = (b: ChatBody) => b.messages.reduce((n, m) => n + estimateTokens(m.content), 0) + (b.max_tokens ?? 0);

const para = (i: number) => `Paragraph ${i}. The committee discussed budget item ${i} and agreed that the cost of ${i * 100} euros is acceptable. `.repeat(4).trim();
const longText = (n: number) => Array.from({ length: n }, (_, i) => para(i + 1)).join("\n\n");
const opts: SumOptions = { length: "medium", format: "paragraph", language: "" };
const prov = (base: string) => new Provider({ api: "openai", baseUrl: base, who: "mock" }, tp);

// ---- prompts
{
  assert.match(systemPrompt({ ...opts, format: "takeaways" }, "single"), /Action items/);
  assert.match(systemPrompt({ ...opts, format: "bullets", language: "German" }, "single"), /bullet points[\s\S]*Write in German/);
  assert.match(systemPrompt(opts, "single"), /language of the text/);
  assert.match(systemPrompt(opts, "part"), /one part of a longer document/);
}

// ---- planning
{
  const short = planSummary("A short text.", 4096, opts);
  assert.equal(short.direct, true);
  const text = longText(40);
  const big = planSummary(text, 32_000, opts);
  assert.equal(big.direct, true, "40 paragraphs fit a 32k context");
  const small = planSummary(text, 1024, opts);
  assert.equal(small.direct, false);
  assert.ok(small.chunks.length > 3);
  for (const c of small.chunks) assert.ok(estimateTokens(c) <= 1024, "chunk fits the context");
  assert.equal(small.chunks.join(" ").replace(/\s+/g, " ").length >= text.replace(/\s+/g, " ").length - small.chunks.length * 2, true, "no text is lost");
}

// ---- map-reduce with a tiny fake context: every request fits, progress reaches 100 %
{
  const mock = await startMock({
    reply: (b: ChatBody) => (stageOf(b) === "part" ? "- point one\n- point two" : "FINAL SUMMARY of everything."),
  });
  const text = longText(30);
  const ctx = 1024;
  const progress: number[] = [];
  const labels: string[] = [];
  let streamed = "";
  const r = await runSummary(prov(mock.base), "mock-model", text, ctx, opts, {
    onProgress: (p) => (progress.push(p.done / p.total), labels.push(p.label)),
    onToken: (t) => (streamed += t),
  });
  const chats = mock.seen.filter((s: { path: string }) => s.path === "/v1/chat/completions").map((s: { body: ChatBody }) => s.body);
  assert.equal(r.text, "FINAL SUMMARY of everything.");
  assert.equal(streamed.trim(), r.text, "the final answer streams");
  assert.ok(r.parts > 2 && r.calls === chats.length && r.calls >= r.parts + 1);
  assert.equal(stageOf(chats.at(-1)), "combine");
  assert.equal(chats.at(-1).stream, true);
  assert.equal(chats[0].stream, false, "map steps are not streamed");
  for (const b of chats) assert.ok(reqTokens(b) <= ctx, `request of ${reqTokens(b)} tokens fits ${ctx}`);
  assert.equal(progress.at(-1), 1);
  assert.ok(labels.some((l) => /part 1 of/.test(l)));
  await mock.close();
}

// ---- several reduce rounds when the partial summaries are still too long together
{
  const mock = await startMock({
    reply: (b: ChatBody) => (stageOf(b) === "part" ? "- " + "detail ".repeat(60) : "ROUND-FINAL"),
  });
  const ctx = 700;
  const r = await runSummary(prov(mock.base), "m", longText(40), ctx, { ...opts, length: "short" }, {});
  assert.equal(r.text, "ROUND-FINAL");
  assert.ok(r.rounds >= 1, `needed ${r.rounds} extra rounds`);
  for (const s of mock.seen.filter((x: { path: string }) => x.path === "/v1/chat/completions")) assert.ok(reqTokens(s.body) <= ctx);
  await mock.close();
}

// ---- a short text is one streamed request; format and language reach the prompt
{
  const mock = await startMock({ reply: () => "- a\n- b" });
  const r = await runSummary(prov(mock.base), "m", "Hello world. This is short.", 4096, { length: "short", format: "bullets", language: "French" }, { onToken: () => {} });
  assert.equal(r.calls, 1);
  assert.equal(r.parts, 1);
  const b = mock.seen.find((s: { path: string }) => s.path === "/v1/chat/completions").body as ChatBody;
  assert.match(b.messages[0].content, /Write in French/);
  assert.match(b.messages[1].content, /Hello world/);
  await mock.close();
}

// ---- Stop: aborting mid-stream rejects with "cancelled" and keeps what arrived
{
  const mock = await startMock({ delayMs: 40, reply: () => "word ".repeat(200) });
  const ac = new AbortController();
  let got = "";
  const p = runSummary(prov(mock.base), "m", "Some text to summarize.", 4096, opts, { signal: ac.signal, onToken: (t) => ((got += t), got.length > 20 && ac.abort()) });
  await assert.rejects(p, (e: unknown) => e instanceof AiError && e.code === "cancelled");
  assert.ok(got.length > 20 && got.length < 1000);
  await mock.close();
}

// ---- no server running
{
  const mock = await startMock({});
  const base = mock.base;
  await mock.close();
  await assert.rejects(runSummary(prov(base), "m", "text", 4096, opts, {}), (e: unknown) => e instanceof AiError && e.code === "noserver" && /Is it running/.test(e.message));
}

// ---- a context too small to combine is an error, not an endless loop
{
  const mock = await startMock({ reply: (b: ChatBody) => (stageOf(b) === "part" ? "- " + "x".repeat(2000) : "no") });
  await assert.rejects(runSummary(prov(mock.base), "m", longText(30), 300, opts, {}), (e: unknown) => e instanceof AiError && /too small/.test(e.message));
  await mock.close();
}
console.log("summarize.test.ts ok");
