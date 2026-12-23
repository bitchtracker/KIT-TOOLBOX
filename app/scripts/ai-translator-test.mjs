// Phase 4D section 4.4 Translator against `tauri dev` (CDP on 9333) and a local mock DeepL server (scripts/mock-deepl.mjs).
// Never touches api.deepl.com: the debug hooks window.__kitDeeplBase / __kitDeeplKey point the tool at the mock and at a
// throw-away Credential Manager entry ("selftest-deepl"); the real "deepl" key is never read or changed.
// Run: flock /tmp/kit-cdp.lock node scripts/ai-translator-test.mjs
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";
import { startDeepl, KEY } from "./mock-deepl.mjs";
import { join, resolve } from "node:path";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out");
const SHOTS = join(ROOT, "test", "shots", "phase4d");
mkdirSync(OUT, { recursive: true });
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };

const mock = await startDeepl();
const k = await connect();
const ev = k.evaluate;
const prev = await useTestSettings(k, OUT);
const savedAi = await ev(`JSON.stringify(window.__kit.state.settings.ai)`);
const savedLocal = await ev(`localStorage.getItem("kit.translator.v1")`);
const C = "window.__kit.ai.client";
const waitFor = async (expr, ms = 15000) => { const t = Date.now(); for (;;) { try { const v = await ev(expr); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(120); } };
const setVal = (sel, v) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); const proto = e.tagName === "SELECT" ? HTMLSelectElement.prototype : e.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event(e.tagName === "SELECT" ? "change" : "input", { bubbles: true })); return true; })()`);
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const val = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.value ?? null`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
const translates = async () => (await (await fetch(`${mock.url}/__seen`)).json()).filter((s) => s.path === "/v2/translate");
const set = (o) => fetch(`${mock.url}/__set`, { method: "POST", body: JSON.stringify(o) });
const outputs = (ext) => {
  const found = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); const s = statSync(p); if (s.isDirectory()) walk(p); else if (n.replace(/ \(\d+\)(?=\.[^.]+$)/, "").endsWith(ext) && s.mtimeMs > start) found.push([p, s.mtimeMs]); } };
  walk(OUT);
  return found.sort((a, b) => b[1] - a[1]).map((f) => f[0]);
};
const start = Date.now() - 1000;
const shot = (n) => k.screenshot(join(SHOTS, `${n}.png`));

