// Engine update rules: version comparison, release parsing for every source, checksums, scheduling.
// Run: node scripts/unit/engineupdate.test.ts
import {
  FFMPEG_MIN_DAYS, checkDue, checksumFor, cleanPrefs, compareNumeric, exiftoolChecksum, fetchLatest, ffmpegBuildDate, isNewer, numeric, shortVersion,
  type Http, type HttpReply,
} from "../../src/lib/engineupdate.ts";

let fails = 0, n = 0;
const check = (name: string, ok: boolean, info = "") => { n++; if (!ok) { fails++; console.log("FAIL", name, info); } };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---- versions
check("numeric parts", eq(numeric("2026.12.12"), [2026, 12, 12]) && eq(numeric("n9.1-55-g7b14643730-20261218"), [9, 1]) && eq(numeric("v12.4.3"), [12, 4, 3]) && eq(numeric("26.06"), [26, 6]));
check("compare", compareNumeric([12, 4, 3], [12, 4, 10]) < 0 && compareNumeric([26, 6], [26, 6, 0]) === 0 && compareNumeric([2027, 1], [2026, 12, 31]) > 0);
check("yt-dlp: newer date", isNewer("yt-dlp", "2026.12.12", { version: "2026.12.20" }) && !isNewer("yt-dlp", "2026.12.12", { version: "2026.12.12" }) && !isNewer("yt-dlp", "2026.12.12", { version: "2026.11.30" }));
check("qpdf 12.4.3 → 12.5.0, not 12.4.10 vs 12.4.9 confusion", isNewer("qpdf", "12.4.3", { version: "12.5.0" }) && isNewer("qpdf", "12.4.9", { version: "12.4.10" }) && !isNewer("qpdf", "12.4.10", { version: "12.4.9" }));
check("7-Zip and ExifTool compare numerically (13.9 < 13.10)", isNewer("exiftool", "13.9", { version: "13.10" }) && isNewer("7zip", "26.06", { version: "26.07" }) && !isNewer("7zip", "26.06", { version: "26.06" }));
check("no installed version → never 'newer'", !isNewer("qpdf", null, { version: "99.0" }) && !isNewer("qpdf", "", { version: "99.0" }));
check("ffmpeg build date", ffmpegBuildDate("n9.1-55-g7b14643730-20261218") === Date.UTC(2026, 11, 18) && ffmpegBuildDate("n9.1") === null);
check("ffmpeg: a new branch counts", isNewer("ffmpeg", "n9.1-55-g7b14643730-20261218", { version: "n9.2-20261220" }));
check("ffmpeg: same branch, rolling build a few days newer does not", !isNewer("ffmpeg", "n9.1-55-g7b14643730-20261218", { version: "n9.1-20261225", published: "2026-12-25T03:00:00Z" }));
check("ffmpeg: same branch, build more than 30 days newer counts", isNewer("ffmpeg", "n9.1-55-g7b14643730-20261218", { version: "n9.1-20270201", published: "2027-02-01T03:00:00Z" }), String(FFMPEG_MIN_DAYS));
check("ffmpeg: older branch never counts", !isNewer("ffmpeg", "n9.1-55-g7b14643730-20261218", { version: "n8.0-20270101", published: "2027-01-01T00:00:00Z" }));
check("short version", shortVersion("ffmpeg", "n9.1-55-g7b14643730-20261218") === "9.1 (build 20261218)" && shortVersion("ffmpeg", "n9.2-20261220") === "9.2 (build 20261220)" && shortVersion("yt-dlp", "2026.12.12") === "2026.12.12" && shortVersion("qpdf", null) === "—");

// ---- checksum lists
const h1 = "a".repeat(64), h2 = "B".repeat(64);
check("SHA2-256SUMS", checksumFor(`${h1}  yt-dlp\n${h2}  yt-dlp.exe\n`, "yt-dlp.exe") === "b".repeat(64) && checksumFor(`${h1}  other.zip`, "yt-dlp.exe") === null);
check("checksums.sha256 with ./ and * prefixes", checksumFor(`${h1} *./ffmpeg-n9.2.zip`, "ffmpeg-n9.2.zip") === h1);
check("exiftool.org list", exiftoolChecksum(`SHA2-256(exiftool-13.70_64.zip)= ${h1}\nSHA2-256(exiftool-13.70.zip)= ${h2}\n`, "exiftool-13.70_64.zip") === h1 && exiftoolChecksum(`SHA2-256(x)= ${h1}`, "exiftool-13.70_64.zip") === null);

