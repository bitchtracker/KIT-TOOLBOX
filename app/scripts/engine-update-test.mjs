// Phase 5C: engine updates end to end against a local fake publisher (scripts/mock-engines.mjs): Off makes no requests,
// Notify / Install automatically, ETag checks, progress + cancel, bad checksum, failing smoke test, version mismatch,
// the resolver (updated copy runs, bundled files untouched), no switch while the engine is in use, queued switch while a
// job runs, rollback, FFmpeg encoder re-detection, offline/failing publisher, notification box, Presentation Mode hold.
// No real engine update happens here. Needs `tauri dev` started with KIT_ENGINES_DIR=<repo>/app/test/out/engines-test
// (the test refuses to run against the real engine cache) and --remote-debugging-port=9333.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { connect } from "./cdp.mjs";
import { startEngineMock } from "./mock-engines.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const BIN = join(ROOT, "src-tauri", "bin");
const SHOTS = join(ROOT, "test", "shots", "phase5c");
mkdirSync(SHOTS, { recursive: true });
const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${String(detail).slice(0, 220)})` : ""}`);
};
const until = async (fn, ms = 20000, step = 150) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
};
const inv = (cmd, args = {}) => ev(`window.__TAURI_INTERNALS__.invoke(${J(cmd)}, ${J(args)}).then((v) => ({ ok: true, v }), (e) => ({ ok: false, e: String(e) }))`);
const E = (expr) => ev(`(async () => { const E = window.__kit.engines, N = window.__kit.notify, S = window.__kit.state; ${expr} })()`);
const rows = async () => Object.fromEntries((await E(`return E.eng.rows.map((r) => ({ id: r.id, installed: r.installed, source: r.source, active: r.active, previous: r.previous, pending: r.pending, latest: r.latest?.version ?? null, sha: r.latest?.sha256 ?? null, error: r.error }));`)).map((r) => [r.id, r]));
const notes = () => E(`return N.notes.map((n) => ({ id: n.id, kind: n.kind, title: n.title, text: n.text ?? "", step: n.step ?? "", done: n.done ?? 0, total: n.total ?? 0, actions: n.actions.map((a) => a.label), details: n.details ?? "" }));`);
const clickAction = (id, label) => E(`const n = N.notes.find((x) => x.id === ${J(id)}); const a = n?.actions.find((x) => x.label === ${J(label)}); if (!a) return false; a.run(); return true;`);
const dismissAll = () => E(`for (const n of [...N.notes]) N.dismissNote(n.id); return true;`);
const reset = () => E(`E.resetEngineCache(); return true;`);
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const BUNDLED = ["yt-dlp.exe", "ffmpeg.exe", "ffprobe.exe", "qpdf.exe", "qpdf30.dll", "7z.exe", "7z.dll", "exiftool.exe", "avcodec-63.dll"];
const before = Object.fromEntries(BUNDLED.map((f) => [f, sha(join(BIN, f))]));
// a debug exe with a portable.txt next to it keeps its data (and the encoder cache) in data\\ beside the exe
const DEBUG_DIR = join(ROOT, "src-tauri", "target", "debug");
const ENC_CACHE = existsSync(join(DEBUG_DIR, "portable.txt")) ? join(DEBUG_DIR, "data", "encoders.json") : join(process.env.APPDATA ?? "", "Kit", "encoders.json");
let encBefore = 0;
const psPath = (name) => { try { return execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process ${name} -ErrorAction SilentlyContinue | Select-Object -First 1).Path`], { encoding: "utf8" }).trim(); } catch { return ""; } };

// ---- guard: never run against the user's real engine cache
const root = (await inv("engines_root_path")).v ?? "";
if (!/engines-test$/i.test(root)) {
  console.log(`REFUSING: the engine cache is "${root}". Start the dev app with KIT_ENGINES_DIR=${join(ROOT, "test", "out", "engines-test")}`);
  process.exit(2);
}
const snap = await ev(`JSON.stringify({ raw: localStorage.getItem("kit.settings.v1"), cache: localStorage.getItem("kit.engines.v1"), prefs: window.__kit.state.settings.engineUpdates })`).then(JSON.parse);
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const mock = await startEngineMock({ binDir: BIN, workDir: join(ROOT, "test", "out", "engine-mock") });
await ev(`localStorage.setItem("kit.engines.testBase", ${J(mock.base)}); window.__asked = []; window.__askAnswer = true; true`);
await ev(`(() => { window.__invLog = []; const t = window.__TAURI_INTERNALS__; if (!t.__orig) { t.__orig = t.invoke; t.invoke = (c, a, o) => { window.__invLog.push([c, JSON.stringify(a ?? {})]); return t.__orig(c, a, o); }; } window.__errs = []; if (!window.__errH) { window.__errH = 1; const ce = console.error.bind(console); console.error = (...a) => { window.__errs.push(a.map(String).join(" ")); ce(...a); }; } return true; })()`);

try {
  await E(`await E.refreshList(); S.settings.engineUpdates.mode = "notify"; S.settings.engineUpdates.interval = "daily"; E.resetEngineCache(); return true;`);
  const r0 = await rows();
  check("five engines are listed, all from the bundle", Object.keys(r0).sort().join() === "7zip,exiftool,ffmpeg,qpdf,yt-dlp" && Object.values(r0).every((r) => r.source === "bundled" && r.installed && !r.active), JSON.stringify(Object.values(r0).map((r) => r.installed)));
  await mock.cfg({ installed: { "yt-dlp": r0["yt-dlp"].installed, ffmpeg: r0.ffmpeg.installed, qpdf: r0.qpdf.installed, "7zip": r0["7zip"].installed, exiftool: r0.exiftool.installed } });
  const eps = (await E(`return (await window.__kit.backend.engines());`));
  check("the resolver starts on the bundled folder", eps.ffmpeg_dir === eps.bin_dir, J(eps));

  // ---- Off: no requests at all
  await E(`S.settings.engineUpdates.mode = "off"; return true;`);
  await mock.clear();
  await E(`await E.checkAll(true); await E.checkAll(false); return true;`);
  check("Off makes no update requests (test server log is empty)", (await mock.log()).length === 0);
  check("Off: checkEngine does nothing, even forced", (await E(`return await E.checkEngine("yt-dlp", true);`)) === false && (await mock.log()).length === 0);
  await E(`S.nav.view = "settings"; return true;`);
  await sleep(500);
  check("Settings → Engine updates lists the engines; Check now is disabled while Off", (await ev(`document.querySelectorAll("#engine-table tbody tr").length`)) === 5 && (await ev(`document.querySelector("#engine-check-now").disabled`)) === true && (await ev(`document.querySelector('input[name="engine-mode"][value="off"]').checked`)));
  await k.screenshot(join(SHOTS, "settings-engine-updates-off.png"));

  // ---- Notify me
  await E(`S.settings.engineUpdates.mode = "notify"; return true;`);
  await mock.clear();
  await E(`await E.checkAll(true); return true;`);
  const lg = await mock.log();
  check("Notify: every engine's release was asked for", ["/repos/yt-dlp/yt-dlp/releases/latest", "/repos/BtbN/FFmpeg-Builds/releases/tags/latest", "/repos/qpdf/qpdf/releases/latest", "/repos/ip7z/7zip/releases/latest", "/exiftool/ver.txt"].every((p) => lg.some((x) => x.path === p)));
  const r1 = await rows();
  check("latest versions found, checksums where published", r1["yt-dlp"].latest === "2099.01.01" && r1.qpdf.latest === "99.0.0" && r1["7zip"].latest === "99.00" && r1.exiftool.latest === "99.00" && r1.ffmpeg.latest?.startsWith("n9.9") && !!r1["yt-dlp"].sha && !!r1.exiftool.sha && !!r1.qpdf.sha && !r1["7zip"].sha, J(Object.values(r1).map((r) => r.latest)));
  const n1 = await notes();
  check("five updates → one grouped box, nothing asks to install by itself", n1.filter((n) => n.kind === "update").length === 5 && (await ev(`!!document.querySelector("#note-group")`)) && n1.every((n) => n.kind === "update"));
  await k.screenshot(join(SHOTS, "notifications-grouped.png"));
  check("an update note has Update / Later / Release notes", J(n1.find((n) => n.id === "engine-update:yt-dlp").actions) === J(["Update", "Later", "Release notes"]));
  check("no checksum published → the note says it will not install automatically and the button asks first", n1.find((n) => n.id === "engine-update:7zip").text.includes("lists no checksum") && n1.find((n) => n.id === "engine-update:7zip").actions.includes("Update…"));
  await clickAction("engine-update:7zip", "Later");
  check("Later dismisses the note", !(await notes()).some((n) => n.id === "engine-update:7zip"));
  for (const id of ["qpdf", "exiftool", "ffmpeg"]) await E(`N.dismissNote("engine-update:${id}"); return true;`);
  check("three or fewer: separate cards, no group", (await ev(`!document.querySelector("#note-group") && document.querySelectorAll("#notifications .note").length`)) === 1);
  await k.screenshot(join(SHOTS, "notification-update-available.png"));
  // conditional requests: the second forced check sends the ETags and gets 304
  await mock.clear();
  await E(`await E.checkAll(true); return true;`);
  const lg2 = await mock.log();
  check("ETag: the repeated check is conditional (If-None-Match sent for every release request)", lg2.filter((x) => /releases|ver\.txt/.test(x.path)).every((x) => x.inm), J(lg2.slice(0, 3)));
  check("…and the results are kept after 304", (await rows())["yt-dlp"].latest === "2099.01.01");
  // not due again within a day
  await mock.clear();
  await E(`await E.checkAll(false); return true;`);
  check("automatic checks happen at most once a day per engine", (await mock.log()).length === 0);
  await dismissAll();

  // ---- progress + cancel (slow download)
  await mock.cfg({ ytSlow: true });
  await E(`window.__p = E.installEngine("yt-dlp"); return true;`);
  const prog = await until(async () => (await notes()).find((n) => n.id === "engine:yt-dlp" && n.step === "downloading" && n.done > 0), 15000, 100);
  check("a progress note shows the download with size", !!prog && prog.total > 1e6 && prog.actions.includes("Cancel"), J(prog));
  await k.screenshot(join(SHOTS, "notification-progress.png"));
  await clickAction("engine:yt-dlp", "Cancel");
  await E(`await window.__p; return true;`);
  const r2 = await rows();
  check("Cancel stops the download: nothing installed, no leftovers, note gone", r2["yt-dlp"].source === "bundled" && !(await notes()).some((n) => n.id === "engine:yt-dlp") && !existsSync(join(root, "yt-dlp")) && (!existsSync(join(root, ".tmp")) || (await ev(`window.__kit.backend.listDir(${J(join(root, ".tmp"))}).then((l) => l.length)`)) === 0));
  await mock.cfg({ ytSlow: false });

  // ---- bad checksum
  await mock.cfg({ ytBadSum: true });
  await reset();
  await E(`await E.checkEngine("yt-dlp", true); await E.installEngine("yt-dlp"); return true;`);
  const nf = (await notes()).find((n) => n.id === "engine:yt-dlp");
  check("a wrong checksum discards the download and says so", nf?.kind === "failed" && /checksum/i.test(nf.text) && (await rows())["yt-dlp"].source === "bundled" && !existsSync(join(root, "yt-dlp", "2099.01.01")), J(nf));
  check("the failed note keeps technical details and offers Retry", nf?.actions.includes("Retry") && nf.details.includes("checksum"));
  await k.screenshot(join(SHOTS, "notification-failed.png"));
  await dismissAll();
  await mock.cfg({ ytBadSum: false });

  // ---- good yt-dlp update, resolver, rollback
  await reset();
  await E(`await E.checkEngine("yt-dlp", true); await E.installEngine("yt-dlp"); return true;`);
  const r3 = await rows();
  check("yt-dlp updated: active copy in the engine cache, bundled kept as the way back", r3["yt-dlp"].source === "updated" && r3["yt-dlp"].active === "2099.01.01" && r3["yt-dlp"].previous === "bundled" && existsSync(join(root, "yt-dlp", "2099.01.01", "yt-dlp.exe")), J(r3["yt-dlp"]));
  const done = (await notes()).find((n) => n.id === "engine:yt-dlp");
  check("done note with Roll back", done?.kind === "done" && done.actions.includes("Roll back") && /updated to 2099/.test(done.title), J(done));
  await k.screenshot(join(SHOTS, "notification-done.png"));
  const ver = await inv("run_capture", { program: "yt-dlp", args: ["--version"] });
  check("the updated copy runs (version printed through the resolver)", ver.ok && ver.v.code === 0 && /^\d{4}\.\d+\.\d+/.test(ver.v.stdout.trim()), J(ver));
  check("the active.json file is written atomically (no .tmp left)", existsSync(join(root, "active.json")) && !existsSync(join(root, "active.json.tmp")));
  await sleep(8500);
  check("the done note disappears by itself after about 8 s", !(await notes()).some((n) => n.id === "engine:yt-dlp"));
  await E(`await E.rollbackEngine("yt-dlp"); return true;`);
  const r4 = await rows();
  check("Roll back returns to the bundled copy and removes the update", r4["yt-dlp"].source === "bundled" && !r4["yt-dlp"].active && !existsSync(join(root, "yt-dlp", "2099.01.01")), J(r4["yt-dlp"]));

  // ---- smoke test failure and version mismatch
  await mock.cfg({ qpdfBroken: true });
  await reset();
  await E(`await E.checkEngine("qpdf", true); await E.installEngine("qpdf"); return true;`);
  const nq = (await notes()).find((n) => n.id === "engine:qpdf");
  check("a build that fails its smoke test is discarded, the old version stays", nq?.kind === "failed" && /did not start|test/i.test(nq.details) && (await rows()).qpdf.source === "bundled" && !existsSync(join(root, "qpdf", "98.0.0")), J(nq));
  await dismissAll();
  await mock.cfg({ qpdfBroken: false });
  await reset();
  await E(`await E.checkEngine("qpdf", true); return true;`);
  const lq = (await rows()).qpdf;
  const mm = await inv("engine_install", { args: { id: "qpdf", version: "99.0.0", url: `${mock.base}/dl/qpdf-99.0.0-msvc64.zip`, sha256: null, allow_unverified: true, archive: "zip", expect: "9999.1" } });
  check("a download that reports another version than announced is rejected", !mm.ok && /reports version/.test(mm.e) && !existsSync(join(root, "qpdf", "99.0.0")), J(mm));
  const nc = await inv("engine_install", { args: { id: "qpdf", version: "99.0.0", url: `${mock.base}/dl/qpdf-99.0.0-msvc64.zip`, sha256: null, archive: "zip", expect: null } });
  check("an install without a published checksum is refused unless the user confirmed it", !nc.ok && /no checksum is published/.test(nc.e) && !existsSync(join(root, "qpdf", "99.0.0")), J(nc));
  const bs = await inv("engine_install", { args: { id: "qpdf", version: "99.0.0", url: `${mock.base}/dl/qpdf-99.0.0-msvc64.zip`, sha256: "f".repeat(64), archive: "zip", expect: null } });
  check("the checksum is enforced in Rust as well", !bs.ok && /checksum/.test(bs.e));
  const bl = await inv("engine_install", { args: { id: "qpdf", version: "99.0.0", url: "https://example.org/qpdf.zip", sha256: null, archive: "zip", expect: null } });
  check("only update hosts are allowed for downloads", !bl.ok && /blocked/.test(bl.e));
  const bh = await inv("engine_http", { url: "https://example.org/", etag: null });
  check("…and for update checks", !bh.ok && /blocked/.test(bh.e));

  // ---- every engine: install, resolver uses it
  await E(`for (const id of ["qpdf", "exiftool"]) { await E.checkEngine(id, true); await E.installEngine(id); } return true;`);
  const r5 = await rows();
  check("qpdf and ExifTool updated (ExifTool's exiftool_files folder came along)", r5.qpdf.source === "updated" && r5.exiftool.source === "updated" && existsSync(join(root, "exiftool", "99.00", "exiftool_files", "exiftool.pl")), J([r5.qpdf, r5.exiftool]));
  const q = await inv("run_capture", { program: "qpdf", args: ["--version"] });
  const x = await ev(`window.__kit.backend.exiftoolRun(["-ver"]).then((r) => r.stdout ?? JSON.stringify(r))`);
  check("both run from the updated copies", q.ok && q.v.code === 0 && /13\.\d+/.test(String(x)), String(x).slice(0, 80));
  await E(`E.resetEngineCache(); return true;`);
  // 7-Zip lists no checksum: declining the "install anyway" question installs nothing, accepting it goes on
  await ev(`window.__asked = []; window.__askAnswer = false; true`);
  await E(`await E.checkEngine("7zip", true); await E.installEngine("7zip"); return true;`);
  check("no published checksum: the question is asked and 'No' installs nothing", (await ev(`window.__asked.length`)) === 1 && /lists no checksum/.test(await ev(`window.__asked[0]`)) && (await rows())["7zip"].source === "bundled" && !existsSync(join(root, "7zip")));
  await ev(`window.__askAnswer = true; true`);
  await E(`E.resetEngineCache(); return true;`);
  // 7-Zip: the switch waits while a job is running
  await E(`await E.checkEngine("7zip", true); window.__kit.jobs.push({ id: "fake-job", toolId: "x", toolName: "Fake", status: "running", files: [], progress: 0, statusText: "", outDir: "", outputs: [], texts: [], notes: [] }); window.__p7 = E.installEngine("7zip"); return true;`);
  const waiting = await until(async () => (await notes()).find((n) => n.id === "engine:7zip" && n.step === "waiting"), 30000, 200);
  check("while a job is running the new version is installed but the switch waits", !!waiting && (await rows())["7zip"].source === "bundled", J(waiting));
  await k.screenshot(join(SHOTS, "notification-waiting.png"));
  await E(`const i = window.__kit.jobs.findIndex((j) => j.id === "fake-job"); window.__kit.jobs.splice(i, 1); await window.__p7; return true;`);
  check("…and happens as soon as the jobs are done", (await rows())["7zip"].source === "updated" && (await rows())["7zip"].active === "99.00");
  await dismissAll();

  // ---- FFmpeg: full update, re-detection, the process really runs from the new copy, no switch while it runs
  encBefore = existsSync(ENC_CACHE) ? statSync(ENC_CACHE).mtimeMs : 0;
  await E(`E.resetEngineCache(); await E.checkEngine("ffmpeg", true); await E.installEngine("ffmpeg"); return true;`);
  const rf = (await rows()).ffmpeg;
  check("FFmpeg updated after the encoder/filter check and a one-frame encode", rf.source === "updated" && rf.active?.startsWith("n9.9"), J(rf));
  const eps2 = await E(`return await window.__kit.backend.engines();`);
  check("the FFmpeg folder yt-dlp is pointed to is the updated copy", eps2.ffmpeg_dir.includes("engines-test") && eps2.ffmpeg_dir !== eps2.bin_dir, eps2.ffmpeg_dir);
  const redetect = await until(async () => (existsSync(ENC_CACHE) && statSync(ENC_CACHE).mtimeMs > encBefore), 40000, 500);
  check("GPU encoder detection re-runs after an FFmpeg update (the encoder cache is rewritten)", !!redetect);
  await ev(`window.__kit.backend.runProcess("ffmpeg", ["-hide_banner", "-re", "-f", "lavfi", "-i", "testsrc=d=40:s=64x64:r=5", "-f", "null", "-"], { id: "busy-ff", keepLines: 5 }).catch(() => null); true`);
  await sleep(1500);
  const path = psPath("ffmpeg");
  check("a real ffmpeg process runs from the updated copy", path.includes("engines-test"), path);
  const pend = await inv("engine_install", { args: { id: "ffmpeg", version: "n9.9-second", url: `${mock.base}/dl/ffmpeg-n9.9-latest-win64-gpl-shared-9.9.zip`, sha256: null, allow_unverified: true, archive: "zip", expect: null } });
  check("a second FFmpeg version can be prepared while one runs", pend.ok, J(pend));
  const busy = await inv("engine_activate", { id: "ffmpeg", version: "n9.9-second" });
  check("but it is never switched while an ffmpeg process is running", !busy.ok && /^busy/.test(busy.e), J(busy));
  const busyRb = await inv("engine_rollback", { id: "ffmpeg" });
  check("rolling back is refused while it runs, too", !busyRb.ok && /^busy/.test(busyRb.e));
  check("…and the active version did not change", (await rows()).ffmpeg.active?.startsWith("n9.9") && !(await rows()).ffmpeg.active.includes("second"));
  await ev(`window.__kit.backend.cancelProcess("busy-ff"); true`);
  await sleep(800);
  const sw = await inv("engine_activate", { id: "ffmpeg", version: "n9.9-second" });
  await E(`await E.refreshList(); return true;`);
  const rf2 = (await rows()).ffmpeg;
  check("once it has stopped, the switch works and keeps one previous version", sw.ok && rf2.active === "n9.9-second" && rf2.previous?.startsWith("n9.9-2027"), J(rf2));
  await E(`await E.rollbackEngine("ffmpeg"); return true;`);
  // the encoder re-detection after the first rollback runs ffmpeg for a moment, and a running ffmpeg blocks the next switch: retry until it has finished
  await until(async () => { await E(`await E.rollbackEngine("ffmpeg"); return true;`); return (await rows()).ffmpeg.source === "bundled"; }, 30000, 1000);
  const rf3 = (await rows()).ffmpeg;
  const eps3 = await E(`return await window.__kit.backend.engines();`);
  check("rolled back twice: bundled FFmpeg again, updated folders deleted", rf3.source === "bundled" && eps3.ffmpeg_dir === eps3.bin_dir && !existsSync(join(root, "ffmpeg", "n9.9-second")), J(rf3));

  // ---- failing / offline publisher
  await E(`E.resetEngineCache(); await E.checkEngine("yt-dlp", true); return true;`);
  await mock.cfg({ failAll: true });
  await mock.clear();
  await E(`await E.checkEngine("yt-dlp", true); return true;`);
  const rfail = (await rows())["yt-dlp"];
  check("a failing publisher keeps the last result and shows an error, no crash", rfail.latest === "2099.01.01" && rfail.error.length > 0, J(rfail));
  await mock.cfg({ failAll: false });
  await E(`Object.defineProperty(navigator, "onLine", { get: () => false, configurable: true }); return true;`);
  await mock.clear();
  const offRes = await E(`return await E.checkEngine("yt-dlp", true);`);
  check("offline: no request, no error, last result kept", offRes === false && (await mock.log()).length === 0 && (await rows())["yt-dlp"].latest === "2099.01.01");
  await E(`delete navigator.onLine; return true;`);

  // ---- Install automatically
  const preAuto = await rows();
  await mock.cfg({ newer: ["yt-dlp"], ytTag: "2099.02.01" });
  await E(`S.settings.engineUpdates.mode = "auto"; E.resetEngineCache(); await E.refreshList(); await E.checkAll(true); return true;`);
  const autoDone = await until(async () => (await rows())["yt-dlp"].active === "2099.02.01", 30000, 250);
  check("Install automatically: found, installed and switched without asking", !!autoDone, J((await rows())["yt-dlp"]));
  const rowsNow = await rows();
  check("…the other engines (not newer) were left alone: no note, same versions as before", (await notes()).every((n) => !n.id.startsWith("engine-update:")) && (() => { const now = rowsNow; return ["ffmpeg", "qpdf", "7zip", "exiftool"].every((id) => (preAuto[id].active ?? null) === (now[id].active ?? null)); })());
  await E(`await E.rollbackEngine("yt-dlp"); S.settings.engineUpdates.mode = "notify"; return true;`);
  await dismissAll();

  // ---- Presentation Mode holds notifications back
  const pres = await inv("presentation_set", { on: true });
  await E(`await N.postNote({ id: "held-test", kind: "done", title: "Held while presenting", actions: [] }, { hold: true }); return true;`);
  const shown1 = (await notes()).some((n) => n.id === "held-test");
  await inv("presentation_set", { on: false });
  check("Presentation Mode: the notification is held back", pres.ok && pres.v.on && !shown1);
  const shown2 = await until(async () => (await notes()).some((n) => n.id === "held-test"), 20000, 500);
  check("…and shown after Presentation Mode ends", !!shown2);
  await dismissAll();

  // ---- the settings page, for the screenshots and the real UI path
  await mock.cfg({ newer: ["yt-dlp", "ffmpeg", "qpdf", "7zip", "exiftool"], ytTag: "2099.01.01" });
  await E(`S.settings.engineUpdates.mode = "notify"; E.resetEngineCache(); await E.refreshList(); await E.checkAll(true); S.nav.view = "settings"; return true;`);
  await dismissAll();
  await sleep(600);
  await ev(`document.querySelector("#engine-updates").scrollIntoView({ block: "start" }); true`);
  await sleep(300);
  check("the table shows installed, latest, source, status and an Update button", (await ev(`[...document.querySelectorAll('#engine-table tr[data-engine="yt-dlp"] td')].map((t) => t.textContent.trim()).join(" | ")`)).includes("2099.01.01") && (await ev(`!!document.querySelector('#engine-table tr[data-engine="yt-dlp"] [data-act="update"]')`)));
  await k.screenshot(join(SHOTS, "settings-engine-updates.png"));
  await ev(`document.querySelector('#engine-table tr[data-engine="yt-dlp"] [data-act="update"]').click(); true`);
  const viaUi = await until(async () => (await rows())["yt-dlp"].active === "2099.01.01", 30000, 250);
  check("the Update button in the table installs it", !!viaUi);
  await sleep(300);
  check("the table then offers Roll back", await ev(`!!document.querySelector('#engine-table tr[data-engine="yt-dlp"] [data-act="rollback"]')`));
  await ev(`document.querySelector('#engine-table tr[data-engine="yt-dlp"] [data-act="rollback"]').click(); true`);
  await until(async () => (await rows())["yt-dlp"].source === "bundled", 10000);
  check("…and Roll back goes back to the bundled yt-dlp", (await rows())["yt-dlp"].source === "bundled");
  // put everything back to the bundle for the final checks
  for (const id of ["qpdf", "exiftool", "7zip"]) await E(`try { await E.rollbackEngine(${J(id)}); } catch {} return true;`);
  await dismissAll();
  const rend = await rows();
  check("everything resolves from the bundle again when no update is installed", Object.values(rend).every((r) => r.source === "bundled" && !r.active), J(Object.values(rend).map((r) => r.source)));
  const after = Object.fromEntries(BUNDLED.map((f) => [f, sha(join(BIN, f))]));
  check("the bundled programs were never modified", J(before) === J(after));
  const errs = await ev(`window.__errs.slice()`);
  check("no console errors", errs.length === 0, J(errs).slice(0, 300));
} finally {
  await ev(`(() => { const s = window.__kit.state.settings; Object.assign(s.engineUpdates, ${J(snap.prefs)}); localStorage.removeItem("kit.engines.testBase"); ${snap.cache === null ? 'localStorage.removeItem("kit.engines.v1")' : `localStorage.setItem("kit.engines.v1", ${J(snap.cache)})`}; localStorage.setItem("kit.settings.v1", ${J(snap.raw)}); window.__kit.state.nav.view = "home"; return true; })()`);
  await E(`for (const n of [...N.notes]) N.dismissNote(n.id); return true;`).catch(() => {});
  await mock.close();
  console.log(`${pass} passed, ${fail} failed`);
  k.close();
  process.exit(fail ? 1 : 0);
}
