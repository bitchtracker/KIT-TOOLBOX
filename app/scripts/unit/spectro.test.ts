// Unit tests for the Spectrogram & Waveform pure logic (src/lib/spectro.ts): FFT vs a naive DFT, sine peak bin,
// window sums, dB conversion and quantisation, colour map endpoints, log/linear frequency mapping, clipping,
// RMS, mid/side, loudnorm/ffprobe parsing, ticks and the stats text.
// Run: node scripts/unit/spectro.test.ts
import * as S from "../../src/lib/spectro.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const near = (a: number, b: number, tol: number, m: string) => ok(Math.abs(a - b) <= tol, `${m}: got ${a}, want ${b} ±${tol}`);

// ---------- FFT ----------
function dft(x: number[]): { re: number[]; im: number[] } {
  const N = x.length, re: number[] = [], im: number[] = [];
  for (let k = 0; k < N; k++) {
    let r = 0, i = 0;
    for (let t = 0; t < N; t++) { const a = (-2 * Math.PI * k * t) / N; r += x[t] * Math.cos(a); i += x[t] * Math.sin(a); }
    re.push(r); im.push(i);
  }
  return { re, im };
}
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 0x100000000) * 2 - 1;
for (const N of [1, 2, 8, 64, 256]) {
  const x = Array.from({ length: N }, rnd);
  const re = Float64Array.from(x), im = new Float64Array(N);
  S.fft(re, im);
  const ref = dft(x);
  let err = 0;
  for (let k = 0; k < N; k++) err = Math.max(err, Math.abs(re[k] - ref.re[k]), Math.abs(im[k] - ref.im[k]));
  ok(err < 1e-9, `fft N=${N} matches naive DFT (max err ${err})`);
}
{
  let threw = false;
  try { S.fft(new Float32Array(6), new Float32Array(6)); } catch { threw = true; }
  ok(threw, "fft rejects non power-of-two sizes");
}

// a pure sine peaks at its bin, and a full-scale bin-centred sine reads 0 dB after window normalisation
{
  const size = 1024, rate = 48000, k = 37;
  const f = (k * rate) / size;
  const frames = new Float32Array(size);
  for (let i = 0; i < size; i++) frames[i] = Math.sin((2 * Math.PI * f * i) / rate);
  for (const w of ["hann", "hamming", "blackman-harris", "rect"] as const) {
    const col = S.spectrumColumns(frames, 1, size, S.makeWindow(w, size));
    let best = 0;
    for (let b = 1; b < col.length; b++) if (col[b] > col[best]) best = b;
    eq(best, k, `sine peaks at bin ${k} (${w})`);
    near(S.dequantDb(col[k]), 0, 0.6, `full-scale sine reads 0 dB (${w})`);
  }
  // half-amplitude sine → −6 dB
  const half = frames.map((v) => v / 2);
  const col = S.spectrumColumns(half, 1, size, S.makeWindow("hann", size));
  near(S.dequantDb(col[k]), -6.02, 0.6, "half-amplitude sine reads −6 dB");
  // two frames are independent columns
  const two = new Float32Array(size * 2);
  two.set(frames, size);
  const cols = S.spectrumColumns(two, 2, size, S.makeWindow("hann", size));
  eq(cols[k], 0, "silent first frame is at the floor");
  ok(cols[size / 2 + 1 + k] > 250, "second frame has the sine");
}

// ---------- windows ----------
{
  const N = 1024;
  near(S.windowSum(S.makeWindow("rect", N)), N, 1e-6, "rectangular window sum = N");
  near(S.windowSum(S.makeWindow("hann", N)), N / 2, 1e-3, "periodic Hann sum = N/2");
  near(S.windowSum(S.makeWindow("hamming", N)), 0.54 * N, 1e-3, "periodic Hamming sum = 0.54 N");
  near(S.windowSum(S.makeWindow("blackman-harris", N)), 0.35875 * N, 1e-3, "periodic Blackman-Harris sum = 0.35875 N");
  const h = S.makeWindow("hann", N);
  near(h[0], 0, 1e-9, "Hann starts at 0");
  near(h[N / 2], 1, 1e-6, "Hann peaks at 1 in the middle");
}

// ---------- dB ----------
near(S.ampToDb(1), 0, 1e-12, "1.0 = 0 dBFS");
near(S.ampToDb(0.5), -6.0206, 1e-3, "0.5 = −6.02 dBFS");
eq(S.ampToDb(0), -Infinity, "silence = −∞");
near(S.dbToAmp(-20), 0.1, 1e-12, "−20 dB = 0.1");
eq(S.quantDb(0), 255, "0 dB quantises to 255");
eq(S.quantDb(5), 255, "over 0 dB clamps to 255");
eq(S.quantDb(-Infinity), 0, "−∞ quantises to 0");
eq(S.quantDb(S.DB_FLOOR - 10), 0, "below the floor clamps to 0");
near(S.dequantDb(S.quantDb(-42)), -42, 0.3, "quantise round trip within half a step");

