// Unit tests for Ask a Document: text extraction, BM25, retrieval with/without embeddings, prompts, citations, "not in the document", no server.
// Run: node scripts/unit/askdoc.test.ts
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { AiError, Provider, estimateTokens, type HttpReq, type Transport } from "../../src/lib/ai.ts";
import { Bm25, tokenize } from "../../src/lib/bm25.ts";
import { blockSections, docxSections, markdownSections, pageSections, subtitleText, textSections, type DocText } from "../../src/lib/doctext.ts";
import { Index, NOT_FOUND, buildPassages, citedNumbers, cutRanges, isNotFound, planAsk, searchQuery, splitCitations } from "../../src/lib/retrieval.ts";
import { parseSession, serializeSession } from "../../src/lib/asksession.ts";
import { startMock } from "../mock-llm.mjs";

async function go(r: HttpReq, onText?: (s: string) => void) {
  let res: Response;
  try {
    res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body === undefined ? undefined : JSON.stringify(r.body), signal: r.signal ?? AbortSignal.timeout(r.timeoutMs ?? 5000) });
  } catch (e) {
    throw new AiError("unreachable", String(e));
  }
  if (!onText || res.status >= 400) return { status: res.status, body: await res.text() };
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onText(dec.decode(value, { stream: true }));
  }
  return { status: res.status, body: "" };
}
const tp: Transport = { request: (r) => go(r), stream: (r, f) => go(r, f) };
const prov = (base: string) => new Provider({ api: "openai", baseUrl: base, who: "mock" }, tp);

