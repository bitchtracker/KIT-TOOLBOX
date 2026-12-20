// Unit tests for Make PDF Searchable (src/lib/ocrpdf.ts): coordinate mapping with rotation, word → run assembly,
// skip-pages logic, orientation choice, deskew estimation on synthetic images, and the real invisible text layer
// (written with pdf-lib, read back with pdf.js).
// Run: node scripts/unit/ocrpdf.test.ts
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  TextLayerWriter, apply, chooseOrientation, cleanWord, deskewAngle, displaySize, displayToUser, estimateSkew, glyphlessTtf, invert, lineRuns, mul, needsSpace, ocrToUser,
  pageHasText, pageRuns, pagesToOcr, quarterMatrix, rotateAbout, textChars, textQuality, turnedSize, type OcrLine, type OcrWord, type PageGeometry,
} from "../../src/lib/ocrpdf.ts";

let n = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  n++;
  console.log("ok  " + name);
};
const close = (a: number, b: number, eps = 1e-6, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} !~ ${b}`);
const pt = (a: [number, number], x: number, y: number, eps = 1e-6) => (close(a[0], x, eps, "x"), close(a[1], y, eps, "y"));

// ------------------------------------------------------------------------------------------------ geometry
await test("displayToUser: the display origin and axes land where a viewer puts them for every /Rotate", () => {
  const box: PageGeometry["box"] = [10, 20, 210, 320]; // 200 × 300 portrait
  // R0: top-left of the display is the top-left of the box = (x0, y1)
  pt(apply(displayToUser({ box, rotation: 0 }), 0, 0), 10, 320);
  pt(apply(displayToUser({ box, rotation: 0 }), 200, 300), 210, 20);
  // R90: shown rotated clockwise; the display is 300 wide, 200 tall. Its top-left is the box's bottom-left
  pt(apply(displayToUser({ box, rotation: 90 }), 0, 0), 10, 20);
  pt(apply(displayToUser({ box, rotation: 90 }), 300, 200), 210, 320);
  // R180
  pt(apply(displayToUser({ box, rotation: 180 }), 0, 0), 210, 20);
  // R270: top-left of the display is the box's top-right
  pt(apply(displayToUser({ box, rotation: 270 }), 0, 0), 210, 320);
  pt(apply(displayToUser({ box, rotation: 270 }), 300, 200), 10, 20);
  assert.deepEqual(displaySize({ box, rotation: 90 }), [300, 200]);
  assert.deepEqual(displaySize({ box, rotation: 270 }), [300, 200]);
  assert.deepEqual(displaySize({ box, rotation: 180 }), [200, 300]);
  assert.deepEqual(displaySize({ box, rotation: -90 }), [300, 200]); // normalised
});

await test("quarter turns map the render's corners like the canvas turn does and invert cleanly", () => {
  const W = 400, H = 300;
  pt(apply(quarterMatrix(1, W, H), 0, 0), H, 0); // top-left goes to top-right
  pt(apply(quarterMatrix(1, W, H), W, 0), H, W); // top-right goes to bottom-right
  pt(apply(quarterMatrix(2, W, H), 0, 0), W, H);
  pt(apply(quarterMatrix(3, W, H), 0, 0), 0, W); // top-left goes to bottom-left
  assert.deepEqual(turnedSize(1, W, H), [H, W]);
  for (const q of [0, 1, 2, 3]) {
    const m = quarterMatrix(q, W, H);
    pt(apply(mul(invert(m), m), 123, 45), 123, 45);
    const [x, y] = apply(m, W, H);
    const [pw, ph] = turnedSize(q, W, H);
    assert.ok(x >= -1e-9 && x <= pw + 1e-9 && y >= -1e-9 && y <= ph + 1e-9, `q${q} stays inside the turned image`);
  }
});

await test("rotateAbout is clockwise on screen and keeps its centre", () => {
  pt(apply(rotateAbout(90, 50, 50), 100, 50), 50, 100); // the right edge goes down
  pt(apply(rotateAbout(37, 12, 34), 12, 34), 12, 34);
});

// A page "scan": W×H render at `scale` px/pt of a displayed page; a word at a known display position must come back
// at the same user-space place whatever q / delta the OCR image went through.
for (const rotation of [0, 90, 180, 270]) {
  for (const q of [0, 1, 2, 3]) {
    for (const delta of [0, 2.5, -4]) {
      await test(`ocrToUser: /Rotate ${rotation}, turned ${q * 90}°, deskew ${delta}° → the point returns to its display position`, () => {
        const g: PageGeometry = { box: [0, 0, 595, 842], rotation };
        const [dw, dh] = displaySize(g);
        const scale = 3, W = dw * scale, H = dh * scale;
        // a point of the plain render, pushed through the same steps the image takes before OCR
        const o: [number, number] = [W * 0.3, H * 0.2];
        const [pw, ph] = turnedSize(q, W, H);
        const p = apply(quarterMatrix(q, W, H), o[0], o[1]);
        const qPt = apply(rotateAbout(delta, pw / 2, ph / 2), p[0], p[1]);
        const user = apply(ocrToUser({ W, H, scale, q, delta }, g), qPt[0], qPt[1]);
        const expected = apply(displayToUser(g), o[0] / scale, o[1] / scale);
        pt(user, expected[0], expected[1], 1e-6);
      });
    }
  }
}

// ------------------------------------------------------------------------------------------------ words → runs
const word = (text: string, x: number, y: number, w: number, h: number): OcrWord => ({ text, x, y, w, h });

await test("lineRuns: one run per word, spaces between words but not after the last, width fitted to the word box", () => {
  const line: OcrLine = { words: [word("Hello", 100, 200, 60, 30), word("wide", 170, 200, 48, 30), word("world", 230, 205, 55, 24)] };
  const toUser = [1, 0, 0, -1, 0, 800] as const; // 1 px = 1 pt, y flipped
  const runs = lineRuns(line, [...toUser]);
  assert.deepEqual(runs.map((r) => r.text), ["Hello ", "wide ", "world"]);
  assert.deepEqual(runs.map((r) => r.chars), [5, 4, 5]);
  // size from the median height (30 → 40), same baseline for all words of the line
  close(runs[0].size, 40);
  assert.ok(runs.every((r) => r.size === runs[0].size));
  const ys = new Set(runs.map((r) => r.tm[5]));
  assert.equal(ys.size, 1);
  // horizontal scale: n chars × size × sx = box width
  close(runs[0].tm[0] * runs[0].chars * runs[0].size, 60);
  close(runs[1].tm[0] * runs[1].chars * runs[1].size, 48);
  // origin x = box x, baseline just above the box bottom, upright text (c,d) = (0,1)
  close(runs[1].tm[4], 170);
  assert.equal(runs[0].tm[1], 0);
  close(runs[0].tm[3], 1);
  assert.ok(runs[0].tm[5] > 800 - 230 && runs[0].tm[5] < 800 - 215, `baseline ${runs[0].tm[5]}`);
});

await test("lineRuns: East Asian words get no space, blank words are dropped, rotation is carried by the matrix", () => {
  assert.equal(needsSpace("日本", "語"), false);
  assert.equal(needsSpace("日本", "go"), true);
  const runs = lineRuns({ words: [word("日本", 10, 10, 40, 20), word("語", 55, 10, 20, 20), word("  ", 80, 10, 5, 20)] }, [1, 0, 0, 1, 0, 0]);
  assert.deepEqual(runs.map((r) => r.text), ["日本", "語"]);
  // a page turned a quarter: the text direction (a,b) follows the page
  const g: PageGeometry = { box: [0, 0, 100, 200], rotation: 90 };
  const t = ocrToUser({ W: 200, H: 100, scale: 1, q: 0, delta: 0 }, g);
  const r = lineRuns({ words: [word("abc", 10, 10, 30, 10)] }, t)[0];
  close(r.tm[0], r.tm[0]);
  assert.ok(Math.abs(r.tm[0]) < 1e-9 && r.tm[1] > 0, "text runs upward on a page displayed rotated by 90°");
});

await test("pageRuns keeps lines separate: each has its own size", () => {
  const runs = pageRuns([{ words: [word("big", 0, 0, 50, 40)] }, { words: [word("small", 0, 60, 50, 10)] }], [1, 0, 0, 1, 0, 0]);
  assert.equal(runs.length, 2);
  assert.ok(runs[0].size > runs[1].size * 3);
});

// ------------------------------------------------------------------------------------------------ skip / orientation
await test("skip-pages logic: pages with real text are skipped only when asked; a stray stamp doesn't count as text", () => {
  const chars = [0, 2400, 7, 20, 0];
  assert.deepEqual(pagesToOcr(chars, true), [1, 3, 5]);
  assert.deepEqual(pagesToOcr(chars, false), [1, 2, 3, 4, 5]);
  assert.equal(pageHasText(19), false);
  assert.equal(pageHasText(20), true);
  assert.equal(textChars([{ str: "Hello  " }, { str: " wor ld" }, {}, { str: "" }]), 10);
});

await test("orientation: the turn that reads as text wins, a marginal difference does not rotate the page", () => {
  const good: OcrLine = { words: ["The", "quick", "brown", "fox", "jumps"].map((t, i) => word(t, i * 50, 0, 40, 10)) };
  const junk: OcrLine = { words: ["ɐ", "ǝ", "|", "~", "ʌɐ", "!!", "—"].map((t, i) => word(t, i * 50, 0, 40, 10)) };
  assert.ok(textQuality([good]).score > textQuality([junk]).score * 3);
  // what Windows OCR really returns for a page that is upside down: plenty of "words", few of them clean
  const flipped: OcrLine = { words: "•uoneuedooo Kddeq pue 61101 e puewo; MOOI em !Åuedwoo uno 61-usooqo noÅ Vey".split(" ").map((t, i) => word(t, i * 50, 0, 40, 10)) };
  const upright: OcrLine = { words: "Report on Zeppelin The Zeppelin contract between Northwind Traders and Contoso Limited was signed on Tuesday.".split(" ").map((t, i) => word(t, i * 50, 0, 40, 10)) };
  assert.ok(textQuality([flipped]).ratio < 0.7 && textQuality([upright]).ratio > 0.95, `${textQuality([flipped]).ratio} ${textQuality([upright]).ratio}`);
  assert.equal(cleanWord("(Hello,"), true);
  assert.equal(cleanWord("3,50"), true);
  assert.equal(cleanWord("6usooqo"), false);
  assert.equal(cleanWord("Kuedwoo"), true);
  assert.equal(cleanWord("日本語"), true);
  assert.equal(chooseOrientation({ 0: 5, 2: 90, 1: 3, 3: 6 }), 2);
  assert.equal(chooseOrientation({ 0: 100, 2: 110, 1: 3, 3: 6 }), 0);
  assert.equal(chooseOrientation({ 0: 0, 1: 60 }), 1);
  assert.equal(chooseOrientation({ 0: 0 }), 0);
});

// ------------------------------------------------------------------------------------------------ deskew
/** Synthetic "page": text-like rows of dashes, rotated `ccw` degrees counter-clockwise (text rises to the right). */
function synthPage(w: number, h: number, ccw: number, opts: { dark?: boolean; noise?: number } = {}) {
  const img = new Uint8Array(w * h).fill(opts.dark ? 20 : 255);
  const ink = opts.dark ? 240 : 0;
  const r = (ccw * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let line = 0; line < 30; line++) {
    const y0 = h * 0.12 + line * (h * 0.76) / 30;
    for (let x0 = w * 0.1; x0 < w * 0.9; x0 += 14) {
      if ((Math.floor(x0 / 14) * 7 + line * 3) % 6 === 0) continue; // word gaps
      for (let dx = 0; dx < 9; dx++) {
        for (let dy = 0; dy < 8; dy++) {
          // point in the upright page, then rotated around the centre
          const ux = x0 + dx - w / 2, uy = y0 + dy - h / 2;
          const x = Math.round(ux * c + uy * s + w / 2), y = Math.round(-ux * s + uy * c + h / 2);
          if (x >= 0 && x < w && y >= 0 && y < h) img[y * w + x] = ink;
        }
      }
    }
  }
  if (opts.noise) for (let i = 0; i < img.length * opts.noise; i++) img[Math.floor(rnd() * img.length)] = ink;
  return img;
}

for (const ccw of [0, 1.5, -2.3, 4, -7.2]) {
  await test(`estimateSkew: text rising ${ccw}° to the right needs a ${ccw}° clockwise turn`, () => {
    const s = estimateSkew(synthPage(900, 1200, ccw), 900, 1200);
    close(s.angle, ccw, 0.25, "angle");
    if (ccw !== 0) assert.ok(s.gain > 1.05, `gain ${s.gain}`);
    close(deskewAngle(s), Math.abs(ccw) >= 0.25 ? ccw : 0, 0.25);
  });
}

await test("estimateSkew: light text on a dark page, and speckle noise, give the same answer; blank pages don't invent a skew", () => {
  close(estimateSkew(synthPage(900, 1200, 3, { dark: true }), 900, 1200).angle, 3, 0.25);
  close(estimateSkew(synthPage(900, 1200, -3, { noise: 0.01 }), 900, 1200).angle, -3, 0.3);
  const blank = estimateSkew(new Uint8Array(900 * 1200).fill(255), 900, 1200);
  assert.equal(deskewAngle(blank), 0);
});

await test("estimateSkew works on a large scan (4× the pixels, pooled down)", () => {
  close(estimateSkew(synthPage(2000, 2800, 2, {}), 2000, 2800).angle, 2, 0.25);
});

// ------------------------------------------------------------------------------------------------ the real text layer
await test("glyphless font is a well-formed TrueType file with a valid checksum", () => {
  const f = glyphlessTtf();
  const dv = new DataView(f.buffer);
  assert.equal(dv.getUint32(0), 0x00010000);
  const tables = dv.getUint16(4);
  let sum = 0;
  for (let i = 0; i < f.length; i += 4) sum = (sum + dv.getUint32(i)) >>> 0;
  assert.equal(sum, 0xb1b0afba);
  assert.equal(tables, 8);
  assert.equal(f.length % 4, 0);
});

const GEOMS: PageGeometry[] = [
  { box: [0, 0, 400, 600], rotation: 0 },
  { box: [0, 0, 400, 600], rotation: 90 },
  { box: [0, 0, 400, 600], rotation: 180 },
  { box: [0, 0, 400, 600], rotation: 270 },
  { box: [30, 40, 430, 640], rotation: 0 },
];

await test("text layer: pdf.js extracts every word, in place, for rotated pages, with the page content untouched", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const originals: string[] = [];
  for (const g of GEOMS) {
    const page = doc.addPage([g.box[2], g.box[3]]);
    page.setCropBox(g.box[0], g.box[1], g.box[2] - g.box[0], g.box[3] - g.box[1]);
    page.setRotation({ type: "degrees" as never, angle: g.rotation } as never);
    page.drawText("visible original", { x: g.box[0] + 50, y: g.box[1] + 50, size: 12, font });
  }
  const before = await doc.save();
  const doc2 = await PDFDocument.load(before);
  const layer = new TextLayerWriter(doc2);
  // OCR'd words on a 2 px/pt render of each page, as displayed
  const expected: { w: OcrWord; page: number }[] = [];
  doc2.getPages().forEach((p, i) => {
    const g = GEOMS[i];
    const [dw, dh] = displaySize(g);
    const scale = 2;
    const words = [word("Invoice", 100, 120, 150, 36), word("number", 270, 120, 140, 36), word("Zażółć", 100, 300, 180, 40), word("日本語", 300, 300, 120, 40), word("Éclair", 100, dh * scale - 200, 150, 36)];
    const t = ocrToUser({ W: dw * scale, H: dh * scale, scale, q: 0, delta: 0 }, g);
    layer.addRuns(p, pageRuns([{ words: words.slice(0, 2) }, { words: words.slice(2, 4) }, { words: words.slice(4) }], t));
    words.forEach((w) => expected.push({ w, page: i + 1 }));
  });
  layer.finish();
  const out = await doc2.save();
  const task = pdfjs.getDocument({ data: new Uint8Array(out), isEvalSupported: false, useSystemFonts: false });
  const pdf = await task.promise;
  assert.equal(pdf.numPages, GEOMS.length);
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const tc = await page.getTextContent();
    const text = (tc.items as { str: string }[]).map((x) => x.str).join(" ").replace(/\s+/g, " ");
    for (const w of ["Invoice", "number", "Zażółć", "日本語", "Éclair"]) assert.ok(text.includes(w), `page ${i}: "${w}" missing from "${text}"`);
    assert.ok(text.includes("visible original"), "the original text is still there");
    // position: the "Invoice" item must start at its display position (px / 2) in the viewport
    const vp = page.getViewport({ scale: 1 });
    const item = (tc.items as { str: string; transform: number[]; width: number }[]).find((x) => x.str.startsWith("Invoice"))!;
    const [vx, vy] = [item.transform[4] * vp.transform[0] + item.transform[5] * vp.transform[2] + vp.transform[4], item.transform[4] * vp.transform[1] + item.transform[5] * vp.transform[3] + vp.transform[5]];
    close(vx, 100 / 2, 1.5, `page ${i} x`);
    // baseline is near the bottom of the box (box 120..156 px → 60..78 pt)
    assert.ok(vy > 66 && vy < 78, `page ${i} baseline ${vy}`);
    close(item.width * Math.hypot(vp.transform[0], vp.transform[1]), 150 / 2, 2, `page ${i} width`);
  }
  // nothing of the original page content changed
  const o = await (await pdfjs.getDocument({ data: new Uint8Array(before), isEvalSupported: false }).promise).getPage(1);
  const oOps = await o.getOperatorList();
  const n1 = await (await pdf.getPage(1)).getOperatorList();
  assert.ok(n1.fnArray.length > oOps.fnArray.length);
});

console.log(`\n${n} passed`);
