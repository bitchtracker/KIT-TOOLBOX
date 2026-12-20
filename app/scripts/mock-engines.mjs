// Mock publisher for the engine-update tests: fakes the GitHub release API, exiftool.org and the downloads. The
// "new versions" are repackaged copies of the bundled programs (so the real smoke tests run on real binaries), in the
// same archive layouts the real sources use. Behaviour is switched with POST /_cfg; every request is logged (GET /_log).
import http from "node:http";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

/**
 * @param {{ binDir: string, workDir: string, port?: number }} o
 */
export async function startEngineMock(o) {
  const { binDir, workDir } = o;
  const seven = join(binDir, "7z.exe");
  const zip = (srcDir, out, type = "zip") => {
    rmSync(out, { force: true });
    const r = spawnSync(seven, ["a", `-t${type}`, "-mx0", "-y", out, "."], { cwd: srcDir, encoding: "utf8" });
    if (r.status !== 0) throw new Error("7z failed: " + r.stdout + r.stderr);
  };
  const stage = (name) => { const d = join(workDir, "stage", name); rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); return d; };
  mkdirSync(join(workDir, "files"), { recursive: true });
  const F = (n) => join(workDir, "files", n);

  // ---- archives (built once, reused between runs when present)
  const files = {};
  if (!existsSync(F("ffmpeg-n9.9-latest-win64-gpl-shared-9.9.zip"))) {
    const d = stage("ff");
    const inner = join(d, "ffmpeg-n9.9-latest-win64-gpl-shared-9.9", "bin");
    mkdirSync(inner, { recursive: true });
    for (const f of readdirSync(binDir)) if (/^(ffmpeg|ffprobe)\.exe$|^(av|sw|vcruntime|msvcp|concrt).*\.dll$/i.test(f)) copyFileSync(join(binDir, f), join(inner, f));
    zip(d, F("ffmpeg-n9.9-latest-win64-gpl-shared-9.9.zip"));
  }
  if (!existsSync(F("qpdf-99.0.0-msvc64.zip"))) {
    const d = stage("qpdf");
    const inner = join(d, "qpdf-99.0.0-msvc64", "bin");
    mkdirSync(inner, { recursive: true });
    copyFileSync(join(binDir, "qpdf.exe"), join(inner, "qpdf.exe"));
    copyFileSync(join(binDir, "qpdf30.dll"), join(inner, "qpdf30.dll"));
    zip(d, F("qpdf-99.0.0-msvc64.zip"));
  }
  if (!existsSync(F("qpdf-98.0.0-msvc64.zip"))) {
    // a "new qpdf" that cannot start: the smoke test must reject it
    const d = stage("qpdfbad");
    const inner = join(d, "qpdf-98.0.0-msvc64", "bin");
    mkdirSync(inner, { recursive: true });
    writeFileSync(join(inner, "qpdf.exe"), "this is not a program");
    zip(d, F("qpdf-98.0.0-msvc64.zip"));
  }
  if (!existsSync(F("7z9900-x64.exe"))) {
    const d = stage("7z");
    for (const f of ["7z.exe", "7z.dll"]) copyFileSync(join(binDir, f), join(d, f));
    writeFileSync(join(d, "License.txt"), "mock");
    zip(d, F("7z9900-x64.exe"), "7z");
  }
  if (!existsSync(F("exiftool-99.00_64.zip"))) {
    const d = stage("et");
    const inner = join(d, "exiftool-99.00_64");
    mkdirSync(inner, { recursive: true });
    copyFileSync(join(binDir, "exiftool.exe"), join(inner, "exiftool(-k).exe"));
    cpSync(join(binDir, "exiftool_files"), join(inner, "exiftool_files"), { recursive: true });
    zip(d, F("exiftool-99.00_64.zip"));
  }
  const YT = join(binDir, "yt-dlp.exe");
  files["yt-dlp.exe"] = YT;
  for (const n of readdirSync(join(workDir, "files"))) files[n] = F(n);

  // ---- behaviour
  const cfg = {
    /** engines whose release is newer than the installed one */
    newer: ["yt-dlp", "ffmpeg", "qpdf", "7zip", "exiftool"],
    /** what is installed (so engines that are not "newer" announce exactly that) */
    installed: { "yt-dlp": "2026.12.12", ffmpeg: "n9.1-55-g7b14643730-20261218", qpdf: "12.4.3", "7zip": "26.06", exiftool: "13.69" },
    ytTag: "2099.01.01",
    ytSlow: false,
    ytBadSum: false,
    qpdfBroken: false,
    failAll: false,
  };
  const log = [];
  let base = "";
  const etagOf = (s) => `"${createHash("md5").update(s).digest("hex").slice(0, 12)}"`;

  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/_cfg") { Object.assign(cfg, JSON.parse(raw || "{}")); res.end("ok"); return; }
    if (url.pathname === "/_log") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(log)); return; }
    if (url.pathname === "/_clear") { log.length = 0; res.end("ok"); return; }
    log.push({ path: url.pathname, inm: req.headers["if-none-match"] ?? null });
    if (cfg.failAll) { res.writeHead(500); res.end("down"); return; }
    const json = (obj) => {
      const body = JSON.stringify(obj);
      const tag = etagOf(body);
      if (req.headers["if-none-match"] === tag) { res.writeHead(304, { etag: tag }); res.end(); return; }
      res.writeHead(200, { "content-type": "application/json", etag: tag });
      res.end(body);
    };
    const text = (t, withEtag = false) => {
      const tag = etagOf(t);
      if (withEtag && req.headers["if-none-match"] === tag) { res.writeHead(304, { etag: tag }); res.end(); return; }
      res.writeHead(200, withEtag ? { "content-type": "text/plain", etag: tag } : { "content-type": "text/plain" });
      res.end(t);
    };
    const asset = (name, extra = {}) => ({ name, browser_download_url: `${base}/dl/${name}`, ...extra });
    const newer = (id) => cfg.newer.includes(id);

    if (url.pathname === "/repos/yt-dlp/yt-dlp/releases/latest") {
      const tag = newer("yt-dlp") ? cfg.ytTag : cfg.installed["yt-dlp"];
      return json({ tag_name: tag, html_url: `${base}/notes/yt-dlp`, assets: [asset("yt-dlp.exe"), asset("SHA2-256SUMS")] });
    }
    if (url.pathname === "/dl/SHA2-256SUMS") return text(`${cfg.ytBadSum ? "0".repeat(64) : sha(YT)}  yt-dlp.exe\n`);
    if (url.pathname === "/repos/BtbN/FFmpeg-Builds/releases/tags/latest") {
      const name = newer("ffmpeg") ? "ffmpeg-n9.9-latest-win64-gpl-shared-9.9.zip" : "ffmpeg-n9.1-latest-win64-gpl-shared-9.1.zip";
      return json({ tag_name: "latest", html_url: `${base}/notes/ffmpeg`, assets: [asset(name, { updated_at: newer("ffmpeg") ? "2027-03-01T03:00:00Z" : "2026-12-18T03:00:00Z" }), asset("checksums.sha256")] });
    }
    if (url.pathname === "/dl/checksums.sha256") return text(`${sha(F("ffmpeg-n9.9-latest-win64-gpl-shared-9.9.zip"))}  ffmpeg-n9.9-latest-win64-gpl-shared-9.9.zip\n`);
    if (url.pathname === "/repos/qpdf/qpdf/releases/latest") {
      const bad = cfg.qpdfBroken;
      const v = newer("qpdf") ? (bad ? "98.0.0" : "99.0.0") : cfg.installed.qpdf;
      const f = bad ? "qpdf-98.0.0-msvc64.zip" : "qpdf-99.0.0-msvc64.zip";
      return json({ tag_name: `v${v}`, html_url: `${base}/notes/qpdf`, assets: [asset(newer("qpdf") ? f : `qpdf-${v}-msvc64.zip`, newer("qpdf") ? { digest: `sha256:${sha(F(f))}` } : {})] });
    }
    if (url.pathname === "/repos/ip7z/7zip/releases/latest") return json({ tag_name: newer("7zip") ? "99.00" : cfg.installed["7zip"], html_url: `${base}/notes/7zip`, assets: [asset("7z9900-x64.exe")] });
    if (url.pathname === "/exiftool/ver.txt") return text(newer("exiftool") ? "99.00\n" : `${cfg.installed.exiftool}\n`, true);
    if (url.pathname === "/exiftool/checksums.txt") return text(`SHA2-256(exiftool-99.00_64.zip)= ${sha(F("exiftool-99.00_64.zip"))}\n`);
    if (url.pathname.startsWith("/exiftool/files/")) return send(F("exiftool-99.00_64.zip"));
    if (url.pathname.startsWith("/dl/")) {
      const name = decodeURIComponent(url.pathname.slice(4));
      return send(files[name], name === "yt-dlp.exe" && cfg.ytSlow);
    }
    if (url.pathname.startsWith("/notes/")) return text("release notes");
    res.writeHead(404); res.end("nope");

    function send(path, slow = false) {
      if (!path || !existsSync(path)) { res.writeHead(404); res.end("no file"); return; }
      const size = statSync(path).size;
      res.writeHead(200, { "content-length": size, "content-type": "application/octet-stream" });
      const rs = createReadStream(path, { highWaterMark: slow ? 64 * 1024 : 1024 * 1024 });
      if (!slow) { rs.pipe(res); return; }
      rs.on("data", (c) => { rs.pause(); if (!res.write(c)) res.once("drain", () => setTimeout(() => rs.resume(), 30)); else setTimeout(() => rs.resume(), 30); });
      rs.on("end", () => res.end());
      res.on("close", () => rs.destroy());
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(o.port ?? 0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const api = (path, body) => fetch(base + path, body ? { method: "POST", body: JSON.stringify(body) } : {});
  return {
    base,
    cfg: (c) => api("/_cfg", c),
    log: async () => (await api("/_log")).json(),
    clear: () => api("/_clear", {}),
    sha,
    file: F,
    close: () => new Promise((r) => server.close(r)),
  };
}
