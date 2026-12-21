// Unit tests for the Blur Faces maths (src/lib/faces.ts). Run: node scripts/unit/faces.test.ts
import assert from "node:assert/strict";
import {
  bgrInput, buildFaceFilter, boxAt, clampBox, decodeYunet, detailEnergy, trackSize, faceBlock, faceSigma, intersection, iou, letterbox, nms, padBox, staticTrack, tileGrid, trackFaces, trackSegments, trackSpan,
  type Box, type Det, type FilterOpts, type Frame, type Track,
} from "../../src/lib/faces.ts";

const near = (a: number, b: number, e = 1e-4) => assert.ok(Math.abs(a - b) <= e, `${a} ≉ ${b}`);
const B = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const D = (x: number, y: number, w: number, h: number, score = 0.9): Det => ({ x, y, w, h, score });

{ // IoU / intersection
  near(iou(B(0, 0, 10, 10), B(0, 0, 10, 10)), 1);
  near(iou(B(0, 0, 10, 10), B(5, 0, 10, 10)), 50 / 150);
  assert.equal(iou(B(0, 0, 10, 10), B(20, 20, 5, 5)), 0);
  assert.equal(intersection(B(0, 0, 10, 10), B(10, 0, 10, 10)), 0, "touching boxes do not overlap");
  assert.equal(iou(B(0, 0, 0, 0), B(0, 0, 0, 0)), 0, "empty boxes: no NaN");
}

{ // NMS: best wins, duplicates and cut-off partials go, distinct faces stay
  const kept = nms([D(0, 0, 100, 100, 0.8), D(5, 5, 100, 100, 0.95), D(300, 0, 100, 100, 0.7), D(10, 10, 40, 40, 0.6)]);
  assert.deepEqual(kept.map((k) => k.score), [0.95, 0.7], "duplicate (IoU) and contained partial dropped");
  assert.equal(nms([]).length, 0);
  assert.equal(nms([D(0, 0, 50, 50, 0.9), D(50, 0, 50, 50, 0.8)]).length, 2, "neighbours that only touch are both kept");
}

{ // letterbox + decode: a synthetic detection at one cell of the stride-8 grid
  const lb = letterbox(1280, 640);
  assert.deepEqual(lb, { scale: 0.5, w: 640, h: 320 });
  assert.equal(letterbox(100, 400).w, 160, "tall image: width shrinks, no stretch");
  const out = { cls: [] as Float32Array[], obj: [] as Float32Array[], bbox: [] as Float32Array[] };
  for (const s of [8, 16, 32]) {
    const n = (640 / s) ** 2;
    out.cls.push(new Float32Array(n)); out.obj.push(new Float32Array(n)); out.bbox.push(new Float32Array(n * 4));
  }
  const i = 10 * 80 + 20; // row 10, col 20 on the stride-8 grid
  out.cls[0][i] = 0.81; out.obj[0][i] = 1;
  out.bbox[0].set([0.5, 0.5, Math.log(4), Math.log(5)], i * 4); // centre offset (+0.5,+0.5) cells, size 4×5 cells
  const d = decodeYunet(out);
  assert.equal(d.length, 1);
  near(d[0].score, 0.9);
  near(d[0].x + d[0].w / 2, 20.5 * 8);
  near(d[0].y + d[0].h / 2, 10.5 * 8);
  near(d[0].w, 32);
  near(d[0].h, 40);
  assert.equal(decodeYunet(out, 640, 0.95).length, 0, "score threshold applies");
}

{ // BGR planar input
  const t = bgrInput(new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]), 1);
  assert.deepEqual([...t], [30, 20, 10], "B, G, R planes of the first pixel");
}

