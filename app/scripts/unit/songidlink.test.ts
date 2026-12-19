import assert from "node:assert/strict";
import { ERROR_TITLES, SongIdError, type SongMatch } from "../../src/lib/songid.ts";
import {
  atSample, backoffMs, defaultLinkSamples, estimateScanSeconds, fmtEta, fmtPos, linkCopyText, linkUrlError, mapYtdlpError,
  mergeScanHit, mergeTimedMatch, parseYtdlpInfo, scanSamples, validateLinkUrl, type LinkMatch,
} from "../../src/lib/songidplan.ts";

const makeMatch = (title: string, artist: string): SongMatch => ({
  title, artist, fields: [{ key: "title", label: "Title", value: title, source: "Shazam" }, { key: "artist", label: "Artist", value: artist, source: "Shazam" }],
  links: [{ key: "shazam", label: "Shazam", url: "https://www.shazam.com/track/1", search: false }], candidates: 1,
});

assert.equal(validateLinkUrl(""), "Paste a video link first.");
assert.equal(validateLinkUrl("not a link"), "That doesn't look like a valid link.");
assert.equal(validateLinkUrl("ftp://example.com/x"), "The link must start with http:// or https://.");
assert.equal(validateLinkUrl("https://www.youtube.com/watch?v=abc"), null);
assert.equal(validateLinkUrl("http://127.0.0.1:8080/song.mp3"), null);
assert.equal(linkUrlError("x")?.code, "invalid");

// default samples: short clips whole, long clips ~20/50/80%
let s = defaultLinkSamples(20);
assert.equal(s.length, 1);
assert.equal(s[0].whole, true);
assert.equal(s[0].length, 20);
assert.equal(s[0].fpLength, 12);
assert.ok(s[0].fpOffset > 0);
s = defaultLinkSamples(100);
assert.equal(s.length, 3);
assert.deepEqual(s.map((x) => x.start), [20, 50, 80]);
assert.equal(s[0].whole, false);
assert.equal(s[0].length, 15);
assert.equal(s[0].fpLength, 12);
s = defaultLinkSamples(0);
assert.equal(s[0].whole, true);
assert.equal(s[0].length, 0);
// at timestamp clamps to the clip
s = atSample(100, 42);
assert.deepEqual([s[0].start, s[0].length], [42, 15]);
s = atSample(100, 98);
assert.equal(s[0].start, 85);
s = atSample(10, 4);
assert.equal(s[0].whole, true);
assert.equal(s[0].fpOffset, 0);
// scan
s = scanSamples(70, 30);
assert.deepEqual(s.map((x) => x.start), [0, 30, 55]);
assert.deepEqual(s.map((x) => x.length), [15, 15, 15]);
assert.equal(scanSamples(20, 30)[0].whole, true);
assert.equal(scanSamples(61, 1).length > 1, true); // interval floor 5
assert.equal(scanSamples(70, 2)[1].start, 5);

// ETA and backoff
assert.equal(estimateScanSeconds(3, 7000, 2500), 21.5);
assert.equal(estimateScanSeconds(0), 0);
assert.equal(fmtEta(45), "about 45 s");
assert.equal(fmtEta(150), "about 2 min 30 s");
assert.equal(backoffMs(1), 30000);
assert.equal(backoffMs(2), 60000);
assert.equal(backoffMs(3, 1000), 4000);
assert.equal(backoffMs(10), 300000);
assert.equal(backoffMs(1, 50), 50);

// scan merging: consecutive same song extends; a different song starts a new range
const hits: LinkMatch[] = [];
mergeScanHit(hits, 0, 15, makeMatch("Song A", "Artist"));
mergeScanHit(hits, 60, 15, makeMatch("Song A", "Artist"));
assert.equal(hits.length, 1);
assert.deepEqual(hits[0].ranges, [{ start: 0, end: 75 }]);
assert.deepEqual(hits[0].times, [0, 60]);
mergeScanHit(hits, 120, 15, makeMatch("Song B", "Artist"));
assert.equal(hits.length, 2);
and_again: {
  mergeScanHit(hits, 180, 15, makeMatch("Song A", "Artist"));
  assert.equal(hits.length, 3); // non-consecutive repeat is a new occurrence
  break and_again;
}
// timed merging
const timed: LinkMatch[] = [];
mergeTimedMatch(timed, 50, makeMatch("Song A", "Artist"));
mergeTimedMatch(timed, 20, makeMatch("Song A", "Artist"));
assert.equal(timed.length, 1);
assert.deepEqual(timed[0].times, [20, 50]);

// yt-dlp metadata
const inf = parseYtdlpInfo({ title: " Clip ", duration: 123.4, uploader: "Me" }, "https://x");
assert.equal(inf.title, "Clip");
assert.equal(inf.duration, 123.4);
assert.equal(inf.isLive, false);
assert.equal(parseYtdlpInfo({ live_status: "is_live", duration: 10 }, "u").isLive, true);
assert.equal(parseYtdlpInfo({}, "u").duration, 0);

// yt-dlp errors
assert.equal(mapYtdlpError("ERROR: Private video. Sign in if you've been granted access").code, "private");
assert.equal(mapYtdlpError("ERROR: Sign in to confirm your age. This video may be inappropriate").code, "age");
assert.equal(mapYtdlpError("ERROR: Video unavailable").code, "removed");
assert.equal(mapYtdlpError("ERROR: The uploader has not made this video available in your country").code, "geo");
assert.equal(mapYtdlpError("ERROR: This live event will begin in 2 hours").code, "live");
assert.equal(mapYtdlpError("ERROR: Unable to download webpage: getaddrinfo failed").code, "offline");
assert.equal(mapYtdlpError("anything", false).code, "offline");
assert.equal(mapYtdlpError("ERROR: Unsupported URL: https://example.com").code, "download");
assert.ok(mapYtdlpError("ERROR: weird failure").message.includes("weird failure"));
for (const k of ["invalid", "download", "private", "age", "geo", "removed", "live"] as const) assert.ok(ERROR_TITLES[k]);

// copy text includes timestamps and links
const hit: LinkMatch = { match: makeMatch("Song A", "Artist"), times: [20], ranges: [{ start: 0, end: 75 }] };
const txt = linkCopyText(hit, "My video");
assert.ok(txt.includes("Found in: My video"));
assert.ok(txt.includes("Title: Song A"));
assert.ok(txt.includes("Time in video: 0:00 – 1:15"));
assert.equal(fmtPos(65), "1:05");
assert.equal(fmtPos(3661), "1:01:01");
assert.ok(new SongIdError("invalid", "x") instanceof Error);
console.log("songid link tests passed");
