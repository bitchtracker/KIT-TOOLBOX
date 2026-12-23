// Regression tests for AUDIT-PHASE6 AUD-059..069 (parsers, converters, detectors).
// Run: node scripts/unit/parsers2.test.ts
import assert from "node:assert/strict";
import { minifyMarkup, minifySql, detectLang } from "../../src/lib/codefmt.ts";
import { decodeSubtitleWithInfo, subtitleDecodeNotice, decodeSubtitle, plainText } from "../../src/lib/subtitles.ts";
import { parseRegex, RegexError, sanitizeSchema, MAX_SCHEMA_COLUMNS } from "../../src/lib/mockdata.ts";
import { extract } from "../../src/lib/extractor.ts";
import { tidy, markdownSections } from "../../src/lib/doctext.ts";
import { CUE_TOKEN } from "../../src/lib/subtitles-translate.ts";
import { TXT_TOKEN, MD_TOKEN, skeletonMd } from "../../src/lib/texttranslate.ts";
import { parseCalc } from "../../src/lib/timedate.ts";
import { detectType } from "../../src/lib/filetype.ts";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok", name); };
const fast = (ms: number, fn: () => void) => {
  const t0 = performance.now();
  fn();
  const dt = performance.now() - t0;
  assert.ok(dt < ms, `took ${Math.round(dt)} ms (limit ${ms})`);
};
const enc = (s: string) => new TextEncoder().encode(s);
const cp1251 = (s: string) => Uint8Array.from(Array.from(s, (c) => (c.charCodeAt(0) >= 0x410 ? c.charCodeAt(0) - 0x410 + 0xc0 : c.charCodeAt(0) < 0x80 ? c.charCodeAt(0) : 0x3f)));

// ---- AUD-059
t("minifyMarkup keeps non-breaking spaces", () => {
  assert.equal(minifyMarkup("<p>a\u00a0\u00a0b</p><p>\u00a0lead</p>"), "<p>a\u00a0\u00a0b</p><p>\u00a0lead</p>");
  assert.equal(minifyMarkup("<p>a \n\t  b</p>"), "<p>a b</p>");
});
t("minifySql keeps NBSP inside a token run", () => {
  assert.equal(minifySql("SELECT  1\u00a0 FROM t"), "SELECT 1\u00a0 FROM t");
});

// ---- AUD-060
t("decodeSubtitle: UTF-8 is certain, CP1251 is detected and flagged", () => {
  const u = decodeSubtitleWithInfo(enc("Привет"));
  assert.deepEqual([u.text, u.encoding, u.assumed], ["Привет", "utf-8", false]);
  const bytes = cp1251("Привет, как дела? Это тест.");
  const r = decodeSubtitleWithInfo(bytes);
  assert.equal(r.text, "Привет, как дела? Это тест.");
  assert.equal(r.encoding, "windows-1251");
  assert.equal(r.assumed, true);
  assert.match(subtitleDecodeNotice(r), /windows-1251/);
  assert.equal(subtitleDecodeNotice(u), "");
});
t("decodeSubtitle: Western text stays windows-1252; UTF-16 without BOM is read", () => {
  const w = decodeSubtitleWithInfo(Uint8Array.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x6f, 0x75, 0x20, 0x74, 0x68, 0xe9]));
  assert.deepEqual([w.text, w.encoding, w.assumed], ["Café ou thé", "windows-1252", true]);
  const le = new Uint8Array("1\n00:00:01,000 --> 00:00:02,000\nHi".split("").flatMap((c) => [c.charCodeAt(0), 0]));
  assert.equal(decodeSubtitle(le), "1\n00:00:01,000 --> 00:00:02,000\nHi");
  const be = new Uint8Array("Hello there".split("").flatMap((c) => [0, c.charCodeAt(0)]));
  assert.equal(decodeSubtitle(be), "Hello there");
});
t("decodeSubtitle: Greek page", () => {
  const el = new TextDecoder("windows-1253");
  const gr = Uint8Array.from("Καλημέρα σας, τι κάνετε".split("").map((c) => {
    for (let b = 0x80; b < 256; b++) if (el.decode(Uint8Array.of(b)) === c) return b;
    return c.charCodeAt(0);
  }));
  assert.equal(decodeSubtitleWithInfo(gr).encoding, "windows-1253");
});
t("plainText strips tags in linear time", () => {
  assert.equal(plainText("<i>a</i> {\\an8}b &amp;lt;"), "a b &lt;");
  fast(500, () => plainText("<".repeat(100000)));
});