// ---------- colour maps ----------
const rgb = (name: S.ColorMapName, i: number) => Array.from(S.colorMap(name).slice(i * 3, i * 3 + 3));
eq(rgb("magma", 0), [0, 0, 4], "magma low end");
eq(rgb("magma", 255), [252, 253, 191], "magma high end");
eq(rgb("inferno", 255), [252, 255, 164], "inferno high end");
eq(rgb("viridis", 0), [68, 1, 84], "viridis low end");
eq(rgb("viridis", 255), [253, 231, 37], "viridis high end");
eq(rgb("grayscale", 0), [0, 0, 0], "grayscale black");
eq(rgb("grayscale", 255), [255, 255, 255], "grayscale white");
eq(rgb("grayscale", 128), [128, 128, 128], "grayscale middle");
{
  const c = S.levelColors("grayscale", -100, 0);
  eq(c[255] >>> 0, 0xffffffff, "0 dB with a −100..0 range is white (opaque)");
  eq(c[0] >>> 0, 0xff000000, "the floor is black (opaque)");
  const mid = c[S.quantDb(-50)] & 0xff;
  ok(mid > 120 && mid < 136, `−50 dB sits mid-range (${mid})`);
}

// ---------- frequency mapping ----------
near(S.freqAtY(0, 100, 24000, false), 24000, 1e-9, "linear top = Nyquist");
near(S.freqAtY(100, 100, 24000, false), 0, 1e-9, "linear bottom = 0 Hz");
near(S.freqAtY(50, 100, 24000, false), 12000, 1e-9, "linear middle = Nyquist/2");
near(S.freqAtY(0, 100, 20000, true), 20000, 1e-6, "log top = Nyquist");
near(S.freqAtY(100, 100, 20000, true), 20, 1e-9, "log bottom = 20 Hz");
near(S.freqAtY(50, 100, 20000, true), Math.sqrt(20 * 20000), 1e-6, "log middle = geometric mean");
for (const log of [false, true]) {
  for (const f of [100, 1000, 15000]) near(S.freqAtY(S.yForFreq(f, 300, 22050, log), 300, 22050, log), f, 1e-6, `yForFreq inverts freqAtY (${log ? "log" : "lin"} ${f})`);
}
{
  const r = S.rowBins(10, 513, 24000, false);
  eq([r[0], r[1]], [461, 513], "linear top row covers the top bins");
  eq([r[18], r[19]], [0, 51], "linear bottom row starts at bin 0");
  let contiguous = true;
  for (let i = 1; i < 10; i++) if (r[i * 2 + 1] !== r[(i - 1) * 2]) contiguous = false;
  ok(contiguous, "linear rows tile the bins without gaps");
  const lg = S.rowBins(400, 513, 24000, true);
  let valid = true;
  for (let i = 0; i < 400; i++) if (!(lg[i * 2] < lg[i * 2 + 1] && lg[i * 2 + 1] <= 513)) valid = false;
  ok(valid, "log rows always have a non-empty bin range");
  ok(lg[399 * 2] <= 1, "log bottom row reaches the lowest bins");
}
{
  // paintColumns shows the loudest bin of each row
  const nb = 5, cache = new Uint8Array([0, 10, 20, 30, 40, 255, 0, 0, 0, 0]);
  const ranges = new Int32Array([3, 5, 0, 3]); // row 0 = bins 3-4, row 1 = bins 0-2
  const colors = new Uint32Array(256).map((_, i) => i);
  const img = new Uint32Array(4);
  S.paintColumns(cache, nb, 0, 2, ranges, colors, img, 2);
  eq(Array.from(img), [40, 0, 20, 255], "paintColumns picks the row maximum per column");
}
{
  const t = S.freqTicks(22050, 300, true);
  ok(t.some((x) => x.f === 1000) && t.every((x, i) => i === 0 || x.y < t[i - 1].y), "log ticks include 1 kHz and go upwards");
}

// ---------- clipping ----------
{
  const s = [0, 0.5, 1, 1, 1, 0.2, 1, 1, 0, -1, -1, -1, -1, 0.3, 1.2, 0];
  eq(S.detectClips(s), [{ start: 2, len: 3 }, { start: 9, len: 4 }, { start: 14, len: 1 }], "runs of ≥3 full-scale samples and overs are clipping");
  eq(S.detectClips([0.9, 0.95, 0.99]), [], "loud but unclipped audio has no clips");
  eq(S.detectClips([1, 1, 1]), [{ start: 0, len: 3 }], "a run at the very end is reported");
  eq(S.detectClips([1, 1], 0.999, 2), [{ start: 0, len: 2 }], "custom minimum run");
}

// ---------- RMS / peak ----------
{
  const A = 0.8, N = 48000;
  const sine = Float32Array.from({ length: N }, (_, i) => A * Math.sin((2 * Math.PI * 1000 * i) / 48000));
  const st = S.peakRms(sine);
  near(st.rms, A / Math.SQRT2, 1e-4, "sine RMS = A/√2");
  near(st.peak, A, 1e-4, "sine peak = A");
  const sq = S.peakRms([0.5, -0.5, 0.5, -0.5]);
  near(sq.rms, 0.5, 1e-12, "square wave RMS = A");
  eq(S.peakRms([]), { peak: 0, rms: 0 }, "empty input");
}

