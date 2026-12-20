// Unit tests for the Translator (DeepL client, subtitle/Markdown round trips, batching, errors) against scripts/mock-deepl.mjs.
// Run: node scripts/unit/deepl.test.ts
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiError, type HttpReq, type Transport } from "../../src/lib/ai.ts";
import { Deepl, deeplCfg, deeplError, deeplErrorText, estimateDocChars, glossaryFits, parseTsv, splitPlain, parseGlossaries, type DeeplIo } from "../../src/lib/deepl.ts";
import { applyPlan, assemble, batchTexts, billable, plan, protect, restore, type Skeleton } from "../../src/lib/translate-core.ts";
import { skeletonAss, skeletonCues, subFormat, tokenFor, withLang } from "../../src/lib/subtitles-translate.ts";
import { MD_TOKEN, TXT_TOKEN, skeletonMd, skeletonTxt } from "../../src/lib/texttranslate.ts";
// @ts-expect-error plain JS helper
import { KEY, shout, startDeepl } from "../mock-deepl.mjs";

let n = 0;
const t = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);
const tests: [string, () => void | Promise<void>][] = [];

// ---------------------------------------------------------------- helpers
/** Run a skeleton through the plan/translate/assemble pipeline with a fake translator. */
function through(sk: Skeleton, re: RegExp, tr: (xml: string) => string) {
  const pl = plan(sk.units, re);
  const { units, repaired } = applyPlan(pl, pl.unique.map(tr));
  return { text: assemble(sk, units), repaired, plan: pl };
}
const identity = (x: string) => x;

// ---------------------------------------------------------------- SRT / VTT / ASS
const SRT = "1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>Hello there,</i> my friend.\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\n{\\an8}First line\r\nsecond line &amp; more\r\n\r\n3\r\n00:00:07,000 --> 00:00:08,000\r\n♪♪\r\n\r\n4\r\n00:00:09,000 --> 00:00:10,000\r\nHello there, my friend.\r\n";
const VTT = "WEBVTT - demo\n\nNOTE this is a comment\nwith two lines\n\nSTYLE\n::cue { color: red }\n\nintro\n00:00:01.000 --> 00:00:03.500 align:start position:0%\n<v Roger>Good <c.yellow>morning</c>, everyone.</v>\n\n00:00:04.000 --> 00:00:06.000\nWord <00:00:04.500>by <00:00:05.000>word\n";
const ASS = "[Script Info]\nTitle: Demo, with comma\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an8\\i1}Hello, {\\b1}world{\\b0}!\\NSecond line\nComment: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,Not translated, keep\nDialogue: 0,0:00:05.00,0:00:06.00,Default,Bob,0,0,0,,{\\p1}m 0 0 l 100 0 100 100{\\p0}\nDialogue: 1,0:00:07.00,0:00:09.00,Default,,0,0,0,fx,Well, that's it\\h\\hnow.\n";

t("SRT: identity round trip is byte exact (CRLF, tags, music-only cue)", () => {
  const sk = skeletonCues(SRT);
  assert.equal(sk.units.length, 4);
  const r = through(sk, tokenFor("srt"), identity);
  assert.equal(r.text, SRT);
  assert.equal(assemble(sk, sk.units), SRT);
});

t("SRT: translation changes only the words; numbers, timings, tags and breaks stay", () => {
  const r = through(skeletonCues(SRT), tokenFor("srt"), shout);
  assert.equal(r.repaired, 0);
  assert.equal(r.text, "1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>HELLO THERE,</i> MY FRIEND.\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\n{\\an8}FIRST LINE\r\nSECOND LINE &amp; MORE\r\n\r\n3\r\n00:00:07,000 --> 00:00:08,000\r\n♪♪\r\n\r\n4\r\n00:00:09,000 --> 00:00:10,000\r\nHELLO THERE, MY FRIEND.\r\n");
  const times = (s: string) => s.match(/\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}/g);
  assert.deepEqual(times(r.text), times(SRT));
});

