// E2E test for the Song Identifier (tool id song-identifier) through the real app (CDP), with REAL recognition
// calls to Shazam for the music cases, and a local HTTP test server (debug-only hook `window.__songidTest`)
// for service errors, timeouts, cancel and the exact request payload. Needs `tauri dev` with
// --remote-debugging-port=9333 and internet.
// Usage: node scripts/song-id-test.mjs [filter]
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { connect, requireOnline, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const FIX = join(ROOT, "test", "fixtures", "song-id");
const OUT = join(ROOT, "test", "out", "song-id – ä & [x]");
const REVIEW = join(ROOT, "test", "out", "review");
const FFMPEG = join(ROOT, "src-tauri", "bin", "ffmpeg.exe");
const FFPROBE = join(ROOT, "src-tauri", "bin", "ffprobe.exe");
const filter = process.argv.slice(2).find((a) => !a.startsWith("--"));
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
mkdirSync(REVIEW, { recursive: true });

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
const ff = (...args) => execFileSync(FFMPEG, ["-hide_banner", "-v", "error", "-y", ...args]);

// ---------- test audio (derived from the CC BY fixtures, see test/fixtures/song-id/SOURCE.md) ----------
const MONKEYS = join(FIX, "Kevin MacLeod - Monkeys Spinning Monkeys (excerpt).mp3");
const CAREFREE = join(FIX, "Kevin MacLeod - Carefree (excerpt).mp3");
const LONG_MP3 = join(OUT, "songlink-long.mp3");
ff("-stream_loop", "2", "-i", MONKEYS, "-t", "70", "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", "128k", LONG_MP3);
const MONKEYS_BYTES = readFileSync(MONKEYS);
const LONG_BYTES = readFileSync(LONG_MP3);
const linkMatch = (title, artist) => J({
  matches: [{ offset: 12 }],
  track: {
    title, subtitle: artist, url: "https://www.shazam.com/track/123",
    sections: [{ type: "SONG", metadata: [{ title: "Album", text: "Test Album" }, { title: "Released", text: "2020" }] }],
    genres: { primary: "Test Pop" },
    hub: { options: [{ actions: [{ uri: "https://music.apple.com/us/album/x/1?i=2" }] }], providers: [{ type: "SPOTIFY", actions: [{ uri: "spotify:search:x" }] }] },
    albumadamid: "1",
  },
});
const linkCounts = {};
const F = {
  tagged: join(OUT, "Monkeys Spinning Monkeys.mp3"),
  wrongTags: join(OUT, "Kevin MacLeod - Carefree [wrong tags].mp3"),
  noTags: join(OUT, "track01.mp3"),
  short5: join(OUT, "clip 5s.mp3"),
  wav: join(OUT, "Aufnahme – Mitte.wav"),
  flac: join(OUT, "song.flac"),
  m4a: join(OUT, "song.m4a"),
  ogg: join(OUT, "song.ogg"),
  opus: join(OUT, "song.opus"),
  aiff: join(OUT, "song.aiff"),
  noise: join(OUT, "noise.wav"),
  silence: join(OUT, "silence.wav"),
  tiny: join(OUT, "tiny 2s.mp3"),
  corrupt: join(OUT, "broken.mp3"),
  videoOnly: join(OUT, "no audio.mp4"),
  unknown: join(OUT, "notes.xyz"),
};
ff("-i", MONKEYS, "-c", "copy", "-metadata", "title=Monkeys Spinning Monkeys", "-metadata", "artist=Kevin MacLeod", "-metadata", "album=Royalty Free", F.tagged);
ff("-i", MONKEYS, "-c", "copy", "-metadata", "title=Carefree", "-metadata", "artist=Somebody Else", "-metadata", "album=Wrong Album", "-metadata", "genre=Polka", F.wrongTags);
ff("-i", CAREFREE, "-c", "copy", "-map_metadata", "-1", F.noTags);
ff("-ss", "8", "-t", "5", "-i", MONKEYS, "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", "128k", F.short5);
ff("-i", MONKEYS, "-map_metadata", "-1", F.wav);
ff("-i", MONKEYS, "-map_metadata", "-1", F.flac);
ff("-i", MONKEYS, "-map_metadata", "-1", "-c:a", "aac", "-b:a", "128k", F.m4a);
ff("-i", MONKEYS, "-map_metadata", "-1", "-c:a", "libvorbis", "-q:a", "4", F.ogg);
ff("-i", MONKEYS, "-map_metadata", "-1", "-c:a", "libopus", "-b:a", "96k", F.opus);
ff("-t", "12", "-i", MONKEYS, "-map_metadata", "-1", F.aiff);
ff("-f", "lavfi", "-i", "anoisesrc=d=12:c=pink:a=0.3:seed=7", F.noise);
ff("-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "10", F.silence);
ff("-t", "2", "-i", MONKEYS, "-c:a", "libmp3lame", F.tiny);
ff("-f", "lavfi", "-i", "color=c=gray:s=160x90:d=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", F.videoOnly);
writeFileSync(F.corrupt, Buffer.from(Array.from({ length: 50000 }, (_, i) => (i * 7919 + 13) % 251)));
writeFileSync(F.unknown, "not audio");

// ---------- local test server for service errors / payload capture ----------
let captured = null;
const server = createServer((req, res) => {
  const route0 = req.url.split("?")[0].split("/").filter(Boolean)[0];
  if (route0 === "media-song") { res.writeHead(200, { "content-type": "audio/mpeg", "content-length": MONKEYS_BYTES.length }); return res.end(MONKEYS_BYTES); }
  if (route0 === "media-long") { res.writeHead(200, { "content-type": "audio/mpeg", "content-length": LONG_BYTES.length }); return res.end(LONG_BYTES); }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const route = req.url.split("/")[1];
    if (route && route.startsWith("link")) {
      linkCounts[route] = (linkCounts[route] || 0) + 1;
      if (route === "linkflaky" && linkCounts[route] === 1) { res.writeHead(429, { "content-type": "text/html" }); return res.end("429 Too Many Requests"); }
      res.writeHead(200, { "content-type": "application/json" });
      if (route === "linknomatch") return res.end(J({ matches: [], tagid: "X" }));
      if (route === "linkscan") return res.end(linkMatch(linkCounts[route] === 1 ? "Song One" : "Song Two", `Artist ${linkCounts[route]}`));
      return res.end(linkMatch("Monkeys Spinning Monkeys", "Kevin MacLeod"));
    }
    if (route === "capture") {
      captured = { url: req.url, headers: req.headers, body };
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(J({ matches: [], tagid: "TEST", retryms: 12000 }));
    }
    if (route === "429") { res.writeHead(429, { "content-type": "text/html" }); return res.end("<!doctype html><title>429</title>429 Too Many Requests"); }
    if (route === "503") { res.writeHead(503); return res.end("Service Unavailable"); }
    if (route === "403") { res.writeHead(403); return res.end("Forbidden"); }
    if (route === "garbage") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>surprise</html>"); }
    if (route === "nomatchlist") { res.writeHead(200, { "content-type": "application/json" }); return res.end(J({ tagid: "X" })); }
    if (route === "hang" || route === "slow") return; // never answers (timeout / cancel tests)
    res.writeHead(404);
    res.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;

// ---------- app helpers ----------
requireOnline("song-id-test"); // real Shazam recognition calls
const k = await connect();
const ev = k.evaluate;
const prev = await useTestSettings(k, join(ROOT, "test", "out"));
const results = [];
const recognised = [];
let realCalls = 0;

async function waitNode(fn, ms = 20000, what = "file") {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(150);
  }
}
async function setVal(sel, val) {
  await ev(`(() => { const el = document.querySelector(${J(sel)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, ${J(val)}); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  await sleep(80);
}
async function waitFor(expr, ms = 20000, what = expr) {
  const t0 = Date.now();
  for (;;) {
    const v = await ev(expr);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await sleep(100);
  }
}
async function openTool() {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(100);
  await ev(`(() => { window.__kit.state.openTool("song-identifier"); return true; })()`);
  await waitFor(`document.querySelector("main h1")?.textContent.includes("Song Identifier")`);
  await sleep(150);
}
async function reset() {
  await ev(`(() => { document.querySelector("#songid-reset")?.click(); window.__songidTest = undefined; return true; })()`);
  await waitFor(`!!document.querySelector("#songid-drop")`, 5000, "empty state");
}
async function drop(path) {
  await ev(`(() => { window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${J(path)}] } })); return true; })()`);
  await sleep(150);
  await waitFor(`!document.querySelector("#songid-drop")?.disabled && (!!document.querySelector("#songid-wave") || !!document.querySelector("#songid-error"))`, 30000, "file loaded");
  return ev(`(() => ({ loaded: !!document.querySelector("#songid-wave"), name: document.querySelector("#songid-player strong")?.textContent ?? "",
    error: document.querySelector("#songid-error")?.dataset.code ?? "", message: document.querySelector("#songid-error p")?.textContent ?? "" }))()`);
}
const state = () => ev(`(() => {
  const r = document.querySelector("#songid-result");
  const e = document.querySelector("#songid-error");
  return {
    busy: !!document.querySelector("#songid-progress"),
    title: r?.querySelector("#songid-title")?.textContent ?? "",
    artist: r?.querySelector("#songid-artist")?.textContent ?? "",
    fields: Object.fromEntries([...(r?.querySelectorAll(".field-row") ?? [])].map((x) => [x.dataset.key, x.querySelector(".val").textContent])),
    sources: Object.fromEntries([...(r?.querySelectorAll(".field-row") ?? [])].map((x) => [x.dataset.key, x.querySelector(".src")?.textContent ?? "Shazam"])),
    links: [...(r?.querySelectorAll("#songid-links .link") ?? [])].map((x) => ({ key: x.dataset.key, url: x.title, search: !!x.querySelector("small") })),
    art: r?.querySelector(".art img") ? { src: r.querySelector(".art img").src, w: r.querySelector(".art img").naturalWidth } : null,
    note: r?.querySelector(".note")?.textContent ?? "",
    error: e?.dataset.code ?? "",
    message: e?.querySelector("p")?.textContent ?? "",
    sel: [Number(document.querySelector("#songid-sel")?.getAttribute("aria-valuenow") ?? -1), document.querySelector("#songid-sel .len")?.textContent ?? ""],
  };
})()`);
async function identifyOnce() {
  await ev(`(() => { document.querySelector("#songid-identify").click(); return true; })()`);
  await sleep(100);
  await waitFor(`!document.querySelector("#songid-progress") && !!(document.querySelector("#songid-result") || document.querySelector("#songid-error"))`, 40000, "identify finished");
  return state();
}
/** Real recognition call (spaced out; one retry after a rate limit). */
async function identifyReal() {
  await sleep(realCalls ? 4000 : 0);
  realCalls++;
  let s = await identifyOnce();
  if (s.error === "ratelimit") {
    console.log("   (rate limited by the service, waiting 70 s and retrying once)");
    await sleep(70000);
    realCalls++;
    s = await identifyOnce();
  }
  return s;
}
async function setStart(t) {
  await ev(`(() => { const i = document.querySelector("#songid-start"); i.value = ${J(t)}; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  await sleep(100);
}
const expectMonkeys = (s, label) => {
  assert(!s.error, `${label}: error ${s.error}: ${s.message}`);
  assert(s.title === "Monkeys Spinning Monkeys", `${label}: title ${J(s.title)}`);
  assert(/Kevin MacLeod/.test(s.artist), `${label}: artist ${J(s.artist)}`);
  recognised.push(label);
};
async function mouseDrag(x0, y0, x1, y1) {
  await k.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0, y: y0 });
  await k.send("Input.dispatchMouseEvent", { type: "mousePressed", x: x0, y: y0, button: "left", clickCount: 1 });
  for (let i = 1; i <= 8; i++) await k.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0 + ((x1 - x0) * i) / 8, y: y0 + ((y1 - y0) * i) / 8, button: "left", buttons: 1 });
  await k.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x1, y: y1, button: "left", clickCount: 1 });
  await sleep(150);
}
async function click(sel) {
  const r = await ev(`(() => { const e = document.querySelector(${J(sel)}); e.scrollIntoView({ block: "center" }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  await k.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await k.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await sleep(150);
}
const kitTemp = join(tmpdir(), "kit-tools");
const tempLeftovers = () => (existsSync(kitTemp) ? readdirSync(kitTemp).filter((n) => /songid/i.test(n)) : []);

async function test(name, fn) {
  if (filter && !name.includes(filter)) return;
  const t0 = Date.now();
  try {
    await openTool();
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log(`FAIL ${name}: ${e.message}`);
    await k.screenshot(join(REVIEW, `songid-fail-${name.replace(/[^a-z0-9]+/gi, "-")}.png`)).catch(() => {});
  } finally {
    await ev(`(() => { window.__songidTest = undefined; return true; })()`).catch(() => {});
    await reset().catch(() => {});
  }
}

try {
  await ev(`(() => { window.__copied = []; if (!window.__clipHooked) { window.__clipHooked = true; const w = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (t) => { window.__copied.push(t); return w(t).catch(() => {}); }; } return true; })()`);

  await test("empty state + privacy note", async () => {
    const s = await ev(`(() => ({ drop: document.querySelector("#songid-drop")?.innerText ?? "", privacy: document.querySelector("#songid-privacy")?.innerText ?? "",
      identifyDisabled: document.querySelector("#songid-identify")?.disabled }))()`);
    assert(/Drop a song/.test(s.drop), "drop zone");
    assert(/Online recognition/.test(s.privacy) && /fingerprint/.test(s.privacy) && /no audio, file name, tags or location/.test(s.privacy), "privacy note states what is sent");
    assert(s.identifyDisabled === true, "Identify disabled without a file");
    await k.screenshot(join(REVIEW, "songid-1-empty.png"));
  });

  await test("correct tags (mp3) + result card, copy, links", async () => {
    const d = await drop(F.tagged);
    assert(d.loaded && d.name === "Monkeys Spinning Monkeys.mp3", J(d));
    await waitFor(`!!document.querySelector("audio")?.src && document.querySelector("audio").readyState >= 1`, 15000, "preview ready");
    const s = await identifyReal();
    expectMonkeys(s, "correct tags (mp3)");
    for (const key of ["title", "artist", "album", "genre", "isrc", "label"]) assert(s.fields[key], `field ${key} shown: ${J(s.fields)}`);
    assert(s.fields.isrc === "USUAN1400011", `ISRC ${s.fields.isrc}`);
    assert(!Object.values(s.fields).some((v) => !v || /undefined|null|NaN/.test(v)), `no empty/fabricated values ${J(s.fields)}`);
    assert(!("featured" in s.fields), "no featured artists invented");
    assert(!Object.keys(s.fields).some((k) => /confidence/.test(k)), "no confidence field");
    assert(s.art && s.art.src.startsWith("https://") , "artwork shown");
    await waitFor(`document.querySelector("#songid-result .art img")?.naturalWidth > 0`, 10000, "artwork loaded");
    // Apple Music enrichment (keyless lookup)
    if (s.fields.duration) assert(s.sources.duration === "Apple Music" && /^\d+:\d\d$/.test(s.fields.duration), `duration ${s.fields.duration}`);
    else console.log("   (Apple Music details not available this run)");
    const keys = s.links.map((l) => l.key);
    for (const kk of ["shazam", "apple", "spotify", "youtube", "youtubemusic", "deezer"]) assert(keys.includes(kk), `link ${kk}: ${J(keys)}`);
    assert(s.links.every((l) => l.url.startsWith("https://")), "https links");
    assert(!s.links.find((l) => l.key === "apple").url.includes("mttn"), "Apple link without tracking parameters");
    assert(/Identified by Shazam/.test(s.note) && /confidence/.test(s.note), "source + no-confidence note");
    // copy one field + copy all
    await ev(`(() => { window.__copied = []; document.querySelector('#songid-fields .field-row[data-key="isrc"] .copy').click(); document.querySelector("#songid-copyall").click(); return true; })()`);
    await sleep(200);
    const copied = await ev(`window.__copied`);
    assert(copied[0] === "USUAN1400011", `field copy ${J(copied[0])}`);
    assert(copied[1]?.startsWith("Title: Monkeys Spinning Monkeys\nArtist: ") && copied[1].includes("ISRC: USUAN1400011") && copied[1].includes("Apple Music: https://music.apple.com/"), `copy all ${J(copied[1])}`);
    // links only open allowed hosts (no browser is opened by this check)
    const rej = await ev(`window.__kit.backend.songidOpen("https://evil.example.com/x").then(() => "opened", (e) => String(e))`);
    assert(/Not an allowed link/.test(rej), `disallowed link rejected: ${rej}`);
    await ev(`document.querySelector("#songid-result").scrollIntoView({ block: "start" })`);
    await sleep(300);
    await k.screenshot(join(REVIEW, "songid-4-result.png"));
    // Save cover art + Write to tags (file mode)
    const nowD = new Date();
    const outDay = join(ROOT, "test", "out", `${nowD.getFullYear()}-${String(nowD.getMonth() + 1).padStart(2, "0")}-${String(nowD.getDate()).padStart(2, "0")}`);
    const outFiles = () => (existsSync(outDay) ? readdirSync(outDay) : []);
    const beforeFiles = new Set(outFiles());
    await click("#songid-save-cover");
    const coverFile = await waitNode(() => outFiles().find((n) => / - cover( \(\d+\))?\.jpg$/.test(n) && !beforeFiles.has(n)), 20000, "saved cover art");
    assert(readFileSync(join(outDay, coverFile)).length > 1000, "cover art file has image bytes");
    await click("#songid-write-tags");
    const taggedFile = await waitNode(() => outFiles().find((n) => /-tagged( \(\d+\))?\.mp3$/.test(n) && !beforeFiles.has(n)), 20000, "tagged copy");
    const tags = JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-show_entries", "format_tags=title,artist", "-of", "json", join(outDay, taggedFile)], { encoding: "utf8" })).format.tags;
    assert(/Monkeys Spinning Monkeys/.test(tags?.title ?? "") && /Kevin MacLeod/.test(tags?.artist ?? ""), `tagged copy tags ${J(tags)}`);
  });

  await test("wrong / misleading tags are ignored", async () => {
    await drop(F.wrongTags);
    const s = await identifyReal();
    expectMonkeys(s, "wrong tags (mp3 tagged 'Carefree')");
    assert(!Object.values(s.fields).some((v) => /Somebody Else|Wrong Album|Polka/.test(v)), "no tag values used");
  });

  await test("no tags", async () => {
    await drop(F.noTags);
    const s = await identifyReal();
    assert(!s.error, `error ${s.error}: ${s.message}`);
    assert(s.title === "Carefree" && /Kevin MacLeod/.test(s.artist), `got ${J([s.title, s.artist])}`);
    recognised.push("no tags (Carefree mp3)");
  });

  await test("short clip (5 s, whole file)", async () => {
    const d = await drop(F.short5);
    assert(d.loaded, J(d));
    const s0 = await state();
    assert(s0.sel[0] === 0 && Math.abs(parseFloat(s0.sel[1]) - 5) <= 0.15, `section = whole clip ${J(s0.sel)}`);
    const s = await identifyReal();
    expectMonkeys(s, "short 5 s clip (mp3)");
  });

  await test("partial recording from the middle (wav) + section drag", async () => {
    await drop(F.wav);
    // drag the section with real mouse events, then resize it from the right edge
    const before = await state();
    const box = await ev(`(() => { const b = document.querySelector("#songid-sel").getBoundingClientRect(); const w = document.querySelector("#songid-wave").getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 20, r: b.right - 1, wl: w.left, ww: w.width }; })()`);
    await mouseDrag(box.x, box.y, box.x + box.ww * 0.1, box.y);
    const moved = await state();
    assert(Math.abs(moved.sel[0] - (before.sel[0] + 3)) < 0.4, `section moved by ~3 s: ${J([before.sel, moved.sel])}`);
    const box2 = await ev(`(() => { const b = document.querySelector("#songid-sel").getBoundingClientRect(); return { r: b.right - 2, y: b.top + 20 }; })()`);
    await mouseDrag(box2.r, box2.y, box2.r - box.ww * 0.1, box2.y);
    const resized = await state();
    assert(/^7\.0 s$/.test(resized.sel[1]) && resized.sel[0] === moved.sel[0], `resized to 7 s: ${J(resized.sel)}`);
    await k.screenshot(join(REVIEW, "songid-2-section.png"));
    // precise start + length inputs: 15.0–25.0 s of the recording
    await setStart("0:15");
    await ev(`(() => { const i = document.querySelector("#songid-len"); i.value = "10"; i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    await sleep(100);
    const s1 = await state();
    assert(s1.sel[0] === 15 && s1.sel[1] === "10.0 s", `section 15 s + 10 s: ${J(s1.sel)}`);
    const s = await identifyReal();
    expectMonkeys(s, "partial middle section 0:15–0:25 (wav)");
  });

  for (const [label, file] of [["flac", F.flac], ["m4a", F.m4a], ["ogg", F.ogg], ["opus", F.opus]]) {
    await test(`format ${label}`, async () => {
      const d = await drop(file);
      assert(d.loaded, J(d));
      const s = await identifyReal();
      expectMonkeys(s, `format ${label}`);
    });
  }

  await test("unrecognisable audio (noise) → no match", async () => {
    await drop(F.noise);
    const s = await identifyReal();
    assert(s.error === "nomatch" && /didn't find/.test(s.message), `got ${J([s.error, s.message, s.title])}`);
    assert(!s.title, "no result card");
    await k.screenshot(join(REVIEW, "songid-5-error-nomatch.png"));
  });

  await test("AIFF preview is converted, temp file removed", async () => {
    const d = await drop(F.aiff);
    assert(d.loaded, J(d));
    await waitFor(`document.querySelector("audio")?.readyState >= 1 && document.querySelector("audio").duration > 11`, 30000, "converted preview playable");
    assert(!tempLeftovers().length, `temp files left: ${J(tempLeftovers())}`);
    // play / pause with real clicks
    await click("#songid-play");
    await waitFor(`!document.querySelector("audio").paused && document.querySelector("audio").currentTime > 0.2`, 5000, "playing");
    await click("#songid-play");
    await waitFor(`document.querySelector("audio").paused`, 3000, "paused");
    const t = await ev(`document.querySelector("audio").currentTime`);
    assert(t > 0.2, `played ${t}`);
  });

  await test("request payload: fingerprint only (local capture server)", async () => {
    await drop(F.tagged);
    await setStart("0:05");
    await ev(`(() => { window.__songidTest = { base: "http://127.0.0.1:${PORT}/capture" }; return true; })()`);
    captured = null;
    const s = await identifyOnce();
    assert(s.error === "nomatch", `capture answer → no match: ${J(s)}`);
    assert(captured, "request captured");
    const body = JSON.parse(captured.body);
    assert(J(Object.keys(body).sort()) === J(["context", "geolocation", "signature", "timestamp", "timezone"]), `keys ${J(Object.keys(body))}`);
    assert(body.timezone === "UTC" && J(body.geolocation) === "{}" && J(body.context) === "{}", "no location/time zone");
    assert(J(Object.keys(body.signature).sort()) === J(["samplems", "uri"]), "signature fields");
    assert(Math.abs(body.signature.samplems - 10000) <= 16, `samplems ≈ 10 s: ${body.signature.samplems}`);
    const sig = Buffer.from(body.signature.uri.replace("data:audio/vnd.shazam.sig;base64,", ""), "base64");
    assert(sig.readUInt32LE(0) === 0xcafe2580 && sig.length < 8000, `fingerprint only (${sig.length} bytes, not audio)`);
    assert(captured.body.length < 12000, `small request (${captured.body.length} bytes)`);
    assert(!/Monkeys|Kevin|Royalty|\.mp3|Users/i.test(captured.body + captured.url), "no file name, path or tags sent");
    assert(/^\/capture\/discovery\/v5\/en\/US\/iphone\/-\/tag\/[0-9A-F-]{36}\/[0-9A-F-]{36}\?/.test(captured.url), `url ${captured.url}`);
    assert(/^Kit\//.test(captured.headers["user-agent"] ?? ""), `user agent ${captured.headers["user-agent"]}`);
    assert(!captured.headers.cookie, "no cookies");
  });

  for (const [route, code, re] of [
    ["429", "ratelimit", /limiting requests/],
    ["503", "unavailable", /unavailable \(HTTP 503\)/],
    ["403", "credentials", /refused the request \(HTTP 403\)/],
    ["garbage", "unexpected", /doesn't understand/],
    ["nomatchlist", "unexpected", /without a match list/],
  ]) {
    await test(`service error ${route} → ${code}`, async () => {
      await drop(F.tagged);
      await ev(`(() => { window.__songidTest = { base: "http://127.0.0.1:${PORT}/${route}" }; return true; })()`);
      const s = await identifyOnce();
      assert(s.error === code && re.test(s.message), `got ${J([s.error, s.message])}`);
      if (route === "503") await k.screenshot(join(REVIEW, "songid-6-error-service.png"));
    });
  }

  await test("timeout (server never answers)", async () => {
    await drop(F.tagged);
    await ev(`(() => { window.__songidTest = { base: "http://127.0.0.1:${PORT}/hang", timeout_ms: 2000 }; return true; })()`);
    const t0 = Date.now();
    const s = await identifyOnce();
    assert(s.error === "timeout", `got ${J([s.error, s.message])}`);
    assert(Date.now() - t0 < 8000, "timed out promptly");
  });

  await test("service unreachable (unknown host / refused port)", async () => {
    await drop(F.tagged);
    await ev(`(() => { window.__songidTest = { base: "https://kit-song-id-test.invalid" }; return true; })()`);
    let s = await identifyOnce();
    assert(["unreachable", "offline"].includes(s.error), `unknown host: ${J([s.error, s.message])}`);
    await ev(`(() => { window.__songidTest = { base: "http://127.0.0.1:1" }; return true; })()`);
    s = await identifyOnce();
    assert(["unreachable", "offline", "network"].includes(s.error), `refused port: ${J([s.error, s.message])}`);
    console.log(`   (mapped to: ${s.error}: ${s.message})`);
  });

  await test("cancel while waiting for the service", async () => {
    await drop(F.tagged);
    await ev(`(() => { window.__songidTest = { base: "http://127.0.0.1:${PORT}/slow", timeout_ms: 60000 }; return true; })()`);
    await ev(`(() => { document.querySelector("#songid-identify").click(); return true; })()`);
    await waitFor(`document.querySelector("#songid-progress")?.innerText.includes("Asking the recognition service")`, 10000, "sending phase");
    await k.screenshot(join(REVIEW, "songid-3-identifying.png"));
    const t0 = Date.now();
    await ev(`(() => { document.querySelector("#songid-cancel").click(); return true; })()`);
    await waitFor(`!document.querySelector("#songid-progress")`, 3000, "progress gone");
    const s = await state();
    assert(s.error === "cancelled" && !s.title, `cancelled: ${J([s.error, s.message])}`);
    assert(Date.now() - t0 < 1500, "cancel is immediate");
    assert(await ev(`!document.querySelector("#songid-identify").disabled`), "can identify again");
    // the app stays responsive: open the waveform section keyboard control
    await ev(`(() => { const s = document.querySelector("#songid-sel"); s.focus(); s.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); return true; })()`);
    const after = await state();
    assert(after.sel[0] > 0, "UI responsive after cancel");
  });

  await test("silent section → clear message, nothing sent", async () => {
    await drop(F.silence);
    await ev(`(() => { window.__songidTest = { base: "http://127.0.0.1:${PORT}/capture" }; return true; })()`);
    captured = null;
    const s = await identifyOnce();
    assert(s.error === "silent", `got ${J([s.error, s.message])}`);
    assert(captured === null, "no request for silence");
  });

  await test("clip too short (2 s)", async () => {
    await drop(F.tiny);
    const s = await identifyOnce();
    assert(s.error === "short" && /at least 3 seconds/.test(s.message), `got ${J([s.error, s.message])}`);
  });

  await test("corrupt / unsupported files", async () => {
    let d = await drop(F.corrupt);
    assert(!d.loaded && d.error === "corrupt", `corrupt: ${J(d)}`);
    await reset();
    d = await drop(F.unknown);
    assert(!d.loaded && d.error === "unsupported" && /can't read this file type/.test(d.message), `unknown ext: ${J(d)}`);
    await reset();
    d = await drop(F.videoOnly);
    assert(!d.loaded && d.error === "unsupported" && /no audio track/.test(d.message), `no audio: ${J(d)}`);
  });

  await test("identify another file without reopening + reset", async () => {
    await drop(F.tagged);
    await ev(`(() => { window.__songidTest = { base: "http://127.0.0.1:${PORT}/503" }; return true; })()`);
    await identifyOnce();
    const d = await drop(F.flac); // dropping a new file replaces the old one and clears the old answer
    assert(d.loaded && d.name === "song.flac" && !d.error, J(d));
    await ev(`(() => { document.querySelector("#songid-reset").click(); return true; })()`);
    await waitFor(`!!document.querySelector("#songid-drop")`, 3000, "reset to empty state");
    assert(!tempLeftovers().length, `no temp files: ${J(tempLeftovers())}`);
  });

  // ---------------------------------------------------------------- link mode
  async function openLinkTab() {
    await openTool();
    await ev(`(() => { document.querySelector("#songid-tab-link")?.click(); return true; })()`);
    await sleep(120);
    if (await ev(`!!document.querySelector("#songid-link-reset")`)) {
      await ev(`(() => { document.querySelector("#songid-link-reset").click(); return true; })()`);
      await sleep(100);
    }
    await waitFor(`!!document.querySelector("#songid-link-url")`, 5000, "link input");
  }
  async function linkCheck(url, hook) {
    await setVal("#songid-link-url", url);
    await ev(`(() => { window.__songidTest = ${hook ? J(hook) : "undefined"}; return true; })()`);
    await ev(`(() => { document.querySelector("#songid-link-check").click(); return true; })()`);
    await waitFor(`!!document.querySelector("#songid-link-meta") || !!document.querySelector("#songid-link-error")`, 45000, "link checked");
    return ev(`document.querySelector("#songid-link-error")?.dataset.code ?? ""`);
  }
  async function linkIdentifyWait(ms = 60000) {
    await ev(`(() => { document.querySelector("#songid-link-identify").click(); return true; })()`);
    await waitFor(`!document.querySelector("#songid-link-progress") && !!(document.querySelector("#songid-link-results .link-result") || document.querySelector("#songid-link-nomatch") || document.querySelector("#songid-link-error"))`, ms, "link identify finished");
  }
  async function testLink(name, fn) {
    if (filter && !name.includes(filter)) return;
    const t0 = Date.now();
    try {
      await openLinkTab();
      await fn();
      results.push({ name, ok: true });
      console.log(`PASS ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    } catch (e) {
      results.push({ name, ok: false, err: e.message });
      console.log(`FAIL ${name}: ${e.message}`);
      await k.screenshot(join(REVIEW, `songid-fail-${name.replace(/[^a-z0-9]+/gi, "-")}.png`)).catch(() => {});
    } finally {
      await ev(`(() => { window.__songidTest = undefined; document.querySelector("#songid-link-reset")?.click(); return true; })()`).catch(() => {});
      await sleep(100);
      await ev(`(() => { document.querySelector("#songid-tab-file")?.click(); return true; })()`).catch(() => {});
      await sleep(100);
      await ev(`(() => { document.querySelector("#songid-reset")?.click(); return true; })()`).catch(() => {});
      await sleep(100);
    }
  }

  await testLink("link: invalid URL message", async () => {
    const code = await linkCheck("not a link", undefined);
    assert(code === "invalid", `error code ${code}`);
    assert(/valid link/.test(await ev(`document.querySelector("#songid-link-error p")?.textContent ?? ""`)), "clear invalid link message");
    assert(!(await ev(`!!document.querySelector("#songid-link-meta")`)), "no metadata for invalid URL");
  });

  await testLink("link: local URL metadata + identification (mock service)", async () => {
    const code = await linkCheck(`http://127.0.0.1:${PORT}/media-song/song.mp3`, { base: `http://127.0.0.1:${PORT}/linkmock`, throttle_ms: 20, backoff_ms: 50 });
    assert(!code, `check error ${code}`);
    const meta = await ev(`document.querySelector("#songid-link-meta")?.innerText ?? ""`);
    assert(/song/.test(meta), `metadata title: ${meta}`);
    await linkIdentifyWait();
    assert(await ev(`!!document.querySelector("#songid-link-results .link-result")`), "result card shown");
    const r = await ev(`(() => { const r = document.querySelector("#songid-link-results .link-result"); return { title: r.querySelector(".link-title")?.textContent, artist: r.querySelector(".link-artist")?.textContent,
      time: r.querySelector(".found-at")?.textContent, fields: Object.fromEntries([...r.querySelectorAll(".field-row")].map(x => [x.dataset.key, x.querySelector(".val")?.textContent])),
      links: [...r.querySelectorAll(".links .link")].map(x => x.dataset.key) }; })()`);
    assert(r.title === "Monkeys Spinning Monkeys" && r.artist === "Kevin MacLeod", `result ${J(r)}`);
    assert(/Matched at 0:09/.test(r.time ?? ""), `matched time ${r.time}`);
    assert(r.fields.album === "Test Album" && r.fields.year === "2020" && r.fields.genre === "Test Pop", `fields ${J(r.fields)}`);
    for (const kk of ["shazam", "apple", "spotify", "youtube", "youtubemusic"]) assert(r.links.includes(kk), `link ${kk} ${J(r.links)}`);
    await ev(`(() => { window.__copied = []; document.querySelector("#songid-link-results .link-copy").click(); return true; })()`);
    await sleep(150);
    const copied = await ev(`window.__copied[0] ?? ""`);
    assert(/Title: Monkeys Spinning Monkeys/.test(copied) && /Matched at: 0:09/.test(copied), `copy result ${J(copied)}`);
    await sleep(400);
    assert(!tempLeftovers().length, `temp audio removed: ${J(tempLeftovers())}`);
  });

  await testLink("link: no match message (no guessed result)", async () => {
    const code = await linkCheck(`http://127.0.0.1:${PORT}/media-song/song.mp3`, { base: `http://127.0.0.1:${PORT}/linknomatch`, throttle_ms: 20, backoff_ms: 50 });
    assert(!code, `check error ${code}`);
    await linkIdentifyWait();
    assert(await ev(`!!document.querySelector("#songid-link-nomatch")`), "no-match panel shown");
    const txt = await ev(`document.querySelector("#songid-link-nomatch")?.innerText ?? ""`);
    assert(/Couldn't identify a song/.test(txt) && /timestamp/.test(txt), `no-match text ${J(txt)}`);
    assert(!(await ev(`!!document.querySelector("#songid-link-results")`)), "no result card");
  });

  await testLink("link: 429 waits with backoff and retries", async () => {
    const code = await linkCheck(`http://127.0.0.1:${PORT}/media-song/song.mp3`, { base: `http://127.0.0.1:${PORT}/linkflaky`, throttle_ms: 20, backoff_ms: 900 });
    assert(!code, `check error ${code}`);
    linkCounts.linkflaky = 0;
    await ev(`(() => { document.querySelector("#songid-link-identify").click(); return true; })()`);
    let sawWait = false;
    for (let i = 0; i < 60; i++) {
      const st = await ev(`document.querySelector("#songid-link-status")?.textContent ?? ""`);
      if (/Waiting for the service/.test(st)) sawWait = true;
      if (await ev(`!document.querySelector("#songid-link-progress") && !!document.querySelector("#songid-link-results .link-result")`)) break;
      await sleep(100);
    }
    assert(sawWait, "showed Waiting for the service…");
    await waitFor(`!document.querySelector("#songid-link-progress") && !!document.querySelector("#songid-link-results .link-result")`, 15000, "retry result");
    assert(linkCounts.linkflaky === 2, `requests: ${linkCounts.linkflaky}`);
    assert(/Monkeys Spinning Monkeys/.test(await ev(`document.querySelector("#songid-link-results .link-title")?.textContent ?? ""`)), "result after retry");
  });

  await testLink("link: scan merges songs, skips samples, shows ranges", async () => {
    const code = await linkCheck(`http://127.0.0.1:${PORT}/media-long/song.mp3`, { base: `http://127.0.0.1:${PORT}/linkscan`, throttle_ms: 20, backoff_ms: 50 });
    assert(!code, `check error ${code}`);
    await ev(`(() => { document.querySelector("#songid-mode-scan").click(); return true; })()`);
    await sleep(120);
    assert((await ev(`document.querySelector("#songid-scan-eta")?.textContent ?? ""`)).length > 0, "scan ETA shown");
    linkCounts.linkscan = 0;
    await linkIdentifyWait(90000);
    const rows = await ev(`[...document.querySelectorAll("#songid-link-results .link-result")].map(x => ({ title: x.querySelector(".link-title")?.textContent, time: x.querySelector(".found-at")?.textContent }))`);
    assert(rows.length === 2 && rows[0].title === "Song One" && rows[1].title === "Song Two", `scan rows ${J(rows)}`);
    assert(/In the video: 0:00–0:15/.test(rows[0].time ?? "") && /In the video: 0:55–1:10/.test(rows[1].time ?? ""), `ranges ${J(rows)}`);
    assert(linkCounts.linkscan === 2, `skipped a sample after the first match (requests ${linkCounts.linkscan})`);
  });

  await testLink("link: real YouTube identification (needs internet)", async () => {
    const code = await linkCheck("https://www.youtube.com/watch?v=dQw4w9WgXcQ", undefined);
    assert(!code, `check error ${code}`);
    const meta = await ev(`document.querySelector("#songid-link-meta")?.innerText ?? ""`);
    assert(/Never Gonna Give You Up/.test(meta) && /3:33/.test(meta), `meta ${J(meta)}`);
    await ev(`(() => { document.querySelector("#songid-mode-scan").click(); return true; })()`);
    await sleep(100);
    const eta = await ev(`document.querySelector("#songid-scan-eta")?.textContent ?? ""`);
    assert(/About/.test(eta) && /samples/.test(eta), `scan ETA before starting ${J(eta)}`);
    await ev(`(() => { document.querySelector("#songid-mode-at").click(); return true; })()`);
    await sleep(100);
    await setVal("#songid-link-at", "1:00");
    await linkIdentifyWait(120000);
    const err = await ev(`document.querySelector("#songid-link-error")?.innerText ?? ""`);
    if (/Too many requests|limiting requests/i.test(err)) {
      console.log("   (rate limited by the service, waiting 70 s and retrying once)");
      await sleep(70000);
      await ev(`(() => { document.querySelector("#songid-link-reset")?.click(); return true; })()`);
      await sleep(100);
      openLinkTab;
    }
    if (!err) {
      const title = await ev(`document.querySelector("#songid-link-results .link-title")?.textContent ?? ""`);
      assert(/Never Gonna Give You Up/.test(title), `real link title ${J(title)}`);
      assert(/Rick Astley/.test(await ev(`document.querySelector("#songid-link-results .link-artist")?.textContent ?? ""`)), "real link artist");
      assert(/Matched at 1:00/.test(await ev(`document.querySelector("#songid-link-results .found-at")?.textContent ?? ""`)), "timestamp shown");
      recognised.push("YouTube link (Rick Astley)");
      await k.screenshot(join(REVIEW, "songid-7-link-result.png"));
    } else {
      assert(!/Download failed|unexpected/i.test(err), `real link error: ${err}`);
      console.log(`   (real link result: ${err.replace(/\s+/g, " ").slice(0, 120)})`);
    }
  });
} finally {
  await ev(`(() => { window.__songidTest = undefined; window.__kit.state.nav.view = "home"; return true; })()`).catch(() => {});
  await restoreSettings(k, prev);
  k.close();
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed; ${realCalls} real recognition calls`);
console.log(`Real recognitions that succeeded: ${recognised.length ? recognised.join("; ") : "none"}`);
for (const f of failed) console.log("FAIL", f.name, "-", f.err);
process.exit(failed.length ? 1 : 0);
