// Unit tests: Song Identifier (signature generator vs. an independent reference, container format, response
// parsing, field mapping, Apple Music enrichment, error mapping, sections, copy text).
// Run: node scripts/unit/songid.test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as G from "../../src/lib/songsig.ts";
import * as S from "../../src/lib/songid.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const FX = join(import.meta.dirname, "..", "..", "test", "fixtures", "song-id");
const fx = (name: string) => new Uint8Array(readFileSync(join(FX, name)));
const json = (name: string) => JSON.parse(readFileSync(join(FX, name), "utf8"));
const throwsCode = (f: () => unknown, code: string, m: string) => {
  try { f(); ok(false, `${m}: did not throw`); } catch (e) { eq((e as S.SongIdError).code, code, m); }
};

// ---------- CRC-32 / base64 ----------
eq(G.crc32(new TextEncoder().encode("123456789")), 0xcbf43926, "crc32 check value");
eq(G.crc32(new Uint8Array()), 0, "crc32 of nothing");
eq(G.toBase64(new TextEncoder().encode("Kit!")), "S2l0IQ==", "base64");

// ---------- FFT ----------
{
  const frame = new Float64Array(2048);
  for (let i = 0; i < 2048; i++) frame[i] = Math.cos((2 * Math.PI * 64 * i) / 2048) * 1000;
  const p = G.powerSpectrum(frame);
  let best = 0;
  for (let k = 1; k < p.length; k++) if (p[k] > p[best]) best = k;
  eq(best, 64, "FFT peak bin of a bin-64 cosine");
  ok(Math.abs(p[64] - (1024000 ** 2) / (1 << 17)) / p[64] < 1e-9, "FFT magnitude = (N/2·A)²/2^17");
  ok(p[10] === 1e-10, "FFT floor clamp 1e-10");
}

// ---------- signature vs. reference (ShazamIO's algorithm, see scripts/songsig-oracle.py) ----------
{
  const pcm = G.pcmFromBytes(fx("sig-input-4s.s16le"));
  eq(pcm.length, 64000, "4 s of 16 kHz PCM");
  const sig = G.makeSignature(pcm);
  const mine = G.encodeSignature(sig);
  const ref = fx("sig-reference.sig");
  eq(mine.length, ref.length, "signature length = reference");
  ok(mine.every((b, i) => b === ref[i]), "signature bytes identical to the reference implementation");
  const r = G.decodeSignature(ref);
  eq(G.peakCount(sig), [...r.bands.values()].reduce((a, l) => a + l.length, 0), "peak count = reference");
  eq(r.samples, 64000, "decoded sample count");
  eq(r.sampleRate, 16000, "decoded sample rate");
  eq([...sig.bands.keys()].sort(), [0, 1, 2, 3], "all four bands present");
  // header layout
  const dv = new DataView(mine.buffer);
  eq(dv.getUint32(0, true), 0xcafe2580, "magic 1");
  eq(dv.getUint32(12, true), 0x94119c00, "magic 2");
  eq(dv.getUint32(8, true), mine.length - 48, "size minus header");
  eq(dv.getUint32(28, true) >>> 27, 3, "sample-rate id 3 = 16 kHz");
  eq(dv.getUint32(40, true), 64000 + 3840, "samples + 0.24 s");
  eq(dv.getUint32(44, true), 0x7c0000, "fixed value");
  eq(dv.getUint32(48, true), 0x40000000, "first TLV tag");
  eq(dv.getUint32(4, true), G.crc32(mine.subarray(8)), "CRC over everything after byte 8");
  // round trip through the decoder
  const back = G.decodeSignature(mine);
  const sorted = (x: G.Signature) => JSON.stringify([...x.bands.entries()].sort((a, b) => a[0] - b[0]));
  ok(sorted(back) === sorted(sig), "encode → decode round trip");
  // a flipped byte is detected
  const bad = mine.slice();
  bad[100] ^= 0xff;
  let threw = false;
  try { G.decodeSignature(bad); } catch { threw = true; }
  ok(threw, "CRC catches a corrupted signature");
  const uri = G.signatureUri(sig);
  ok(uri.startsWith("data:audio/vnd.shazam.sig;base64,") && uri.length < 4000, "data URI, small (a few KB)");
  // peaks are time-ordered per band and inside the band's frequency range
  const ranges: Record<number, [number, number]> = { 0: [250, 520], 1: [520, 1450], 2: [1450, 3500], 3: [3500, 5500] };
  let ordered = true, inRange = true;
  for (const [b, list] of sig.bands) {
    for (let i = 0; i < list.length; i++) {
      if (i && list[i].pass < list[i - 1].pass) ordered = false;
      const hz = list[i].bin * (16000 / 2 / 1024 / 64);
      if (hz < ranges[b][0] - 1 || hz > ranges[b][1] + 1) inRange = false;
    }
  }
  ok(ordered, "peaks time-ordered");
  ok(inRange, "peaks inside their band");
}

