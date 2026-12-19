// Unit tests: markup pixel helpers (blur, background detection, arrow geometry) and the ExifTool view logic.
// Run: node scripts/unit/changes.test.ts
import { arrowGeometry, blurSigma, detectBackground, gaussianBlurRect, toHex } from "../../src/lib/markup.ts";
import { boxCenter, fmtDeg, handleAt, hitRotatedBox, HANDLE_R, normDeg, pinnedShift, pointerAngle, ROT_GAP, rotateFromDrag, rotatedCorners, selectionOverlay, toImage, toLocal, type Pt } from "../../src/lib/markup.ts";
import { anchorOf, anchorShift, clampFont, fmtSize, FONT_MAX, FONT_MIN, isResizeId, RESIZE_R, resizeCursor, resizeFromDrag } from "../../src/lib/markup.ts";
import * as M from "../../src/lib/exiftoolview.ts";
import { fractionsFor, placeWatermark } from "../../src/lib/watermark.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };

// ---------- blur ----------
{
  const W = 120, H = 80;
  const d = new Uint8ClampedArray(W * H * 4);
  // white image with black vertical stripes ("text") everywhere
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, v = x % 6 < 2 ? 0 : 255;
    d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
  }
  const orig = d.slice();
  const rect = { x: 30, y: 20, w: 60, h: 40 };
  gaussianBlurRect(d, W, H, rect, 8);
  let outsideSame = true, maxDev = 0, sumIn = 0, sumOrig = 0, cnt = 0, alphaOk = true;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const inside = x >= 30 && x < 90 && y >= 20 && y < 60;
    if (!inside) { if (d[i] !== orig[i] || d[i + 3] !== 255) outsideSame = false; continue; }
    if (d[i + 3] !== 255) alphaOk = false;
    sumIn += d[i]; sumOrig += orig[i]; cnt++;
    if (x > 40 && x < 80 && y > 30 && y < 50) maxDev = Math.max(maxDev, Math.abs(d[i] - 170));
  }
  ok(outsideSame, "blur leaves pixels outside the rect untouched");
  ok(alphaOk, "blurred area stays fully opaque");
  ok(maxDev < 12, `stripes are smoothed out in the middle (max deviation ${maxDev})`);
  ok(Math.abs(sumIn / cnt - sumOrig / cnt) < 6, "blur keeps the average colour (no grey overlay)");
  ok(blurSigma(1920, 1080) >= 12 && blurSigma(100, 100) === 12 && blurSigma(20000, 20000) === 60 && blurSigma(1200, 500, 400, 120) === 20, "blur strength scales with image and area, clamped");
}
// colour preserved: a red area blurs to red, not grey
{
  const W = 40, H = 40, d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) { d[i * 4] = 220; d[i * 4 + 1] = 30; d[i * 4 + 2] = 40; d[i * 4 + 3] = 255; }
  gaussianBlurRect(d, W, H, { x: 5, y: 5, w: 30, h: 30 }, 10);
  const i = (20 * W + 20) * 4;
  ok(Math.abs(d[i] - 220) <= 1 && Math.abs(d[i + 1] - 30) <= 1 && Math.abs(d[i + 2] - 40) <= 1, "uniform colour survives blur unchanged");
}

// ---------- background detection ----------
function canvasWithText(W: number, H: number, bg: number[], fg: number[]) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    // "text" block rows 20..40, glyph stripes, which also cross the selection edge on the left
    const text = y >= 20 && y < 40 && x >= 15 && x < 160 && x % 5 < 2;
    const c = text ? fg : bg;
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
  }
  return d;
}
{
  const d = canvasWithText(200, 60, [255, 255, 255], [0, 0, 0]);
  ok(toHex(detectBackground(d, 200, 60, { x: 18, y: 18, w: 120, h: 24 })) === "#ffffff", "black text on white -> white");
  const g = canvasWithText(200, 60, [51, 51, 51], [255, 255, 255]);
  ok(toHex(detectBackground(g, 200, 60, { x: 18, y: 18, w: 120, h: 24 })) === "#333333", "white text on dark grey -> #333333");
  // selection covering the whole image: falls back to its own border
  const full = canvasWithText(200, 60, [10, 200, 30], [0, 0, 0]);
  ok(toHex(detectBackground(full, 200, 60, { x: 0, y: 0, w: 200, h: 60 })) === "#0ac81e", "whole-image selection uses the inner border");
}

