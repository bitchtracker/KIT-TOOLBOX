// Smoke test for a RELEASE build (no dev hooks): checks the bundled engines resolve and one real
// conversion works through the Rust backend. Start the release exe with
// WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9334 first.
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const portable = process.argv.includes("--portable");
const port = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 9334);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const send = (method, params) =>
  new Promise((res) => {
    const i = ++id;
    const h = (e) => {
      const d = JSON.parse(e.data);
      if (d.id === i) (ws.removeEventListener("message", h), res(d.result));
    };
    ws.addEventListener("message", h);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
const ev = async (x) => {
  const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
  return r.result.value;
};

const src = join(ROOT, "test", "fixtures", "video2.mp4");
const out = join(ROOT, "test", "out", "release-smoke.mp3");
// Bundled ExifTool: a non-ASCII fixture name exercises the UTF-8 argument file.
const etSrc = join(ROOT, "test", "fixtures", "metadata", "Urlaub 2024 – Café & Strand.jpg");
const etOut = join(ROOT, "test", "out", "release-metadata.jpg");
rmSync(etOut, { force: true });
// Opening tools through the UI adds them to the user's Recent list: snapshot the settings and restore them at the end.
const SETTINGS_KEY = "kit.settings.v1";
const savedSettings = await ev(`localStorage.getItem(${JSON.stringify(SETTINGS_KEY)})`);
const r = await ev(`(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const first = (s) => s.split("\\n")[0].trim();
  const e = await inv("engines");
  const f = await inv("run_capture", { program: "ffmpeg", args: ["-hide_banner", "-version"] });
  const q = await inv("run_capture", { program: "qpdf", args: ["--version"] });
  // yt-dlp is not in the installer (6D): it is downloaded on first use, so "not installed" is the expected answer here
  const y = await inv("run_capture", { program: "yt-dlp", args: ["--version"] }).then((r) => r, () => ({ stdout: "not installed (downloaded on first use)" }));
  const o = await inv("ocr_languages");
  await inv("make_dir", { path: ${JSON.stringify(join(ROOT, "test", "out"))} });
  const c = await inv("run_capture", { program: "ffmpeg", args: ["-hide_banner", "-y", "-i", ${JSON.stringify(src)}, "-vn", "-c:a", "libmp3lame", ${JSON.stringify(out)}] });
  const size = await inv("file_size", { path: ${JSON.stringify(out)} });
  const bad = await inv("run_capture", { program: "cmd", args: ["/c", "echo hi"] }).then(() => "ALLOWED", (err) => "rejected: " + err);
  const sz = await inv("run_capture", { program: "7z", args: ["i"] });
  const html = ${JSON.stringify(join(ROOT, "test", "out", "release print.html"))};
  await inv("write_text", { path: html, text: "<meta charset=utf-8><h1>Release Grüße</h1>" });
  const pdf = ${JSON.stringify(join(ROOT, "test", "out", "release print.pdf"))};
  const printed = await inv("html_to_pdf", { url: html, out: pdf, opts: { paper: "a4", landscape: false, backgrounds: true, margin: 0.4, wait_ms: 200 } }).then(() => "ok", (e) => "ERR " + e);
  const pdfBytes = await inv("file_size", { path: pdf });
  const bin = await inv("recycle_bin_enabled", { path: ${JSON.stringify("C:\\")} });
  const mics = await inv("list_capture_devices");
  const toolsCount = document.querySelectorAll(".tool").length;
  const etVer = await inv("exiftool_run", { args: ["-ver"], timeoutSecs: 30 }).then((r) => r.stdout.trim(), (e) => "ERR " + e);
  // No -overwrite_original here: combined with -o it makes ExifTool delete the SOURCE file after writing the copy.
  const etWrite = await inv("exiftool_run", { args: ["-o", ${JSON.stringify(etOut)}, "-Artist=Kit Release", ${JSON.stringify(etSrc)}], timeoutSecs: 60 }).then((r) => r.code, (e) => "ERR " + e);
  const etRead = await inv("exiftool_run", { args: ["-j", "-Artist", ${JSON.stringify(etOut)}], timeoutSecs: 30 }).then((r) => r.stdout, (e) => "ERR " + e);
  let etArtist = "";
  try { etArtist = JSON.parse(etRead)[0].Artist ?? ""; } catch {}
  // Open the metadata tool through the real UI: it must show the ExifTool version, not the fallback viewer.
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  let uiVersion = "", uiFallback = false, uiHeading = "";
  const inp = document.querySelector('input[aria-label="Search tools"]');
  if (inp) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(inp, "metadata");
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(400);
    const card = [...document.querySelectorAll(".tool")].find((t) => t.textContent.includes("Metadata Viewer"));
    if (card) {
      card.querySelector("button").click();
      await sleep(500);
      uiHeading = document.querySelector("main h1")?.textContent ?? "";
      // kit-drop is the app's normal drop channel (not dev-only); the version line only shows once a file is loaded.
      window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${JSON.stringify(etSrc)}] } }));
      for (let i = 0; i < 80; i++) {
        await sleep(250);
        const t = document.querySelector("main")?.textContent ?? "";
        uiFallback = t.includes("ExifTool is not available");
        const m = /ExifTool ([0-9]+[.][0-9]+)/.exec(t);
        if (m) { uiVersion = m[1]; break; }
        if (uiFallback) break;
      }
    }
  }
  return { bin: e.bin_dir, soffice: e.soffice, ffmpeg: first(f.stdout), qpdf: first(q.stdout), ytdlp: first(y.stdout), ocr: o.map((l) => l.tag),
    convert: c.code, mp3Bytes: size, tools: toolsCount, notAllowed: bad,
    sevenZip: sz.stdout.split("\\n").map((l) => l.trim()).find((l) => l.startsWith("7-Zip")) ?? "", printed, pdfBytes, recycleBinOnC: bin, mics: mics.length,
    etVer, etWrite, etArtist, uiVersion, uiFallback, uiHeading };
})()`);
console.log(JSON.stringify(r, null, 2));

// Round-3 checks: exact tool count + per-category counts (sidebar), the new/changed tools open through the real
// UI without console errors, and the ExifTool runtime folder is bundled next to the exe.
const r2 = await ev(`(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const errors = [];
  const oe = console.error;
  console.error = (...a) => { errors.push(a.map(String).join(" ")); oe.apply(console, a); };
  const onErr = (e) => errors.push("error: " + (e.message ?? e.reason ?? e));
  window.addEventListener("error", onErr);
  window.addEventListener("unhandledrejection", onErr);
  const back = async () => { const b = document.querySelector('button[aria-label="Back"]'); if (b) { b.click(); await sleep(300); } };
  const setQuery = async (q) => {
    const inp = document.querySelector('input[aria-label="Search tools"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(inp, q);
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(300);
  };
  await back();
  const sidebar = {};
  for (const b of document.querySelectorAll("aside button, nav button")) {
    const c = b.querySelector(".count");
    if (c) sidebar[b.textContent.replace(c.textContent, "").trim()] = Number(c.textContent);
  }
  const allBtn = [...document.querySelectorAll("aside button, nav button")].find((b) => b.textContent.trim().startsWith("All"));
  allBtn?.click();
  await sleep(300);
  await setQuery("");
  const allTools = document.querySelectorAll(".tool").length;
  const opened = {};
  for (const name of ["Song Identifier", "Bulk Remove Metadata", "Screenshot", "Color Tools", "Compress Video", "Keep Awake", "Network Speed Test", "Storage Explorer", "Unblock Downloaded File", "Windows Tweaks", "Mouse Settings",
    "Time & Date", "Currency Converter", "Crypto Converter", "Unit Converter", "Auto Blur", "Spectrogram & Waveform", "BPM & Key Finder", "Ports & Processes", "Hosts File Editor", "Environment Variables", "System Info Report", "Mock Data Generator"]) {
    await back();
    await setQuery(name);
    const card = [...document.querySelectorAll(".tool")].find((t) => t.querySelector("b")?.textContent.trim() === name);
    const before = errors.length;
    if (!card) { opened[name] = { found: false }; continue; }
    card.querySelector("button").click();
    await sleep(1200);
    opened[name] = { found: true, heading: document.querySelector("main h1")?.textContent?.trim() ?? "", errors: errors.slice(before) };
  }
  await back();
  await setQuery("");
  // Version shown in Settings → About (from @tauri-apps/api/app getVersion()).
  let uiVersion = "";
  const settingsBtn = [...document.querySelectorAll("aside button, nav button")].find((b) => b.textContent.trim() === "Settings");
  if (settingsBtn) {
    settingsBtn.click();
    for (let i = 0; i < 40; i++) {
      await sleep(150);
      uiVersion = document.querySelector("[data-kit-version]")?.textContent?.trim() ?? "";
      if (uiVersion && uiVersion !== "…") break;
    }
    await back();
    await setQuery("");
  }
  // Keybinds page (Phase 5B): opens from the sidebar, lists the shortcuts, no console errors.
  const kbBtn = [...document.querySelectorAll("aside button")].find((b) => b.textContent.trim() === "Keybinds");
  const errBefore = errors.length;
  let keybinds = { found: !!kbBtn, heading: "", rows: 0, errors: [] };
  if (kbBtn) {
    kbBtn.click();
    await sleep(400);
    keybinds = { found: true, heading: document.querySelector("main h1")?.textContent?.trim() ?? "", rows: document.querySelectorAll("[data-kb]").length, errors: errors.slice(errBefore) };
    await back();
  }
  // Engine updates (Phase 5C): with no update installed every engine resolves from the bundle.
  const eList = await inv("engine_list");
  const eEng = await inv("engines");
  // (a machine where the user already installed an update resolves that engine from the engine cache instead)
  const ffUpdated = eList.find((r) => r.id === "ffmpeg")?.source === "updated";
  const engineCheck = { rows: eList.length, allBundled: eList.filter((r) => r.id !== "yt-dlp").every((r) => !!r.installed && (r.source === "bundled" || r.source === "updated")), updated: eList.filter((r) => r.source === "updated").map((r) => r.id), ffmpegFromBundle: ffUpdated ? eEng.ffmpeg_dir !== eEng.bin_dir : eEng.ffmpeg_dir === eEng.bin_dir };
  // First-run setup (Phase 5D): the smoke run is started with KIT_NO_SETUP=1, so the intro must not be on screen.
  const setupCheck = { suppressed: await inv("setup_suppressed"), overlay: !!document.querySelector("#setup-overlay") };
  const dataInfo = await inv("data_info");
  const ytRow = eList.find((r) => r.id === "yt-dlp");
  const e = await inv("engines");
  const bin = String(e.bin_dir).replace(/^[\\\\][\\\\][?][\\\\]/, "");
  const size = (p) => inv("file_size", { path: p }).then((n) => n, (err) => -1);
  const exiftoolExe = await size(bin + "\\\\exiftool.exe");
  const exiftoolPl = await size(bin + "\\\\exiftool_files\\\\exiftool.pl");
  console.error = oe;
  window.removeEventListener("error", onErr);
  window.removeEventListener("unhandledrejection", onErr);
  return { sidebar, allTools, opened, keybinds, engineCheck, setupCheck, dataInfo, ytMissing: !ytRow?.installed, binDir: bin, exiftoolExe, exiftoolPl, errors, uiVersion };
})()`);
console.log(JSON.stringify(r2, null, 2));
// MCP server (Phase 6E): the bundled kit-mcp.exe must exist and, once the server is switched on, answer initialize and tools/list.
const mcpExe = join(String(r2.binDir), "kit-mcp.exe");
const mcpCheck = { exe: existsSync(mcpExe), tools: 0, system: 0, server: "", off: "" };
if (mcpCheck.exe) {
  const ask = (msgs, wait = 25000) => new Promise((res) => {
    const p = spawn(mcpExe, [], { stdio: ["pipe", "pipe", "ignore"] });
    const got = [];
    let buf = "";
    const done = () => { try { p.kill(); } catch {} res(got); };
    const t = setTimeout(done, wait);
    p.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } if (got.length >= msgs.length) { clearTimeout(t); done(); } });
    for (const m of msgs) p.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  });
  const offAnswer = (await ask([{ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }]))[0];
  mcpCheck.off = offAnswer?.error?.message ?? "no answer";
  // switch the server on in the stored settings and restart the page; the original settings are put back right after
  await ev(`(() => { const s = JSON.parse(localStorage.getItem(${JSON.stringify(SETTINGS_KEY)}) ?? "{}"); s.mcp = { ...(s.mcp ?? {}), enabled: true }; localStorage.setItem(${JSON.stringify(SETTINGS_KEY)}, JSON.stringify(s)); setTimeout(() => location.reload(), 50); return true; })()`);
  await new Promise((r) => setTimeout(r, 4000));
  const ans = await ask([{ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", clientInfo: { name: "release-smoke", version: "1" }, capabilities: {} } }, { id: 2, method: "tools/list", params: {} }]);
  mcpCheck.server = ans.find((a) => a.id === 1)?.result?.serverInfo?.name ?? "";
  const names = (ans.find((a) => a.id === 2)?.result?.tools ?? []).map((t) => t.name);
  mcpCheck.tools = names.length;
  mcpCheck.system = names.filter((n) => /^(keep_awake|wifi_passwords|hosts_editor|env_vars|ports_processes|clipboard_history|windows_tweaks)$/.test(n)).length;
  await ev(`(() => { const v = ${JSON.stringify(savedSettings)}; if (v === null) localStorage.removeItem(${JSON.stringify(SETTINGS_KEY)}); else localStorage.setItem(${JSON.stringify(SETTINGS_KEY)}, v); setTimeout(() => location.reload(), 50); return true; })()`);
  await new Promise((r) => setTimeout(r, 3000));
}
const mcpOk = mcpCheck.exe && /Settings → MCP server/.test(mcpCheck.off) && mcpCheck.server === "kit" && mcpCheck.tools >= 80 && mcpCheck.system === 0;
console.log(`MCP: kit-mcp.exe ${mcpCheck.exe ? "bundled" : "MISSING"}; server off → "${mcpCheck.off.slice(0, 60)}"; on → ${mcpCheck.server}, ${mcpCheck.tools} tools, ${mcpCheck.system} System tools`);
const EXPECT_VERSION = "0.22.0";
const installer = portable ? join(ROOT, "src-tauri", "target", "release", "bundle", "portable", `Kit_${EXPECT_VERSION}_x64-portable.zip`) : join(ROOT, "src-tauri", "target", "release", "bundle", "nsis", `Kit_${EXPECT_VERSION}_x64-setup.exe`);
const openOk = Object.entries(r2.opened).every(([n, o]) => o.found && o.heading === n && o.errors.length === 0);
const expectCats = { All: 160, Video: 28, Audio: 16, Images: 20, PDF: 21, Documents: 7, Files: 12, "AI Tools": 8, Converters: 4, Developer: 24, System: 20 };
const catsOk = Object.entries(expectCats).every(([c, n]) => r2.sidebar[c] === n);
const norm = (p) => String(p).replace(/^[\\][\\][?][\\]/, "").toLowerCase();
const dataOk = portable ? r2.dataInfo.portable && norm(r2.dataInfo.dir) === norm(r2.binDir.replace(/[\\]bin$/i, "") + "\\data") : !r2.dataInfo.portable;
console.log(`data folder: ${r2.dataInfo.dir} (portable=${r2.dataInfo.portable}, expected portable=${portable}); yt-dlp not bundled: ${r2.ytMissing}`);
const versionOk = r2.uiVersion === EXPECT_VERSION && existsSync(installer);
const ok2 = dataOk && mcpOk && r2.allTools === 160 && catsOk && versionOk && openOk && r2.exiftoolExe > 0 && r2.exiftoolPl > 0 && r2.errors.length === 0 && r2.keybinds.found && r2.keybinds.heading === "Keybinds" && r2.keybinds.rows >= 40 && r2.keybinds.errors.length === 0 && r2.engineCheck.rows === 5 && r2.engineCheck.allBundled && r2.engineCheck.ffmpegFromBundle && r2.setupCheck.suppressed && !r2.setupCheck.overlay;
console.log(`version UI=${r2.uiVersion} (want ${EXPECT_VERSION}), installer ${existsSync(installer) ? "present" : "MISSING"}: ${installer}`);
console.log(ok2 ? "RELEASE ROUND-3 CHECKS: PASS" : "RELEASE ROUND-3 CHECKS: FAIL");

await send("Page.captureScreenshot", { format: "png" }).then((s) =>
  import("node:fs").then((fs) => fs.writeFileSync(join(ROOT, "test", "out", "release.png"), Buffer.from(s.data, "base64"))));
// Restore the user's settings (Recent list etc.) and reload so the in-memory copy can't write the test state back.
await ev(`(() => { const v = ${JSON.stringify(savedSettings)}; if (v === null) localStorage.removeItem(${JSON.stringify(SETTINGS_KEY)}); else localStorage.setItem(${JSON.stringify(SETTINGS_KEY)}, v); setTimeout(() => location.reload(), 50); return true; })()`);
ws.close();
const ok = r.convert === 0 && r.mp3Bytes > 1000 && r.tools > 80 && /ffmpeg version/.test(r.ffmpeg) && /qpdf/.test(r.qpdf) && r.notAllowed.startsWith("rejected") && /7-Zip/.test(r.sevenZip) && r.printed === "ok" && r.pdfBytes > 1000
  && /^[0-9]+[.][0-9]+$/.test(r.etVer) && r.etWrite === 0 && r.etArtist === "Kit Release" && r.uiVersion === r.etVer && !r.uiFallback && /Metadata Viewer/.test(r.uiHeading);
console.log(ok && ok2 ? "RELEASE SMOKE: PASS" : "RELEASE SMOKE: FAIL");
process.exit(ok && ok2 ? 0 : 1);
