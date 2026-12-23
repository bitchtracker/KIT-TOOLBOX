// Regression tests: Markdown to PDF sanitiser/CSP (AUD-074), zip-bomb guard (AUD-082), page geometry for
// Page Numbers/Watermark (AUD-076), shared-resource page copies (AUD-077), redact boxes (AUD-078),
// watermark charset (AUD-083).
// Run: node scripts/unit/tools-b.test.ts
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFRawStream, degrees } from "pdf-lib";
import { declaredUnpackedSize, unpackedSizeProblem, MAX_UNPACKED } from "../../src/lib/archiveguard.ts";
import { markdownToHtml, renderMarkdown, safeHref, safeImgSrc, MD_PAGE_CSP } from "../../src/lib/mdsafe.ts";
import { copyPagesInto, displayFrame, findMatchBoxes, pageFrame, winAnsiSafe, type TextItem } from "../../src/lib/pdfpure.ts";

let n = 0;
const t = async (name: string, fn: () => void | Promise<void>) => { await fn(); n++; console.log("ok", name); };

// ---- AUD-074
await t("markdown: no remote or absolute-path images, relative and data images kept", () => {
  const h = renderMarkdown('![](https://example.invalid/p.png) ![a](images/a.png) ![](file:///C:/Users/jdoe/x.png) ![](//host/x.png) ![](C:\\x.png) ![](data:image/png;base64,AAAA)');
  assert.ok(!/example\.invalid|file:|\/\/host|C:/.test(h), h);
  assert.match(h, /<img src="images\/a\.png" alt="a">/);
  assert.match(h, /<img src="data:image\/png;base64,AAAA"/);
});
await t("markdown: raw HTML is allow-listed (scripts, handlers, svg, style attrs, remote img)", () => {
  const h = renderMarkdown([
    '<script>alert(1)</script>', '<img src="https://t.invalid/x.png">', '<img src=x onerror=alert(1)>',
    '<svg><image href="https://t.invalid/y.png"/></svg>', '<p style="background:url(https://t.invalid/z)" onclick="x()">hi</p>',
    '<iframe src="https://t.invalid"></iframe>', '<a href="javascript:alert(1)">x</a>', '<!-- c --><b>ok</b>',
  ].join("\n\n"));
  assert.ok(!/<script|<svg|<iframe|<image|onerror|onclick|style=|t\.invalid"|javascript:/i.test(h.replace(/&lt;[^]*?&gt;/g, "")), h);
  assert.match(h, /<p>hi<\/p>/);
  assert.match(h, /<b>ok<\/b>/);
});
await t("markdown: tab-obfuscated javascript: links are dropped, normal links kept", () => {
  assert.equal(safeHref("java&#9;script:alert(1)"), null);
  assert.equal(safeHref("jav\tascript:alert(1)"), null);
  assert.equal(safeHref("&#106;avascript:alert(1)"), null);
  assert.equal(safeHref("data:text/html,x"), null);
  assert.equal(safeHref("https://example.com/a?b=1&c=2"), "https://example.com/a?b=1&c=2");
  assert.equal(safeHref("#top"), "#top");
  assert.equal(safeHref("notes/other.md"), "notes/other.md");
  assert.equal(safeImgSrc("https://x/y.png"), null);
  assert.equal(safeImgSrc("data:image/svg+xml;base64,AAAA"), null);
  const h = renderMarkdown("[a](java&#9;script:alert(1)) [b](https://example.com)");
  assert.ok(!/javascript|script:/i.test(h) && /<a href="https:\/\/example\.com">b<\/a>/.test(h), h);
});
await t("markdown page carries a CSP that forbids scripts and network", () => {
  const page = markdownToHtml("# T\n\n<script>x</script>", "T", "C:\\Users\\jdoe\\docs", "a4");
  assert.ok(page.includes(`<meta http-equiv="Content-Security-Policy" content="${MD_PAGE_CSP}">`));
  assert.match(MD_PAGE_CSP, /default-src 'none'/);
  assert.ok(!/https?:/.test(MD_PAGE_CSP) && !/script-src/.test(MD_PAGE_CSP));
  assert.ok(page.indexOf("Content-Security-Policy") < page.indexOf("<base"));
  assert.ok(!/<script/i.test(page));
});

// ---- AUD-082
await t("zip bomb guard sums declared sizes and applies cap and ratio", () => {
  const listing = "Path = a.zip\nType = zip\nPhysical Size = 500\n\n----------\nPath = x\nSize = 6000000000\nPacked Size = 10\n\nPath = y\nSize = 5000000000\nPacked Size = 10\n";
  assert.equal(declaredUnpackedSize(listing), 11_000_000_000);
  assert.match(unpackedSizeProblem(11_000_000_000, 500)!, /zip bomb/);
  assert.equal(unpackedSizeProblem(11_000_000_000, 20_000_000_000), null);
  assert.equal(unpackedSizeProblem(100_000_000, 10), null); // small: ratio alone is not enough
  assert.match(unpackedSizeProblem(MAX_UNPACKED + 1, MAX_UNPACKED)!, /more than Kit will extract/);
});

// ---- AUD-083
await t("watermark charset check rejects Cyrillic/CJK, accepts Latin-1 and euro", () => {
  assert.equal(winAnsiSafe("ЧЕРНОВИК"), false);
  assert.equal(winAnsiSafe("机密"), false);
  assert.equal(winAnsiSafe("VERTRAULICH – Entwurf € ä"), true);
});

// ---- AUD-076
await t("displayFrame maps the displayed bottom edge to the right user-space edge for every /Rotate", () => {
  const box = { x: 10, y: 20, width: 600, height: 800 };
  const bottomMid = (rot: number) => { const f = displayFrame(box, rot); return f.toUser(f.width / 2, 0); };
  assert.deepEqual(pick(bottomMid(0)), { x: 310, y: 20, angle: 0 });
  assert.deepEqual(pick(bottomMid(90)), { x: 610, y: 420, angle: 90 }); // user right edge
  assert.deepEqual(pick(bottomMid(180)), { x: 310, y: 820, angle: 180 }); // user top edge
  assert.deepEqual(pick(bottomMid(270)), { x: 10, y: 420, angle: 270 }); // user left edge
  assert.equal(displayFrame(box, 90).width, 800);
  function pick(p: { x: number; y: number; angle: number }) { return { x: p.x, y: p.y, angle: p.angle }; }
});
await t("pageFrame honours CropBox and Rotate of a real page (getSize would not)", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  page.setCropBox(50, 100, 300, 400);
  page.setRotation(degrees(90));
  const f = pageFrame(page);
  assert.equal(f.width, 400);
  assert.equal(f.height, 300);
  const p = f.toUser(0, 0); // displayed bottom-left = user bottom-right of the crop box
  assert.deepEqual({ x: p.x, y: p.y }, { x: 350, y: 100 });
  const q = f.toUser(f.width, f.height); // displayed top-right = user top-left
  assert.deepEqual({ x: q.x, y: q.y }, { x: 50, y: 500 });
});

