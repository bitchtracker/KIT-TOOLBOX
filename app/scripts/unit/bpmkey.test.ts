// Unit tests: BPM & Key Finder (synthetic click tracks and chord progressions, Camelot / Open Key table, tap tempo,
// CSV) and the shared tag-writing helper used by Tag Editor and BPM & Key Finder.
// Run: node scripts/unit/bpmkey.test.ts
import * as B from "../../src/lib/bpmkey.ts";
import * as T from "../../src/lib/tagwrite.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const SR = B.ANALYSIS_RATE;

/** Deterministic noise (xorshift) so the tests never flake. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0x100000000;
  };
}

/** Click track: short decaying noise bursts on every beat, an accent on the downbeat, a little background noise. */
function clicks(bpm: number, seconds: number, seed = 1): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  const r = rng(seed);
  for (let i = 0; i < out.length; i++) out[i] = (r() - 0.5) * 0.002;
  const period = (60 / bpm) * SR;
  for (let beat = 0; ; beat++) {
    const start = Math.round(beat * period + 0.1 * SR);
    if (start >= out.length) break;
    const gain = beat % 4 === 0 ? 0.9 : 0.6;
    for (let i = 0; i < 0.03 * SR && start + i < out.length; i++) out[start + i] += gain * (r() * 2 - 1) * Math.exp(-i / (0.005 * SR));
  }
  return out;
}