// ---------------------------------------------------------------- extraction
{
  const md = markdownSections("Intro line\n\n# Setup\nInstall it.\n\n```\n# not a heading\n```\n\n## Usage\nRun it.");
  assert.deepEqual(md.map((s) => s.label), ["Beginning", "Setup", "Usage"]);
  assert.match(md[1].text, /# not a heading/);
  assert.equal(markdownSections("just text\n\nmore text")[0].label, "Text");
  assert.equal(subtitleText("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\n<i>Hello</i> there\n\n2\n00:00:03,000 --> 00:00:04,000\nBye"), "Hello there\nBye");
  const long = Array.from({ length: 40 }, (_, i) => `Paragraph number ${i} `.repeat(20)).join("\n\n");
  const blocks = blockSections(long);
  assert.ok(blocks.length > 3 && blocks[0].label === "Part 1" && blocks.every((b) => b.text.length < 4500));
  assert.deepEqual(pageSections(["one", "  ", "three"]).map((s) => [s.label, s.page]), [["Page 1", 1], ["Page 3", 3]]);
  assert.equal((await textSections("srt", "1\n00:00:01,000 --> 00:00:02,000\nHi\n"))[0].text, "Hi");
}

// a real .docx container (zip with a deflated and a stored entry), headings and entities
function zip(files: Record<string, string>, deflate: boolean): Uint8Array {
  const parts: Buffer[] = [];
  const cd: Buffer[] = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content);
    const data = deflate ? deflateRawSync(raw) : raw;
    const nm = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(deflate ? 8 : 0, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    parts.push(lh, nm, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(deflate ? 8 : 0, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    cd.push(ch, nm);
    off += 30 + nm.length + data.length;
  }
  const cdBuf = Buffer.concat(cd);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, end]));
}
{
  const p = (style: string, t: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const xml = `<w:document><w:body>${p("", "Preface &amp; thanks")}${p("Heading1", "Budget")}${p("", "Costs rose 5 &lt; 10%.")}<w:p><w:r><w:t>A</w:t></w:r><w:r><w:tab/><w:t>B</w:t></w:r></w:p>${p("Heading2", "Plan")}${p("", "Build it.")}</w:body></w:document>`;
  for (const deflate of [true, false]) {
    const secs = await docxSections(zip({ "[Content_Types].xml": "<x/>", "word/document.xml": xml }, deflate));
    assert.deepEqual(secs.map((s) => s.label), ["Beginning", "Budget", "Plan"]);
    assert.equal(secs[0].text, "Preface & thanks");
    assert.match(secs[1].text, /Costs rose 5 < 10%\.\s+A\tB/);
  }
  await assert.rejects(docxSections(new Uint8Array([1, 2, 3, 4])), /not a Word/);
  await assert.rejects(docxSections(zip({ "x.txt": "a" }, false)), /not a Word/);
}

// ---------------------------------------------------------------- passages
const docs: DocText[] = [
  { name: "report.pdf", kind: "pdf", sections: pageSections(["The quarterly revenue grew by twelve percent thanks to the new subscription plan.", "Employees receive twenty-five vacation days and may work remotely on Fridays.", "The warehouse in Hamburg ships parcels within two days. Returns are accepted for thirty days."]) },
  { name: "notes.md", kind: "md", sections: markdownSections("# Recipe\nMix flour, sugar and eggs. Bake the cake for forty minutes.\n\n# Travel\nThe train to Berlin leaves at nine.") },
];
{
  const text = Array.from({ length: 60 }, (_, i) => `Sentence ${i} is here.`).join(" ") + "\n\n" + "Last paragraph.";
  const ranges = cutRanges(text, 200);
  assert.ok(ranges.length > 5);
  assert.ok(ranges.every(([a, b]) => b - a <= 200 && b > a));
  assert.equal(ranges.map(([a, b]) => text.slice(a, b)).join(" ").replace(/\s+/g, " "), text.replace(/\s+/g, " "), "nothing is lost");
  const ps = buildPassages(docs, 200);
  assert.ok(ps.every((p) => docs[p.doc].sections[p.section].text.slice(p.start, p.end) === p.text), "offsets point at the passage inside its page");
  assert.equal(ps.find((p) => /Hamburg/.test(p.text))?.page, 3);
}

// ---------------------------------------------------------------- BM25
{
  assert.deepEqual(tokenize("The Running of the dogs"), ["runn", "dog"].map((x) => (x === "runn" ? tokenize("running")[0] : x)));
  assert.equal(tokenize("files")[0], tokenize("file")[0]);
  const b = new Bm25(docs.flatMap((d) => d.sections.map((s) => s.text)));
  const top = (q: string) => b.search(q, 3)[0]?.index;
  assert.equal(top("how many vacation days do employees get"), 1);
  assert.equal(top("revenue growth subscription"), 0);
  assert.equal(top("baking a cake"), 3);
  assert.equal(top("train to Berlin"), 4);
  assert.deepEqual(b.search("quantum chromodynamics", 3), [], "no shared word, no hit");
  assert.ok(b.search("days", 5).length >= 2 && b.search("days", 1).length === 1);
}

// ---------------------------------------------------------------- retrieval: embeddings off → BM25; on → vectors; cache; forced keywords
{
  const passages = buildPassages(docs, 400);
  const off = await startMock({ embeddings: false });
  const idx = await Index.build(passages, { provider: prov(off.base), embedModel: "m", prefer: "auto" });
  assert.equal(idx.mode, "keywords");
  assert.match(idx.note, /no embeddings for “m”/);
  assert.match((await idx.search("vacation days", 2))[0].text, /vacation/);
  await off.close();

  const on = await startMock({ embeddings: true });
  const cache = new Map<string, number[]>();
  const e = await Index.build(passages, { provider: prov(on.base), embedModel: "emb", prefer: "auto", cache });
  assert.equal(e.mode, "embeddings");
  const calls = () => on.seen.filter((s: { path: string }) => s.path === "/v1/embeddings").length;
  const hit = await e.search("vacation vacation days", 1);
  assert.ok(hit.length === 1);
  const n1 = calls();
  await Index.build(passages, { provider: prov(on.base), embedModel: "emb", prefer: "auto", cache });
  assert.equal(calls(), n1, "a second build reuses the cached passage vectors");
  await Index.build(passages, { provider: prov(on.base), embedModel: "emb", prefer: "keywords", cache });
  const before = calls();
  const k = await Index.build(passages, { provider: prov(on.base), embedModel: "emb", prefer: "keywords", cache });
  assert.equal(calls(), before, "keywords-only never asks the server for embeddings");
  assert.equal(k.mode, "keywords");
  await on.close();

  // no embedding model set → keywords
  const noModel = await Index.build(passages, { prefer: "auto" });
  assert.equal(noModel.mode, "keywords");

  // server gone → a clear error, not a silent fallback
  const gone = await startMock({ embeddings: true });
  const base = gone.base;
  await gone.close();
  await assert.rejects(Index.build(passages, { provider: prov(base), embedModel: "emb", prefer: "auto" }), (er: unknown) => er instanceof AiError && er.code === "noserver");
}

// ---------------------------------------------------------------- prompt sizing
{
  const passages = Array.from({ length: 6 }, () => buildPassages(docs, 150)).flat();
  const ctx = 700;
  const plan = planAsk("What about vacation?", passages, [{ question: "Hi?", answer: "Hello [1]" }], ctx);
  const total = plan.messages.reduce((n, m) => n + estimateTokens(m.content), 0) + plan.answerTokens;
  assert.ok(total <= ctx, `prompt ${total} fits ${ctx}`);
  assert.ok(plan.used.length >= 1 && plan.used.length < passages.length && plan.dropped === passages.length - plan.used.length);
  assert.match(plan.messages.at(-1)!.content, /\[1\] \(report\.pdf, Page 1\)/);
  assert.ok(!plan.messages.some((m) => /Hello \[1\]/.test(m.content)), "citation markers are stripped from the history");
  const huge = planAsk("q", [{ ...passages[0], text: "word ".repeat(5000) }], [], 700);
  assert.equal(huge.used.length, 1, "one oversized passage is cut, not dropped");
  assert.ok(estimateTokens(huge.messages.at(-1)!.content) < 700);
  assert.equal(searchQuery("and in 2023?", [{ question: "What was the revenue?", answer: "x" }]), "What was the revenue? and in 2023?");
  assert.equal(searchQuery("What is the vacation policy for new employees?", [{ question: "a", answer: "b" }]), "What is the vacation policy for new employees?");
}

// ---------------------------------------------------------------- citations
{
  assert.deepEqual(splitCitations("Revenue grew [1] and days are 25 [2][3].", 3), [{ text: "Revenue grew " }, { cite: 1 }, { text: " and days are 25 " }, { cite: 2 }, { cite: 3 }, { text: "." }]);
  assert.deepEqual(splitCitations("Both [1, 2].", 2), [{ text: "Both " }, { cite: 1 }, { cite: 2 }, { text: "." }]);
  assert.deepEqual(splitCitations("An array a[7] and [0] and [4].", 3), [{ text: "An array a[7] and [0] and [4]." }], "numbers with no passage stay text");
  assert.deepEqual(citedNumbers("x [2] y [2][1]", 2), [1, 2]);
}

// ---------------------------------------------------------------- "not in the document", end to end with the mock model
{
  for (const a of [NOT_FOUND, "I could not find that in the documents.", "I couldn't find this in the passages", "The documents do not contain any information about that."]) assert.ok(isNotFound(a), a);
  for (const a of ["The revenue grew by twelve percent [1].", "You can find the policy on page 2 [1]."]) assert.ok(!isNotFound(a), a);

  const mock = await startMock({
    embeddings: false,
    // a model that follows the instructions: answers from the passages if they mention the topic, else the exact refusal
    reply: (b: { messages: { content: string }[] }) => {
      const user = b.messages.at(-1)!.content;
      return /vacation/i.test(user.split("Question:")[0]) ? "Employees get twenty-five vacation days [1]." : NOT_FOUND;
    },
  });
  const passages = buildPassages(docs, 400);
  const idx = await Index.build(passages, { provider: prov(mock.base), embedModel: "m", prefer: "keywords" });
  const ask = async (q: string) => {
    const plan = planAsk(q, await idx.search(q, 6), [], 4096);
    const r = await prov(mock.base).chat(plan.messages, { model: "m" });
    return { plan, text: r.text };
  };
  const yes = await ask("How many vacation days are there?");
  assert.ok(!isNotFound(yes.text));
  assert.deepEqual(citedNumbers(yes.text, yes.plan.used.length), [1]);
  assert.equal(yes.plan.used[0].page, 2, "[1] is the page that mentions vacation days");
  const no = await ask("Who won the football world cup?");
  assert.ok(isNotFound(no.text));
  assert.match(no.plan.messages.at(-1)!.content, /\(none found\)/, "no keyword match: the model is told there is nothing");
  assert.match(no.plan.messages[0].content, /reply exactly: "I couldn't find that in the documents\."/);
  await mock.close();
}

// ---------------------------------------------------------------- no server
{
  const mock = await startMock({});
  const base = mock.base;
  await mock.close();
  await assert.rejects(prov(base).chat([{ role: "user", content: "hi" }], { model: "m" }), (e: unknown) => e instanceof AiError && e.code === "noserver");
}

// ---------------------------------------------------------------- saved session
{
  const chat = [
    { id: 1, q: "q1", a: "a1 [1]", used: buildPassages(docs, 400).slice(0, 1), notFound: false },
    { id: 2, q: "q2", a: "partial", used: [], notFound: false, stopped: true },
  ];
  const s = parseSession(serializeSession(["C:\\a.pdf", "C:\\b.md"], chat));
  assert.deepEqual(s.paths, ["C:\\a.pdf", "C:\\b.md"]);
  assert.equal(s.chat.length, 1, "stopped answers are not kept");
  assert.equal(s.chat[0].used[0].docName, "report.pdf");
  for (const bad of [null, "", "{", "[1]", '{"paths":5,"chat":[{"q":1}]}']) assert.deepEqual(parseSession(bad), { paths: [], chat: [] });
}
console.log("askdoc.test.ts ok");
