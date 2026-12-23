// Phase 6D: portable mode leaves no traces. Unpacks Kit_<version>_x64-portable.zip (build it with `npx tauri build` +
// `node scripts/build-portable.mjs`), starts that kit.exe, runs scripts/release-smoke.mjs against it, closes it and checks
// that nothing new or changed exists in %APPDATA%\Kit, %LOCALAPPDATA%\Kit, WebView2's default folder (%LOCALAPPDATA%\app.kit.tools),
// Kit's temp folder and Kit's registry keys, and that everything went to Kit\data\ instead.
// Do not run next to `tauri dev` (one Kit at a time). Run: node scripts/portable-test.mjs
// `--package-only` stops after the package-content checks (nothing is started; this is the form the release workflow runs).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { resourceMatches } from "./bundle-match.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const version = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8")).version;
const zip = join(ROOT, "src-tauri", "target", "release", "bundle", "portable", `Kit_${version}_x64-portable.zip`);
const seven = join(ROOT, "src-tauri", "bin", "7z.exe");
const RUN = join(ROOT, "test", "out", "portable-run");
const PORT = 9335;
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : detail ? `  → ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(zip)) { console.log(`No ${zip}; build it first.`); process.exit(2); }
if (await fetch(`http://127.0.0.1:${PORT}/json`).then(() => true, () => false)) { console.log(`Something already listens on ${PORT}.`); process.exit(2); }

// ---- what a normal run would touch
const APPDATA = process.env.APPDATA, LOCAL = process.env.LOCALAPPDATA, TEMP = process.env.TEMP;
const watched = [join(APPDATA, "Kit"), join(LOCAL, "Kit"), join(LOCAL, "app.kit.tools"), join(TEMP, "kit-tools")];
const tree = (d) => {
  if (!existsSync(d)) return "(absent)";
  const out = [];
  const walk = (p) => { for (const n of readdirSync(p)) { const f = join(p, n); const s = statSync(f); if (s.isDirectory()) { out.push(`${f}\\`); walk(f); } else out.push(`${f} ${s.size} ${Math.round(s.mtimeMs)}`); } };
  walk(d);
  return out.sort().join("\n");
};
const tempKit = () => readdirSync(TEMP).filter((n) => /^kit/i.test(n)).sort().join("\n");
const reg = (key) => { const r = spawnSync("reg", ["query", key, "/s"], { encoding: "utf8" }); return r.status === 0 ? r.stdout : "(absent)"; };
const REGKEYS = ["HKCU\\Software\\app.kit.tools", "HKCU\\Software\\Kit", "HKCU\\Software\\Classes\\Kit", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"];
const snapshot = () => ({ dirs: watched.map(tree), temp: tempKit(), reg: REGKEYS.map(reg) });
const before = snapshot();

// ---- unpack and start
rmSync(RUN, { recursive: true, force: true });
mkdirSync(RUN, { recursive: true });
execFileSync(seven, ["x", "-y", `-o${RUN}`, zip], { stdio: "ignore" });
const exe = join(RUN, "Kit", "kit.exe");
check("the zip holds Kit\\kit.exe, bin\\ and portable.txt", existsSync(exe) && existsSync(join(RUN, "Kit", "bin", "ffmpeg.exe")) && existsSync(join(RUN, "Kit", "portable.txt")));
check("no yt-dlp.exe in the package (downloaded on first use)", !existsSync(join(RUN, "Kit", "bin", "yt-dlp.exe")));
check("kit-mcp.exe (the MCP bridge) is in the package", existsSync(join(RUN, "Kit", "bin", "kit-mcp.exe")));
{
  // every file in bin\ is one the allow-list in tauri.conf.json names (a developer's stray .exe/.dll/.txt must not ship)
  const conf = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8"));
  const patterns = Object.keys(conf.bundle.resources).filter((p) => !p.endsWith("/"));
  const stray = readdirSync(join(RUN, "Kit", "bin")).filter((f) => statSync(join(RUN, "Kit", "bin", f)).isFile() && !patterns.some((p) => resourceMatches(p, f)));
  check("bin\\ holds only files the bundle allow-list names", stray.length === 0, stray.join(", "));
}
if (process.argv.includes("--package-only")) {
  console.log(`\n${pass} passed, ${fail} failed`);
  rmSync(RUN, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
const child = spawn(exe, [], { env: { ...process.env, KIT_NO_SETUP: "1", WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` }, stdio: "ignore", detached: true });
child.unref();
let up = false;
for (let i = 0; i < 60 && !up; i++) { await sleep(1000); up = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).then((t) => t.some((x) => x.type === "page"), () => false); }
check("portable kit.exe starts", up);

try {
  const smoke = spawnSync("node", [join(ROOT, "scripts", "release-smoke.mjs"), String(PORT), "--portable"], { encoding: "utf8", timeout: 240000 });
  const lines = (smoke.stdout ?? "").split("\n");
  console.log(lines.filter((l) => /^(RELEASE|data folder|version UI)/.test(l)).join("\n"));
  check("release-smoke.mjs --portable passes against the portable build", smoke.status === 0, (smoke.stderr ?? "").slice(-300));
  await sleep(1500);
} finally {
  spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  await sleep(3000);
}

// ---- nothing outside the folder
const after = snapshot();
watched.forEach((d, i) => check(`unchanged: ${d.replace(APPDATA, "%APPDATA%").replace(LOCAL, "%LOCALAPPDATA%").replace(TEMP, "%TEMP%")}`, before.dirs[i] === after.dirs[i], "changed"));
check("no new kit* entries in the Windows temp folder", before.temp === after.temp, `before:\n${before.temp}\nafter:\n${after.temp}`);
REGKEYS.forEach((k, i) => check(`registry unchanged: ${k}`, before.reg[i] === after.reg[i]));

// ---- everything went to data\
const data = join(RUN, "Kit", "data");
check("data\\ was created next to the exe", existsSync(data));
check("the webview's storage (settings, favourites) is in data\\webview", existsSync(join(data, "webview", "EBWebView")));
check("caches are in data\\ (encoders.json)", existsSync(join(data, "encoders.json")));
check("temp files go to data\\temp", existsSync(join(data, "temp")) && readdirSync(join(data, "temp")).length > 0, readdirSync(join(data, "temp")).join(","));

rmSync(RUN, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