t("SRT: identical lines are sent once; the music cue is not sent; tags are free", () => {
  const pl = plan(skeletonCues(SRT).units, tokenFor("srt"));
  assert.equal(pl.items.length, 4);
  assert.ok(!pl.unique.some((u) => u.includes("♪")));
  // cue 1 and cue 4 differ by the </i> tag inside, so both are sent; cue 3 (music) is not
  assert.equal(pl.unique.length, 3);
  assert.equal(pl.chars, 23 + 27 + 23);
  const dup = plan(["Same line", "Same line", "Other"], tokenFor("srt"));
  assert.deepEqual(dup.unique, ["Same line", "Other"]);
  assert.deepEqual(dup.map, [0, 0, 1]);
  assert.equal(billable('<x i="0"/>Hello <x i="1"/>there &amp; co'), "Hello there & co".length);
});

t("SRT: a translation that moves or drops a tag is repaired and reported", () => {
  const sk = skeletonCues("1\n00:00:01,000 --> 00:00:02,000\nMy <b>very</b> good <i>friend</i>\n");
  const dropped = through(sk, tokenFor("srt"), () => "MON TRÈS BON AMI");
  assert.equal(dropped.repaired, 1);
  assert.equal(dropped.text, "1\n00:00:01,000 --> 00:00:02,000\nMON TRÈS BON AMI<b></b><i></i>\n");
  const dup = through(sk, tokenFor("srt"), () => '<x i="0"/>A<x i="0"/>B<x i="1"/><x i="9"/>');
  assert.equal(dup.repaired, 1);
  assert.equal(dup.text, "1\n00:00:01,000 --> 00:00:02,000\n<b>AB</b><i></i>\n");
});

t("VTT: header, NOTE, STYLE, identifiers, cue settings, voice/class/timestamp tags survive", () => {
  const sk = skeletonCues(VTT);
  assert.equal(sk.units.length, 2);
  assert.equal(through(sk, tokenFor("vtt"), identity).text, VTT);
  const r = through(sk, tokenFor("vtt"), shout);
  assert.ok(r.text.startsWith("WEBVTT - demo\n\nNOTE this is a comment\nwith two lines\n\nSTYLE\n::cue { color: red }\n\nintro\n00:00:01.000 --> 00:00:03.500 align:start position:0%\n"));
  assert.ok(r.text.includes("<v Roger>GOOD <c.yellow>MORNING</c>, EVERYONE.</v>"));
  assert.ok(r.text.includes("WORD <00:00:04.500>BY <00:00:05.000>WORD"));
});

t("ASS: only Dialogue text is a unit; styles, Comment lines, drawing commands, override tags, \\N and \\h stay", () => {
  const sk = skeletonAss(ASS);
  assert.deepEqual(sk.units, ["{\\an8\\i1}Hello, {\\b1}world{\\b0}!\\NSecond line", "Well, that's it\\h\\hnow."]);
  assert.equal(through(sk, tokenFor("ass"), identity).text, ASS);
  const r = through(sk, tokenFor("ass"), shout);
  assert.equal(r.repaired, 0);
  const lines = r.text.split("\n");
  assert.equal(lines[9], "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an8\\i1}HELLO, {\\b1}WORLD{\\b0}!\\NSECOND LINE");
  assert.equal(lines[10], "Comment: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,Not translated, keep");
  assert.equal(lines[11], "Dialogue: 0,0:00:05.00,0:00:06.00,Default,Bob,0,0,0,,{\\p1}m 0 0 l 100 0 100 100{\\p0}");
  assert.equal(lines[12], "Dialogue: 1,0:00:07.00,0:00:09.00,Default,,0,0,0,fx,WELL, THAT'S IT\\h\\hNOW.");
  assert.equal(lines.slice(0, 9).join("\n"), ASS.split("\n").slice(0, 9).join("\n"));
});

t("ASS with CRLF line endings round-trips", () => {
  const crlf = ASS.replace(/\n/g, "\r\n");
  assert.equal(through(skeletonAss(crlf), tokenFor("ass"), identity).text, crlf);
});