try {
  await ev(`(async () => { await ${C}.removeKey("selftest-deepl"); window.__kitDeeplBase = ${JSON.stringify(mock.url)}; window.__kitDeeplKey = "selftest-deepl"; window.__kit.state.settings.ai.deeplPlan = "free"; localStorage.removeItem("kit.translator.v1"); window.__kit.state.openTool("translator"); return 1; })()`);

  // ---------------------------------------------------------------- no key
  check("No key: clear 'add your key' state with a Settings button", await waitFor(`!!document.querySelector("#tr-nokey") && /Add your DeepL key/.test(document.body.innerText)`));
  check("No key: nothing is sent", (await (await fetch(`${mock.url}/__seen`)).json()).length === 0);
  await click("#tr-open-settings");
  check("The button opens Settings → AI", await waitFor(`window.__kit.state.nav.view === "settings" && !!document.querySelector("#settings-ai")`));

  // ---------------------------------------------------------------- with key
  await ev(`(async () => { await ${C}.saveKey("selftest-deepl", ${JSON.stringify(KEY)}); window.__kit.state.openTool("translator"); return 1; })()`);
  check("Usage and plan in the header area", await waitFor(`/DeepL Free/.test(document.querySelector("#tr-usage")?.innerText ?? "") && /1,234 of 500,000 characters used/.test(document.querySelector("#tr-usage")?.innerText ?? "")`));
  check("Languages come from DeepL (mock has 6 targets)", await waitFor(`document.querySelectorAll("#tr-target option").length === 6`));
  await setVal("#tr-target", "EN-US");
  check("Formality hidden for a target without it", !(await ev(`!!document.querySelector("#tr-formality")`)));

  // ---------------------------------------------------------------- text mode
  await setVal("#tr-target", "DE"); // German supports formality
  check("Formality shown for German", await waitFor(`!!document.querySelector("#tr-formality")`));
  await click("#tr-formality .seg button:nth-child(1)");
  const before = (await translates()).length;
  await setVal("#tr-in", "H");
  await setVal("#tr-in", "He");
  await setVal("#tr-in", "Hello world");
  check("Live translate (debounced): one request for fast typing", await waitFor(`document.querySelector("#tr-out").value === "HELLO WORLD"`) && (await translates()).length === before + 1, `${(await translates()).length - before}`);
  check("Detected language shown", await waitFor(`/English \\(detected\\)/.test(document.querySelector("#tr-text").innerText)`));
  await click("#tr-formality .seg button:nth-child(2)");
  check("Formal is sent as prefer_more", await waitFor(`document.querySelector("#tr-out").value === "HELLO WORLD (SIE)"`) && (await translates()).at(-1).body.formality === "prefer_more");
  await shot("translator-text");
  const n1 = (await translates()).length;
  await setVal("#tr-in", "   ");
  await sleep(1200);
  check("Empty text: no request, output cleared", (await translates()).length === n1 && (await val("#tr-out")) === "");
  await setVal("#tr-target", "EN-US");
  await setVal("#tr-in", "ich bin hier");
  await waitFor(`document.querySelector("#tr-out").value.startsWith("ICH BIN HIER")`);
  check("German text is detected as German", await waitFor(`/German \\(detected\\)/.test(document.querySelector("#tr-text").innerText)`));
  await click("#tr-swap");
  check("Swap: target becomes the detected language, the translation becomes the text", await waitFor(`document.querySelector("#tr-target").value === "DE" && document.querySelector("#tr-source").value === "EN" && document.querySelector("#tr-in").value.startsWith("ICH BIN HIER")`));
  await setVal("#tr-source", "");
  await setVal("#tr-target", "EN-US");
  await click("#tr-live");
  await setVal("#tr-in", "manual mode");
  const n2 = (await translates()).length;
  await sleep(1200);
  check("Live off: nothing is sent until Translate is pressed", (await translates()).length === n2 && !!(await ev(`!!document.querySelector("#tr-go")`)));
  await click("#tr-go");
  check("Translate button works", await waitFor(`document.querySelector("#tr-out").value === "MANUAL MODE"`));
  await click("#tr-live");
  const bigText = "word ".repeat(1200);
  const n3 = (await translates()).length;
  await setVal("#tr-in", bigText);
  check("Large text: characters shown and nothing sent until confirmed", await waitFor(`/6,000 characters/.test(document.querySelector("#tr-confirm")?.innerText ?? "")`) && (await (async () => { await sleep(1200); return (await translates()).length === n3; })()));
  await click("#tr-go-big");
  check("Confirming sends it", await waitFor(`document.querySelector("#tr-out").value.startsWith("WORD WORD")`));
  await setVal("#tr-in", "");

  // ---------------------------------------------------------------- glossaries
  await click("#tr-tab-glossaries");
  check("Glossary list starts empty", await waitFor(`!!document.querySelector("#tr-no-glossaries")`));
  await setVal("#tr-g-name", "Pets");
  await setVal("#tr-g-source", "EN");
  await setVal("#tr-g-target", "DE");
  await setVal("#tr-g-tsv", "cat\tKatze\nbroken");
  check("Bad TSV line is flagged and Create stays disabled", await waitFor(`/Line 2/.test(document.querySelector("#tr-g-count").innerText) && document.querySelector("#tr-g-create").disabled`));
  await setVal("#tr-g-tsv", "cat\tKatze\ndog\tHund");
  check("Entry count shown", await waitFor(`/2 entries/.test(document.querySelector("#tr-g-count").innerText) && !document.querySelector("#tr-g-create").disabled`));
  await click("#tr-g-create");
  check("Glossary created and listed", await waitFor(`!!document.querySelector('#tr-glossary-list tr[data-name="Pets"]')`));
  await shot("translator-glossaries");
  await click("#tr-tab-text");
  await setVal("#tr-target", "DE");
  check("Glossary picker offers it for German", await waitFor(`[...document.querySelectorAll("#tr-glossary option")].some(o => o.textContent.startsWith("Pets"))`));
  await setVal("#tr-glossary", await ev(`[...document.querySelectorAll("#tr-glossary option")].find(o => o.textContent.startsWith("Pets")).value`));
  await setVal("#tr-in", "my cat");
  check("Glossary is applied (and fixes the source language)", await waitFor(`document.querySelector("#tr-out").value.startsWith("MY Katze")`) && (await translates()).at(-1).body.source_lang === "EN");
  await setVal("#tr-glossary", "");
  await setVal("#tr-in", "");
  await click("#tr-tab-glossaries");
  await click('#tr-glossary-list tr[data-name="Pets"] [data-del]');
  check("Delete asks twice", /Really delete/.test(await text('#tr-glossary-list tr[data-name="Pets"] [data-del]')));
  await click('#tr-glossary-list tr[data-name="Pets"] [data-del]');
  check("Glossary deleted", await waitFor(`!document.querySelector('#tr-glossary-list tr[data-name="Pets"]')`));
  await click("#tr-tab-text");

  // ---------------------------------------------------------------- files
  const fx = join(OUT, "translator-fixtures");
  mkdirSync(fx, { recursive: true });
  const SRT = "1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>Hello there,</i> my friend.\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\n{\\an8}First line\r\nsecond line\r\n";
  const ASS = "[Script Info]\nTitle: t\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an8\\i1}Hello, {\\b1}world{\\b0}!\\NSecond line\n";
  const MD = "# Title\n\nSome `code` and [link](https://example.com/x).\n\n```js\nlet x = 1;\n```\n";
  writeFileSync(join(fx, "movie.srt"), SRT);
  writeFileSync(join(fx, "movie.ass"), ASS);
  writeFileSync(join(fx, "readme.md"), MD);
  writeFileSync(join(fx, "report.docx"), Buffer.from([0x50, 0x4b, 3, 4, 0xff, 0x00, 0x80, 65, 66]));
  writeFileSync(join(fx, "huge.txt"), Array.from({ length: 900 }, (_, i) => `lorem ipsum ${i} dolor sit amet`).join("\n\n"));
  const paths = ["movie.srt", "movie.ass", "readme.md", "report.docx"].map((n) => join(fx, n));
  await setVal("#tr-target", "FR");
  await click("#tr-formality .seg button:nth-child(1)");
  await ev(`window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: ${JSON.stringify(paths)}, opts: { target: "FR" } } }))`);
  check("Hand-off (kit-drop) opens the Files tab and lists the files", await waitFor(`document.querySelectorAll("#tr-list tbody tr").length === 4`));
  check("Hand-off target language is applied", (await val("#tr-target")) === "FR");
  const total = await text("#tr-total");
  check("Characters shown before sending (documents estimated)", /characters to send/.test(total) && /estimated/.test(total) && /5\d,\d{3}|\d{2,3},\d{3}/.test(total), total);
  await shot("translator-files");
  const nf = (await translates()).length;
  await click("#tr-start");
  check("Documents are billed at least 50,000 characters, so the job asks first", await waitFor(`!!document.querySelector("#tr-confirm-files")`) && (await translates()).length === nf);
  await click("#tr-start");
  check("All four files finish", await waitFor(`document.querySelectorAll('#tr-list tr[data-status="done"]').length === 4`, 30000), await text("#tr-list"));
  const srtOut = outputs(".fr.srt")[0];
  const outSrt = srtOut ? readFileSync(srtOut, "utf8") : "";
  check("SRT: file name carries the language", !!srtOut && /movie\.fr( \(\d+\))?\.srt$/.test(srtOut), String(srtOut));
  check("SRT: timings, numbers, tags and breaks kept; only text changed", outSrt === "1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>HELLO THERE,</i> MY FRIEND.\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\n{\\an8}FIRST LINE\r\nSECOND LINE\r\n", JSON.stringify(outSrt));
  const assOut = outputs(".fr.ass")[0];
  const outAss = assOut ? readFileSync(assOut, "utf8") : "";
  check("ASS: override tags and \\N kept", outAss.includes("Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\an8\\i1}HELLO, {\\b1}WORLD{\\b0}!\\NSECOND LINE") && outAss.startsWith("[Script Info]\nTitle: t\n"), JSON.stringify(outAss));
  const mdOut = outputs(".fr.md")[0];
  const outMd = mdOut ? readFileSync(mdOut, "utf8") : "";
  check("Markdown: code, link target and fence untouched", outMd === "# TITLE\n\nSOME `code` AND [LINK](https://example.com/x).\n\n```js\nlet x = 1;\n```\n", JSON.stringify(outMd));
  const docOut = outputs(".fr.docx")[0];
  const outDoc = docOut ? readFileSync(docOut) : Buffer.alloc(0);
  check("DOCX: uploaded, polled, downloaded with the original bytes", outDoc.subarray(0, 5).toString() === "[FR] " && outDoc.length === 5 + 9, String(outDoc.length));
  const seen = await (await fetch(`${mock.url}/__seen`)).json();
  check("Document API used (upload + status polls + result)", seen.some((s) => s.path === "/v2/document" && /multipart/.test(s.ct)) && seen.filter((s) => /^\/v2\/document\/doc\d+$/.test(s.path)).length >= 3 && seen.some((s) => /\/result$/.test(s.path)));
  check("Subtitles sent as XML with placeholders, no timings", (await translates()).slice(nf).every((t) => t.body.tag_handling === "xml" && !JSON.stringify(t.body.text).includes("-->")), JSON.stringify((await translates()).slice(nf).map((t) => [t.body.tag_handling, t.body.text])).slice(0, 600));
  check("Usage refreshed after the job", await waitFor(`/of 500,000/.test(document.querySelector("#tr-usage").innerText)`));

  // ---------------------------------------------------------------- big job asks first
  await ev(`window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${JSON.stringify(join(fx, "huge.txt"))}] } }))`);
  await waitFor(`document.querySelectorAll("#tr-list tbody tr").length === 5`);
  await click("#tr-start");
  const nb = (await translates()).length;
  check("Big job: asks before sending", await waitFor(`!!document.querySelector("#tr-confirm-files") && /Yes, send/.test(document.querySelector("#tr-start").innerText)`) && (await translates()).length === nb);
  await click("#tr-start");
  check("Big job: sent after the confirmation", await waitFor(`document.querySelectorAll('#tr-list tr[data-status="done"]').length === 5`, 20000));

  // ---------------------------------------------------------------- errors
  await click("#tr-tab-text");
  await set({ status403: true });
  await setVal("#tr-in", "wrong key please");
  check("403: wrong key message", await waitFor(`/refused the key/.test(document.querySelector("#tr-err")?.innerText ?? "")`));
  await set({ status403: false, status456: true });
  await setVal("#tr-in", "quota please");
  check("456: quota message", await waitFor(`/quota.*used up/i.test(document.querySelector("#tr-err")?.innerText ?? "")`));
  await set({ status456: false, rate429: 1 });
  await setVal("#tr-in", "busy please");
  check("429: backs off, tells the user, then succeeds", await waitFor(`/Trying again in 1 s/.test(document.querySelector("#tr-note")?.innerText ?? "")`, 5000) && await waitFor(`document.querySelector("#tr-out").value === "BUSY PLEASE"`, 8000));
  await shot("translator-error");
  await ev(`window.__kitDeeplBase = "http://127.0.0.1:1"`);
  await setVal("#tr-in", "offline please");
  const off = await waitFor(`document.querySelector("#tr-err")?.innerText || ""`, 8000);
  check("No connection: clear message", /No internet|could not be reached|connect/i.test(off || ""), String(off));
  await ev(`window.__kitDeeplBase = ${JSON.stringify(mock.url)}`);
} finally {
  await ev(`(async () => { try { await ${C}.removeKey("selftest-deepl"); } catch {} delete window.__kitDeeplBase; delete window.__kitDeeplKey; const s = window.__kit.state.settings; s.ai = ${savedAi}; const l = ${JSON.stringify(savedLocal)}; if (l === null) localStorage.removeItem("kit.translator.v1"); else localStorage.setItem("kit.translator.v1", l); window.__kit.state.nav.view = "home"; return 1; })()`).catch(() => {});
  await restoreSettings(k, prev).catch(() => {});
  k.close();
  await mock.close();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
