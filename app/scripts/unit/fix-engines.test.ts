// Regression tests for the engine findings: install arguments never carry an unverified download unless the user
// confirmed (AUD-009), and the engine download script verifies every download against the committed manifest (AUD-011).
// Run: node scripts/unit/fix-engines.test.ts
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { installArgs, installsUnattended, type Latest } from "../../src/lib/engineupdate.ts";

let fails = 0, n = 0;
const check = (name: string, ok: boolean, info = "") => { n++; if (!ok) { fails++; console.log("FAIL", name, info); } };

// ---- AUD-009: the frontend never marks an unverified install as allowed on its own
const base: Latest = { version: "2026.12.20", expect: "2026.12.20", url: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.20/yt-dlp.exe", archive: "exe", sha256: null, notesUrl: "https://x", source: "s" };
const sha = "b".repeat(64);
check("no checksum: not installable unattended", !installsUnattended(base));
check("checksum: installable unattended", installsUnattended({ ...base, sha256: sha }));
check("no checksum, not confirmed: allowUnverified false", installArgs("yt-dlp", base, true, false).allowUnverified === false);
check("no checksum, confirmed: allowUnverified true", installArgs("yt-dlp", base, true, true).allowUnverified === true);
check("with a checksum a stray confirmation is dropped", installArgs("yt-dlp", { ...base, sha256: sha }, true, true).allowUnverified === false);
check("install args carry the hash and the version check", (() => {
  const a = installArgs("yt-dlp", { ...base, sha256: sha }, true, false);
  return a.sha256 === sha && a.expect === "2026.12.20" && a.url === base.url && a.archive === "exe" && installArgs("yt-dlp", base, false, false).expect === null;
})());

// ---- AUD-011: the fetch script and its manifest
const app = resolve(import.meta.dirname, "../..");
const script = join(app, "scripts/fetch-engines.sh");
const manifestPath = join(app, "scripts/engines.sha256");
const text = readFileSync(script, "utf8");
const manifest = readFileSync(manifestPath, "utf8").split(/\r?\n/);
const entries = manifest.filter((l) => /^[0-9a-f]{64}  \S/.test(l)).map((l) => ({ hash: l.slice(0, 64), name: l.slice(66) }));

check("curl fails on HTTP errors and never uses -s alone", /curl -fSL/.test(text) && !/curl -sSL|curl -s /.test(text));
check("no rolling 'latest'/'master' sources", !/releases\/latest|download\/latest|\/master\//.test(text));
check("script has an --update-manifest mode", text.includes("--update-manifest"));
for (const f of ["ffmpeg-n", "qpdf-", "7zr.exe", "7z2606-x64.exe", "exiftool-", "sh.rnnn"]) {
  check(`manifest pins download ${f}`, entries.some((e) => e.name.startsWith("download/") && e.name.includes(f)));
}
for (const f of ["ffmpeg.exe", "ffprobe.exe", "qpdf.exe", "7z.exe", "7z.dll", "exiftool.exe", "rnnoise-speech.rnnn"]) {
  check(`manifest pins installed file ${f}`, entries.some((e) => e.name === `bin/${f}`));
}
check("no duplicate manifest entries", new Set(entries.map((e) => e.name)).size === entries.length);

const wf = readFileSync(resolve(app, "../.github/workflows/release.yml"), "utf8");
check("release workflow runs the verifying script", wf.includes("scripts/fetch-engines.sh") && !wf.includes("--update-manifest"));
check("release workflow runs unit and Rust tests before building", (() => {
  const b = wf.indexOf("tauri build");
  return wf.indexOf("scripts/unit/") > 0 && wf.indexOf("scripts/unit/") < b && wf.indexOf("cargo test") > 0 && wf.indexOf("cargo test") < b;
})());
check("release actions are pinned to a major tag", [...wf.matchAll(/uses:\s*(\S+)/g)].every((m) => /@(v\d+|stable)$/.test(m[1])));

// the manifest matches the engines present on this machine (skipped on a clean checkout)
const bin = join(app, "src-tauri/bin");
if (existsSync(join(bin, "ffmpeg.exe"))) {
  const sum = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
  const bad = entries.filter((e) => e.name.startsWith("bin/") && existsSync(join(bin, e.name.slice(4))) && sum(join(bin, e.name.slice(4))) !== e.hash);
  check("local engines match the manifest", bad.length === 0, bad.map((b) => b.name).join(", "));
}

// behaviour: a download that is not the pinned file stops the script before anything is installed
// (on Windows "bash" may be WSL, which cannot run these paths: use Git for Windows' bash when it is installed)
const gitBash = "C:/Program Files/Git/bin/bash.exe";
const BASH = process.platform === "win32" && existsSync(gitBash) ? gitBash : "bash";
const bash = spawnSync(BASH, ["-c", "command -v curl >/dev/null; echo ok"], { encoding: "utf8" });
if (bash.status === 0) {
  const root = mkdtempSync(join(tmpdir(), "kit-fetch-"));
  try {
    const mk = (dir: string) => { mkdirSync(join(root, dir, "scripts"), { recursive: true }); copyFileSync(script, join(root, dir, "scripts/fetch-engines.sh")); };
    // a stand-in curl that "downloads" a tampered file
    const stub = join(root, "stubbin");
    mkdirSync(stub);
    writeFileSync(join(stub, "curl"), '#!/usr/bin/env bash\nwhile [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift; fi; shift; done\necho "<html>tampered</html>" > "$out"\n');
    chmodSync(join(stub, "curl"), 0o755);
    const env = { ...process.env, PATH: stub + delimiter + process.env.PATH, TMPDIR: join(root, "tmp") };
    const run = (dir: string) => spawnSync(BASH, [join(root, dir, "scripts/fetch-engines.sh")], { encoding: "utf8", env });

    mk("a");
    copyFileSync(manifestPath, join(root, "a/scripts/engines.sha256"));
    const r = run("a");
    check("tampered download: script fails", r.status !== 0, r.stdout + r.stderr);
    check("tampered download: says it does not match the manifest", /does not match scripts\/engines\.sha256/.test(r.stderr), r.stderr);
    const installed = existsSync(join(root, "a/src-tauri/bin")) ? readdirSync(join(root, "a/src-tauri/bin")) : [];
    check("tampered download: nothing installed", installed.length === 0, installed.join(","));

    mk("b");
    const r2 = run("b");
    check("missing manifest: script refuses to fetch", r2.status !== 0 && /engines\.sha256 is missing/.test(r2.stderr), r2.stdout + r2.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

console.log(fails ? `${fails} of ${n} failed` : `fix-engines tests passed (${n})`);
process.exit(fails ? 1 : 0);