// ---------- arrow ----------
{
  const g = arrowGeometry(100, 100, 300, 100, 8);
  ok(g.head[0][0] === 300 && g.head[0][1] === 100, "arrow tip is exactly the drag end point");
  const baseHalf = Math.abs(g.head[1][1] - g.head[2][1]) / 2;
  ok(baseHalf > 8 / 2 * 3, `head is much wider than the shaft (${baseHalf})`);
  ok(g.shaftEnd[0] < 300 && g.shaftEnd[0] > 300 - 8 * 4.8, "shaft ends inside the head, not at the tip");
  const d = arrowGeometry(0, 0, -50, -50, 4);
  ok(d.head[0][0] === -50 && d.head[0][1] === -50 && d.shaftEnd[0] > -50 && d.shaftEnd[1] > -50, "arrow points the right way when dragged up-left");
  const short = arrowGeometry(0, 0, 10, 0, 10);
  ok(short.head[1][0] >= 0 - 1e-9, "head of a very short arrow is scaled down to fit");
}

// ---------- text rotation geometry ----------
{
  const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) <= e;
  const nearPt = (p: Pt, q: Pt, e = 1e-6) => near(p[0], q[0], e) && near(p[1], q[1], e);
  ok(normDeg(0) === 0 && normDeg(360) === 0 && normDeg(-45) === 315 && normDeg(725) === 5 && normDeg(-360) === 0 && near(normDeg(359.95), 359.95), "normDeg wraps into [0, 360)");
  ok(fmtDeg(45) === "45" && fmtDeg(-90) === "270" && fmtDeg(12.345) === "12.3" && fmtDeg(359.97) === "0" && fmtDeg(200.04) === "200", "fmtDeg: one decimal, normalised");
  const c: Pt = [100, 50];
  // clockwise on screen (y down): a point right of the centre goes below it at +90°
  ok(nearPt(toImage([110, 50], c, 90), [100, 60]), "toImage +90° turns right → down (clockwise on screen)");
  ok(nearPt(toImage([110, 50], c, 180), [90, 50]) && nearPt(toImage([110, 50], c, 0), [110, 50]), "toImage 180° / 0°");
  for (const deg of [0, 30, 45, 135, 200, 271.5, 359.9]) {
    const p: Pt = [137.3, -12.8];
    ok(nearPt(toLocal(toImage(p, c, deg), c, deg), p, 1e-9), `toLocal inverts toImage at ${deg}°`);
  }
  const box = { x: 40, y: 20, w: 120, h: 60 }; // centre (100, 50)
  ok(nearPt(boxCenter(box), [100, 50]), "boxCenter");
  const k0 = rotatedCorners(box, 0);
  ok(nearPt(k0[0], [40, 20]) && nearPt(k0[2], [160, 80]), "unrotated corners are the box corners");
  const k90 = rotatedCorners(box, 90);
  ok(nearPt(k90[0], [130, -10]) && nearPt(k90[1], [130, 110]) && nearPt(k90[2], [70, 110]) && nearPt(k90[3], [70, -10]), "corners at 90° " + JSON.stringify(k90));
  const k45 = rotatedCorners(box, 45);
  ok(k45.every((p) => near(Math.hypot(p[0] - 100, p[1] - 50), Math.hypot(60, 30))), "rotated corners keep their distance from the centre");
  // hit testing in the rotated frame
  ok(hitRotatedBox([150, 50], box, 0) && !hitRotatedBox([150, 50], box, 90), "point at the right end is inside unrotated, outside at 90°");
  ok(hitRotatedBox([100, 100], box, 90) && !hitRotatedBox([100, 100], box, 0), "point below the centre is inside at 90° only");
  ok(hitRotatedBox([100, 50], box, 200) && hitRotatedBox([100, 50], box, 45), "centre is always inside");
  ok(!hitRotatedBox([162, 50], box, 0) && hitRotatedBox([162, 50], box, 0, 3), "tolerance grows the box");
  ok(hitRotatedBox(toImage([155, 75], [100, 50], 200), box, 200) && !hitRotatedBox(toImage([165, 75], [100, 50], 200), box, 200), "corner region follows the rotation (200°)");
  // overlay: handle above the top edge in the text's frame, fixed on-screen size via u
  const u = 2;
  const o0 = selectionOverlay(box, 0, u);
  ok(o0.handles[0].id === "rotate" && o0.handles.filter((h) => h.id === "rotate").length === 1, "overlay has the rotation handle (first)");
  ok(near(o0.handles[0].x, 100) && near(o0.handles[0].y, 20 - 2 * u - ROT_GAP * u) && near(o0.handles[0].r, HANDLE_R * u), "handle centred above the box " + JSON.stringify(o0.handles[0]));
  ok(nearPt(o0.stem[0], [100, 20 - 2 * u]) && nearPt(o0.stem[1], [o0.handles[0].x, o0.handles[0].y]), "stem joins the outline's top edge to the handle");
  ok(nearPt(o0.corners[0], [40 - 2 * u, 20 - 2 * u]), "outline is padded by 2 CSS px");
  const o90 = selectionOverlay(box, 90, u);
  ok(near(o90.handles[0].x, 100 + 30 + 2 * u + ROT_GAP * u) && near(o90.handles[0].y, 50), "handle turns with the text (90° → right of it)");
  const o180 = selectionOverlay(box, 180, 1);
  ok(near(o180.handles[0].y, 50 + 30 + 2 + ROT_GAP), "handle below at 180°");
  // handle would leave the image at the top: it moves below the box
  const top = selectionOverlay({ x: 10, y: 5, w: 100, h: 30 }, 0, 1, 500, 300);
  ok(top.handles[0].y > 35 && near(top.handles[0].x, 60) && top.stem[0][1] > 35, "handle flips below when there is no room above");
  ok(handleAt(o0, [o0.handles[0].x + HANDLE_R * u + 3 * u, o0.handles[0].y], u) === "rotate" && handleAt(o0, [100, 50], u) === null && handleAt(o0, [o0.handles[0].x + HANDLE_R * u + 6 * u, o0.handles[0].y], u) === null, "handleAt: handle radius plus a little slack only");
  // angle from the pointer: relative to the grab point (no jump), continuous over 360°, no snapping
  ok(near(pointerAngle(c, [110, 50]), 0) && near(pointerAngle(c, [100, 60]), 90) && near(Math.abs(pointerAngle(c, [90, 50])), 180), "pointerAngle");
  const grab: Pt = [100, 10]; // the handle above the centre
  ok(rotateFromDrag(0, c, grab, grab) === 0 && near(rotateFromDrag(33.3, c, grab, grab), 33.3), "grabbing doesn't change the angle");
  ok(near(rotateFromDrag(0, c, grab, [140, 10]), 45), "dragging up-right of the centre → 45°");
  ok(near(rotateFromDrag(0, c, grab, toImage(grab, c, 200)), 200), "dragging around to 200°");
  ok(near(rotateFromDrag(10, c, [101, 10], [99, 10]), normDeg(10 - 2 * (Math.atan2(1, 40) * 180) / Math.PI)), "crossing the top: small change, no wrap jump");
  ok(near(rotateFromDrag(350, c, grab, toImage(grab, c, 25)), 15), "wraps past 360 continuously");
  ok(near(rotateFromDrag(0, c, grab, toImage(grab, c, 17.37)), 17.37, 1e-9), "no snapping: arbitrary angles stay exact");
  // edit keeps the rotated top-left corner where it was
  const nb = { x: 40, y: 20, w: 200, h: 60 };
  ok(nearPt(pinnedShift(box, nb, 0), [0, 0]), "pinnedShift: unrotated text doesn't move");
  for (const deg of [30, 90, 200]) {
    const [dx, dy] = pinnedShift(box, nb, deg);
    const moved = { x: nb.x + dx, y: nb.y + dy, w: nb.w, h: nb.h };
    ok(nearPt(rotatedCorners(moved, deg)[0], rotatedCorners(box, deg)[0]), `pinnedShift keeps the rotated top-left at ${deg}°`);
  }
}

