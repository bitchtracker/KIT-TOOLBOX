// Unit tests for AUD-055 (mid-stream provider errors), AUD-056 (one model dialog at a time) and AUD-057 (start-up never aborts).
// Run: node scripts/unit/ainet.test.ts
import assert from "node:assert/strict";
import { AiError, Provider, type HttpReq, type Transport } from "../../src/lib/ai.ts";
import { createSerial } from "../../src/lib/serial.ts";
import { runStartup } from "../../src/lib/startup.ts";

const sse = (...events: unknown[]) => events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join("");

/** A transport whose streaming answer is `chunks` (delivered to the callback like Tauri's ai-chunk events) and whose plain answer is `plain`. */
function fake(chunks: string[], plain?: { status: number; body: string }): Transport {
  return {
    request: async (_r: HttpReq) => plain ?? { status: 200, body: "{}" },
    stream: async (_r: HttpReq, onText) => {
      // like the Tauri event listener: an exception thrown by the callback is lost, it never reaches the caller
      for (const c of chunks) { try { onText(c); } catch { /* swallowed */ } }
      return { status: 200, body: "" };
    },
  };
}
const msgs = [{ role: "user" as const, content: "hi" }];

async function main() {
  // ---- AUD-055: an error event after some text is an error, not a short answer
  const openai = new Provider({ api: "openai", baseUrl: "http://127.0.0.1:1/v1", who: "Mock" }, fake([sse({ choices: [{ delta: { content: "Hel" } }] }), sse({ error: { message: "quota used up" } }), sse({ choices: [{ delta: { content: "lo" } }] })]));
  const seen: string[] = [];
  await assert.rejects(openai.chat(msgs, { model: "m", onToken: (t) => seen.push(t) }), (e: AiError) => e instanceof AiError && e.code === "http" && /quota used up/.test(e.message));
  assert.deepEqual(seen, ["Hel"], "text after the error is not delivered");

  const anth = new Provider({ api: "anthropic", baseUrl: "http://127.0.0.1:1/v1", who: "Mock" }, fake([sse({ type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } }), sse({ type: "error", error: { message: "overloaded" } })]));
  await assert.rejects(anth.chat(msgs, { model: "m", onToken: () => {} }), (e: AiError) => e.code === "http" && /overloaded/.test(e.message));

  // a clean stream still works
  const ok = new Provider({ api: "openai", baseUrl: "http://127.0.0.1:1/v1", who: "Mock" }, fake([sse({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }), "data: [DONE]\n\n"]));
  assert.equal((await ok.chat(msgs, { model: "m", onToken: () => {} })).text, "ok");

  // a 200 answer that carries an error and no text
  const plainErr = new Provider({ api: "openai", baseUrl: "http://127.0.0.1:1/v1", who: "Mock" }, fake([], { status: 200, body: JSON.stringify({ error: { message: "bad model" } }) }));
  await assert.rejects(plainErr.chat(msgs, { model: "m" }), (e: AiError) => e.code === "http" && /bad model/.test(e.message));
  const anthPlain = new Provider({ api: "anthropic", baseUrl: "http://127.0.0.1:1/v1", who: "Mock" }, fake([], { status: 200, body: JSON.stringify({ type: "error", error: { message: "overloaded" } }) }));
  await assert.rejects(anthPlain.chat(msgs, { model: "m" }), (e: AiError) => e.code === "http" && /overloaded/.test(e.message));

  // ---- AUD-056: dialogs run one after the other, in order, and a failure does not block the queue
  const serial = createSerial();
  const log: string[] = [];
  const gate = Promise.withResolvers<void>();
  const a = serial(async () => { log.push("a start"); await gate.promise; log.push("a end"); return "A"; });
  const b = serial(async () => { log.push("b start"); return "B"; });
  const c = serial(async () => { throw new Error("c failed"); });
  const d = serial(async () => "D");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(log, ["a start"], "the second task waits for the first");
  gate.resolve();
  assert.deepEqual(await Promise.all([a, b]), ["A", "B"]);
  await assert.rejects(c, /c failed/);
  assert.equal(await d, "D");
  assert.deepEqual(log, ["a start", "a end", "b start"]);

  // ---- AUD-057: a failing step is reported and the following steps still run
  const order: string[] = [];
  const problems = await runStartup([
    { name: "load settings", run: async () => { order.push("settings"); throw new Error("Documents folder missing"); } },
    { name: "load tools", run: async () => { order.push("tools"); } },
    { name: "third", run: async () => { order.push("third"); throw "plain string"; } },
  ]);
  assert.deepEqual(order, ["settings", "tools", "third"]);
  assert.deepEqual(problems, [{ step: "load settings", message: "Documents folder missing" }, { step: "third", message: "plain string" }]);
  assert.deepEqual(await runStartup([{ name: "x", run: async () => {} }]), []);

  console.log("ainet.test: ok");
}
main().catch((e) => { console.error(e); process.exit(1); });
