// Unit tests for Text to Speech helpers (src/lib/tts.ts). Run: node scripts/unit/tts.test.ts
import assert from "node:assert/strict";
import {
  concatList, docxXmlToText, encodeArgs, exportArgs, filterArgs, lengthScale, pieceFilter, pitchFilter, placeCues, planTempo, previewSample, silenceArgs,
  speechCues, splitText, stripMarkdown, wavInfo,
} from "../../src/lib/tts.ts";

// sentence splitter
const t = (s: string, max?: number) => splitText(s, max).map((c) => c.text);
assert.deepEqual(t("Hello world. How are you? Fine!"), ["Hello world. How are you? Fine!"]);
assert.deepEqual(t("Hello world. How are you? Fine!", 14), ["Hello world.", "How are you?", "Fine!"]);
assert.deepEqual(t("Dr. Smith paid 3.50 euros. Then he left.", 28), ["Dr. Smith paid 3.50 euros.", "Then he left."]);
assert.deepEqual(t("See example.com now. Done."), ["See example.com now. Done."]);
assert.deepEqual(t('He said "stop." Then went.', 18), ['He said "stop."', "Then went."]);
assert.deepEqual(t("你好。再见！", 3), ["你好。", "再见！"]);
const long = "one, two, three, four, five, six, seven, eight, nine, ten";
assert.ok(t(long, 20).every((x) => x.length <= 20) && t(long, 20).join(" ") === long);
assert.ok(t("x".repeat(50), 20).every((x) => x.length <= 20));
const paras = splitText("First line.\nSecond line.\n\nNew paragraph.");
assert.deepEqual(paras.map((c) => [c.text, c.paragraphEnd]), [["First line.", true], ["Second line.", true], ["New paragraph.", true]]);
assert.deepEqual(splitText("a b\n\n\n  \n---\n"), [{ text: "a b", paragraphEnd: true }]);
assert.equal(splitText("").length, 0);
assert.equal(previewSample("One. Two. Three. " + "word ".repeat(100), 30), "One. Two. Three.");
assert.equal(stripMarkdown("# Title\n\nSome **bold** and [a link](http://x.y) `code`.\n- item\n```\nskip\n```"), "Title.\n\nSome bold and a link code.\nitem\n");

// docx
assert.equal(docxXmlToText('<w:p><w:r><w:t>Hello &amp; </w:t></w:r><w:r><w:t xml:space="preserve">world</w:t></w:r></w:p><w:p></w:p><w:p><w:r><w:t>Two</w:t><w:tab/><w:t>x</w:t></w:r></w:p>'), "Hello & world\n\nTwo x");

// subtitles: tags stripped, empty cues dropped, numbering kept
const srt = "1\n00:00:01,000 --> 00:00:03,000\n<i>Hello</i>\nthere\n\n2\n00:00:03,500 --> 00:00:04,000\n♪\n\n3\n00:00:05,000 --> 00:00:06,500\nBye.\n";
const cues = speechCues(srt);
assert.deepEqual(cues, [{ n: 1, start: 1, end: 3, text: "Hello there" }, { n: 3, start: 5, end: 6.5, text: "Bye." }]);

// tempo plan: fits → 1; overflow → just enough; capped → warning; never slows down
{
  const c = [{ n: 1, start: 0, end: 2 }, { n: 2, start: 2, end: 4 }, { n: 3, start: 4, end: 6 }];
  const r = planTempo(c, [1, 3, 6], 1.5);
  assert.deepEqual(r.tempo, [1, 1.5, 1.5]);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /Cue 3.*still 2\.0 s too long/);
  assert.deepEqual(planTempo(c, [2.5, 0.2, 2], 2).warnings, []);
  assert.equal(planTempo(c, [2.5, 0.2, 2], 2).tempo[0], 1.25);
}

