// Phase 4D sections 4.2 / 4.3 against `tauri dev` (CDP on 9333): Summarize and Ask a Document, with the mock OpenAI-compatible
// server from scripts/mock-llm.mjs on a free port (never a real server or cloud provider).
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";
import { startMock } from "./mock-llm.mjs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { join, resolve } from "node:path";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out");
const SHOTS = join(ROOT, "test", "shots", "phase4d");
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };

// a 3-page PDF with a text layer
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (const t of [
  "The quarterly revenue grew by twelve percent thanks to the new subscription plan.",
  "Employees receive twenty-five vacation days and may work remotely on Fridays.",
  "The warehouse in Hamburg ships parcels within two days. Returns are accepted for thirty days.",
]) pdf.addPage([595, 842]).drawText(t, { x: 40, y: 780, size: 11, font });
const PDF_PATH = join(OUT, "ask-fixture.pdf");
writeFileSync(PDF_PATH, await pdf.save());
const FIXTURE_PDF = join(ROOT, "test", "fixtures", "doc3.pdf");

const reply = (b) => {
  const sys = b.messages[0].content;
  const user = b.messages.at(-1).content;
  if (/numbered passages/.test(sys)) {
    const passages = user.split("Question:")[0];
    return /vacation/i.test(passages) ? "Employees receive twenty-five vacation days [1]." : "I couldn't find that in the documents.";
  }
  if (/SLOWTEXT/.test(user)) return "word ".repeat(300);
  if (/one part of a longer document/.test(sys)) return "- a partial point";
  if (/summaries of consecutive parts/.test(sys)) return "FINAL SUMMARY (combined from parts)";
  return "SINGLE-PASS SUMMARY";
};
const A = await startMock({ embeddings: true, delayMs: 25, reply, models: ["mock-model", "mock-embed"] }); // embeddings on
const B = await startMock({ embeddings: false, delayMs: 25, reply }); // embeddings off
const closed = await startMock({}); const deadBase = closed.base; await closed.close();