// ---------- synthetic signals ----------
{
  eq(G.peakCount(G.makeSignature(new Int16Array(16000 * 4))), 0, "silence → no peaks");
  eq(G.makeSignature(new Int16Array(100)).samples, 0, "less than one 128-sample block → 0 samples");
  // 1 kHz tone bursts with a decaying envelope, one per second (a peak must stand out in time)
  const pcm = new Int16Array(16000 * 6);
  for (let i = 0; i < pcm.length; i++) {
    const t = (i % 16000) / 16000;
    pcm[i] = Math.round(12000 * Math.exp(-t * 20) * Math.sin((2 * Math.PI * 1000 * i) / 16000));
  }
  const sig = G.makeSignature(pcm);
  const b1 = sig.bands.get(1) ?? [];
  eq(b1.length, 6, "one 520–1450 Hz peak per burst");
  ok(b1.every((p) => Math.abs(p.bin * (16000 / 2 / 1024 / 64) - 1000) < 2), "burst peaks at 1000 Hz (sub-bin interpolation)");
  eq(b1.map((p, i) => (i ? p.pass - b1[i - 1].pass : 0)), [0, 125, 125, 125, 125, 125], "peaks 125 passes (1 s) apart");
  ok(b1.every((p) => p.magnitude > (sig.bands.get(2)?.[0]?.magnitude ?? 0)), "the tone is louder than its quantisation harmonics");
  eq(sig.samples, 96000, "all whole blocks counted");
}

// ---------- recognition response (real captured answer for "Monkeys Spinning Monkeys") ----------
const resp = json("shazam-response-monkeys.json");
const m = S.parseRecognition(resp)!;
ok(!!m, "match parsed");
eq(m.title, "Monkeys Spinning Monkeys", "title");
eq(m.artist, "Kevin MacLeod & Kevin", "artist");
const field = (mm: S.SongMatch, k: string) => mm.fields.find((f) => f.key === k)?.value;
eq(field(m, "album"), "Monkeys Spinning Monkeys - Single", "album from SONG section");
eq(field(m, "label"), "Kevin MacLeod", "label");
eq(field(m, "year"), "2019", "release year");
eq(field(m, "genre"), "Soundtrack", "genre");
eq(field(m, "isrc"), "USUAN1400011", "ISRC");
eq(field(m, "featured"), undefined, "no featured artists invented");
eq(field(m, "duration"), undefined, "no duration before enrichment");
eq(field(m, "albumartist"), undefined, "no album artist before enrichment");
ok(m.fields.every((f) => f.source === "Shazam"), "all fields sourced from Shazam");
ok(!m.fields.some((f) => /confidence/i.test(f.label)), "no confidence field (Shazam has none)");
ok(m.artwork?.startsWith("https://is1-ssl.mzstatic.com/") ?? false, "artwork URL");
eq(m.appleTrackId, "1667934060", "Apple track id");
eq(m.appleAlbumId, "1667933650", "Apple album id");
ok(Math.abs((m.offset ?? 0) - 60.01) < 0.01, "match offset");
eq(m.candidates, 2, "two candidate recordings");
const link = (mm: S.SongMatch, k: string) => mm.links.find((l) => l.key === k);
eq(link(m, "shazam")?.url, "https://www.shazam.com/track/218585963/monkeys-spinning-monkeys", "Shazam link");
eq(link(m, "apple")?.url, "https://music.apple.com/us/album/monkeys-spinning-monkeys/1667933650?i=1667934060", "Apple Music link without tracking parameters");
eq(link(m, "apple")?.search, false, "Apple link is direct");
eq(link(m, "spotify")?.url, "https://open.spotify.com/search/Monkeys%20Spinning%20Monkeys%20Kevin%20MacLeod", "Spotify search link from the answer");
eq(link(m, "spotify")?.search, true, "Spotify marked as search");
eq(link(m, "deezer")?.url, "https://www.deezer.com/search/Monkeys%20Spinning%20Monkeys%20Kevin%20MacLeod%20%26%20Kevin", "Deezer search");
eq(link(m, "youtube")?.search, true, "YouTube search when no video is named");
ok(link(m, "youtubemusic")?.url.startsWith("https://music.youtube.com/search?q=") ?? false, "YouTube Music search");
ok(m.links.every((l) => l.url.startsWith("https://")), "all links https");
eq(S.lookupUrl(m), "https://itunes.apple.com/lookup?id=1667934060,1667933650", "iTunes lookup URL");