// placement: at start times, pushed after an overlong cue, padded to the last cue end
{
  const c = [{ start: 1, end: 3 }, { start: 3.5, end: 5 }, { start: 10, end: 12 }];
  const r = placeCues(c, [1.5, 2.5, 1]);
  assert.deepEqual(r.places.map((p) => [p.start, p.gapBefore, p.late]), [[1, 1, 0], [3.5, 1, 0], [10, 4, 0]]);
  assert.equal(r.total, 12);
  const o = placeCues([{ start: 0, end: 1 }, { start: 1.2, end: 2 }], [2, 1]);
  assert.deepEqual(o.places.map((p) => [p.start, p.gapBefore]), [[0, 0], [2, 0]]);
  assert.ok(Math.abs(o.places[1].late - 0.8) < 1e-9);
  assert.equal(o.total, 3);
  assert.equal(placeCues([], []).total, 0);
}

// wav
{
  const b = new Uint8Array(44 + 44100);
  const dv = new DataView(b.buffer);
  b.set([..."RIFF"].map((ch) => ch.charCodeAt(0)), 0); b.set([..."WAVE"].map((ch) => ch.charCodeAt(0)), 8); b.set([..."fmt "].map((ch) => ch.charCodeAt(0)), 12);
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 22050, true); dv.setUint32(28, 44100, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  b.set([..."data"].map((ch) => ch.charCodeAt(0)), 36); dv.setUint32(40, 0xffffffff, true);
  const w = wavInfo(b);
  assert.deepEqual([w.rate, w.channels, w.bits, w.seconds], [22050, 1, 16, 1]);
  assert.throws(() => wavInfo(new Uint8Array(20)));
}

// ffmpeg builders
assert.deepEqual(encodeArgs("mp3", "128k"), ["-c:a", "libmp3lame", "-b:a", "128k"]);
assert.deepEqual(encodeArgs("m4a", "96k"), ["-c:a", "aac", "-b:a", "96k"]);
assert.deepEqual(encodeArgs("wav", "128k"), ["-c:a", "pcm_s16le"]);
assert.equal(pitchFilter(0, 22050), "");
assert.equal(pitchFilter(12, 22050), "asetrate=44100,aresample=22050,atempo=0.629961".replace("44100", String(Math.round(22050 * 2 ** (8 / 12)))).replace("0.629961", (1 / 2 ** (8 / 12)).toFixed(6)), "pitch is clamped to ±8 semitones");
assert.equal(pitchFilter(-2, 22050), `asetrate=${Math.round(22050 * 2 ** (-2 / 12))},aresample=22050,atempo=${(2 ** (2 / 12)).toFixed(6)}`);
assert.equal(pieceFilter({ semitones: 0, rate: 22050, tempo: 1.001 }), "");
assert.equal(pieceFilter({ semitones: 0, rate: 22050, tempo: 1.5 }), "atempo=1.5000");
assert.ok(pieceFilter({ semitones: 3, rate: 24000, tempo: 1.2 }).startsWith("atempo=1.2000,asetrate="));
assert.equal(lengthScale(2), 0.5);
assert.equal(lengthScale(0.5), 2);
assert.deepEqual(silenceArgs(22050, 1, 0.5, "s.wav").slice(6, 8), ["-i", "anullsrc=r=22050:cl=mono"]);
assert.deepEqual(filterArgs("a.wav", "b.wav", "atempo=1.2"), ["-hide_banner", "-v", "error", "-y", "-i", "a.wav", "-af", "atempo=1.2", "-c:a", "pcm_s16le", "b.wav"]);
assert.equal(
  concatList([{ file: "C:\\t\\it's.wav" }, { silence: "C:\\t\\s.wav", seconds: 1.5 }, { silence: "C:\\t\\s.wav", seconds: 0 }]),
  "ffconcat version 1.0\nfile 'C:/t/it'\\''s.wav'\nfile 'C:/t/s.wav'\ninpoint 0\noutpoint 1.5000\n",
);
assert.deepEqual(exportArgs({ list: "l.txt", output: "o.mp3", format: "mp3", bitrate: "128k" }), ["-hide_banner", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", "l.txt", "-vn", "-c:a", "libmp3lame", "-b:a", "128k", "o.mp3"]);
{
  const a = exportArgs({ list: "l.txt", output: "o.m4a", format: "m4a", bitrate: "96k", filter: "atempo=1.1", padTo: 12 });
  assert.equal(a[a.indexOf("-af") + 1], "atempo=1.1,apad=whole_dur=12.000");
  assert.ok(a.includes("+faststart"));
}
console.log("tts.test.ts OK");
