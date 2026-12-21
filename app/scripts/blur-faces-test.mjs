// Phase 6A 1.2: Blur Faces must not be see-through. Blurs the test photos and the test video at several strengths with the
// app's own code, then runs the real YuNet detector on the result (against `tauri dev` on 9333, YuNet installed).
// (Pixelate is checked by the detector only: block edges are strong "detail" by themselves.)
// Usage: node scripts/blur-faces-test.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FIX = join(ROOT, "test", "fixtures", "ai");
const OUT = join(ROOT, "test", "out", "blur-faces");
const FFMPEG = join(ROOT, "src-tauri", "bin", "ffmpeg.exe");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };
const J = JSON.stringify;
const k = await connect();
const ev = k.evaluate;

// shared helpers inside the page
await ev(`(async () => {
  const fr = await import("/src/lib/facesrun.ts"), f = await import("/src/lib/faces.ts"), fv = await import("/src/lib/facesvideo.ts");
  const det = await fr.openFaceDetector("cpu");
  const decode = async (path) => createImageBitmap(new Blob([await window.__kit.backend.readFile(path)]));
  const pixels = (src) => { const c = document.createElement("canvas"); c.width = src.width; c.height = src.height; const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(src, 0, 0); return x.getImageData(0, 0, c.width, c.height); };
  const inside = (d, boxes) => boxes.some((b) => d.x + d.w / 2 > b.x && d.x + d.w / 2 < b.x + b.w && d.y + d.h / 2 > b.y && d.y + d.h / 2 < b.y + b.h);
  /** faces of a blurred picture that sit inside a blurred box, and how much fine detail is left there relative to the original */
  const audit = async (orig, out, boxes) => {
    const redetected = (await det.detect(out, 0.5)).filter((d) => inside(d, boxes)).length;
    const a = pixels(orig), b = pixels(out);
    const ratio = boxes.map((bx) => { const c = { x: bx.x + bx.w * 0.15, y: bx.y + bx.h * 0.15, w: bx.w * 0.7, h: bx.h * 0.7 }; return f.detailEnergy(b.data, b.width, b.height, c) / Math.max(1e-6, f.detailEnergy(a.data, a.width, a.height, c)); });
    return { redetected, ratio: Math.max(...ratio) };
  };
  window.__bf = { fr, f, fv, det, decode, pixels, inside, audit };
  return 1;
})()`);

// ---------------------------------------------------------------- photos
for (const name of ["crew", "portrait"]) {
  const path = join(FIX, name + ".png");
  const found = await ev(`(async () => { const { det, decode } = window.__bf; const img = await decode(${J(path)}); return (await det.detect(img, 0.6)).filter((d) => d.score >= 0.6).map((d) => ({ x: d.x, y: d.y, w: d.w, h: d.h })); })()`);
  check(`${name}: the detector finds the faces (${found.length})`, found.length >= 1);
  for (const mode of ["blur", "pixelate"]) {
    for (const s of [1, 5, 7, 10]) {
      const r = await ev(`(async () => { const { fr, f, det, decode, audit } = window.__bf; const img = await decode(${J(path)});
        const faces = (await det.detect(img, 0.6)).filter((d) => d.score >= 0.6);
        const boxes = faces.map((d) => f.padBox(d, 30, img.width, img.height));
        const out = fr.applyFaces(img, boxes, { mode: ${J(mode)}, strength: ${s}, shape: "rect" });
        return await audit(img, out, boxes); })()`);
      console.log(`    ${name} ${mode} strength ${s}: ${r.redetected} faces re-detected, detail left ${(r.ratio * 100).toFixed(1)} %`);
      if (s >= 7) check(`${name} ${mode} strength ${s}: no face found again inside a blurred box`, r.redetected === 0, J(r));
      if (s >= 7 && mode === "blur") check(`${name} blur strength ${s}: detail inside the box below 5 % of the original`, r.ratio < 0.05, J(r));
    }
  }
}

// ---------------------------------------------------------------- video
const clip = join(FIX, "face-pan.mp4");
const prep = await ev(`(async () => { const { fv, f, det } = window.__bf; const info = await fv.videoInfo(${J(clip)});
  const frames = await fv.detectVideo(${J(clip)}, info, det, 4, new fv.Stopper(), () => {});
  const tracks = f.trackFaces(frames, 0.25); window.__bf.tracks = tracks; window.__bf.info = info; return tracks.map((t) => ({ n: t.keys.length, h: Math.round(t.keys[0].box.h) })); })()`);
check("face-pan: tracks found", prep.length >= 1, J(prep));
const frame = (file, t, png) => execFileSync(FFMPEG, ["-hide_banner", "-v", "error", "-y", "-ss", String(t), "-i", file, "-frames:v", "1", png]);
for (const s of [1, 7, 10]) {
  const out = join(OUT, `video-${s}.mp4`);
  await ev(`(async () => { const { fv, tracks, info } = window.__bf; await fv.renderVideo(${J(clip)}, ${J(out)}, info, tracks, { mode: "blur", strength: ${s}, padding: 30, encoder: "cpu" }, new fv.Stopper(), () => {}); return 1; })()`);
  for (const t of [2, 3.5, 4.5, 5.5]) {
    const o = join(OUT, `o-${t}.png`), b = join(OUT, `b${s}-${t}.png`);
    frame(clip, t, o); frame(out, t, b);
    const r = await ev(`(async () => { const { f, decode, tracks, info, audit } = window.__bf;
      const boxes = tracks.map((tr) => f.boxAt(tr, ${t})).filter(Boolean).map((b) => f.padBox(b, 30, info.w, info.h)).filter((b) => b.w > 100);
      if (!boxes.length) return null;
      return { n: boxes.length, ...(await audit(await decode(${J(o)}), await decode(${J(b)}), boxes)) }; })()`);
    if (!r) { console.log(`    video strength ${s} @${t}s: no big face box`); continue; }
    console.log(`    video strength ${s} @${t}s: ${r.redetected} re-detected, detail left ${(r.ratio * 100).toFixed(1)} %`);
    if (s >= 7) {
      check(`video strength ${s} @${t}s: no face found again inside the blurred box`, r.redetected === 0, J(r));
      check(`video strength ${s} @${t}s: detail inside the box below 8 % of the original`, r.ratio < 0.08, J(r));
    }
  }
}
// outside the boxes nothing changes (codec noise only)
{
  const o = join(OUT, "o-3.5.png"), b = join(OUT, "b10-3.5.png");
  const r = await ev(`(async () => { const { f, decode, pixels, tracks, info } = window.__bf; const A = pixels(await decode(${J(o)})), B = pixels(await decode(${J(b)}));
    const boxes = tracks.map((tr) => f.boxAt(tr, 3.5)).filter(Boolean).map((b) => f.padBox(b, 30, info.w, info.h));
    let sum = 0, n = 0; for (let y = 0; y < A.height; y++) for (let x = 0; x < A.width; x++) {
      if (boxes.some((q) => x > q.x - 60 && x < q.x + q.w + 60 && y > q.y - 60 && y < q.y + q.h + 60)) continue;
      const i = (y * A.width + x) * 4; sum += (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2])) / 3; n++; }
    return n ? sum / n : 0; })()`);
  check("video: pixels away from the boxes are unchanged (mean diff < 3)", r < 3, String(r));
}
k.close();
console.log(results.every(Boolean) ? "\nALL PASS" : "\nFAILURES");
process.exit(results.every(Boolean) ? 0 : 1);