const NOTE: Record<string, number> = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };
/** Chord progression: each chord = sine triad around octave 4 plus its root as a bass sine, 1 s per chord. */
function progression(chords: string[], repeats = 3, cents = 0): Float32Array {
  const per = SR;
  const out = new Float32Array(per * chords.length * repeats);
  const f = (midi: number) => 440 * 2 ** ((midi - 69 + cents / 100) / 12);
  let o = 0;
  for (let rep = 0; rep < repeats; rep++) {
    for (const c of chords) {
      const m = /^([A-G][#b]?)(m?)$/.exec(c)!;
      const root = NOTE[m[1]];
      const third = m[2] ? 3 : 4;
      const notes = [60 + root, 60 + root + third, 60 + root + 7, 36 + root];
      for (let i = 0; i < per; i++) {
        const env = Math.min(1, i / 400, (per - i) / 400);
        let s = 0;
        for (const note of notes) s += Math.sin((2 * Math.PI * f(note) * i) / SR);
        out[o + i] = 0.2 * env * s;
      }
      o += per;
    }
  }
  return out;
}

// ---------- tempo: click tracks ----------
for (const bpm of [90, 120, 128, 174]) {
  const a = B.analyze(clicks(bpm, 40, bpm), SR);
  ok(!!a.tempo && Math.abs(a.tempo.bpm - bpm) <= 1, `click track ${bpm} BPM → ${a.tempo?.bpm.toFixed(2)}`);
  ok(!!a.tempo && a.tempo.confidence >= 0.7, `click track ${bpm} BPM confidence ${a.tempo?.confidence.toFixed(2)}`);
  ok(!!a.tempo && Math.abs(a.tempo.half - bpm / 2) <= 0.5 && Math.abs(a.tempo.double - bpm * 2) <= 2, `click track ${bpm}: half/double alternatives`);
}
{
  // octave handling: the comb punishes the doubled tempo (half its teeth miss), so a slow pulse stays slow; the
  // prior only decides between a pulse and its slower octave, so fast pulses in the DJ range stay fast.
  const slow = B.analyze(clicks(70, 40, 7), SR).tempo;
  ok(!!slow && Math.abs(slow.bpm - 70) <= 1, `70 BPM is not doubled → ${slow?.bpm.toFixed(2)}`);
  const fast = B.analyze(clicks(160, 40, 8), SR).tempo;
  ok(!!fast && Math.abs(fast.bpm - 160) <= 1, `160 BPM is not halved → ${fast?.bpm.toFixed(2)}`);
  const offbeat = B.analyze(clicks(240, 40, 10), SR).tempo;
  ok(!!offbeat && Math.abs(offbeat.bpm - 120) <= 1 && Math.abs(offbeat.double - 240) <= 2, `240 BPM folds into range as 120 with 240 as double → ${offbeat?.bpm.toFixed(2)}`);
  const precise = B.analyze(clicks(127.5, 60, 9), SR).tempo;
  ok(!!precise && Math.abs(precise.bpm - 127.5) <= 0.15, `fractional tempo 127.5 → ${precise?.bpm.toFixed(2)}`);
}
{
  eq(B.analyze(new Float32Array(SR * 10), SR).tempo, null, "silence: no tempo");
  eq(B.analyze(new Float32Array(SR * 10), SR).key, null, "silence: no key");
  eq(B.analyze(clicks(120, 3), SR).tempo, null, "3 s is too short for a tempo");
  const noise = new Float32Array(SR * 30);
  const r = rng(42);
  for (let i = 0; i < noise.length; i++) noise[i] = (r() - 0.5) * 0.5;
  const t = B.analyze(noise, SR).tempo;
  ok(!t || t.confidence < 0.5, `steady noise has low tempo confidence (${t?.confidence.toFixed(2)})`);
}

// ---------- key: chord progressions ----------
const keyCases: [string, string[], string, string][] = [
  ["C major", ["C", "F", "G", "C", "Am", "Dm", "G", "C"], "C major", "8B"],
  ["A minor", ["Am", "Dm", "E", "Am", "F", "Dm", "E", "Am"], "A minor", "8A"],
  ["F# major", ["F#", "B", "C#", "F#", "D#m", "G#m", "C#", "F#"], "F# major", "2B"],
  ["Eb minor", ["Ebm", "Abm", "Bb", "Ebm", "B", "Abm", "Bb", "Ebm"], "Eb minor", "2A"],
  ["A minor (natural)", ["Am", "Dm", "Em", "Am", "Am", "F", "G", "Am"], "A minor", "8A"],
];
for (const [label, chords, name, cam] of keyCases) {
  const a = B.analyze(progression(chords), SR);
  eq(a.key ? B.keyName(a.key) : null, name, `key of ${label} progression`);
  eq(a.key ? B.camelot(a.key) : null, cam, `Camelot of ${label} progression`);
}
{
  // a quarter-tone-flat recording still lands on the right key (tuning estimate)
  const a = B.analyze(progression(["C", "F", "G", "C"], 3, -40), SR);
  eq(a.key ? B.keyName(a.key) : null, "C major", "C major tuned 40 cents flat");
  ok(Math.abs(a.tuningCents + 40) < 5, `tuning estimate ≈ -40 cents (${a.tuningCents.toFixed(1)})`);
  const k = B.analyze(progression(["Am", "Dm", "E", "Am"]), SR).key!;
  ok(k.confidence > 0.4 && k.confidence <= 1, `key confidence in range (${k.confidence.toFixed(2)})`);
}

// ---------- Camelot / Open Key ----------
const EXPECTED: [string, string, string][] = [
  // name, Camelot, Open Key (the usual DJ wheel)
  ["G# minor", "1A", "6m"], ["B major", "1B", "6d"], ["Eb minor", "2A", "7m"], ["F# major", "2B", "7d"],
  ["Bb minor", "3A", "8m"], ["Db major", "3B", "8d"], ["F minor", "4A", "9m"], ["Ab major", "4B", "9d"],
  ["C minor", "5A", "10m"], ["Eb major", "5B", "10d"], ["G minor", "6A", "11m"], ["Bb major", "6B", "11d"],
  ["D minor", "7A", "12m"], ["F major", "7B", "12d"], ["A minor", "8A", "1m"], ["C major", "8B", "1d"],
  ["E minor", "9A", "2m"], ["G major", "9B", "2d"], ["B minor", "10A", "3m"], ["D major", "10B", "3d"],
  ["F# minor", "11A", "4m"], ["A major", "11B", "4d"], ["C# minor", "12A", "5m"], ["E major", "12B", "5d"],
];
eq(B.KEY_TABLE.length, 24, "24 keys in the table");
eq(B.KEY_TABLE.map((k) => [k.name, k.camelot, k.openKey]), EXPECTED, "Camelot / Open Key wheel");
eq(new Set(B.KEY_TABLE.map((k) => k.camelot)).size, 24, "Camelot codes are unique");
eq(B.keyShort({ tonic: 9, minor: true }), "Am", "short: Am");
eq(B.keyShort({ tonic: 3, minor: true }), "Ebm", "short: Ebm");
eq(B.keyShort({ tonic: 6, minor: false }), "F#", "short: F#");
eq(B.keyIn({ tonic: 9, minor: true }, "camelot"), "8A", "notation: camelot");
eq(B.keyIn({ tonic: 9, minor: true }, "openkey"), "1m", "notation: open key");
eq(B.keyIn({ tonic: 9, minor: true }, "musical"), "Am", "notation: musical");

// ---------- analysis window ----------
eq(B.analysisWindow(200), { start: 20, length: 180 }, "window: 10 % in");
eq(B.analysisWindow(3600), { start: 360, length: B.MAX_SECONDS }, "window: capped at 6 min");
eq(B.analysisWindow(20), { start: 0, length: 20 }, "window: short files from the start");
eq(B.analysisWindow(NaN), { start: 0, length: B.MAX_SECONDS }, "window: unknown duration");
{
  const bytes = new Uint8Array([0x00, 0x80, 0xff, 0x7f, 0x00, 0x00]);
  const pcm = B.pcmFromS16(bytes);
  eq([pcm[0], pcm[1] > 0.9999, pcm[2]], [-1, true, 0], "s16le → float");
}

// ---------- tap tempo ----------
{
  let taps: number[] = [];
  for (let i = 0; i < 5; i++) taps = B.addTap(taps, 1000 + i * 500);
  eq(B.tapBpm(taps), 120, "taps every 500 ms = 120 BPM");
  taps = B.addTap(taps, 1000 + 4 * 500 + 2500);
  eq(taps.length, 1, "taps reset after 2 s idle");
  eq(B.tapBpm(taps), null, "one tap: no BPM yet");
  taps = [];
  for (let i = 0; i < 20; i++) taps = B.addTap(taps, i * (i < 10 ? 1000 : 400));
  eq(taps.length, B.TAP_WINDOW, "only the last taps are kept");
  ok(Math.abs(B.tapBpm(taps)! - 150) < 1e-9, "BPM from the last taps only");
}

// ---------- CSV ----------
{
  const csv = B.resultsToCsv([
    { name: "=cmd|' /C calc'!A0.mp3", path: "C:\\a\\x.mp3", status: "Done", tempo: { bpm: 128, confidence: 0.91, half: 64, double: 256 }, key: { tonic: 9, minor: true, confidence: 0.5, score: 0.8, runnerUp: { tonic: 0, minor: false } } },
    { name: "b, c.flac", path: "C:\\b.flac", status: "Failed: no audio", tempo: null, key: null },
  ]);
  const lines = csv.trimEnd().split("\r\n");
  eq(lines[0], "File,BPM,BPM confidence,Key,Camelot,Open Key,Key confidence,Status,Path", "CSV header");
  eq(lines[1], `'=cmd|' /C calc'!A0.mp3,128.0,91,A minor,8A,1m,50,Done,C:\\a\\x.mp3`, "CSV row neutralises formulas");
  eq(lines[2], `"b, c.flac",,,,,,,Failed: no audio,C:\\b.flac`, "CSV quotes commas, empty results");
  eq(B.csvCell("-5"), "'-5", "leading minus neutralised");
}

// ---------- tag writing (shared with Tag Editor) ----------
{
  const id3 = T.bpmKeyTags("mp3", 127.6, "Am");
  eq(id3, { meta: { TBPM: "128", TKEY: "Am" }, skipped: [] }, "mp3: TBPM + TKEY");
  eq(T.bpmKeyTags("flac", 90, "Ebm"), { meta: { BPM: "90", INITIALKEY: "Ebm" }, skipped: [] }, "flac: BPM + INITIALKEY");
  eq(T.bpmKeyTags("opus", 90, null), { meta: { BPM: "90" }, skipped: [] }, "opus: BPM only when no key");
  eq(T.bpmKeyTags("m4a", 174.2, "8A"), { meta: { tmpo: "174" }, skipped: ["key"] }, "m4a: tmpo only, key can't be written");
  eq(T.bpmKeyTags("wma", 120, "C"), { meta: { "WM/BeatsPerMinute": "120", "WM/InitialKey": "C" }, skipped: [] }, "wma: WM/ fields");
  eq(T.bpmKeyTags("wav", 120, "C"), null, "wav: no BPM/key fields");
  ok(T.canWriteBpmKey("mp3") && T.canWriteBpmKey("FLAC") && !T.canWriteBpmKey("aac"), "canWriteBpmKey");

  const mp3 = T.tagWriteArgs({ input: "C:\\in\\a.mp3", output: "C:\\out\\a.mp3", name: "a.mp3", meta: { TBPM: "128", TKEY: "Am" }, hasCover: true });
  eq(mp3.args, ["-i", "C:\\in\\a.mp3", "-map", "0", "-c", "copy", "-disposition:v:0", "attached_pic", "-id3v2_version", "3", "-map_metadata", "0",
    "-metadata", "TBPM=128", "-metadata", "TKEY=Am", "C:\\out\\a.mp3"], "mp3 args keep the cover and write ID3v2.3");
  const flac = T.tagWriteArgs({ input: "a.flac", output: "o.flac", name: "a.flac", meta: { BPM: " 90 ", INITIALKEY: "Ebm" }, hasCover: false });
  eq(flac.args, ["-i", "a.flac", "-map", "0", "-c", "copy", "-map_metadata", "0", "-metadata", "BPM=90", "-metadata", "INITIALKEY=Ebm", "o.flac"], "flac args (values trimmed)");
  const m4a = T.tagWriteArgs({ input: "a.m4a", output: "o.m4a", name: "a.m4a", meta: { tmpo: "174" }, hasCover: false });
  eq(m4a.args, ["-i", "a.m4a", "-map", "0", "-c", "copy", "-map_metadata", "0", "-metadata", "tmpo=174", "o.m4a"], "m4a args");
  const rep = T.tagWriteArgs({ input: "a.mp3", output: "o.mp3", name: "a.mp3", meta: {}, hasCover: false, cover: "replace", newCover: "c.jpg" });
  eq(rep.args, ["-i", "a.mp3", "-i", "c.jpg", "-map", "0:a", "-map", "1:v", "-c", "copy", "-disposition:v:0", "attached_pic", "-metadata:s:v", "title=Album cover",
    "-metadata:s:v", "comment=Cover (front)", "-id3v2_version", "3", "-map_metadata", "0", "o.mp3"], "replace cover");
  const wav = T.tagWriteArgs({ input: "a.wav", output: "o.wav", name: "a.wav", meta: { title: "x" }, hasCover: false, cover: "replace", newCover: "c.jpg" });
  eq(wav.args, ["-i", "a.wav", "-map", "0:a", "-c", "copy", "-map_metadata", "0", "-metadata", "title=x", "o.wav"], "replace cover on a format without covers");
  eq(wav.note, "a.wav: WAV files can't hold a cover picture here; tags were still saved.", "note for the dropped cover");
  const rm = T.tagWriteArgs({ input: "a.flac", output: "o.flac", name: "a.flac", meta: {}, hasCover: true, cover: "remove" });
  eq([rm.args, rm.note], [["-i", "a.flac", "-map", "0:a", "-c", "copy", "-map_metadata", "0", "o.flac"], undefined], "remove cover");
}

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
