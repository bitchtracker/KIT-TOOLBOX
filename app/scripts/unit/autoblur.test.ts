// Unit tests for Auto Blur's pure parts (src/lib/autoblur.ts + category support in faces.ts). Run: node scripts/unit/autoblur.test.ts
import assert from "node:assert/strict";
import { CATS, catInfo, catThreshold, decodeYolox, keepCat, nmsByClass, textBoxes, yoloxInput, DEFAULT_CATS, type OcrLine } from "../../src/lib/autoblur.ts";
import { buildFaceFilter, trackFaces, trackSize, type FilterOpts, type Track } from "../../src/lib/faces.ts";

const near = (a: number, b: number, e = 1e-4) => assert.ok(Math.abs(a - b) <= e, `${a} ≉ ${b}`);

{ // categories
  assert.deepEqual(CATS.map((c) => c.id), ["face", "plate", "person", "text", "screen"]);
  assert.equal(new Set(CATS.map((c) => c.colour)).size, 5, "every category has its own colour");
  assert.equal(catInfo(undefined).id, "face", "old detections without a category are faces");
  assert.deepEqual(DEFAULT_CATS, { face: true, plate: false, person: false, text: false, screen: false });
  assert.equal(catThreshold("face", 54), 0.6, "faces keep the 4D mapping");
  assert.equal(catThreshold(undefined, 0), 0.95);
  assert.equal(catThreshold("face", 100), 0.3);
  assert.equal(catThreshold("plate", 100), 0.35);
  assert.equal(catThreshold("plate", 54), 0.58, "a plate score of 0.55 on a suit is not a plate");
  assert.equal(catThreshold("person", 100), 0.15);
  assert.ok(catThreshold("person", 54) < catThreshold("face", 54), "YOLOX scores run lower than YuNet's");
  const on = { ...DEFAULT_CATS, plate: true };
  assert.equal(keepCat({ x: 0, y: 0, w: 1, h: 1, score: 0.7, cat: "plate" }, on, 54), true);
  assert.equal(keepCat({ x: 0, y: 0, w: 1, h: 1, score: 0.7, cat: "person" }, on, 54), false, "switched-off category");
  assert.equal(keepCat({ x: 0, y: 0, w: 1, h: 1, score: 0.2, cat: "face" }, on, 54), false, "below the threshold");
}

{ // YOLOX decoding: one anchor on the stride-8 grid (row 3, col 5), another on stride 16
  const nCls = 3, row = 5 + nCls, total = 80 * 80 + 40 * 40 + 20 * 20;
  const out = new Float32Array(total * row);
  const put = (a: number, dx: number, dy: number, w: number, h: number, obj: number, cls: number[]) => out.set([dx, dy, Math.log(w), Math.log(h), obj, ...cls], a * row);
  put(3 * 80 + 5, 0.5, 0.5, 4, 6, 0.9, [0.1, 0.8, 0.2]); // cx = (0.5+5)*8 = 44, cy = (0.5+3)*8 = 28, w = 32, h = 48
  put(6400 + 2 * 40 + 7, 0, 0, 2, 2, 0.8, [0.9, 0.1, 0.1]); // stride 16: cx = 7*16 = 112, cy = 32, size 32
  const d = decodeYolox(out, nCls, 0.3);
  assert.equal(d.length, 2);
  const a = d.find((x) => x.cls === 1)!;
  near(a.x, 44 - 16); near(a.y, 28 - 24); near(a.w, 32); near(a.h, 48); near(a.score, 0.72);
  const b = d.find((x) => x.cls === 0)!;
  near(b.x, 112 - 16); near(b.y, 32 - 16); near(b.score, 0.72);
  assert.equal(decodeYolox(out, nCls, 0.75).length, 0, "score = objectness × class score");
  assert.deepEqual(decodeYolox(out, nCls, 0.3, [1]).map((x) => x.cls), [1], "only the wanted classes");
  assert.equal(decodeYolox(new Float32Array(total * row), nCls, 0.1).length, 0, "an empty output finds nothing");
}