// ---- AUD-061
t("regex parser: long and deep patterns are rejected quickly", () => {
  fast(500, () => assert.throws(() => parseRegex("{".repeat(40000)), RegexError));
  fast(500, () => assert.throws(() => parseRegex("(".repeat(20000) + "a" + ")".repeat(20000)), RegexError));
  assert.throws(() => parseRegex("(".repeat(60) + "a" + ")".repeat(60)), /nested/);
  assert.ok(parseRegex("(".repeat(30) + "a" + ")".repeat(30)));
  assert.ok(parseRegex("a{2,3}b{4}c{5,}x{"));
  fast(500, () => parseRegex("{".repeat(1900)));
});
t("sanitizeSchema caps the column count", () => {
  const cols = (k: number) => Array.from({ length: k }, () => ({ type: "uuid" }));
  assert.ok(sanitizeSchema({ columns: cols(5) }));
  assert.throws(() => sanitizeSchema({ columns: cols(MAX_SCHEMA_COLUMNS + 1) }), /columns/);
});

// ---- AUD-062
t("extractor: URL parentheses and phone runs are linear", () => {
  const o = { unique: false, sort: false, maskCards: false } as never;
  const vals = (text: string, kind: "url" | "phone") => extract(text, [kind], o).flatMap((g) => g.values);
  fast(800, () => extract("http://x" + ")".repeat(50000), ["url"], o));
  fast(800, () => extract("1-".repeat(50000) + "x", ["phone"], o));
  assert.deepEqual(vals("see (http://a.org/x_(y)) now", "url"), ["http://a.org/x_(y)"]);
  assert.deepEqual(vals("see http://a.org/x_(y). ok", "url"), ["http://a.org/x_(y)"]);
  assert.deepEqual(vals("call +49 (30) 123 4567 today", "phone"), ["+49 (30) 123 4567"]);
  assert.deepEqual(vals("ids " + "12 34 56 78 90 ".repeat(20) + "end", "phone"), []);
});

// ---- AUD-063
t("whitespace-heavy lines don't blow up", () => {
  fast(800, () => tidy(" \t".repeat(100000) + "x"));
  assert.equal(tidy("a  \n\n\n\nb \u00a0\n"), "a\n\nb");
  fast(800, () => skeletonMd("# a" + " ".repeat(20000) + "x"));
  fast(800, () => markdownSections("# a" + " ".repeat(20000) + "x"));
  fast(800, () => "<a".repeat(30000).match(new RegExp(MD_TOKEN.source, "g")));
  fast(800, () => "](".repeat(30000).match(new RegExp(MD_TOKEN.source, "g")));
  fast(800, () => " ".repeat(50000).match(new RegExp(CUE_TOKEN.source, "g")));
  fast(800, () => " ".repeat(50000).match(new RegExp(TXT_TOKEN.source, "g")));
  fast(1500, () => detectLang("[".repeat(60000)));
});
t("heading and token behaviour is unchanged", () => {
  const sk = skeletonMd("## Title ##\nbody  \nline\n");
  assert.equal(sk.units[0], "Title");
  assert.deepEqual(markdownSections("# One\ntext\n## Two ##\nmore").map((s: any) => s.label), ["One", "Two"]);
  assert.deepEqual("a \n b".match(new RegExp(TXT_TOKEN.source, "g")), [" \n "]);
});

// ---- AUD-064
t("calculator rejects out-of-range results and huge business-day counts", () => {
  const now = Date.UTC(2026, 0, 1);
  for (const e of ["today + 99999999999 years", "today + 99999999999 days", "today + 300000000 business days"]) {
    const r = parseCalc(e, now);
    assert.equal(r.ok, false, e);
  }
  fast(1000, () => parseCalc("today + 3000000 business days", now));
  assert.equal(parseCalc("today + 10 business days", now).ok, true);
});

// ---- AUD-068
t("file type detector: generic text results never imply a mismatch", () => {
  const rb = detectType(enc("puts 1\n"), "a.rb");
  assert.equal(rb?.generic, true);
  assert.equal(rb?.ext, "txt");
  const xsd = detectType(enc('<?xml version="1.0"?><xs:schema xmlns:xs="x"/>'), "a.xsd");
  assert.equal(xsd?.generic, true);
  assert.ok(xsd?.alt?.includes("xsd"));
  assert.ok(detectType(enc("<!doctype html><html><body></body></html>"), "a.xhtml")?.alt?.includes("xhtml"));
  assert.notEqual(detectType(enc("%PDF-1.7 x"), "a.pdf")?.generic, true);
});

console.log(`${n} passed`);