// ---------- mid / side ----------
{
  const ms = S.midSide([1, 0.5, -0.2], [1, -0.5, 0.2]);
  eq(Array.from(ms.mid).map((v) => +v.toFixed(6)), [1, 0, 0], "mid = (L+R)/2");
  eq(Array.from(ms.side).map((v) => +v.toFixed(6)), [0, 0.5, -0.2], "side = (L−R)/2");
  const mono = S.midSide([0.3, -0.7], [0.3, -0.7]);
  eq(Array.from(mono.side), [0, 0], "identical channels have no side");
}

// ---------- loudnorm / ffprobe ----------
{
  const err = `[Parsed_loudnorm_0 @ 000001] \n{\n\t"input_i" : "-16.32",\n\t"input_tp" : "-1.05",\n\t"input_lra" : "6.40",\n\t"input_thresh" : "-26.6",\n\t"output_i" : "-14.0"\n}\n`;
  eq(S.parseLoudnorm(err), { i: -16.32, tp: -1.05, lra: 6.4 }, "parseLoudnorm reads the JSON block");
  eq(S.parseLoudnorm("no json"), null, "parseLoudnorm without output");
  const sil = S.parseLoudnorm(`{"input_i" : "-inf", "input_tp" : "-inf", "input_lra" : "0.00"}`);
  eq(sil?.i, -Infinity, "silent input reads −∞ LUFS");
}
{
  const json = JSON.stringify({
    streams: [
      { codec_type: "video", codec_name: "h264" },
      { codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "48000", tags: { language: "eng" } },
      { codec_type: "audio", codec_name: "ac3", channels: 6, sample_rate: "48000", channel_layout: "5.1(side)", tags: { language: "deu", title: "Surround" } },
    ],
    format: { duration: "61.5" },
  });
  const p = S.parseProbe(json);
  eq(p.duration, 61.5, "probe duration");
  eq(p.hasVideo, true, "probe sees the video stream");
  eq(p.tracks.map((t) => [t.index, t.codec, t.channels, t.rate]), [[0, "aac", 2, 48000], [1, "ac3", 6, 48000]], "audio tracks numbered in file order");
  eq(S.trackLabel(p.tracks[1]), "Track 2 · AC3 · 5.1(side) · 48 kHz · deu · Surround", "track label");
  eq(S.decodeFormat(p.tracks[1]), { channels: 2, rate: 48000 }, "surround decodes to stereo");
  eq(S.decodeFormat({ channels: 1, rate: 192000 }), { channels: 1, rate: 96000 }, "mono stays mono, rate capped at 96 kHz");
  eq(S.parseProbe("{}").tracks, [], "empty probe");
  eq(S.parseProbe(JSON.stringify({ streams: [{ codec_type: "video", disposition: { attached_pic: 1 } }] })).hasVideo, false, "cover art is not video");
}

// ---------- time ----------
eq(S.fmtTime(0), "0:00.0", "fmtTime zero");
eq(S.fmtTime(83.25, 0.01), "1:23.25", "fmtTime minutes");
eq(S.fmtTime(3723, 1), "1:02:03", "fmtTime hours");
eq(S.fmtTime(59.96, 0.1), "1:00.0", "fmtTime rounds up into the next minute");
{
  const t = S.timeTicks(0, 60, 600);
  eq(t.step, 10, "60 s over 600 px → 10 s ticks");
  eq(t.ticks, [0, 10, 20, 30, 40, 50, 60], "tick positions");
  const z = S.timeTicks(1.0003, 0.01, 1000);
  ok(z.step <= 0.001 && z.ticks.every((x) => x >= 1.0003 && x <= 1.0103 + 1e-9), "zoomed ticks stay inside the view");
}
eq(S.noteName(440), "A4", "A4");
eq(S.noteName(261.63), "C4", "middle C");
eq(S.fmtHz(1500), "1.5 kHz", "fmtHz kHz");
eq(S.fmtHz(440.2), "440 Hz", "fmtHz Hz");

// ---------- stats text ----------
{
  const txt = S.statsText("song.wav", "WAV · 44.1 kHz · stereo · 0:03.00", [
    { label: "Whole file", from: 0, to: 3, lanes: [{ name: "Left", peak: 1, rms: 1 / Math.SQRT2 }], clips: 2, loudness: { i: -9.5, tp: 0.1, lra: 3 } },
  ]);
  ok(txt.includes("peak     0.0 dBFS") && txt.includes("RMS    -3.0 dBFS"), "stats text has peak and RMS");
  ok(txt.includes("Clipping: 2 places") && txt.includes("Integrated loudness: -9.5 LUFS"), "stats text has clipping and LUFS");
}

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
