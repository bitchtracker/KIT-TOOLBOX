// Phase 6D: yt-dlp is not in the installer. The first time a tool needs it, Kit asks, downloads it (checksum-verified,
// tested, switched on) and works offline afterwards. Against `tauri dev` and scripts/mock-engines.mjs (a copy of a real
// yt-dlp.exe plays the publisher): no real download.
// Setup (the script refuses to run otherwise):
//   - move src-tauri/bin/yt-dlp.exe to test/out/keep/yt-dlp.exe (the mock publishes it from there; put it back afterwards)
//   - start the dev app with KIT_NO_SETUP=1 and KIT_ENGINES_DIR=<repo>\app\test\out\engines-test
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";
import { startEngineMock } from "./mock-engines.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SHOTS = join(ROOT, "test", "shots", "phase6d");
mkdirSync(SHOTS, { recursive: true });
const KEEP = join(ROOT, "test", "out", "keep");
if (existsSync(join(ROOT, "src-tauri", "bin", "yt-dlp.exe")) || !existsSync(join(KEEP, "yt-dlp.exe"))) {
  console.log("REFUSING: move src-tauri/bin/yt-dlp.exe to test/out/keep/ first (see the header of this script).");
  process.exit(2);
}
const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : detail ? `  → ${detail}` : ""}`); };
const waitFor = async (expr, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(`!!(${expr})`).catch(() => false)) return true; await sleep(100); } return false; };
const q = (s) => `document.querySelector(${J(s)})`;

const root = await ev(`window.__kit.backend ? window.__TAURI_INTERNALS__.invoke("engines_root_path") : ""`);
if (!/engines-test$/i.test(root)) { console.log(`REFUSING: engine cache is "${root}"; start the dev app with KIT_ENGINES_DIR=test/out/engines-test`); process.exit(2); }
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const mock = await startEngineMock({ binDir: KEEP, workDir: join(ROOT, "test", "out", "engine-mock") });
const snap = await ev(`JSON.stringify({ raw: localStorage.getItem("kit.settings.v1"), cache: localStorage.getItem("kit.engines.v1") })`).then(JSON.parse);
await ev(`localStorage.setItem("kit.engines.testBase", ${J(mock.base)}); window.__kit.state.settings.engineUpdates.mode = "off"; true`);
const E = (body) => ev(`(async () => { const E = window.__kit.engines; const out = await (async () => { ${body} })(); return JSON.parse(JSON.stringify(out ?? null)); })()`);
const run = () => ev(`window.__kit.backend.runCapture("yt-dlp", ["--version"]).then((r) => ({ ok: true, code: r.code, out: r.stdout.trim() }), (e) => ({ ok: false, err: String(e?.message ?? e) }))`);

try {
  await E(`E.resetEngineCache(); await E.refreshList(); return true;`);
  const row = await E(`return E.eng.rows.find((r) => r.id === "yt-dlp");`);
  check("yt-dlp is listed as not installed", row && row.installed === null && row.bundled === null, J(row));
  check("the other four engines are installed", await E(`return E.eng.rows.filter((r) => r.id !== "yt-dlp").every((r) => r.installed);`));

  // Settings → Engine updates shows it
  await ev(`window.__kit.state.nav.view = "settings"`);
  check("Settings → Engine updates: 'not installed' + Install button, size shown", await waitFor(`${q('#engine-table tr[data-engine="yt-dlp"] [data-act="install"]')} && /not installed/.test(${q('#engine-table tr[data-engine="yt-dlp"]')}.innerText) && /23 MB/.test(${q('#engine-table tr[data-engine="yt-dlp"]')}.innerText)`));
  await ev(`window.__kit.state.nav.view = "home"`);

  // ---- ask, then say no
  await mock.clear();
  await ev(`window.__run = window.__kit.backend.runCapture("yt-dlp", ["--version"]).then((r) => ({ ok: true, code: r.code, out: r.stdout.trim() }), (e) => ({ ok: false, err: String(e?.message ?? e) })); true`);
  check("a tool that needs yt-dlp opens the first-use dialog", await waitFor(`${q("#engine-dialog")}?.open && /Download yt-dlp/.test(${q("#engine-dialog")}.innerText)`));
  const t = await ev(`${q("#engine-dialog")}.innerText`);
  check("dialog says what, why, size, source and where it is kept", /free program that is not part of Kit/.test(t) && /23 MB/.test(t) && /github\.com\/yt-dlp\/yt-dlp/.test(t) && /engines-test/.test(t), t.slice(0, 200));
  await k.screenshot(join(SHOTS, "1-ytdlp-first-use.png"));
  check("nothing was requested before the button", (await mock.log()).length === 0);
  await ev(`${q("#engine-cancel")}.click()`);
  const no = await ev(`window.__run`);
  check("Cancel: the tool gets a clear error and nothing is downloaded", no.ok === false && /was not downloaded/.test(no.err) && !(await ev(`!!${q("#engine-dialog")}?.open`)) && (await mock.log()).length === 0, J(no));

  // ---- a download that fails the checksum is discarded and shown
  await mock.cfg({ ytBadSum: true });
  await ev(`window.__run = window.__kit.backend.runCapture("yt-dlp", ["--version"]).then((r) => ({ ok: true, code: r.code, out: r.stdout.trim() }), (e) => ({ ok: false, err: String(e?.message ?? e) })); true`);
  await waitFor(`${q("#engine-download")}`);
  await ev(`${q("#engine-download")}.click()`);
  check("bad checksum: error in the dialog, 'Try again' offered", (await waitFor(`${q("#engine-error")} && ${q("#engine-download")}?.innerText === "Try again"`)) && /checksum/.test(await ev(`${q("#engine-error")}.innerText`)));
  check("bad checksum: nothing was installed", (await E(`await E.refreshList(); return E.eng.rows.find((r) => r.id === "yt-dlp").installed;`)) === null);
  await k.screenshot(join(SHOTS, "2-ytdlp-error.png"));

  // ---- success, with updates switched off (the first-use download does not depend on the update mode)
  await mock.cfg({ ytBadSum: false });
  await ev(`${q("#engine-download")}.click()`);
  check("Try again: downloads, verifies, tests and closes the dialog; the tool then runs", await waitFor(`!${q("#engine-dialog")}.open`, 60000));
  const ok = await ev(`window.__run`);
  check("the waiting tool ran yt-dlp afterwards (exit 0, a version)", ok.ok && ok.code === 0 && /^\d{4}\.\d{2}\.\d{2}/.test(ok.out), J(ok));
  const row2 = await E(`return E.eng.rows.find((r) => r.id === "yt-dlp");`);
  check("the engine table shows it as an installed, updated copy", row2.installed && row2.source === "updated" && row2.active, J(row2));
  const log = (await mock.log()).map((l) => l.path);
  check("the download came from the (mock) release assets", log.includes("/dl/yt-dlp.exe") && log.some((p) => p.endsWith("/releases/latest")), J(log));

  // ---- offline afterwards: no dialog, no request
  await mock.clear();
  const again = await run();
  check("second use: no dialog, no network, works", again.ok && again.code === 0 && !(await ev(`!!${q("#engine-dialog")}?.open`)) && (await mock.log()).length === 0, J(again));
  await ev(`window.__kit.state.nav.view = "settings"`);
  await waitFor(`${q('#engine-table tr[data-engine="yt-dlp"]')}`);
  await sleep(400);
  await k.screenshot(join(SHOTS, "3-engine-table-after.png"));
} finally {
  await ev(`localStorage.removeItem("kit.engines.testBase"); ${snap.cache === null ? 'localStorage.removeItem("kit.engines.v1")' : `localStorage.setItem("kit.engines.v1", ${J(snap.cache)})`}; localStorage.setItem("kit.settings.v1", ${J(snap.raw)}); window.__kit.state.nav.view = "home"; true`).catch(() => {});
  await mock.close();
  k.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