// enrichment (real captured iTunes lookup)
const e = S.mergeItunes(m, json("itunes-lookup-monkeys.json"));
eq(field(e, "albumartist"), "Kevin MacLeod & Kevin", "album artist from the album record");
eq(field(e, "date"), "2019-10-10", "release date");
eq(field(e, "duration"), "2:05", "duration 125000 ms");
eq(field(e, "album"), "Monkeys Spinning Monkeys - Single", "Shazam's album kept");
eq(e.fields.find((f) => f.key === "album")?.source, "Shazam", "album stays sourced from Shazam");
eq(e.fields.find((f) => f.key === "duration")?.source, "Apple Music", "duration sourced from Apple Music");
eq(e.fields.map((f) => f.key), ["title", "artist", "album", "albumartist", "date", "year", "genre", "duration", "label", "isrc"], "field order");
eq(S.mergeItunes(m, { results: [{ wrapperType: "track", trackId: 999, trackTimeMillis: 1000 }] }).fields.length, m.fields.length, "lookup for another track id is ignored");
eq(S.mergeItunes(m, null).fields.length, m.fields.length, "bad lookup ignored");

// copy text
const all = S.copyAllText(e);
ok(all.startsWith("Title: Monkeys Spinning Monkeys\nArtist: Kevin MacLeod & Kevin\n"), "copy-all starts with title/artist");
ok(all.includes("ISRC: USUAN1400011") && all.includes("Spotify (search): https://open.spotify.com/search/"), "copy-all has fields + links");

// no match / malformed
eq(S.parseRecognition(json("shazam-response-nomatch.json")), null, "empty matches → no match");
throwsCode(() => S.parseRecognition({ tagid: "x" }), "unexpected", "missing matches list");
throwsCode(() => S.parseRecognition({ matches: [{ id: "1" }] }), "unexpected", "match without track");
{
  const mini = S.parseRecognition({ matches: [{ id: "1", offset: "x" }], track: { title: "Only Title" } })!;
  eq(mini.fields.map((f) => f.key), ["title"], "minimal answer → only title shown");
  eq(mini.offset, undefined, "bad offset hidden");
  eq(mini.artwork, undefined, "no artwork");
  eq(mini.appleTrackId, undefined, "no Apple id");
  eq(S.lookupUrl(mini), "", "no lookup without Apple id");
  eq(mini.links.filter((l) => !l.search).length, 0, "only search links when the answer names none");
}
{
  const t = S.parseRecognition({ matches: [{}], track: { title: "Song (feat. Anna & Ben)", subtitle: "Carl", isrc: "bad", images: { coverart: "http://insecure/x.jpg" },
    sections: [{ type: "VIDEO", youtubeurl: { actions: [{ uri: "https://www.youtube.com/watch?v=abcdefghijk" }] } }] } })!;
  eq(field(t, "featured"), "Anna & Ben", "featured artists from the title");
  eq(field(t, "isrc"), undefined, "invalid ISRC hidden");
  eq(t.artwork, undefined, "non-https artwork dropped");
  eq(link(t, "youtube")?.url, "https://www.youtube.com/watch?v=abcdefghijk", "direct YouTube video when named");
  eq(link(t, "youtube")?.search, false, "direct YouTube not a search");
}
eq(S.featuredArtists("Title", "A ft. B"), "B", "ft. in artist");
eq(S.featuredArtists("Plain", "Solo"), "", "no featured artists");
eq(S.cleanAppleUrl("https://music.apple.com/us/album/x/1?i=2&mttnagencyid=s2n&itscg=30201"), "https://music.apple.com/us/album/x/1?i=2", "clean Apple URL");