{ // padding and clamping
  assert.deepEqual(padBox(B(100, 100, 50, 50), 20, 1000, 1000), B(90, 90, 70, 70));
  assert.deepEqual(padBox(B(0, 0, 50, 50), 20, 1000, 1000), B(0, 0, 60, 60), "clamped at the top-left corner");
  assert.deepEqual(padBox(B(960, 960, 40, 40), 50, 1000, 1000), B(940, 940, 60, 60), "clamped at the bottom-right corner");
  assert.deepEqual(clampBox(B(-10, -10, 5, 5), 100, 100), B(0, 0, 0, 0), "fully outside → empty");
  assert.deepEqual(padBox(B(10, 10, 20, 20), 0, 100, 100), B(10, 10, 20, 20));
}

{ // tiles: cover the image, overlap, never exceed it
  assert.deepEqual(tileGrid(500, 400, 640, 100), [B(0, 0, 500, 400)], "small image: one tile");
  const t = tileGrid(4000, 3000, 800, 200);
  assert.ok(t.every((r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= 4000 && r.y + r.h <= 3000));
  assert.equal(Math.max(...t.map((r) => r.x + r.w)), 4000);
  assert.equal(Math.max(...t.map((r) => r.y + r.h)), 3000);
  assert.equal(t.length, 7 * 5);
  const xs = [...new Set(t.map((r) => r.x))].sort((a, b) => a - b);
  assert.ok(xs.every((x, i) => i === 0 || x - xs[i - 1] <= 600), "neighbouring tiles overlap by ≥ 200 px");
}

// ------------------------------------------------------------------ tracking
const frames = (rows: Det[][], dt = 0.2): Frame[] => rows.map((boxes, i) => ({ t: i * dt, boxes }));

{ // one face moving right, one still; a one-frame false positive is dropped
  const f = frames([
    [D(100, 100, 50, 50), D(500, 100, 60, 60)],
    [D(110, 100, 50, 50), D(500, 100, 60, 60), D(300, 300, 30, 30, 0.4)],
    [D(120, 100, 50, 50), D(501, 101, 60, 60)],
    [D(130, 100, 50, 50), D(500, 100, 60, 60)],
  ]);
  const tr = trackFaces(f, 0.2);
  assert.equal(tr.length, 2, "two faces, noise removed");
  assert.deepEqual(tr.map((t) => t.keys.length), [4, 4]);
  assert.equal(tr[0].keys[3].box.x, 130);
}

{ // a missed detection is bridged (interpolated), a long absence starts a new track
  const f = frames([[D(100, 100, 50, 50)], [D(110, 100, 50, 50)], [], [D(130, 100, 50, 50)], [], [], [], [], [D(130, 100, 50, 50)]]);
  const tr = trackFaces(f, 0.2, { minHits: 1 });
  assert.equal(tr.length, 2);
  assert.equal(tr[0].keys.length, 3);
  near(boxAt(tr[0], 0.4)!.x, 120, 1e-9);
  near(boxAt(tr[0], 0.5)!.x, 125, 1e-9);
}

{ // fast jump with no IoU still follows by centre distance; two faces never swap
  const jump = trackFaces(frames([[D(100, 100, 100, 100)], [D(180, 100, 100, 100)]]), 0.2);
  assert.equal(jump.length, 1, "IoU 0.11 but the centres are close → same face");
  const cross = trackFaces(frames([[D(0, 0, 50, 50), D(400, 0, 50, 50)], [D(20, 0, 50, 50), D(380, 0, 50, 50)], [D(40, 0, 50, 50), D(360, 0, 50, 50)]]), 0.2);
  assert.equal(cross.length, 2);
  assert.ok(cross.every((t) => t.keys.length === 3));
  assert.notEqual(cross[0].keys[2].box.x, cross[1].keys[2].box.x);
  assert.equal(trackFaces([], 0.2).length, 0);
}

{ // sampling in time order regardless of input order; lead/tail hold
  const f = frames([[D(0, 0, 40, 40)], [D(10, 0, 40, 40)], [D(20, 0, 40, 40)]]).reverse();
  const [t] = trackFaces(f, 0.2);
  assert.deepEqual(t.keys.map((k) => k.t), [0, 0.2, 0.4]);
  assert.deepEqual(trackSpan(t), [-0.2, 0.6000000000000001]);
  assert.equal(boxAt(t, -0.1)!.x, 0, "held before the first sample");
  assert.equal(boxAt(t, 0.5)!.x, 20, "held after the last sample");
  assert.equal(boxAt(t, -0.3), null);
  assert.equal(boxAt(t, 0.7), null);
}

// ------------------------------------------------------------------ ffmpeg filters
const O: FilterOpts = { W: 1920, H: 1080, fps: 30, duration: 10, offset: 0, mode: "black", strength: 5, padding: 0 };
const mk = (keys: [number, Box][], lead = 0, tail = 0): Track => ({ id: 1, keys: keys.map(([t, box]) => ({ t, box, score: 1 })), lead, tail });

{ // segments: one per keyframe interval (+ lead/tail), offset shift and clipping to the rendered range
  const tr = mk([[1, B(100, 100, 50, 50)], [2, B(200, 100, 50, 50)], [3, B(200, 200, 50, 50)]], 0.5, 0.5);
  const s = trackSegments(tr, O);
  assert.equal(s.length, 4);
  assert.deepEqual(s.map((x) => [x.t0, x.t1]), [[0.5, 1], [1, 2], [2, 3], [3, 3.5]]);
  const shifted = trackSegments(tr, { ...O, offset: 2.2, duration: 0.5 });
  assert.deepEqual(shifted.map((x) => x.t0 < 0 ? "clipped-start" : "ok"), ["clipped-start"], "only the segment overlapping the 0.5 s window is kept");
  near(shifted[0].t0, -0.2, 1e-9);
}

{ // black boxes: a moving box becomes short static boxes (drawbox reads x/y/w/h only once), each enabled in its own time step
  const tr = mk([[1, B(100, 100, 50, 60)], [2, B(200, 100, 50, 60)]]);
  const g = buildFaceFilter([tr], O);
  const boxes = [...g.matchAll(/drawbox=x=(\d+):y=(\d+):w=(\d+):h=(\d+):color=black:t=fill:enable='between\(t\\,([\d.]+)\\,([\d.]+)\)'/g)].map((m) => m.slice(1).map(Number));
  assert.equal(boxes.length, 10, "1 s of motion at 0.1 s steps");
  assert.deepEqual(boxes[0], [100, 100, 60, 60, 1, 1.1], "first step: union of the box at 1.0 s and at 1.1 s");
  assert.deepEqual(boxes[9], [190, 100, 60, 60, 1.9, 2]);
  assert.ok(boxes.every((b, i) => i === 0 || b[4] === boxes[i - 1][5]), "steps follow each other without gaps");
  assert.ok(g.startsWith("[0:v]drawbox=") && g.endsWith("[v]"));
  assert.equal(buildFaceFilter([], O), "[0:v]null[v]", "no faces: pass-through");
  const padded = buildFaceFilter([tr], { ...O, padding: 10 });
  assert.match(padded, /drawbox=x=95:y=94:w=70:h=72:/, "10 % padding on each side: 50×60 → 60×72, plus the 10 px the box moves in the step");
  const still = buildFaceFilter([mk([[1, B(100, 100, 50, 60)], [2, B(100, 100, 50, 60)]])], O);
  assert.equal(still.match(/drawbox=/g)!.length, 1, "a box that does not move is a single drawbox");
}

{ // blur / pixelate: split + processed copy + full-range gray mask + alphamerge/overlay; strength scales with the faces
  const tr = mk([[0, B(100, 100, 100, 200)], [1, B(100, 100, 100, 200)]]);
  const blur = buildFaceFilter([tr], { ...O, mode: "blur", strength: 5 });
  assert.equal(blur, "[0:v]format=yuv420p,split=2[a][b0];[b0]gblur=sigma=20:steps=3[p0];color=c=black:s=480x270:r=30:d=12,drawbox=x=24:y=24:w=27:h=52:color=white:t=fill:enable='between(t\\,0\\,1)',scale=1920:1080:flags=bilinear,format=gray[m0];[p0][m0]alphamerge[q0];[a][q0]overlay=format=yuv420[v]");
  assert.ok(!/maskedmerge|format=yuv420p\[m/.test(blur), "no limited-range yuv mask (it leaked ~8 % of the original through the blur)");
  const pix = buildFaceFilter([tr], { ...O, mode: "pixelate", strength: 5 });
  assert.match(pix, /scale=\d+:\d+:flags=area,scale=1920:1080:flags=neighbor/);
  const weaker = buildFaceFilter([tr], { ...O, mode: "blur", strength: 1 });
  assert.match(weaker, /gblur=sigma=4:/);
  const small = buildFaceFilter([tr], { ...O, W: 320, H: 240, mode: "blur" });
  assert.match(small, /s=320x240/, "small videos draw the mask at full size");
  assert.match(small, /drawbox=x=100:y=100:w=100:h=140:/, "full-size mask: exact box, no growth");
  assert.equal(buildFaceFilter([], { ...O, mode: "blur" }), "[0:v]null[v]", "no faces: pass-through");
}

{ // strength follows each face's own size: a big and a small face get different blur, similar sizes share one copy
  const big = mk([[0, B(100, 100, 400, 400)], [1, B(100, 100, 400, 400)]]);
  const small = { ...mk([[0, B(800, 100, 50, 50)], [1, B(800, 100, 50, 50)]]), id: 2 };
  const twin = { ...mk([[0, B(1000, 100, 52, 52)], [1, B(1000, 100, 52, 52)]]), id: 3 };
  const g = buildFaceFilter([big, small, twin], { ...O, mode: "blur", strength: 10 });
  const sig = [...g.matchAll(/gblur=sigma=(\d+)/g)].map((m) => Number(m[1]));
  assert.equal(sig.length, 2, "two size groups, the two similar faces share one");
  assert.deepEqual(sig, [160, 21], "sigma = 0.4 × padded box size at strength 10 (the group takes its largest member)");
  assert.equal(trackSize(big, 20), 560);
  assert.match(g, /\[o0\]\[q1\]overlay=format=yuv420\[v\]/);
}

{ // detail energy: texture has plenty, a blurred or flat area almost none
  const W = 64, H = 64, d = new Uint8ClampedArray(W * H * 4).fill(255);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = (x + y) % 2 ? 40 : 220; d.set([v, v, v, 255], (y * W + x) * 4); }
  assert.ok(detailEnergy(d, W, H, B(8, 8, 48, 48)) > 300);
  d.fill(120);
  assert.equal(detailEnergy(d, W, H, B(8, 8, 48, 48)), 0);
  assert.equal(detailEnergy(d, W, H, B(100, 100, 5, 5)), 0, "box outside the image: no NaN");
}

{ // manual box = static track over the whole clip
  const t = staticTrack(9, B(10, 10, 20, 20), 5);
  assert.deepEqual(boxAt(t, 4.9), B(10, 10, 20, 20));
  assert.equal(boxAt(t, 5.1), null);
  assert.equal(trackSegments(t, O).length, 1);
}

{ // image blur sizes
  assert.equal(faceSigma(B(0, 0, 100, 120), 5), 20);
  assert.equal(faceSigma(B(0, 0, 10, 10), 1), 4, "never below 4 px");
  assert.ok(faceBlock(B(0, 0, 100, 100), 10) > faceBlock(B(0, 0, 100, 100), 1), "stronger = bigger blocks");
  assert.equal(faceBlock(B(0, 0, 100, 100), 1), 8);
}

console.log("faces tests passed");