// ---------- text resizing geometry ----------
{
  const near = (a: number, b: number, e = 1e-6) => Math.abs(a - b) < e;
  const nearPt = (p: Pt, q: Pt, e = 1e-6) => near(p[0], q[0], e) && near(p[1], q[1], e);
  // model of textBox(): the box scales with the font size (like the real measureText box), anchored at x1/y1
  const tbox = (x1: number, y1: number, size: number) => { const pad = size / 7; return { x: x1 - pad, y: y1 - pad, w: size * 5 + 2 * pad, h: size * 1.2 + pad }; };
  // overlay: rotate handle first, then corners always; edge handles only on long enough sides (in CSS px)
  const u = 2;
  const o = selectionOverlay({ x: 40, y: 20, w: 120, h: 60 }, 0, u);
  const ids = o.handles.map((h) => h.id);
  ok(ids[0] === "rotate" && ["nw", "ne", "se", "sw", "n", "s"].every((i) => ids.includes(i)) && !ids.includes("e") && !ids.includes("w"), "resize handles: corners + n/s on a 64×34 CSS px outline " + JSON.stringify(ids));
  const pad = 2 * u, nw = o.handles.find((h) => h.id === "nw")!, se = o.handles.find((h) => h.id === "se")!, n = o.handles.find((h) => h.id === "n")!;
  ok(near(nw.x, 40 - pad) && near(nw.y, 20 - pad) && near(se.x, 160 + pad) && near(se.y, 80 + pad) && near(n.x, 100) && near(n.r, RESIZE_R * u), "handles sit on the padded outline, sized in CSS px");
  ok(selectionOverlay({ x: 0, y: 0, w: 200, h: 100 }, 0, 1).handles.length === 9, "all 8 resize handles on a large box");
  ok(selectionOverlay({ x: 0, y: 0, w: 20, h: 10 }, 0, 1).handles.length === 5, "tiny box: rotate + 4 corners only");
  const o30 = selectionOverlay({ x: 40, y: 20, w: 120, h: 60 }, 30, u);
  const se30 = o30.handles.find((h) => h.id === "se")!;
  ok(nearPt([se30.x, se30.y], toImage([160 + pad, 80 + pad], [100, 50], 30)), "resize handles turn with the text");
  ok(handleAt(o, [se.x + RESIZE_R * u + 3 * u, se.y], u) === "se" && handleAt(o, [100, 50], u) === null, "handleAt finds resize handles");
  ok(isResizeId("se") && isResizeId("n") && !isResizeId("rotate") && !isResizeId(null), "isResizeId");
  ok(JSON.stringify(anchorOf("se")) === "[0,0]" && JSON.stringify(anchorOf("nw")) === "[1,1]" && JSON.stringify(anchorOf("e")) === "[0,0.5]" && JSON.stringify(anchorOf("n")) === "[0.5,1]", "anchor = opposite corner / edge");
  // limits
  ok(clampFont(3) === FONT_MIN && clampFont(5000) === FONT_MAX && clampFont(24.04) === 24 && clampFont(NaN) === null && clampFont(Infinity) === null, "font size clamped and rounded");
  ok(fmtSize(24) === "24" && fmtSize(36.25) === "36.3", "fmtSize");
  // drag maths in the rotated frame: corner handle, anchor (opposite corner) stays fixed on the image
  for (const deg of [0, 30, 135, 270]) {
    const size0 = 40, x1 = 300, y1 = 200;
    const b0 = tbox(x1, y1, size0), c0 = boxCenter(b0);
    const grabL: Pt = [b0.x + b0.w, b0.y + b0.h]; // se corner, local frame
    const grab = toImage(grabL, c0, deg);
    ok(resizeFromDrag(b0, deg, "se", size0, grab, grab) === size0, `grabbing doesn't change the size (${deg}°)`);
    // pointer 1.5× as far from the anchor along the diagonal → 1.5× font size
    const nowL: Pt = [b0.x + b0.w * 1.5, b0.y + b0.h * 1.5];
    const s15 = resizeFromDrag(b0, deg, "se", size0, grab, toImage(nowL, c0, deg));
    ok(near(s15, 60, 0.051), `corner drag ×1.5 → 60 px at ${deg}° (got ${s15})`);
    // the same pointer in UNROTATED image space would be wrong unless deg = 0: proves the local-frame maths
    if (deg) ok(!near(resizeFromDrag(b0, deg, "se", size0, grab, nowL), 60, 1), `pointer is mapped into the rotated frame (${deg}°)`);
    // shrink: halfway towards the anchor
    const s05 = resizeFromDrag(b0, deg, "se", size0, grab, toImage([b0.x + b0.w * 0.5, b0.y + b0.h * 0.5], c0, deg));
    ok(near(s05, 20, 0.051), `corner drag ×0.5 → 20 px at ${deg}°`);
    // anchor stays: the rotated top-left corner of the new box (at the shifted x1/y1) is where it was
    const b1 = tbox(x1, y1, s15);
    const [dx, dy] = anchorShift(b0, b1, deg, ...anchorOf("se"));
    const moved = tbox(x1 + dx, y1 + dy, s15);
    ok(nearPt(rotatedCorners(moved, deg)[0], rotatedCorners(b0, deg)[0], 1e-6), `se drag keeps the nw corner fixed at ${deg}°`);
    // nw handle keeps the se corner; numeric (centre) keeps the centre
    const [ex, ey] = anchorShift(b0, b1, deg, ...anchorOf("nw"));
    ok(nearPt(rotatedCorners(tbox(x1 + ex, y1 + ey, s15), deg)[2], rotatedCorners(b0, deg)[2], 1e-6), `nw drag keeps the se corner fixed at ${deg}°`);
    const [cx, cy] = anchorShift(b0, b1, deg, 0.5, 0.5);
    ok(nearPt(boxCenter(tbox(x1 + cx, y1 + cy, s15)), c0, 1e-6), `centre anchor keeps the centre at ${deg}°`);
    // edge handle: only the movement along its axis counts (no stretching across)
    const eGrab = toImage([b0.x + b0.w, b0.y + b0.h / 2], c0, deg);
    ok(near(resizeFromDrag(b0, deg, "e", size0, eGrab, toImage([b0.x + b0.w, b0.y + b0.h * 3], c0, deg)), size0, 0.051), `e handle ignores sideways movement (${deg}°)`);
    ok(near(resizeFromDrag(b0, deg, "e", size0, eGrab, toImage([b0.x + b0.w * 2, b0.y + b0.h / 2], c0, deg)), 80, 0.051), `e handle ×2 (${deg}°)`);
    // limits: crossing over the anchor stops at the minimum, huge drags at the maximum
    ok(resizeFromDrag(b0, deg, "se", size0, grab, toImage([b0.x - 50, b0.y - 50], c0, deg)) === FONT_MIN, `crossing the anchor → FONT_MIN (${deg}°)`);
    ok(resizeFromDrag(b0, deg, "se", size0, grab, toImage([b0.x + b0.w * 100, b0.y + b0.h * 100], c0, deg)) === FONT_MAX, `huge drag → FONT_MAX (${deg}°)`);
  }
  // grabbing off-centre of the handle: relative, the corner follows without a jump
  const b0 = tbox(0, 0, 30);
  const off: Pt = [b0.x + b0.w + 3, b0.y + b0.h + 2];
  ok(resizeFromDrag(b0, 0, "se", 30, off, off) === 30, "off-centre grab: no jump");
  // cursors: compass direction + rotation, snapped to the 4 double arrows
  ok(resizeCursor("e", 0) === "ew-resize" && resizeCursor("w", 0) === "ew-resize" && resizeCursor("n", 0) === "ns-resize" && resizeCursor("se", 0) === "nwse-resize" && resizeCursor("ne", 0) === "nesw-resize", "cursors unrotated");
  ok(resizeCursor("e", 90) === "ns-resize" && resizeCursor("se", 45) === "ns-resize" && resizeCursor("e", 30) === "nwse-resize" && resizeCursor("se", 90) === "nesw-resize" && resizeCursor("n", 200) === "ns-resize", "cursors follow the rotation");
}