// ---- AUD-077
await t("copyPagesInto copies shared resources once (not once per page) and keeps order/rotation", async () => {
  const src = await PDFDocument.create();
  const junk = new Uint8Array(100_000).map((_, i) => (i * 7919 + (i >> 3) * 104729) & 255);
  const ref = src.context.register(PDFRawStream.of(src.context.obj({}), junk));
  for (let i = 0; i < 20; i++) { const p = src.addPage([100 + i, 100]); p.node.set(PDFName.of("Shared"), ref); }
  const loaded = await PDFDocument.load(await src.save());
  const out = await PDFDocument.create();
  const order = [5, 3, 3, 19, 0];
  await copyPagesInto(out, [loaded], order.map((index, k) => ({ src: 0, index, rotate: k === 1 ? 90 : 0 })));
  assert.deepEqual(out.getPages().map((p) => p.getWidth()), order.map((i) => 100 + i));
  assert.equal(out.getPage(1).getRotation().angle, 90);
  assert.equal(out.getPage(2).getRotation().angle, 0);
  const size = (await out.save()).length;
  assert.ok(size < 150_000, `output ${size} bytes: the 100 KB resource was copied more than once`);
  // sanity: the old per-page approach really did duplicate it
  const naive = await PDFDocument.create();
  for (const i of order) naive.addPage((await naive.copyPages(loaded, [i]))[0]);
  assert.ok((await naive.save()).length > 400_000);
});

// ---- AUD-078
const W = (c: string) => (c === "i" ? 1 : c === "W" ? 3 : 2);
const measure = (_i: TextItem, s: string) => [...s].reduce((a, c) => a + W(c), 0);
const vp = { transform: [1, 0, 0, -1, 0, 800], width: 600, height: 800 };
const item = (str: string, x: number, y = 700, fs = 10, hasEOL = false): TextItem => ({ str, transform: [fs, 0, 0, fs, x, y], width: measure(null as any, str) * 5, hasEOL });
await t("redact box follows glyph widths in proportional fonts", () => {
  const it = item("iiiWWW", 100); // width 60: "iii" = 15, "WWW" = 45
  const [b] = findMatchBoxes([it], /WWW/, vp, measure);
  const x0 = b.x * 600, x1 = (b.x + b.w) * 600;
  assert.ok(x0 <= 115 && x0 >= 111, `start ${x0}`); // proportional: 115 - pad; equal-width estimate would start at 130
  assert.ok(x1 >= 160 && x1 <= 164, `end ${x1}`);
  const [c] = findMatchBoxes([it], /iii/, vp, measure);
  assert.ok((c.x + c.w) * 600 >= 115 && (c.x + c.w) * 600 <= 119);
});
await t("redact finds numbers split across text runs, one box per line", () => {
  const a = item("IBAN DE12 34", 100), b = item("56 7890", 100 + a.width);
  const hits = findMatchBoxes([a, b], /12 3456/, vp, measure);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].text, "12 3456");
  assert.ok(hits[0].w * 600 > 30 && hits[0].w * 600 < 80);
  // a match spanning a line break is not glued together
  const l1 = item("DE12 34", 100, 700, 10, true), l2 = item("5678", 100, 680);
  assert.equal(findMatchBoxes([l1, l2], /\d{6}/, vp, measure).length, 0);
});
await t("redact boxes cover rotated (vertical) text", () => {
  const it: TextItem = { str: "secret", transform: [0, 10, -10, 0, 300, 500], width: 30 }; // reads bottom-to-top
  const [b] = findMatchBoxes([it], /secret/, vp, () => 0);
  assert.ok(b.h * 800 >= 30 && b.w * 600 >= 10 && b.w * 600 < 30, `${b.w * 600} x ${b.h * 800}`);
});

console.log(`${n} passed`);
