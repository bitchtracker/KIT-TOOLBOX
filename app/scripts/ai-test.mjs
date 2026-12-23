// Phase 4D section 4.0 checks against `tauri dev` (CDP on 9333): Settings → AI, server discovery on the default
// ports (mock servers on 5001 and 11434), model picker, test connection, streaming + cancel through the real Rust
// HTTP path, allow-list, Credential Manager (a throw-away test key), network badges, first-use model download.
import { connect, requireOnline, requireTestModels, restoreSettings, useTestSettings } from "./cdp.mjs";
import { startMock } from "./mock-llm.mjs";
import { join, resolve } from "node:path";
import { mkdirSync } from "node:fs";

const OUT = join(resolve(import.meta.dirname, ".."), "test", "out");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };

const kobold = await startMock({ port: 5001, kobold: 8192, models: ["koboldcpp/mock-7b"], reply: () => "Hello from the mock server" }).catch(() => null);
const ollama = await startMock({ port: 11434, embeddings: true, models: ["llama3.2:latest", "nomic-embed-text"], requireKey: undefined }).catch(() => null);
if (!kobold || !ollama) { console.log("Ports 5001/11434 are in use; stop those servers first."); process.exit(2); }
const keyed = await startMock({ requireKey: "sk-selftest-123" });

