// Unit tests for src/lib/transcribe.ts. Run: node scripts/unit/transcribe.test.ts
import assert from "node:assert/strict";
import {
  parseCloudTranscription, parseDetectedLanguage, parseProgress, parseSegmentLine, parseStamp, parseWhisperJson, render, segmentAt, shortStamp, srtStamp, toJson, toSrt, toTxt, toVtt, vttStamp,
  type Transcript,
} from "../../src/lib/transcribe.ts";

// timestamps
assert.equal(parseStamp("00:01:02,500"), 62.5);
assert.equal(parseStamp("01:02.5"), 62.5);
assert.equal(parseStamp("1:00:00.040"), 3600.04);
assert.ok(Number.isNaN(parseStamp("hello")));
assert.equal(srtStamp(3661.0049), "01:01:01,005");
assert.equal(vttStamp(0.5), "00:00:00.500");
assert.equal(srtStamp(-3), "00:00:00,000");
assert.equal(shortStamp(62.54), "1:02.5");
assert.equal(shortStamp(3723), "1:02:03.0");

// live output lines
assert.equal(parseProgress("whisper_print_progress_callback: progress =  42%"), 0.42);
assert.equal(parseProgress("progress = 100%"), 1);
assert.equal(parseProgress("main: processing"), null);
assert.deepEqual(parseDetectedLanguage("whisper_full_with_state: auto-detected language: de (p = 0.987200)"), { code: "de", p: 0.9872 });
assert.equal(parseDetectedLanguage("nothing"), null);
assert.deepEqual(parseSegmentLine("[00:00:02.400 --> 00:00:06.000]   Das ist ein Test."), { start: 2.4, end: 6, text: "Das ist ein Test." });
assert.equal(parseSegmentLine("whisper_init: foo"), null);

// whisper.cpp --output-json-full (excerpt of a real file, tokens include special ones and split words)
const tok = (text: string, from: number, to: number, p = 0.9) => ({ text, offsets: { from, to }, p });
const json = JSON.stringify({
  result: { language: "en" },
  transcription: [
    { offsets: { from: 0, to: 2000 }, text: " Hello and welcome.", tokens: [tok("[_BEG_]", 0, 0), tok(" Hello", 180, 430), tok(" and", 430, 700), tok(" wel", 700, 900), tok("come", 900, 1200), tok(".", 1200, 1300), tok("[_TT_100]", 2000, 2000)] },
    { offsets: { from: 2400, to: 3000 }, text: "  ", tokens: [] },
    { offsets: { from: 3000, to: 4500 }, text: " Second one", tokens: [tok(" Second", 3000, 3700), tok(" one", 3700, 4500)] },
    { offsets: { from: 4500, to: 6000 }, text: " Süße Grüße", tokens: [tok(" S", 4500, 4600), tok("\uFFFD", 4600, 4700), tok(" Gr\uFFFD", 4700, 5000)] },
  ],
});
const t = parseWhisperJson(json);
assert.equal(t.language, "en");
assert.equal(t.segments.length, 3, "blank segment dropped");
assert.deepEqual(t.segments[0].words?.map((w) => w.text), ["Hello", "and", "welcome."]);
assert.deepEqual([t.segments[0].words![2].start, t.segments[0].words![2].end], [0.7, 1.3]);
assert.equal(t.segments[2].words, undefined, "broken multi-byte tokens: no word times");
assert.equal(t.segments[2].text, "Süße Grüße");
assert.throws(() => parseWhisperJson("nope"), /could not be read/);
assert.throws(() => parseWhisperJson("{}"), /unexpected format/);

// writers
const tr: Transcript = { language: "en", segments: [
  { start: 0, end: 2.5, text: "Hello & <welcome>." },
  { start: 2, end: 2.05, text: "Overlap\nand tiny" },
  { start: 5, end: 7.25, text: "Last." },
] };
assert.equal(toTxt(tr), "Hello & <welcome>.\nOverlap\nand tiny\nLast.\n");
const srt = toSrt(tr);
assert.equal(srt, "1\r\n00:00:00,000 --> 00:00:02,000\r\nHello & <welcome>.\r\n\r\n2\r\n00:00:02,000 --> 00:00:02,100\r\nOverlap and tiny\r\n\r\n3\r\n00:00:05,000 --> 00:00:07,250\r\nLast.\r\n");
const vtt = toVtt(tr);
assert.ok(vtt.startsWith("WEBVTT\r\n\r\n00:00:00.000 --> 00:00:02.000\r\nHello &amp; &lt;welcome>."));
assert.ok(!vtt.includes(","), "VTT uses dots");
assert.equal(toSrt({ language: "", segments: [] }), "");

const j = JSON.parse(toJson(t, "a.mp3"));
assert.equal(j.source, "a.mp3");
assert.equal(j.language, "en");
assert.equal(j.text, "Hello and welcome. Second one Süße Grüße");
assert.deepEqual(j.segments[0].words[1], { start: 0.43, end: 0.7, word: "and", probability: 0.9 });
assert.equal(render("json", t), toJson(t));
assert.equal(render("srt", t), toSrt(t));

// cloud verbose_json
const c = parseCloudTranscription(JSON.stringify({ language: "english", duration: 3, text: "Hi there", segments: [{ start: 0, end: 1.5, text: " Hi there" }], words: [{ word: "Hi", start: 0, end: 0.5 }, { word: "there", start: 0.6, end: 1.4 }] }));
assert.equal(c.segments[0].text, "Hi there");
assert.equal(c.segments[0].words?.length, 2);
assert.equal(parseCloudTranscription(JSON.stringify({ text: "Only text", duration: 4 })).segments[0].end, 4);
assert.throws(() => parseCloudTranscription("<html>"), /not JSON/);

// current segment lookup
assert.equal(segmentAt(tr.segments, -1), -1);
assert.equal(segmentAt(tr.segments, 0), 0);
assert.equal(segmentAt(tr.segments, 3), 1);
assert.equal(segmentAt(tr.segments, 99), 2);
console.log("transcribe unit tests OK");