{ // per-class NMS: a laptop and a person at the same place both stay, duplicates of one class go
  const box = (cls: number, score: number, x = 0) => ({ x, y: 0, w: 100, h: 100, score, cls });
  const kept = nmsByClass([box(0, 0.9), box(0, 0.8, 5), box(62, 0.7), box(0, 0.6, 300)]);
  assert.deepEqual(kept.map((k) => [k.cls, k.score]).sort((x, y) => x[0] - y[0] || y[1] - x[1]), [[0, 0.9], [0, 0.6], [62, 0.7]]);
  assert.equal(kept.length, 3);
}

{ // preprocessing: BGR, CHW, 0..255
  const px = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
  const t = yoloxInput(px, 1); // a 1×1 canvas uses only the first pixel
  assert.deepEqual([...t], [30, 20, 10]);
}

const line = (...ws: [string, number][]): OcrLine => ({ words: ws.map(([text, x]) => ({ text, x, y: 10, w: text.length * 10, h: 14 })) });
{ // text boxes
  const lines = [line(["Call", 0], ["me", 50], ["on", 90], ["+49", 130], ["170", 170], ["1234567", 210]), line(["mail", 0], ["a.b@example.com", 50]), line(["No.", 0], ["42", 40])];
  const all = textBoxes(lines, "all");
  assert.equal(all.length, 3, "one box per line");
  assert.ok(all.every((b) => b.cat === "text" && b.score === 1));
  assert.deepEqual([all[0].x, all[0].w], [0, 210 + 70]);
  const mail = textBoxes(lines, "email");
  assert.equal(mail.length, 1, "only the e-mail word");
  assert.deepEqual([mail[0].x, mail[0].w], [50, 150]);
  const phone = textBoxes(lines, "phone");
  assert.equal(phone.length, 1, "a phone number across three words is one box");
  assert.ok(phone[0].x >= 130 && phone[0].x + phone[0].w <= 280 + 1, JSON.stringify(phone));
  const num = textBoxes(lines, "number");
  assert.ok(num.some((b) => b.x === 40), "house number 42");
  assert.equal(textBoxes(lines, "url").length, 0);
  assert.equal(textBoxes([{ words: [] }], "all").length, 0, "an empty line is skipped");
  const scaled = textBoxes(lines, "all", 2);
  assert.deepEqual([scaled[0].x, scaled[0].w, scaled[0].h], [0, 560, 28], "coordinates scale back to the original picture");
}

{ // tracking keeps categories apart, and each track brings its own padding share
  const f = (t: number, x: number) => ({ t, boxes: [{ x, y: 0, w: 100, h: 100, score: 0.9, cat: "face" }, { x: x + 5, y: 5, w: 100, h: 100, score: 0.9, cat: "person" }] });
  const tr = trackFaces([f(0, 0), f(0.25, 10), f(0.5, 20)], 0.25);
  assert.equal(tr.length, 2, "overlapping boxes of two categories are two tracks");
  assert.deepEqual(tr.map((x) => x.cat).sort(), ["face", "person"]);
  const O: FilterOpts = { W: 1920, H: 1080, fps: 30, duration: 10, offset: 0, mode: "blur", strength: 10, padding: 20, padScale: { face: 1, person: 0 } };
  const face = tr.find((x) => x.cat === "face")!, person = tr.find((x) => x.cat === "person")!;
  assert.equal(trackSize(face, 20), 140);
  const g = buildFaceFilter([face, person], O);
  assert.equal([...g.matchAll(/gblur=sigma=(\d+)/g)].length, 2, "different padded sizes get their own blur");
  const still: Track = { id: 1, keys: [{ t: 0, box: { x: 100, y: 100, w: 50, h: 50 }, score: 1 }, { t: 1, box: { x: 100, y: 100, w: 50, h: 50 }, score: 1 }], lead: 0, tail: 0, cat: "person" };
  assert.match(buildFaceFilter([still], { ...O, mode: "black", padding: 20, padScale: { person: 0.5 } }), /drawbox=x=95:y=95:w=60:h=60:/, "20 % × 0.5 = 10 % on each side");
}

console.log("autoblur tests passed");