const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const prev = await useTestSettings(k, OUT);
const savedAi = await ev(`JSON.stringify(window.__kit.state.settings.ai)`);
const LS = ["kit.askdoc.v1", "kit.askdoc.session.v1", "kit.summarize.v1"];
const savedLs = await ev(`JSON.stringify(${J(LS)}.map(k => localStorage.getItem(k)))`);
const waitFor = async (expr, ms = 15000) => { const t = Date.now(); for (;;) { try { const v = await ev(expr); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(120); } };
const click = (sel) => ev(`document.querySelector(${J(sel)}).click()`);
const setText = (sel, v) => ev(`(() => { const e = document.querySelector(${J(sel)}); e.value = ${J(v)}; e.dispatchEvent(new Event("input", { bubbles: true })); return 1; })()`);
const drop = (...paths) => ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${J(paths)} } })); return 1; })()`);
const useServer = (base, extra = {}) => ev(`(async () => { const s = window.__kit.state; Object.assign(s.settings.ai.llm, { baseUrl: ${J(base)}, model: "mock-model", ctx: 2048 }, ${J(extra)}); s.settings.ai.engines.summarize = "llm"; s.settings.ai.engines.ask = "llm"; await window.__kit.ai.client.applyServers(); return 1; })()`);
const openTool = async (id) => { await ev(`(() => { const s = window.__kit.state; s.nav.view = "home"; return 1; })()`); await sleep(100); await ev(`(() => { window.__kit.state.openTool(${J(id)}); return 1; })()`); await sleep(300); };
const chats = (m) => m.seen.filter((s) => s.path === "/v1/chat/completions");

try {
  await ev(`(() => { for (const k of ${J(LS)}) localStorage.removeItem(k); return 1; })()`);
  await useServer(A.base);
  const tools = await ev(`window.__kit.TOOLS.filter(t => t.ai && ["summarize","ask-document"].includes(t.id)).map(t => [t.id, t.cat, t.network, t.aiTask, t.aliases.includes("ai")])`);
  check("Both tools are registered in AI Tools with aiTask and the ai alias", tools.length === 2 && tools.every(([, c, n, , a]) => c === "AI Tools" && n === "optional" && a), J(tools));

  // ---------------------------------------------------------------- Summarize: pasted long text → map-reduce
  await openTool("summarize");
  check("Summarize opens", await waitFor(`!!document.querySelector("#summarize")`));
  const long = Array.from({ length: 150 }, (_, i) => `Paragraph ${i + 1}. The committee discussed budget item ${i + 1} and agreed that the cost of ${(i + 1) * 100} euros is acceptable for the project.`).join("\n\n");
  await setText("#sum-input", long);
  check("Plan line says the text is split into parts", await waitFor(`/will be summarized in \\d+ parts, then combined/.test(document.querySelector("#summarize").innerText)`));
  const before = chats(A).length;
  await click("#sum-go");
  check("Long text: partial summaries are combined into the final one", await waitFor(`/FINAL SUMMARY \\(combined/.test(document.querySelector("[data-output]")?.innerText ?? "")`), await ev(`document.querySelector("#summarize").innerText.slice(0, 600)`));
  const reqs = chats(A).slice(before);
  check("Map-reduce sent several part requests then one streamed combine request", reqs.length >= 4 && reqs.at(-1).body.stream === true && reqs.slice(0, -1).every((r) => r.body.stream === false), `${reqs.length} requests`);
  check("Every request fits the 2048-token context", reqs.every((r) => r.body.messages.reduce((n, m) => n + m.content.length / 3.2, 0) + (r.body.max_tokens ?? 0) <= 2048), "too long");
  check("Local server: no 'sent to' warning", !(await ev(`!!document.querySelector("[data-sent]")`)));
  await waitFor(`!document.querySelector("#sum-stop")`);
  check("Info line names the parts", /Summarized in \d+ parts/.test(await ev(`document.querySelector("#sum-out").innerText`)));
  await ev(`(() => { document.querySelector("#sum-out").scrollIntoView(); return 1; })()`);
  await k.screenshot(join(SHOTS, "summarize.png"));

  // short text, bullets, language reach the prompt
  await setText("#sum-input", "Cats sleep a lot. Dogs bark.");
  await ev(`[...document.querySelectorAll("#sum-format button")].find(b => /Bullet/.test(b.innerText)).click()`);
  await ev(`(() => { const s = document.querySelector("#sum-lang"); s.value = "German"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  const n0 = chats(A).length;
  await click("#sum-go");
  check("Short text: single request, bullets + German in the system prompt", await waitFor(`/SINGLE-PASS SUMMARY/.test(document.querySelector("[data-output]")?.innerText ?? "")`) && chats(A).length === n0 + 1 && /bullet/i.test(chats(A).at(-1).body.messages[0].content) && /Write in German/.test(chats(A).at(-1).body.messages[0].content));

  // PDF fixture
  await ev(`(() => { const s = document.querySelector("#sum-lang"); s.value = ""; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  await drop(FIXTURE_PDF);
  check("A PDF is read page by page into the text box", await waitFor(`document.querySelector("[data-source]")?.innerText.startsWith("doc3.pdf") && document.querySelector("#sum-input").value.length > 20`), await ev(`document.querySelector("#sum-input").value.slice(0, 80)`));
  await click("#sum-go");
  check("The PDF is summarized", await waitFor(`/SINGLE-PASS SUMMARY/.test(document.querySelector("[data-output]")?.innerText ?? "") && !document.querySelector("#sum-stop")`));
  await drop(PDF_PATH);
  check("The generated PDF text arrives in the box", await waitFor(`/vacation days/.test(document.querySelector("#sum-input").value)`));

  // Word document (real file from the fixtures)
  await drop(join(ROOT, "test", "fixtures", "phase2 & more", "Bericht Q4 (final).docx"));
  check("A .docx is read into the text box", await waitFor(`document.querySelector("[data-source]")?.innerText.startsWith("Bericht Q4") && document.querySelector("#sum-input").value.trim().length > 10`), await ev(`document.querySelector("#sum-input").value.slice(0, 100)`));
  console.log("      docx text:", JSON.stringify((await ev(`document.querySelector("#sum-input").value`)).slice(0, 120)));

  // stream + Stop
  await setText("#sum-input", "SLOWTEXT please");
  await click("#sum-go");
  check("Streaming shows the answer as it arrives", await waitFor(`(document.querySelector("[data-output]")?.innerText.length ?? 0) > 12 && !!document.querySelector("#sum-stop")`));
  await click("#sum-stop");
  check("Stop keeps the partial answer and says so", await waitFor(`!!document.querySelector("[data-stopped]") && !!document.querySelector("#sum-go")`));
  const partial = await ev(`document.querySelector("[data-output]").innerText.length`);
  await sleep(500);
  check("Nothing more arrives after Stop", (await ev(`document.querySelector("[data-output]").innerText.length`)) === partial && partial < 1400, String(partial));

  // save
  for (const d of readdirSync(OUT, { withFileTypes: true })) if (d.isDirectory()) for (const f of readdirSync(join(OUT, d.name))) if (/ summary\.(txt|md)$/.test(f)) rmSync(join(OUT, d.name, f));
  await click("#sum-out .bar .flex button:nth-child(2)");
  const saved1 = async () => { for (const d of readdirSync(OUT, { withFileTypes: true })) if (d.isDirectory()) for (const f of readdirSync(join(OUT, d.name))) if (/summary\.txt$/.test(f)) return readFileSync(join(OUT, d.name, f), "utf8"); return ""; };
  let txt = "";
  for (let i = 0; i < 40 && !txt; i++) { txt = await saved1(); if (!txt) await sleep(150); }
  check("Save as TXT writes the summary into the output folder", txt.length > 12 && /word/.test(txt), txt);

  // remote host warning, then no server
  await useServer("http://192.0.2.1:5001/v1");
  check("A server on another machine shows where the text is sent", await waitFor(`/is sent to 192\\.0\\.2\\.1:5001/.test(document.querySelector("[data-sent]")?.innerText ?? "")`));
  await useServer(deadBase);
  await setText("#sum-input", "Some text.");
  await click("#sum-go");
  check("No server running: clear message with start instructions and links", await waitFor(`document.querySelector("[data-ai-error='noserver']") && /KoboldCpp/.test(document.querySelector(".aistat").innerText) && /Ollama/.test(document.querySelector(".aistat").innerText) && !!document.querySelector(".aistat .link")`), await ev(`document.querySelector(".aistat").innerText`));
  await k.screenshot(join(SHOTS, "summarize-noserver.png"));
  await useServer(A.base);

  // ---------------------------------------------------------------- Ask a Document: embeddings OFF (BM25)
  await useServer(B.base);
  await openTool("ask-document");
  check("Ask a Document opens", await waitFor(`!!document.querySelector("#askdoc")`));
  // a previous run in this app session may have left documents and chat behind
  await ev(`(() => { document.querySelectorAll("#askdoc [aria-label^='Remove']").forEach(b => b.click()); [...document.querySelectorAll("#askdoc button")].find(b => b.innerText === "Clear chat")?.click(); return 1; })()`);
  await waitFor(`!document.querySelector("[data-doc]") && !document.querySelector("[data-a]")`);
  await drop(PDF_PATH);
  check("The PDF is loaded as 3 pages and indexed with keywords (server has no embeddings)", await waitFor(`/3 pages/.test(document.querySelector("[data-doc]")?.innerText ?? "") && /keyword search/i.test(document.querySelector("[data-index-note]")?.innerText ?? "")`), await ev(`document.querySelector("#askdoc").innerText.slice(0, 500)`));
  await setText("#ask-input", "How many vacation days do employees get?");
  await click("#ask-go");
  check("Answer streams in with a citation", await waitFor(`/twenty-five vacation days/.test(document.querySelector("[data-a]")?.innerText ?? "") && !!document.querySelector("[data-cite='1']") && !document.querySelector("#ask-stop")`));
  const askReq = chats(B).at(-1).body.messages.at(-1).content;
  check("Only the relevant passages go to the model (page 2 first, never the revenue page)", askReq.indexOf("[1] (ask-fixture.pdf, Page 2)") >= 0 && !/revenue/.test(askReq), askReq.slice(0, 300));
  check("BM25 index: the only embeddings request is the one probe that found none", B.seen.filter((s) => s.path === "/v1/embeddings").length === 1);
  await click("[data-cite='1']");
  check("Clicking the citation opens the passage with its page text and highlight", await waitFor(`/Page 2/.test(document.querySelector("#ask-passage h2")?.innerText ?? "") && /vacation days/.test(document.querySelector("#ask-passage mark.hit")?.innerText ?? "")`));
  await k.screenshot(join(SHOTS, "askdoc.png"));
  await setText("#ask-input", "Who won the football world cup?");
  await click("#ask-go");
  check("A question the document can't answer says so plainly (no citations)", await waitFor(`document.querySelectorAll("[data-a]").length === 2 && !document.querySelector("#ask-stop") && document.querySelectorAll("[data-a]")[1].dataset.notfound === "true" && /couldn't find that/.test(document.querySelectorAll("[data-a]")[1].innerText) && !document.querySelectorAll("[data-a]")[1].querySelector(".cite")`));
  check("History is sent with the follow-up", chats(B).at(-1).body.messages.some((m) => m.role === "assistant" && /vacation days/.test(m.content)));

  // ---------------------------------------------------------------- embeddings ON
  await useServer(A.base);
  await click("#ask-retrieval button:first-child");
  await ev(`(() => { const s = window.__kit.state; s.nav.view = "home"; return 1; })()`);
  await openTool("ask-document");
  check("The session survives leaving and re-opening the tool", await waitFor(`document.querySelectorAll("[data-a]").length === 2 && !!document.querySelector("[data-doc]")`));
  const e0 = A.seen.filter((s) => s.path === "/v1/embeddings").length;
  await setText("#ask-input", "vacation days for employees?");
  await click("#ask-go");
  const noteOk = await waitFor(`/Embeddings from the server/.test(document.querySelector("[data-index-note]")?.innerText ?? "")`);
  for (let i = 0; i < 50 && A.seen.filter((s) => s.path === "/v1/embeddings").length <= e0; i++) await sleep(100);
  check("With embeddings available the index uses them (and the question is embedded)", noteOk && A.seen.filter((s) => s.path === "/v1/embeddings").length > e0, await ev(`document.querySelector("#askdoc").innerText.slice(0, 600)`));
  check("The embeddings answer cites too", await waitFor(`!document.querySelector("#ask-stop") && document.querySelectorAll("[data-a]").length === 3 && /vacation days/.test(document.querySelectorAll("[data-a]")[2].innerText) && !!document.querySelectorAll("[data-a]")[2].querySelector(".cite")`));
  // Keywords only: no more embedding calls for passages
  await click("#ask-retrieval button:last-child");
  const e1 = A.seen.filter((s) => s.path === "/v1/embeddings").length;
  await setText("#ask-input", "What about vacation?");
  await click("#ask-go");
  check("“Keywords only” never calls /v1/embeddings", await waitFor(`!document.querySelector("#ask-stop") && document.querySelectorAll("[data-a]").length === 4 && /keyword search/i.test(document.querySelector("[data-index-note]")?.innerText ?? "")`) && A.seen.filter((s) => s.path === "/v1/embeddings").length === e1);
  await click("#ask-retrieval button:first-child");

  // keep the session
  await click("#ask-keep");
  await waitFor(`localStorage.getItem("kit.askdoc.session.v1")`);
  const saved = await ev(`JSON.parse(localStorage.getItem("kit.askdoc.session.v1") ?? "null")`);
  check("“Keep” stores the file paths and chat", saved && saved.paths.length === 1 && saved.chat.length === 4, J(saved)?.slice(0, 200));
  await click("#ask-keep");
  await waitFor(`localStorage.getItem("kit.askdoc.session.v1") === null`);
  check("Turning it off deletes the saved copy", (await ev(`localStorage.getItem("kit.askdoc.session.v1")`)) === null);

  // no server for ask
  await useServer(deadBase);
  await setText("#ask-input", "vacation?");
  await click("#ask-go");
  check("Ask with no server: explained with start instructions, question kept in the box", await waitFor(`!!document.querySelector("[data-ai-error]") && /Ollama/.test(document.querySelector(".aistat").innerText) && document.querySelector("#ask-input").value === "vacation?"`));
  await k.screenshot(join(SHOTS, "askdoc-noserver.png"));
} catch (e) {
  console.log("ERROR", e.stack ?? e);
  results.push(false);
} finally {
  await ev(`(() => { const s = window.__kit.state; Object.assign(s.settings.ai, JSON.parse(${J(savedAi)})); s.saveSettings(); const ls = ${savedLs}; ${J(LS)}.forEach((k, i) => ls[i] === null ? localStorage.removeItem(k) : localStorage.setItem(k, ls[i])); s.nav.view = "home"; return 1; })()`).catch(() => {});
  await ev(`window.__kit.ai.client.applyServers()`).catch(() => {});
  await restoreSettings(k, prev);
  k.close();
  await Promise.all([A.close(), B.close()]);
}
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