// ---- sources, against a fake server
const ok = (body: unknown, etag: string | null = null): HttpReply => ({ status: 200, body: typeof body === "string" ? body : JSON.stringify(body), etag });
const asset = (name: string, extra: Record<string, unknown> = {}) => ({ name, browser_download_url: `https://github.com/dl/${name}`, ...extra });
const calls: { url: string; etag?: string | null }[] = [];
const serve = (routes: Record<string, HttpReply | (() => HttpReply)>): Http => async (url, etag) => {
  calls.push({ url, etag });
  const r = routes[url];
  if (!r) return { status: 404, body: "", etag: null };
  return typeof r === "function" ? r() : r;
};
const EP = { gh: "https://gh.test", exiftool: "https://et.test" };

const yt = await fetchLatest("yt-dlp", serve({
  "https://gh.test/repos/yt-dlp/yt-dlp/releases/latest": ok({ tag_name: "2026.12.20", html_url: "https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.20", assets: [asset("yt-dlp"), asset("yt-dlp.exe"), asset("SHA2-256SUMS")] }, '"e1"'),
  "https://github.com/dl/SHA2-256SUMS": ok(`${h1}  yt-dlp\n${h2}  yt-dlp.exe\n`),
}), EP);
check("yt-dlp source", !yt.notModified && yt.latest.version === "2026.12.20" && yt.latest.sha256 === "b".repeat(64) && yt.latest.archive === "exe" && yt.etag === '"e1"' && yt.latest.url.endsWith("yt-dlp.exe"));
calls.length = 0;
const cond = await fetchLatest("yt-dlp", serve({ "https://gh.test/repos/yt-dlp/yt-dlp/releases/latest": { status: 304, body: "", etag: '"e1"' } }), EP, '"e1"');
check("ETag: conditional request, 304 means unchanged", cond.notModified && calls[0].etag === '"e1"' && calls.length === 1);

const ff = await fetchLatest("ffmpeg", serve({
  "https://gh.test/repos/BtbN/FFmpeg-Builds/releases/tags/latest": ok({ tag_name: "latest", assets: [
    asset("ffmpeg-master-latest-win64-gpl-shared.zip"), asset("ffmpeg-n8.0-latest-win64-gpl-shared-8.0.zip"), asset("ffmpeg-n9.2-latest-win64-gpl-shared-9.2.zip", { updated_at: "2026-12-20T03:10:00Z" }),
    asset("ffmpeg-n9.2-latest-win64-gpl-9.2.zip"), asset("ffmpeg-n9.2-latest-win64-lgpl-shared-9.2.zip"), asset("checksums.sha256"),
  ] }),
  "https://github.com/dl/checksums.sha256": ok(`${h1}  ffmpeg-n9.2-latest-win64-gpl-shared-9.2.zip\n${h2}  ffmpeg-n9.2-latest-win64-gpl-9.2.zip\n`),
}), EP);
check("FFmpeg source picks the newest GPL shared branch build", !ff.notModified && ff.latest.version === "n9.2-20261220" && ff.latest.expect === "n9.2" && ff.latest.url.includes("gpl-shared-9.2") && !ff.latest.url.includes("lgpl") && ff.latest.sha256 === h1);