t("subtitle names", () => {
  assert.equal(subFormat("a.SRT"), "srt");
  assert.equal(subFormat("a.ssa"), "ass");
  assert.equal(subFormat("a.txt", "WEBVTT\n"), "vtt");
  assert.equal(subFormat("a.txt", "hi"), null);
  assert.equal(withLang("Movie.2020.srt", "DE"), "Movie.2020.de.srt");
  assert.equal(withLang("noext", "PT-BR"), "noext.pt-br");
});

// ---------------------------------------------------------------- Markdown / TXT
const MD = "---\ntitle: A post, with: colons\n---\n\n# Heading with `code` and *emphasis*\n\nSome text with a [link](https://example.com/a_b?x=1) and\na second line, see https://example.org/path_(x) too.\n\n- item one **bold**\n- [x] done item\n  continued here\n\n1. first\n2. second\n\n> quoted text\n> more quote\n\n```js\nconst x = \"do not translate\";\n```\n\n    indented code stays\n\n| Name | Value |\n|------|-------|\n| Cat  | `a|b` |\n\n***\n\n[ref]: https://example.com/ref\nLast line, snake_case_name and \\* star.\n";

t("Markdown: identity round trip is exact", () => {
  const sk = skeletonMd(MD);
  assert.equal(through(sk, MD_TOKEN, identity).text, MD);
  assert.equal(assemble(sk, sk.units), MD);
});

t("Markdown: code, front matter, URLs, link targets, table structure and markers are protected", () => {
  const r = through(skeletonMd(MD), MD_TOKEN, shout);
  assert.equal(r.repaired, 0);
  const out = r.text;
  assert.ok(out.startsWith("---\ntitle: A post, with: colons\n---\n\n# HEADING WITH `code` AND *EMPHASIS*\n"));
  assert.ok(out.includes("SOME TEXT WITH A [LINK](https://example.com/a_b?x=1) AND\nA SECOND LINE, SEE https://example.org/path_(x) TOO.\n"));
  assert.ok(out.includes("- ITEM ONE **BOLD**\n- [x] DONE ITEM\n  CONTINUED HERE\n"));
  assert.ok(out.includes("1. FIRST\n2. SECOND\n"));
  assert.ok(out.includes("> QUOTED TEXT\n> MORE QUOTE\n"));
  assert.ok(out.includes('```js\nconst x = "do not translate";\n```\n'));
  assert.ok(out.includes("    indented code stays\n"));
  assert.ok(out.includes("| NAME | VALUE |\n|------|-------|\n| CAT  | `a|b` |\n"));
  assert.ok(out.includes("***\n\n[ref]: https://example.com/ref\nLAST LINE, SNAKE_CASE_NAME AND \\* STAR.\n"));
});

t("Markdown: nothing protected is ever sent to DeepL", () => {
  const sent = plan(skeletonMd(MD).units, MD_TOKEN).unique.join("\n");
  for (const s of ["example.com", "do not translate", "indented code", "title:", "a|b", "ref]"]) assert.ok(!sent.includes(s), s);
});

t("TXT: paragraphs are units, blank lines and line breaks are kept, URLs protected", () => {
  const TXT = "First paragraph\nover two lines.\n\n\nSecond: see https://example.com/x for mail me@example.org\n";
  const sk = skeletonTxt(TXT);
  assert.equal(sk.units.length, 2);
  assert.equal(through(sk, TXT_TOKEN, identity).text, TXT);
  assert.equal(through(sk, TXT_TOKEN, shout).text, "FIRST PARAGRAPH\nOVER TWO LINES.\n\n\nSECOND: SEE https://example.com/x FOR MAIL me@example.org\n");
});

t("placeholders: lead/trail tokens and spaces never leave the PC; entities and < > survive", () => {
  const p = protect("  {\\an8}Hi <there> & you{\\i0} ", tokenFor("ass"));
  assert.equal(p.lead, "  {\\an8}");
  assert.equal(p.trail, "{\\i0} ");
  assert.equal(p.xml, "Hi &lt;there&gt; &amp; you");
  assert.equal(restore(p, "SALUT &lt;LÀ&gt; &amp; TOI").text, "  {\\an8}SALUT <LÀ> & TOI{\\i0} ");
});