// ---------- HTTP status mapping ----------
throwsCode(() => S.checkReply({ status: 429, body: "<html>429</html>" }), "ratelimit", "429 → rate limit");
throwsCode(() => S.checkReply({ status: 503, body: "" }), "unavailable", "503 → unavailable");
throwsCode(() => S.checkReply({ status: 500, body: "" }), "unavailable", "500 → unavailable");
throwsCode(() => S.checkReply({ status: 404, body: "" }), "unavailable", "404 → endpoint gone");
throwsCode(() => S.checkReply({ status: 401, body: "" }), "credentials", "401 → refused");
throwsCode(() => S.checkReply({ status: 403, body: "" }), "credentials", "403 → refused");
throwsCode(() => S.checkReply({ status: 302, body: "" }), "unexpected", "302 → unexpected");
throwsCode(() => S.checkReply({ status: 200, body: "<html>" }), "unexpected", "HTML body → unexpected");
throwsCode(() => S.checkReply({ status: 200, body: "[1,2]" }), "unexpected", "array body → unexpected");
eq(S.checkReply({ status: 200, body: '{"matches":[]}' }), { matches: [] }, "200 JSON passes");

// ---------- backend error mapping ----------
const code = (s: string) => S.mapBackendError(s).code;
eq(code("cancelled: Cancelled."), "cancelled", "cancelled");
eq(code("offline: No internet connection."), "offline", "offline");
eq(code("timeout: The recognition service did not answer in time."), "timeout", "timeout");
eq(code("unreachable: The recognition service's address could not be found."), "unreachable", "unreachable");
eq(code("tls: A secure connection could not be established (0x80072F8F)."), "network", "tls → network");
eq(code("network: Network error (0x80072EFE)."), "network", "network");
eq(code("decode: Invalid data found when processing input"), "corrupt", "invalid data → corrupt");
eq(code("decode: Stream map '0:a:0' matches no streams."), "unsupported", "no audio stream → unsupported");
eq(code("decode: Decoder (codec xyz) not found"), "unsupported", "missing decoder → unsupported");
eq(code("something odd"), "unexpected", "unknown → unexpected");
ok(S.mapBackendError(new Error("offline: x")).code === "offline", "Error objects mapped too");
ok(Object.keys(S.ERROR_TITLES).length === 21 && Object.values(S.ERROR_TITLES).every((t) => t.length > 3), "every error has a title");
ok(S.ERROR_TITLES.private === "Private video" && S.ERROR_TITLES.live === "Live stream" && S.ERROR_TITLES.invalid === "Not a valid link", "link errors have titles");
const e2 = new S.SongIdError("nomatch", "x");
ok(S.mapBackendError(e2) === e2, "SongIdError passes through");

// ---------- sections ----------
eq(S.defaultSection(30), { start: 10, length: 10 }, "default: 10 s around the middle");
eq(S.defaultSection(5), { start: 0, length: 5 }, "short file: whole file");
eq(S.defaultSection(0), { start: 0, length: 0 }, "no duration");
eq(S.clampSection(-5, 10, 30), { start: 0, length: 10 }, "clamp start ≥ 0");
eq(S.clampSection(25, 10, 30), { start: 20, length: 10 }, "clamp end ≤ duration");
eq(S.clampSection(5, 1, 30), { start: 5, length: 3 }, "min 3 s");
eq(S.clampSection(5, 60, 30), { start: 5, length: 12 }, "max 12 s");
eq(S.clampSection(0, 10, 2.5), { start: 0, length: 2.5 }, "file shorter than minimum: whole file");
ok(S.isSupportedName("x.FLAC", ["flac"]) && !S.isSupportedName("x.txt", ["flac"]) && !S.isSupportedName("flac", ["flac"]), "extension check");

// ---------- PCM ----------
eq([...G.pcmFromBytes(new Uint8Array([0x01, 0x00, 0xff, 0xff, 0x00, 0x80, 0x7f]))], [1, -1, -32768], "s16le decode, odd byte ignored");

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