const q = await fetchLatest("qpdf", serve({ "https://gh.test/repos/qpdf/qpdf/releases/latest": ok({ tag_name: "v12.5.0", assets: [asset("qpdf-12.5.0.tar.gz"), asset("qpdf-12.5.0-msvc64.zip", { digest: `sha256:${h1}` }), asset("qpdf-12.5.0-mingw64.zip")] }) }), EP);
check("qpdf source: msvc64 zip, version without v, digest used", !q.notModified && q.latest.version === "12.5.0" && q.latest.url.endsWith("msvc64.zip") && q.latest.sha256 === h1);
const q2 = await fetchLatest("qpdf", serve({ "https://gh.test/repos/qpdf/qpdf/releases/latest": ok({ tag_name: "v12.5.0", assets: [asset("qpdf-12.5.0-msvc64.zip")] }) }), EP);
check("no published checksum → null (the UI says not checksum-verified)", !q2.notModified && q2.latest.sha256 === null);

const z = await fetchLatest("7zip", serve({ "https://gh.test/repos/ip7z/7zip/releases/latest": ok({ tag_name: "26.07", assets: [asset("7z2607-src.7z"), asset("7z2607-x64.exe"), asset("7z2607-arm64.exe")] }) }), EP);
check("7-Zip source: the x64 installer", !z.notModified && z.latest.version === "26.07" && z.latest.url.endsWith("7z2607-x64.exe") && z.latest.archive === "7z");

const et = await fetchLatest("exiftool", serve({ "https://et.test/ver.txt": ok("13.70\n"), "https://et.test/checksums.txt": ok(`SHA2-256(exiftool-13.70_64.zip)= ${h1}\n`) }), EP);
check("ExifTool source: ver.txt + checksums.txt", !et.notModified && et.latest.version === "13.70" && et.latest.sha256 === h1 && et.latest.archive === "zip" && et.latest.expect === "13.70");
const etReal = await fetchLatest("exiftool", serve({ "https://exiftool.org/ver.txt": ok("13.70"), "https://exiftool.org/checksums.txt": ok("") }));
check("real ExifTool URL points at SourceForge, hosts are fixed", !etReal.notModified && etReal.latest.url === "https://sourceforge.net/projects/exiftool/files/exiftool-13.70_64.zip/download" && etReal.latest.sha256 === null);

const bad = async (f: () => Promise<unknown>) => { try { await f(); return ""; } catch (e) { return String((e as Error).message); } };
check("rate limit reads clearly", (await bad(() => fetchLatest("qpdf", serve({ "https://gh.test/repos/qpdf/qpdf/releases/latest": { status: 403, body: "", etag: null } }), EP))).includes("rate limit"));
check("garbage answer", (await bad(() => fetchLatest("qpdf", serve({ "https://gh.test/repos/qpdf/qpdf/releases/latest": ok("<html>") }), EP))).includes("not understood"));
check("missing asset", (await bad(() => fetchLatest("yt-dlp", serve({ "https://gh.test/repos/yt-dlp/yt-dlp/releases/latest": ok({ tag_name: "1", assets: [] }) }), EP))).includes("no yt-dlp.exe"));
check("ExifTool version file with junk", (await bad(() => fetchLatest("exiftool", serve({ "https://et.test/ver.txt": ok("oops") }), EP))).includes("not understood"));

// ---- scheduling
const DAY = 86400000, now = Date.UTC(2026, 11, 20);
check("never checked → due", checkDue("daily", null, now) && checkDue("weekly", undefined, now) && checkDue("startup", 0, now));
check("never more than once a day, whatever the interval", !checkDue("startup", now - 3600_000, now) && !checkDue("daily", now - 23 * 3600_000, now));
check("daily / startup are due after a day", checkDue("daily", now - DAY - 1, now) && checkDue("startup", now - 2 * DAY, now));
check("weekly waits a week", !checkDue("weekly", now - 6 * DAY, now) && checkDue("weekly", now - 7 * DAY, now));
check("prefs: defaults to Notify me / daily, junk is cleaned", eq(cleanPrefs(undefined), { mode: "notify", interval: "daily" }) && eq(cleanPrefs({ mode: "auto", interval: "weekly" }), { mode: "auto", interval: "weekly" }) && eq(cleanPrefs({ mode: "x", interval: 5 }), { mode: "notify", interval: "daily" }));

console.log(fails ? `${fails} of ${n} failed` : `engineupdate tests passed (${n})`);
process.exit(fails ? 1 : 0);
