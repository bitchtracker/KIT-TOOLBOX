// Unit tests for the Remove Background maths (src/lib/removebg.ts). Run: node scripts/unit/removebg.test.ts
import assert from "node:assert/strict";
import {
  EDIT_ERASE, EDIT_KEEP, applyAlpha, applyEdits, coverRect, featherMask, growMask, hardenMask, paintDisc, paintLine, refineMask, scaleRadius, toInput, toMask, workSize,
} from "../../src/lib/removebg.ts";

/** 9×9 mask with a filled 3×3 square in the middle. */
const W = 9;
const square = () => {
  const m = new Uint8Array(W * W);
  for (let y = 3; y < 6; y++) for (let x = 3; x < 6; x++) m[y * W + x] = 255;
  return m;
};
const count = (m: Uint8Array, v = 255) => m.reduce((n, x) => n + (x === v ? 1 : 0), 0);

{ // normalisation and sigmoid
  const m = toMask(new Float32Array([0, 0.5, 1]), false);
  assert.deepEqual([...m], [0, 128, 255], "min-max normalised");
  const s = toMask(new Float32Array([-10, 0, 10]), true);
  assert.equal(s[0], 0);
  assert.equal(s[2], 255);
  assert.ok(s[1] > 100 && s[1] < 160, "sigmoid(0) lands mid-range after normalising");
  assert.deepEqual([...toMask(new Float32Array(4).fill(0.5), false)], [0, 0, 0, 0], "flat output → empty mask, no NaN");
}

{ // input tensor layout: planar CHW, (v/255 - mean) / std
  const px = new Uint8ClampedArray([255, 0, 128, 255]); // one pixel
  const t = toInput(px, 1, { mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] });
  assert.deepEqual([...t].map((v) => Math.round(v * 100) / 100), [1, -1, 0]);
  const two = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]); // 2×2, first pixel white
  const p = toInput(two, 2, { mean: [0, 0, 0], std: [1, 1, 1] });
  assert.deepEqual([...p.slice(0, 4)], [1, 0, 0, 0], "red plane first");
  assert.equal(p.length, 12);
}

{ // grow / shrink
  const m = square();
  assert.equal(count(growMask(m, W, W, 1)), 25, "dilate 1 → 5×5");
  assert.equal(count(growMask(m, W, W, -1)), 1, "erode 1 → single centre pixel");
  assert.equal(count(growMask(m, W, W, -2)), 0, "erode 2 → gone");
  assert.deepEqual(growMask(m, W, W, 0), m, "0 = unchanged copy");
  assert.notEqual(growMask(m, W, W, 0), m, "never mutates/aliases the input");
  const edge = new Uint8Array(W * W);
  edge[0] = 255;
  assert.equal(count(growMask(edge, W, W, 1)), 4, "dilation clamps at the image border");
  const full = new Uint8Array(W * W).fill(255);
  assert.equal(count(growMask(full, W, W, -3)), W * W, "erosion does not eat the image border (clamped window)");
}

{ // feather keeps the total ink, softens the edge
  const m = square();
  const f = featherMask(m, W, W, 1);
  assert.ok(f[4 * W + 4] > 100 && f[4 * W + 4] < 255, "centre softened");
  assert.ok(f[4 * W + 1] > 0 && f[4 * W + 1] < 255, "ring outside got partial alpha");
  const sum = (a: Uint8Array) => a.reduce((n, x) => n + x, 0);
  assert.ok(Math.abs(sum(f) - sum(m)) / sum(m) < 0.03, "mass preserved");
  assert.deepEqual(featherMask(m, W, W, 0), m);
  const flat = new Uint8Array(W * W).fill(200);
  assert.ok(featherMask(flat, W, W, 3).every((v) => v === 200), "flat areas unchanged (edge clamped)");
}

{ // hardness
  const m = new Uint8Array([0, 60, 127, 128, 200, 255]);
  assert.deepEqual([...hardenMask(m, 0)], [...m]);
  const h = hardenMask(m, 1);
  assert.deepEqual([...h], [0, 0, 0, 255, 255, 255], "1 = hard cut at 50 %");
  const mid = hardenMask(m, 0.5);
  assert.ok(mid[1] < m[1] && mid[4] > m[4], "contrast increases");
  assert.equal(mid[0], 0);
  assert.equal(mid[5], 255);
}

{ // brush edits
  const m = square();
  const e = new Uint8Array(W * W);
  paintDisc(e, W, W, 0, 0, 1, EDIT_KEEP);
  paintDisc(e, W, W, 4, 4, 0.5, EDIT_ERASE);
  const r = applyEdits(m, e);
  assert.equal(r[0], 255, "keep stroke opens up background");
  assert.equal(r[4 * W + 4], 0, "erase stroke cuts into the subject");
  assert.equal(r[3 * W + 3], 255, "untouched pixels keep the model's value");
  assert.equal(m[0], 0, "input untouched");
  assert.equal(applyEdits(m, null), m);
  const line = new Uint8Array(W * W);
  paintLine(line, W, W, 0, 8, 8, 8, 1, EDIT_ERASE);
  assert.ok([...Array(W).keys()].every((x) => line[8 * W + x] === EDIT_ERASE), "line is continuous");
  paintDisc(line, W, W, 4, 8, 1, 0);
  assert.equal(line[8 * W + 4], 0, "value 0 clears");
  paintDisc(line, W, W, -50, -50, 3, EDIT_KEEP); // fully outside: no crash, no change
  assert.equal(count(line, EDIT_KEEP), 0);
}

{ // whole pipeline: radii scale with the image, edits are applied before feathering
  assert.equal(scaleRadius(10, 2000, 500), 20);
  const m = square();
  const out = refineMask(m, W, W, { grow: 0, feather: 0, hardness: 0 }, null);
  assert.deepEqual(out, m);
  const e = new Uint8Array(W * W);
  paintDisc(e, W, W, 4, 4, 0.4, EDIT_ERASE);
  const cut = refineMask(m, W, W, { grow: 0, feather: 0, hardness: 0 }, e);
  assert.equal(cut[4 * W + 4], 0);
}

{ // geometry + alpha
  assert.deepEqual(workSize(4000, 2000, 1000), { w: 1000, h: 500, scale: 0.25 });
  assert.deepEqual(workSize(500, 300, 1000), { w: 500, h: 300, scale: 1 }, "never upscales");
  const c = coverRect(400, 200, 100, 100);
  assert.deepEqual(c, { x: 100, y: 0, w: 200, h: 200 }, "wide image is centre-cropped to a square");
  const px = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]);
  applyAlpha(px, new Uint8Array([0, 128]));
  assert.deepEqual([...px], [1, 2, 3, 0, 4, 5, 6, 128]);
}

console.log("removebg tests passed");