const k = await connect();
const ev = k.evaluate;
requireOnline("ai-test"); // downloads real models
await requireTestModels(k); // deletes and installs models: never in the real model folder
const prev = await useTestSettings(k, OUT);
const savedAi = await ev(`JSON.stringify(window.__kit.state.settings.ai)`);
const waitFor = async (expr, ms = 15000) => { const t = Date.now(); for (;;) { try { const v = await ev(expr); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(150); } };
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const A = "window.__kit.ai";
try {
  await ev(`(() => { const s = window.__kit.state; s.settings.ai.llm = { baseUrl: "", model: "", ctx: 0 }; s.nav.view = "settings"; return 1; })()`);
  await waitFor(`!!document.querySelector("#settings-ai")`);
  check("Settings has the AI section", !!(await ev(`!!document.querySelector("#settings-ai")`)));

  // discovery
  await click("#find-servers");
  const foundOk = await waitFor(`document.querySelectorAll("[data-found]").length >= 2`);
  const names = await ev(`[...document.querySelectorAll("[data-found]")].map(e => e.dataset.found)`);
  check("Find local servers lists both mock servers", foundOk && names.includes("KoboldCpp") && names.includes("Ollama"), JSON.stringify(names));
  await ev(`[...document.querySelectorAll("[data-found='KoboldCpp'] button")][0].click()`);
  check("Using a server fills address and model", await waitFor(`document.querySelector("#llm-url").value === "http://127.0.0.1:5001/v1" && document.querySelector("#llm-model").value === "koboldcpp/mock-7b"`));
  check("Context length read from KoboldCpp (8192)", await waitFor(`document.body.innerText.includes("8,192 tokens from the server")`));
  await click("#test-llm");
  check("Test connection shows reply and speed", await waitFor(`/Hello from the mock server.*tokens\\/s/.test(document.querySelector("#llm-test-result")?.innerText ?? "")`));
  check("localhost server shows no Internet badge", !(await ev(`!!document.querySelector("#llm-remote")`)));

  // streaming through the real Rust path
  const streamed = await ev(`(async () => {
    const { provider, model } = ${A}.client.textProvider("llm");
    const pieces = [];
    const r = await provider.chat([{ role: "user", content: "hi" }], { model, onToken: (t) => pieces.push(t) });
    return { text: r.text, n: pieces.length };
  })()`);
  check("Streaming (SSE) arrives piece by piece", streamed.text.trim() === "Hello from the mock server" && streamed.n >= 4, JSON.stringify(streamed));
  const cancelled = await ev(`(async () => {
    const { provider, model } = ${A}.client.textProvider("llm");
    const ac = new AbortController();
    try { await provider.chat([{ role: "user", content: "hi" }], { model, signal: ac.signal, onToken: () => ac.abort() }); return "finished"; }
    catch (e) { return e.code; }
  })()`);
  check("Stop cancels a running stream", cancelled === "cancelled", cancelled);

  // embeddings on / off
  const emb = await ev(`(async () => {
    const T = ${A}.transport.tauriTransport, L = ${A}.lib;
    const on = new L.Provider({ api: "openai", baseUrl: "http://127.0.0.1:11434/v1", who: "Ollama" }, T);
    const off = new L.Provider({ api: "openai", baseUrl: "http://127.0.0.1:5001/v1", who: "Kobold" }, T);
    return { on: await on.hasEmbeddings("nomic-embed-text"), off: await off.hasEmbeddings("x"), vec: (await on.embed(["abc"], "m"))[0].slice(0, 3) };
  })()`);
  check("Embeddings detected on one server and absent on the other", emb.on === true && emb.off === false && emb.vec.join() === "1,1,1", JSON.stringify(emb));

  // no server
  const dead = await ev(`(async () => {
    const L = ${A}.lib;
    try { await new L.Provider({ api: "openai", baseUrl: "http://127.0.0.1:5999/v1", who: "x" }, ${A}.transport.tauriTransport).listModels(); return "ok"; } catch (e) { return e.code + ": " + e.message; }
  })()`);
  check("No server running gives a clear message", /^noserver: No server answered at 127\.0\.0\.1:5999/.test(dead), dead);

  // allow-list: not loopback, not configured, not cloud
  const blocked = await ev(`(async () => {
    const T = ${A}.transport.tauriTransport, out = [];
    for (const url of ["https://example.org/v1/models", "http://192.168.1.77:5001/v1/models", "https://api.openai.com.evil.test/v1/models", "http://api.openai.com/v1/models"]) {
      try { await T.request({ method: "GET", url, timeoutMs: 3000 }); out.push("sent"); } catch (e) { out.push(e.code); }
    }
    return out;
  })()`);
  check("Requests outside the allow-list are refused", blocked.every((c) => c === "blocked"), JSON.stringify(blocked));
  const lan = await ev(`(async () => {
    const T = ${A}.transport.tauriTransport, st = window.__kit.state;
    st.settings.ai.llm.baseUrl = "http://192.0.2.1:5001/v1";
    await ${A}.client.applyServers();
    try { await T.request({ method: "GET", url: "http://192.0.2.1:5001/v1/models", timeoutMs: 1500 }); return "sent"; } catch (e) { return e.code; }
  })()`);
  check("A configured LAN server is allowed (and then fails to connect, not 'blocked')", lan !== "blocked" && lan !== "sent", lan);
  const badge = await ev(`(() => { const st = window.__kit.state; const n = st.toolNet({ network: "optional", aiTask: "summarize" }); return n; })()`);
  check("Remote server switches the badge to Uses Internet and names the host", badge.network === "required" && badge.note.includes("192.0.2.1:5001"), JSON.stringify(badge));
  await ev(`(async () => { window.__kit.state.settings.ai.llm.baseUrl = "http://127.0.0.1:5001/v1"; await ${A}.client.applyServers(); })()`);

  // Credential Manager
  const KEY = "test-ai-selftest";
  const keyRes = await ev(`(async () => {
    const C = ${A}.client, L = ${A}.lib, T = ${A}.transport.tauriTransport;
    await C.saveKey("${KEY}", "sk-selftest-123");
    await C.refreshKey("${KEY}");
    const has = C.keys["${KEY}"];
    const p = new L.Provider({ api: "openai", baseUrl: ${JSON.stringify(keyed.base)}, keyName: "${KEY}", who: "Keyed" }, T);
    let models; try { models = await p.listModels(); } catch (e) { models = e.code; }
    const leak = JSON.stringify([localStorage.getItem("kit.settings.v1"), document.body.innerText]).includes("sk-selftest-123");
    await C.removeKey("${KEY}");
    let after; try { await p.listModels(); after = "ok"; } catch (e) { after = e.code; }
    return { has, models, leak, gone: !C.keys["${KEY}"], after };
  })()`);
  check("API key is stored in Credential Manager and used by the Rust side", keyRes.has === true && Array.isArray(keyRes.models) && keyed.seen.at(0)?.auth === "Bearer sk-selftest-123", JSON.stringify(keyRes) + JSON.stringify(keyed.seen[0]));
  check("The key is in neither settings nor the page", keyRes.leak === false);
  check("Removed key: request fails with 'nokey'", keyRes.gone && keyRes.after === "nokey", JSON.stringify(keyRes));

  // first-use model download dialog (Whisper tiny, 74.1 MB); other tests may have installed it already
  await ev(`(async () => { await ${A}.models.deleteModel("whisper-tiny"); })()`);
  await ev(`(() => { window.__dl = ${A}.models.ensureModel("whisper-tiny"); return 1; })()`);
  check("First-use dialog shows name, size and licence", await waitFor(`(() => { const d = document.querySelector("#model-dialog"); return d?.open && /Whisper tiny/.test(d.innerText) && /74.1 MB/.test(d.innerText) && /MIT/.test(d.innerText); })()`));
  await click("#model-download");
  await sleep(1200);
  await click("#model-cancel");
  check("Cancel stops the download and leaves nothing behind", await waitFor(`!document.querySelector("#model-dialog").open`) && (await ev(`window.__dl`)) === null && !(await ev(`(async () => { await ${A}.models.refreshModels(); return ${A}.models.models.installed.some(m => m.id === "whisper-tiny"); })()`)));
  await ev(`(() => { window.__dl = ${A}.models.ensureModel("whisper-tiny"); return 1; })()`);
  await waitFor(`document.querySelector("#model-download")`);
  await click("#model-download");
  const path = await ev(`window.__dl`);
  check("Download completes, is verified (SHA-256) and installed", typeof path === "string" && /whisper-tiny$/.test(path), String(path));
  check("Model manager lists it with its disk use", await waitFor(`/Whisper tiny.*installed, 74.1 MB on disk/.test(document.querySelector("[data-model='whisper-tiny']")?.innerText ?? "")`));
  await ev(`(async () => { const b = [...document.querySelectorAll("[data-model='whisper-tiny'] button")].find(b => b.innerText === "Delete"); b.click(); })()`);
  check("Delete removes the model", await waitFor(`/74.1 MB download/.test(document.querySelector("[data-model='whisper-tiny']")?.innerText ?? "")`));
  await k.screenshot(join(OUT, "ai-settings.png"));
} catch (e) {
  console.log("ERROR", e.stack ?? e);
  results.push(false);
} finally {
  await ev(`(() => { const s = window.__kit.state; Object.assign(s.settings.ai, JSON.parse(${JSON.stringify(savedAi)})); s.saveSettings(); return 1; })()`).catch(() => {});
  await restoreSettings(k, prev);
  k.close();
  await Promise.all([kobold.close(), ollama.close(), keyed.close()]);
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