// ---------------------------------------------------------------- batching & counting
t("batching: at most 50 texts and 120 kB of JSON per request, order kept", () => {
  const b = batchTexts(Array.from({ length: 120 }, (_, i) => `t${i}`));
  assert.deepEqual(b.map((x) => x.length), [50, 50, 20]);
  assert.deepEqual(b.flat(), Array.from({ length: 120 }, (_, i) => i));
  const big = batchTexts(Array.from({ length: 10 }, () => "x".repeat(30_000)));
  assert.ok(big.every((x) => x.length <= 4));
  assert.equal(big.length, 4);
  assert.throws(() => batchTexts(["é".repeat(70_000)]), /128 KiB/);
  assert.equal(new TextEncoder().encode(JSON.stringify(["é".repeat(59_000)])).length > 100_000, true);
  assert.deepEqual(batchTexts([]), []);
});

t("splitPlain keeps small text whole and splits long text at line breaks", () => {
  assert.deepEqual(splitPlain("a\nb"), ["a\nb"]);
  const line = "x".repeat(40_000);
  const parts = splitPlain([line, line, line].join("\n"));
  assert.equal(parts.length, 2);
  assert.equal(parts.join("\n"), [line, line, line].join("\n"));
});

t("character counting: code points, tags free, estimate has the 50,000 minimum", () => {
  assert.equal(billable("a😀b"), 3);
  assert.equal(billable('x<x i="1"/>y&lt;'), 3);
  assert.deepEqual(estimateDocChars("docx", 10_000), { chars: 12_000, billed: 50_000 });
  assert.equal(estimateDocChars("pdf", 1_000_000).billed, 1_500_000);
});

t("TSV glossaries", () => {
  assert.deepEqual(parseTsv("cat\tKatze\n\ndog\tHund\r\n").entries, [["cat", "Katze"], ["dog", "Hund"]]);
  assert.deepEqual(parseTsv("a\tb\nbroken line\nx\ty\tz\n\t b").bad, [2, 3, 4]);
  const g = parseGlossaries(JSON.stringify({ glossaries: [{ glossary_id: "1", name: "N", source_lang: "en", target_lang: "de", entry_count: 2, ready: true }, { nope: 1 }] }))[0];
  assert.equal(g.target, "DE");
  assert.ok(glossaryFits(g, "DE", "EN"));
  assert.ok(!glossaryFits(g, "FR"));
  assert.ok(glossaryFits({ ...g, target: "EN", source: "DE" }, "EN-US"));
});

// ---------------------------------------------------------------- error mapping
t("error mapping", () => {
  assert.equal(deeplError(403, "{}").code, "auth");
  assert.match(deeplError(403, "{}", "pro").message, /Pro/);
  assert.match(deeplError(456, "{}").message, /quota/i);
  assert.equal(deeplError(456, "{}").status, 456);
  assert.match(deeplError(429, "{}").message, /too many requests/i);
  assert.match(deeplError(529, "{}").message, /too many requests/i);
  assert.match(deeplError(400, '{"message":"Value for \'target_lang\' not supported."}').message, /target_lang/);
  assert.match(deeplError(503, "").message, /problem on its side/);
  assert.match(deeplErrorText(new AiError("offline", "x")), /No internet/);
  assert.match(deeplErrorText(new AiError("nokey", "x")), /Settings → AI/);
});