// ---------- watermark placement ----------
{
  const a = placeWatermark(4000, 3000, 400, 100, 1, 1);
  const m = Math.round(3000 * 0.03);
  ok(a.x === 4000 - 400 - m && a.y === 3000 - 100 - m, "fx/fy 1/1 = bottom right with margin (same as the old preset)");
  const c = placeWatermark(1000, 1000, 100, 100, 0.5, 0.5);
  ok(c.x === 450 && c.y === 450, "0.5/0.5 centres it");
  const f = fractionsFor(4000, 3000, 400, 100, 1234, 777);
  const back = placeWatermark(4000, 3000, 400, 100, f.fx, f.fy);
  ok(Math.abs(back.x - 1234) <= 1 && Math.abs(back.y - 777) <= 1, "fractionsFor inverts placeWatermark");
  const clamped = placeWatermark(1000, 500, 100, 50, 5, -5);
  ok(clamped.x === 900 && clamped.y === 0, "position is clamped inside the image");
  // same fractions on a portrait image land at the same relative spot
  const p = placeWatermark(1200, 1800, 120, 30, f.fx, f.fy);
  ok(Math.abs((p.x + 60) / 1200 - (back.x + 200) / 4000) < 0.06, "relative position is kept across aspect ratios");
}

// ---------- exiftool view ----------
{
  const json = JSON.stringify([{
    SourceFile: "C:/x/a b.jpg",
    "ExifTool:ExifToolVersion": { desc: "ExifTool Version Number", val: 13.69 },
    "File:System:FileName": { desc: "File Name", val: "a b.jpg" },
    "File:System:FileModifyDate": { desc: "File Modification Date/Time", val: "2024:01:02 03:04:05+01:00" },
    "EXIF:IFD0:Make": { desc: "Make", val: "Canon" },
    "EXIF:IFD0:Model": { desc: "Camera Model Name", val: "Canon EOS R5" },
    "EXIF:IFD0:Orientation": { desc: "Orientation", num: 6, val: "Rotate 90 CW" },
    "EXIF:ExifIFD:DateTimeOriginal": { desc: "Date/Time Original", val: "2024:07:15 18:30:00" },
    "EXIF:ExifIFD:SerialNumber": { desc: "Serial Number", val: "123" },
    "EXIF:GPS:GPSLatitude": { desc: "GPS Latitude", num: 52.52, val: "52 deg 31' 12.00\"" },
    "EXIF:IFD1:ThumbnailImage": { desc: "Thumbnail Image", val: "(Binary data 5022 bytes, use -b option to extract)" },
    "XMP:XMP-dc:Subject": { desc: "Subject", val: ["Strand", "Meer"] },
    "IPTC:Keywords": { desc: "Keywords", val: "Urlaub" },
    "PNG:Parameters": { desc: "Parameters", val: "a cat\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1" },
    "Composite:GPSLatitude": { desc: "GPS Latitude", num: 52.52, val: "52 deg 31' 12.00\" N" },
    "Composite:GPSLongitude": { desc: "GPS Longitude", num: 13.41, val: "13 deg 24' 36.00\" E" },
  }]);
  const p = M.parseExiftoolJson(json);
  ok(p.rows.length === 15, `parsed all tags (${p.rows.length})`);
  const kw = p.rows.find((r) => r.name === "Keywords")!;
  ok(kw.g0 === "IPTC" && kw.g1 === "IPTC" && M.writeTag(kw) === "IPTC:Keywords", "two-part key -> g0 = g1");
  const mk = p.rows.find((r) => r.name === "Make")!;
  ok(M.writeTag(mk) === "IFD0:Make" && M.listwGroup(mk) === "EXIF", "EXIF rows write via family-1 group, writability via EXIF list");
  const fm = p.rows.find((r) => r.name === "FileModifyDate")!;
  ok(M.writeTag(fm) === "System:FileModifyDate" && M.listwGroup(fm) === "File", "file date writable via System group");
  ok(M.listwGroup(p.rows.find((r) => r.name === "FileName")!) === "", "file name is read-only");
  ok(M.listwGroup(p.rows.find((r) => r.g0 === "Composite")!) === "", "composite tags are read-only");
  ok(M.listwGroup(p.rows.find((r) => r.name === "ThumbnailImage")!) === "", "binary tags are not edited as text");
  const sub = p.rows.find((r) => r.name === "Subject")!;
  ok(sub.list && M.valueText(sub.val) === "Strand\nMeer", "lists display one item per line");
  const o = p.rows.find((r) => r.name === "Orientation")!;
  ok(M.rowText(o, false) === "Rotate 90 CW" && M.rowText(o, true) === "6", "raw values available");
  const cats = M.buildCategories(p.rows).map((c) => c.id);
  ok(cats[0] === "AI" && cats.includes("GPS") && cats.indexOf("EXIF") < cats.indexOf("XMP") && cats.at(-1) === "ExifTool", `category order ${cats.join(",")}`);
  ok(M.buildCategories(p.rows).find((c) => c.id === "GPS")!.rows.length === 1, "GPS rows from EXIF:GPS");
  ok(M.filterRows(p.rows, "canon r5").length === 1 && M.filterRows(p.rows, "rotate").length === 1 && M.filterRows(p.rows, "XMP-dc").length === 1, "filter searches names, groups and values");
  ok(M.gpsInfo(p.rows)?.lat === 52.52, "GPS from composite numbers");
  ok(M.privacyFindings(p.rows).includes("GPS location") && M.privacyFindings(p.rows).includes("device serial number"), "privacy findings");
  ok(M.isAiRow(p.rows.find((r) => r.name === "Parameters")!), "A1111 parameters detected as AI data");
  ok(M.isAiRow({ ...mk, name: "UserComment", val: "x\nSteps: 30, Sampler: DPM++, CFG scale: 5, Seed: 9" }), "A1111 JPEG UserComment detected");
  ok(M.isAiRow({ ...mk, name: "DigitalSourceType", val: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia" }), "IPTC AI source type detected");
  ok(!M.isAiRow(mk), "normal tags are not AI");
  const sum = M.buildSummary(p.rows);
  ok(sum.find((s) => s.label === "Camera / device")?.value === "Canon EOS R5", "summary avoids repeating the make");

  ok(M.baseTagName("Description-de") === "Description" && M.baseTagName("Title-en-US") === "Title" && M.baseTagName("By-line") === "By-line", "language suffix stripped for writability");
  ok(M.isWritable({ ...mk, name: "Description-de" }, new Set(["Description"])) && !M.isWritable(mk, new Set(["Model"])), "isWritable");
  // validation
  const dto = p.rows.find((r) => r.name === "DateTimeOriginal")!;
  ok(M.validateChange("ExifIFD:DateTimeOriginal", "2024:13:01 00:00:00", false, dto) !== null, "invalid month rejected");
  ok(M.validateChange("ExifIFD:DateTimeOriginal", "15.07.2024", false, dto) !== null, "wrong date format rejected");
  ok(M.validateChange("ExifIFD:DateTimeOriginal", "2024:07:15 18:30:00+02:00", false, dto) === null, "valid date with zone accepted");
  ok(M.validateChange("XMP-dc:Title", "", false) !== null, "empty value rejected");
  ok(M.validateChange("bad tag!", "x", false) !== null, "invalid tag name rejected");
  ok(M.validateChange("IFD0:Orientation", "abc", true, o) !== null && M.validateChange("IFD0:Orientation", "6", true, o) === null, "raw numeric validation");
  ok(M.validateChange("IFD0:Model", "a\nb", false, p.rows.find((r) => r.name === "Model")) !== null, "multi-line rejected for plain EXIF strings");

  // write args
  ok(M.encodeValue(" a&b\n<c> ") === "&#x20;a&amp;b&#xa;&lt;c&gt;&#x20;", "values are entity-encoded for -E");
  const args = M.buildWriteArgs("C:\\Fotos\\Grüße & [1].jpg", [
    { tag: "IFD0:Artist", op: "set", value: "Jörg", raw: false, list: false },
    { tag: "XMP-dc:Subject", op: "set", value: "a\nb, c\n", raw: false, list: true },
    { tag: "IPTC:Keywords", op: "del" },
    { tag: "IFD0:Orientation", op: "set", value: "6", raw: true, list: false },
  ], { out: "C:\\out\\x.jpg" });
  ok(JSON.stringify(args) === JSON.stringify(["-E", "-m", "-api", "largefilesupport=1", "-IFD0:Artist=Jörg", "-XMP-dc:Subject=a", "-XMP-dc:Subject=b, c", "-IPTC:Keywords=", "-IFD0:Orientation#=6", "-IPTC:CodedCharacterSet=UTF8", "-o", "C:\\out\\x.jpg", "C:\\Fotos\\Grüße & [1].jpg"]), "write args " + JSON.stringify(args));
  ok(args.every((a) => !/[\r\n]/.test(a)), "no line breaks in arguments");
  let threw = false;
  try { M.buildWriteArgs("-delete_original", [], { overwrite: true }); } catch { threw = true; }
  ok(threw, "relative / option-like file paths are refused");
  ok(JSON.stringify(M.buildStripArgs("C:\\a.jpg", true, { overwrite: true })) === JSON.stringify(["-m", "-all=", "--ICC_Profile:all", "C:\\a.jpg"]), "strip args keep ICC");

  const wr = M.parseWriteResult("    1 image files created\r\n", "Warning: [minor] Some warning - C:\\x\\a b.jpg\r\n", 0);
  ok(wr.ok && wr.warnings[0] === "[minor] Some warning", "write result + warning without path");
  ok(!M.parseWriteResult("    1 image files copied\r\n", "Warning: Tag 'XMP-dc:Foo' is not defined\r\n", 0).ok, "copied-without-changes counts as failure");
  ok(!M.parseWriteResult("    0 image files updated\r\n    1 files weren't updated due to errors\r\n", "Error: Not a valid JPEG - C:\\a.jpg", 1).ok, "errors fail");

  const v = M.verifyChanges(p.rows, [{ tag: "IFD0:Make", op: "set", value: "Canon", raw: false, list: false }, { tag: "IPTC:Keywords", op: "del" }, { tag: "XMP-dc:Title", op: "set", value: "x", raw: false, list: false }]);
  ok(v[0].ok && !v[1].ok && !v[2].ok, "verification detects present/absent values " + JSON.stringify(v));
}

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