// ---------------------------------------------------------------- client against the mock server
const mock = await startDeepl();
const secrets: Record<string, string> = { deepl: KEY, "deepl-bad": "x" };
async function go(r: HttpReq) {
  const headers: Record<string, string> = { "content-type": "application/json", ...(r.headers ?? {}) };
  if (r.key) headers[r.key.header] = r.key.prefix + (secrets[r.key.key] ?? "");
  let res: Response;
  try {
    res = await fetch(r.url, { method: r.method, headers, body: r.body === undefined ? undefined : JSON.stringify(r.body), signal: r.signal ?? AbortSignal.timeout(5000) });
  } catch (e) {
    throw new AiError("unreachable", String(e));
  }
  return { status: res.status, body: await res.text() };
}
const tp: Transport = { request: go, stream: () => Promise.reject(new Error("no")) };
const slept: number[] = [];
const dir = mkdtempSync(join(tmpdir(), "kit-deepl-"));
const io: DeeplIo = {
  tp,
  sleep: async (ms) => void slept.push(ms),
  async form(o) {
    const bytes = readFileSync(o.file.path);
    const b = "----t";
    let body = "";
    for (const [k, v] of Object.entries(o.fields)) body += `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
    body += `--${b}\r\nContent-Disposition: form-data; name="${o.file.field}"; filename="f.docx"\r\nContent-Type: ${o.file.mime}\r\n\r\n${bytes.toString("latin1")}\r\n--${b}--\r\n`;
    const res = await fetch(o.url, { method: "POST", headers: { authorization: o.key.prefix + secrets[o.key.key], "content-type": `multipart/form-data; boundary=${b}` }, body: Buffer.from(body, "latin1") });
    return { status: res.status, body: await res.text() };
  },
  async fetchFile(o) {
    const res = await fetch(o.url, { method: o.method, headers: { authorization: o.key.prefix + secrets[o.key.key], "content-type": "application/json" }, body: JSON.stringify(o.body) });
    if (res.status >= 400) throw new AiError("http", `${res.status} ${await res.text()}`);
    const b = Buffer.from(await res.arrayBuffer());
    writeFileSync(o.dest, b);
    return b.length;
  },
};
const client = new Deepl(io, deeplCfg("free", { base: mock.url }));

t("client: usage, languages with formality flag", async () => {
  assert.deepEqual(await client.usage(), { used: 1234, limit: 500000 });
  const l = await client.languages("target");
  assert.equal(l.find((x) => x.code === "DE")?.formality, true);
  assert.equal(l.find((x) => x.code === "EN-US")?.formality, false);
});

t("client: 130 texts go out as 3 requests with xml tag handling; answers keep their order; detected language", async () => {
  mock.seen.length = 0;
  const texts = Array.from({ length: 130 }, (_, i) => (i === 7 ? 'ich bin <x i="0"/>da' : `text ${i}`));
  const prog: number[] = [];
  const r = await client.translate(texts, { target: "FR", tags: "xml", onProgress: (d) => prog.push(d) });
  assert.equal(r.requests, 3);
  assert.deepEqual(prog, [50, 100, 130]);
  assert.equal(r.texts[0], "TEXT 0");
  assert.equal(r.texts[129], "TEXT 129");
  assert.equal(r.texts[7], 'ICH BIN <x i="0"/>DA');
  assert.equal(r.detected[7], "DE");
  const posts = mock.seen.filter((s: { path: string }) => s.path === "/v2/translate");
  assert.equal(posts.length, 3);
  assert.deepEqual(posts[0].body.non_splitting_tags, ["x"]);
  assert.equal(posts[0].body.tag_handling, "xml");
  assert.ok(posts.every((p: { auth: string }) => p.auth === `DeepL-Auth-Key ${KEY}`));
});

t("client: formality and glossary are sent; plain mode preserves formatting", async () => {
  const g = await client.createGlossary("Pets", "EN", "DE", [["cat", "Katze"]]);
  assert.equal(g.target, "DE");
  const r = await client.translate(["my cat"], { target: "DE", formality: "more", glossaryId: g.id, source: "EN" });
  assert.equal(r.texts[0], "MY Katze (SIE)");
  const last = mock.seen[mock.seen.length - 1];
  assert.equal(last.body.formality, "prefer_more");
  assert.equal(last.body.preserve_formatting, true);
  assert.equal(last.body.source_lang, "EN");
});

t("client: glossary list, entries, delete", async () => {
  const list = await client.glossaries();
  assert.ok(list.some((x) => x.name === "Pets" && x.entries === 1));
  const id = list.find((x) => x.name === "Pets")!.id;
  assert.equal(await client.glossaryEntries(id), "cat\tKatze");
  await client.deleteGlossary(id);
  assert.ok(!(await client.glossaries()).some((x) => x.id === id));
  await assert.rejects(() => client.deleteGlossary(id), /could not find/);
});

t("client: 429 is retried with backoff (1 s, 2 s), then succeeds", async () => {
  mock.state.rate429 = 2;
  slept.length = 0;
  const retries: number[] = [];
  const r = await client.translate(["ok"], { target: "DE", onRetry: (a) => retries.push(a) });
  assert.equal(r.texts[0], "OK");
  assert.deepEqual(slept, [1000, 2000]);
  assert.deepEqual(retries, [1, 2]);
});

t("client: persistent 429 gives up after the backoff list with a clear message", async () => {
  mock.state.rate429 = 99;
  slept.length = 0;
  await assert.rejects(() => client.translate(["x"], { target: "DE" }), (e: AiError) => e.status === 429 && /too many requests/i.test(e.message));
  assert.deepEqual(slept, [1000, 2000, 4000, 8000, 16000]);
  mock.state.rate429 = 0;
});

t("client: 456 quota and 403 wrong key", async () => {
  mock.state.status456 = true;
  await assert.rejects(() => client.translate(["x"], { target: "DE" }), (e: AiError) => e.status === 456 && /quota/i.test(e.message));
  mock.state.status456 = false;
  mock.state.status403 = true;
  await assert.rejects(() => client.translate(["x"], { target: "DE" }), (e: AiError) => e.code === "auth" && e.status === 403);
  await assert.rejects(() => client.usage(), (e: AiError) => e.code === "auth");
  mock.state.status403 = false;
  const bad = new Deepl(io, deeplCfg("free", { base: mock.url, key: "deepl-bad" }));
  await assert.rejects(() => bad.usage(), (e: AiError) => e.code === "auth");
});

t("client: no server → unreachable (no internet)", async () => {
  const dead = new Deepl(io, deeplCfg("free", { base: "http://127.0.0.1:1" }));
  await assert.rejects(() => dead.translate(["x"], { target: "DE" }), (e: AiError) => e.code === "unreachable");
});

t("client: cancel before sending", async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => client.translate(["x"], { target: "DE", signal: ac.signal }), (e: AiError) => e.code === "cancelled");
});

t("client: document upload, poll, download", async () => {
  const src = join(dir, "in.docx");
  writeFileSync(src, Buffer.from([0x50, 0x4b, 3, 4, 0xff, 0x00, 0x80, 65, 66]));
  const dest = join(dir, "out.docx");
  const states: string[] = [];
  const r = await client.translateDocument(src, dest, { target: "FR", onStatus: (s) => states.push(s.status) });
  assert.deepEqual(states, ["uploading", "queued", "translating", "done", "downloading"]);
  assert.equal(r.billed, 50000);
  const out = readFileSync(dest);
  assert.equal(out.subarray(0, 5).toString(), "[FR] ");
  assert.deepEqual([...out.subarray(5)], [0x50, 0x4b, 3, 4, 0xff, 0x00, 0x80, 65, 66]);
  await assert.rejects(() => client.uploadDocument(join(dir, "x.exe"), { target: "DE" }), /not one of them/);
});

t("client: a document error from DeepL is reported", async () => {
  mock.state.docError = "File is corrupt";
  const src = join(dir, "bad.docx");
  writeFileSync(src, "x");
  await assert.rejects(() => client.translateDocument(src, join(dir, "bad-out.docx"), { target: "DE" }), /File is corrupt/);
  mock.state.docError = "";
});

for (const [name, fn] of tests) {
  try {
    await fn();
    n++;
    console.log(`PASS  ${name}`);
  } catch (e) {
    console.log(`FAIL  ${name}\n${e instanceof Error ? e.stack : e}`);
    process.exitCode = 1;
  }
}
await mock.close();
console.log(`${n}/${tests.length} passed`);
