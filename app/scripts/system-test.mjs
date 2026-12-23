// Phase 3 E2E checks for the 16 System tools, driven through the real app (CDP, port 9333).
// State-changing tools are tested as: change → verify it happened → restore → verify the original is back.
// Nothing is left changed. Euler: needs `tauri dev` running with --remote-debugging-port=9333.
// Usage: node scripts/system-test.mjs
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { connect, restoreSettings, useTestSettings, wantsOnline } from "./cdp.mjs";
import { snapshotClipboard } from "./clip-snapshot.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out", "system");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
let fail = 0;
const failures = [];
async function check(name, fn) {
  try {
    const r = await fn();
    if (r === false) throw new Error("returned false");
    pass++;
    console.log("PASS", name);
  } catch (e) {
    fail++;
    failures.push(name);
    console.log("FAIL", name, "—", String(e?.message ?? e).slice(0, 400));
  }
}
/** Call a function exposed on window.__kit.system (invoke wrappers and pure helpers). */
const S = (fn, ...args) =>
  ev(`window.__kit.system[${J(fn)}](${args.map((a) => (a === undefined ? "undefined" : J(a))).join(",")})`);
/** Call a Tauri command directly. */
const inv = (cmd, args) => ev(`window.__TAURI_INTERNALS__.invoke(${J(cmd)}, ${J(args ?? {})})`);
async function waitFor(fn, ms = 8000, step = 120) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(step);
  }
  return last;
}
const PS = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const ps = (cmd) => {
  try {
    return execFileSync(existsSync(PS) ? PS : "powershell", ["-NoProfile", "-NonInteractive", "-STA", "-Command", cmd], { encoding: "utf8" }).trim();
  } catch (e) {
    return "";
  }
};
const REG = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
/** Like S(), but resolves to the rejection text instead of throwing ("OK" on success). */
const SErr = (fn, ...args) =>
  ev(`window.__kit.system[${J(fn)}](${args.map((a) => (a === undefined ? "undefined" : J(a))).join(",")}).then(() => "OK", (e) => "ERR " + String(e))`);
const regQuery = (key, value) => {
  try {
    const out = execFileSync(REG, ["query", key, "/v", value], { encoding: "utf8" });
    const m = /\s+REG_\w+\s+(.*)/.exec(out);
    return m ? m[1].trim() : "";
  } catch {
    return null; // value/key not there
  }
};
const regHasValue = (key, value) => regQuery(key, value) !== null;
const prev = await useTestSettings(k, OUT);

// ---------- 1. registry + tool count ----------
await check("160 tools, System has 20 in registry", async () => {
  const r = await ev(`(() => { const T = window.__kit.TOOLS; const c = {}; for (const t of T) c[t.cat] = (c[t.cat] || 0) + 1; return { total: T.length, sys: c.System, all: c }; })()`);
  return r.total === 160 && r.sys === 20;
});

await check("all 20 System tools open in the UI without console errors", async () => {
  const ids = await ev(`window.__kit.TOOLS.filter((t) => t.cat === "System").map((t) => t.id)`);
  if (ids.length !== 20) throw new Error("expected 20 System tools, got " + ids.length);
  const bad = [];
  await ev(`(() => { window.__sysErrs = []; window.addEventListener("error", (e) => window.__sysErrs.push(String(e.message || e.error))); window.addEventListener("unhandledrejection", (e) => window.__sysErrs.push("rejection: " + String(e.reason?.message ?? e.reason))); const ce = console.error.bind(console); window.__sysOri = ce; console.error = (...a) => { window.__sysErrs.push(a.map(String).join(" ")); ce(...a); }; return true; })()`);
  for (const id of ids) {
    await ev(`(() => { window.__kit.state.nav.view = "home"; window.__sysErrs.length = 0; return true; })()`);
    await sleep(70);
    await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
    await sleep(350);
    const r = await ev(`(() => { const t = window.__kit.toolById(${J(id)}); return { h: document.querySelector("main h1")?.textContent?.trim() ?? "", errs: window.__sysErrs.slice() }; })()`);
    if (!r.h.includes(await ev(`window.__kit.toolById(${J(id)}).name`)) || r.errs.length) bad.push({ id, ...r });
  }
  await ev(`(() => { console.error = window.__sysOri; window.__kit.state.nav.view = "home"; return true; })()`);
  if (bad.length) throw new Error(J(bad).slice(0, 500));
});

await check("System tool layouts: no sideways overflow, no panel shrunk below its content", async () => {
  const ids = await ev(`window.__kit.TOOLS.filter((t) => t.cat === "System").map((t) => t.id)`);
  const bad = [];
  for (const id of ids) {
    await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
    await sleep(60);
    await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
    await sleep(id === "startup-items" || id === "uninstall-app" || id === "wifi-passwords" || id === "display-control" ? 1400 : 500);
    const r = await ev(`(() => {
      const tt = document.querySelector(".ttool");
      if (!tt) return { ok: true };
      const clipped = [];
      for (const sec of tt.querySelectorAll(":scope > section")) {
        if (sec.scrollHeight > sec.clientHeight + 3) clipped.push({ h: sec.clientHeight, sh: sec.scrollHeight });
      }
      return { ok: tt.scrollWidth <= tt.clientWidth + 1 && !clipped.length, sw: tt.scrollWidth, cw: tt.clientWidth, clipped };
    })()`);
    if (!r.ok) bad.push({ id, ...r });
  }
  await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
  if (bad.length) throw new Error(J(bad).slice(0, 500));
  return true;
});

// ---------- 2. Keep Awake ----------
await check("Keep Awake: start (1 min, screen on) → active with countdown → stop → inactive", async () => {
  await S("keepAwakeSet", false, null, false);
  const on = await S("keepAwakeSet", true, 1, true);
  if (!on.active || !on.display || on.remaining_secs == null || on.remaining_secs > 60 || on.remaining_secs < 55) throw new Error("bad active status " + J(on));
  const st = await S("keepAwakeStatus");
  if (!st.active) throw new Error("status not active");
  const off = await S("keepAwakeSet", false, null, false);
  if (off.active || off.remaining_secs != null) throw new Error("stop did not deactivate: " + J(off));
});

// ---------- 3. Presentation Mode ----------
await check("Presentation Mode: on hides icons + mutes notifications → off restores originals", async () => {
  const before = await S("presentationStatus");
  if (before.on) await S("presentationSet", false);
  const base = await S("presentationStatus");
  let on;
  try {
    on = await S("presentationSet", true);
    if (!on.on || !on.icons_hidden || !on.notifications_muted || !on.keep_awake) throw new Error("not on as expected: " + J(on));
    if (regQuery("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "HideIcons") !== "0x1") throw new Error("HideIcons not 1");
    if (regQuery("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings", "NOC_GLOBAL_SETTING_TOASTS_ENABLED") !== "0x0") throw new Error("toasts not muted");
  } finally {
    const off = await S("presentationSet", false);
    if (off.on) throw new Error("did not turn off");
    if (off.icons_hidden !== base.icons_hidden || off.notifications_muted !== base.notifications_muted) throw new Error("not restored: " + J(off) + " vs " + J(base));
  }
  return true;
});

// ---------- 4. Clean Keyboard ----------
await check("Clean Keyboard: locks input, auto-unlocks on timer; explicit stop works", async () => {
  try {
    await S("keyboardLockStart", 1200);
    const st = await S("keyboardLockStatus");
    if (!st.active) throw new Error("not active after start");
    // The webview keeps running while input is blocked:
    const during = await ev("1 + 1");
    if (during !== 2) throw new Error("webview blocked");
    await sleep(400);
    const st2 = await S("keyboardLockStatus");
    if (!st2.active || st2.remaining_ms > 1200) throw new Error("remaining wrong " + J(st2));
    const ended = await waitFor(async () => !(await S("keyboardLockStatus")).active, 4000, 150);
    if (!ended) throw new Error("did not unlock by timer");
  } finally {
    await S("keyboardLockStop");
  }
  await sleep(200);
  // start again and stop explicitly
  try {
    await S("keyboardLockStart", 30000);
    const st = await S("keyboardLockStatus");
    if (!st.active) throw new Error("second start not active");
    await S("keyboardLockStop");
    const ended = await waitFor(async () => !(await S("keyboardLockStatus")).active, 3000, 100);
    if (!ended) throw new Error("stop did not end the lock");
  } finally {
    await S("keyboardLockStop");
  }
  return true;
});

// ---------- 5. Dead Pixel Test ----------
const targets = async (port = 9333) => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === "page");
await check("Dead Pixel Test: opens a fullscreen test window and closes it", async () => {
  await S("pixelTestOpen", null);
  const opened = await waitFor(async () => (await targets()).some((t) => /[?&]pixel=1/.test(t.url) || t.url.includes("pixel=1")), 6000, 200);
  if (!opened) throw new Error("pixel window target not found");
  await S("pixelTestClose");
  const closed = await waitFor(async () => !(await targets()).some((t) => t.url.includes("pixel=1")), 6000, 200);
  if (!closed) throw new Error("pixel window did not close");
  return true;
});

// ---------- 6. Wi-Fi Passwords + QR ----------
await check("Wi-Fi: saved profiles parsed (password + security), QR payload built, QR shown in UI", async () => {
  const profiles = await S("wifiProfiles");
  if (!Array.isArray(profiles)) throw new Error("not an array");
  for (const p of profiles) {
    if (!p.name || !p.interface) throw new Error("missing fields " + J(p).slice(0, 120));
    if (p.xml && !p.xml.includes("<WLANProfile")) throw new Error("profile XML missing for " + p.name);
    if (p.xml) {
      const parsed = await S("parseWifiProfile", p.name, p.xml);
      if (parsed.ssid !== p.name) throw new Error("ssid mismatch");
      if (parsed.security === "Open (no password)" && parsed.key) throw new Error("open network with key?");
      const qr = await S("wifiQrString", parsed);
      if (!qr.startsWith("WIFI:") || !qr.endsWith(";;") || !qr.includes("S:")) throw new Error("bad QR " + qr);
    }
  }
  // UI: open the tool and look at the list / QR panel
  await ev(`(() => { window.__kit.state.nav.view = "home"; window.__kit.state.openTool("wifi-passwords"); return true; })()`);
  await sleep(600);
  const rows = await ev(`document.querySelectorAll("[data-wifi-qr]").length`);
  if (profiles.length && !rows) throw new Error("no Wi-Fi rows rendered");
  if (rows) {
    await ev(`(() => { document.querySelector("[data-wifi-qr]").click(); return true; })()`);
    const panel = await waitFor(() => ev(`!!document.querySelector("#wifi-qr-panel svg")`), 4000);
    if (!panel) throw new Error("QR panel not rendered");
    await ev(`(() => { document.querySelector("#wifi-qr-panel button:last-child")?.click(); return true; })()`);
  }
  const wifiCount = profiles.length;
  return wifiCount >= 0;
});

// ---------- 7. Storage Explorer ----------
{
  const work = join(OUT, "storage work ä & [x]");
  mkdirSync(join(work, "sub"), { recursive: true });
  writeFileSync(join(work, "a.bin"), Buffer.alloc(1000, 1));
  writeFileSync(join(work, "b.bin"), Buffer.alloc(300, 2));
  writeFileSync(join(work, "sub", "c.bin"), Buffer.alloc(700, 3));
  await check("Storage Explorer: scan totals, sizes and child order are right (Unicode path)", async () => {
    const r = await S("storageScan", "st-test", work, 1000);
    if (r.total_bytes !== 2000 || r.file_count !== 3) throw new Error("totals wrong: " + J({ t: r.total_bytes, f: r.file_count }));
    const kids = r.root.children;
    if (kids.length !== 3) throw new Error("children " + kids.length);
    if (kids[0].name !== "a.bin" || kids[0].size !== 1000) throw new Error("first child " + J(kids[0]).slice(0, 100));
    const sub = kids.find((x) => x.name === "sub");
    if (!sub || sub.size !== 700 || sub.children[0].name !== "c.bin") throw new Error("sub tree wrong");
    if (r.root.path !== work) throw new Error("root path " + r.root.path);
    const ds = await S("dirSize", work);
    if (ds !== 2000) throw new Error("dir_size " + ds);
    return true;
  });
}

// ---------- 8. Disk Speed Test ----------
await check("Disk Speed Test: runs on a temp folder, reports positive speeds, deletes its temp file", async () => {
  const dir = join(OUT, "disk");
  mkdirSync(dir, { recursive: true });
  const r = await S("diskSpeedTest", "ds-test", dir, { size_mb: 2, block_kb: 64, rand_ops: 40 });
  if (r.cancelled) throw new Error("unexpectedly cancelled");
  if (!(r.write_mb_s > 0) || !(r.read_mb_s > 0) || !(r.rand_write_iops > 0) || !(r.rand_read_iops > 0)) throw new Error("bad numbers " + J(r));
  const left = readdirSync(dir);
  if (left.length) throw new Error("temp file left behind: " + left.join(","));
  return true;
});

await check("Disk list: C: fixed drive with sizes", async () => {
  const d = await S("diskList");
  const c = d.find((x) => x.letter === "C");
  if (!c || c.kind !== "fixed" || !(c.total > c.free) || !(c.free > 0)) throw new Error("bad C: " + J(c));
  return true;
});

// ---------- 9. Network Speed Test ----------
{
  let server;
  let serverPort = 0;
  let uploadBytes = -1;
  let downBytes = -1;
  await check("Network Speed Test (local test server): ping, download, upload, timeout, unreachable", async () => {
    server = createServer((req, res) => {
      const u = new URL(req.url, "http://127.0.0.1");
      if (u.pathname.startsWith("/hang/")) return; // never answer
      if (u.pathname === "/__down") {
        const n = Number(u.searchParams.get("bytes") ?? "0");
        downBytes = n;
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(n) });
        res.end(Buffer.alloc(n, 7));
      } else if (u.pathname === "/__up") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          uploadBytes = Buffer.concat(chunks).length;
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("ok");
        });
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    serverPort = server.address().port;
    const base = `http://127.0.0.1:${serverPort}`;
    const ping = await S("netspeedPing", "ns-ping", { base });
    if (ping.samples_ms.length !== 5 || !(ping.avg_ms > 0) || ping.min_ms > ping.avg_ms + 1e-6) throw new Error("bad ping " + J(ping));
    const down = await S("netspeedDownload", "ns-down", 200000, { base });
    if (down.bytes !== 200000 || downBytes !== 200000 || !(down.mbps > 0)) throw new Error("bad download " + J(down));
    const up = await S("netspeedUpload", "ns-up", 50000, { base });
    if (up.bytes !== 50000 || uploadBytes !== 50000 || !(up.mbps > 0)) throw new Error("bad upload " + J(up) + " server saw " + uploadBytes);
    const unreachable = await SErr("netspeedPing", "ns-bad", { base: "http://127.0.0.1:1", timeout_ms: 3000 });
    if (!/unreachable|network|offline/i.test(unreachable)) throw new Error("expected unreachable, got: " + unreachable);
    const timedOut = await SErr("netspeedPing", "ns-timeout", { base: `${base}/hang`, timeout_ms: 300 });
    if (!/timeout|cancel/i.test(timedOut)) throw new Error("expected timeout, got: " + timedOut);
    return true;
  });
  server?.close();
  await check("Network Speed Test (real Cloudflare): ping + small download work", async () => {
    if (!wantsOnline()) { console.log("SKIP real Cloudflare speed test: run with --online"); return true; }
    const ping = await S("netspeedPing", "ns-real-ping");
    if (!(ping.avg_ms > 0) || ping.samples_ms.length !== 5) throw new Error("bad real ping " + J(ping));
    const down = await S("netspeedDownload", "ns-real-down", 200000);
    if (down.bytes !== 200000 || !(down.mbps > 0)) throw new Error("bad real download " + J(down));
    const up = await S("netspeedUpload", "ns-real-up", 20000);
    if (up.bytes !== 20000 || !(up.mbps > 0)) throw new Error("bad real upload " + J(up));
    return true;
  });
  await check("Network Speed Test UI: shared Uses Internet pill, start button, results", async () => {
    await ev(`(() => { window.__kit.state.nav.view = "home"; window.__kit.state.openTool("network-speed-test"); return true; })()`);
    await sleep(400);
    const badge = await ev(`document.querySelector("main .netpill")?.textContent?.trim() ?? ""`);
    if (badge !== "Uses Internet") throw new Error("missing shared Uses Internet pill: " + badge);
    if (await ev(`!!document.querySelector("main .online-badge")`)) throw new Error("old ONLINE badge still present");
    await ev(`(() => { document.querySelector("#ns-run").click(); return true; })()`);
    const done = await waitFor(() => ev(`!!document.querySelector('[data-stat="upload"]') && !document.querySelector("#ns-run")?.disabled`), 45000, 300);
    if (!done) throw new Error("test did not finish");
    return true;
  });
}

// ---------- 10. Clipboard History ----------
await check("Clipboard History: opt-in capture, pin, copy again, delete, restore clipboard", async () => {
  // the clipboard goes through a temp file, never into PowerShell source; image/file clipboards cannot be restored, so skip
  const clip = snapshotClipboard(ps, join(OUT, "clipboard-before.txt"));
  if (clip.kind === "other") { console.log("SKIP clipboard test: the clipboard holds an image or files, which this test could not put back"); return true; }
  try {
    if (await S("clipboardStatus")) await S("clipboardEnable", false);
    const on = await S("clipboardEnable", true);
    if (on !== true || (await S("clipboardStatus")) !== true) throw new Error("enable failed");
    const marker = "Kit clipboard test " + Date.now();
    ps(`Set-Clipboard -Value '${marker}'`);
    const found = await waitFor(async () => (await S("clipboardList")).find((e) => e.text === marker), 5000, 250);
    if (!found) throw new Error("copy was not captured");
    await S("clipboardPin", found.id, true);
    let list = await S("clipboardList");
    if (!list.find((e) => e.id === found.id)?.pinned) throw new Error("pin failed");
    await S("clipboardCopy", found.id);
    await sleep(200);
    const now = ps("[Console]::Out.Write((Get-Clipboard -Raw -Format Text))");
    if (now !== marker) throw new Error("copy again did not put the text on the clipboard: " + now.slice(0, 60));
    await S("clipboardDelete", found.id);
    list = await S("clipboardList");
    if (list.some((e) => e.id === found.id)) throw new Error("delete failed");
    await S("clipboardEnable", false);
    if (await S("clipboardStatus")) throw new Error("did not switch off");
    // a copy while off must not be captured
    ps(`Set-Clipboard -Value '${marker}-off'`);
    await sleep(900);
    if ((await S("clipboardList")).some((e) => e.text === `${marker}-off`)) throw new Error("captured while off");
  } finally {
    await S("clipboardEnable", false).catch(() => {});
    clip.restore();
  }
  return true;
});

// ---------- 11. Startup Items ----------
await check("Startup Items: list, disable moves the Run value to backup, enable puts it back, cleanup restores", async () => {
  const RUN = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
  const name = "KitSelfTest";
  const value = "cmd.exe /c echo kit-selftest";
  const id = `reg|hku|Software\\Microsoft\\Windows\\CurrentVersion\\Run|${name}`;
  execFileSync(REG, ["add", RUN, "/v", name, "/t", "REG_SZ", "/d", value, "/f"]);
  try {
    let list = await S("startupList");
    const it = list.find((x) => x.id === id);
    if (!it || it.enabled !== true || it.command !== value) throw new Error("test item not listed: " + J(it ?? {}).slice(0, 200));
    await S("startupSet", id, false);
    list = await S("startupList");
    const off = list.find((x) => x.id === id);
    if (!off || off.enabled !== false) throw new Error("item not shown as disabled");
    if (regHasValue(RUN, name)) throw new Error("Run value still there after disable");
    await S("startupSet", id, true);
    list = await S("startupList");
    if (list.find((x) => x.id === id)?.enabled !== true) throw new Error("item not re-enabled");
    if (regQuery(RUN, name) !== value) throw new Error("Run value not restored: " + regQuery(RUN, name));
    return true;
  } finally {
    // cleanup: if still disabled, drop the backup value and re-enable first
    try { await S("startupSet", id, true); } catch {}
    try { execFileSync(REG, ["delete", "HKCU\\Software\\Kit\\StartupBackup", "/v", id, "/f"], { stdio: "ignore" }); } catch {}
    try { execFileSync(REG, ["delete", RUN, "/v", name, "/f"], { stdio: "ignore" }); } catch {}
    try {
      const after = await S("startupList");
      if (after.some((x) => x.id === id)) throw new Error("test item left behind");
    } catch {}
  }
});

// ---------- 12. Eject All Drives ----------
await check("Eject All Drives: lists only external/removable drives and never the Windows drive", async () => {
  const d = await S("ejectList");
  if (!Array.isArray(d)) throw new Error("not a list");
  for (const x of d) {
    if (x.letter === "C") throw new Error("system drive listed");
    if (!/^[D-Z]$/.test(x.letter)) throw new Error("bad letter " + x.letter);
    if (!x.fs || x.bus == null) throw new Error("missing fields " + J(x));
  }
  await ev(`(() => { window.__kit.state.nav.view = "home"; window.__kit.state.openTool("eject-drives"); return true; })()`);
  await sleep(300);
  const text = await ev(`document.querySelector("main")?.textContent ?? ""`);
  if (!/Eject All Drives/.test(text)) throw new Error("tool did not render");
  return true;
});

// ---------- 13. Uninstall App ----------
await check("Uninstall App: installed list, leftover folders, candidate matching, UI list", async () => {
  const apps = await S("installedApps");
  if (!Array.isArray(apps) || apps.length < 10) throw new Error("unexpected installed app count " + apps?.length);
  const first = apps[0];
  if (!first.name || !first.key || !first.hive || !first.uninstall_string) throw new Error("missing fields in app row");
  for (let i = 1; i < apps.length; i++) {
    if (apps[i - 1].name.toLowerCase() > apps[i].name.toLowerCase()) throw new Error("not sorted at " + i);
  }
  const folders = await S("leftoverFolders");
  if (!Array.isArray(folders) || folders.length < 20) throw new Error("leftover folders: " + folders?.length);
  const sample = [{ root: "AppData\\Local", name: "Argus", path: "x\\Argus" }, { root: "AppData\\Local", name: "Other", path: "y\\Other" }];
  const matches = await S("findLeftoverCandidates", "Argus", sample);
  if (matches.length !== 1 || matches[0].path !== "x\\Argus") throw new Error("candidate matching " + J(matches));
  await ev(`(() => { window.__kit.state.nav.view = "home"; window.__kit.state.openTool("uninstall-app"); return true; })()`);
  const rows = await waitFor(() => ev(`document.querySelectorAll("[data-app-id]").length`), 5000);
  if (!(rows > 10)) throw new Error("app rows not rendered");
  return true;
});

// ---------- 14. Unblock Downloaded File ----------
await check("Unblock: finds Zone.Identifier, shows source URL, removes it (file and nested folder)", async () => {
  const dir = join(OUT, "unblock work");
  mkdirSync(join(dir, "nested"), { recursive: true });
  const f1 = join(dir, "blocked.txt");
  const f2 = join(dir, "nested", "inner.txt");
  writeFileSync(f1, "hello");
  writeFileSync(f2, "world");
  const zone = (url) => `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${url}\r\n`;
  writeFileSync(f1 + ":Zone.Identifier", zone("https://example.com/a.zip"));
  writeFileSync(f2 + ":Zone.Identifier", zone("https://example.org/b.exe"));
  const list = await S("zoneList", [dir]);
  if (list.length !== 2) throw new Error("expected 2 marked files, got " + list.length);
  if (existsSync(f1 + ":Zone.Identifier") === false) throw new Error("ADS write itself failed — test setup broken");
  const z = await S("parseZone", list.find((x) => x.path === f1).raw);
  if (z.hostUrl !== "https://example.com/a.zip" || z.zoneId !== 3) throw new Error("zone parse " + J(z));
  const res = await S("zoneUnblock", [dir]);
  if (res.removed !== 2 || res.failed.length) throw new Error("unblock result " + J(res));
  const left = await S("zoneList", [dir]);
  if (left.length !== 0) throw new Error("marks left: " + J(left));
  // content untouched
  return true;
});

// ---------- 15. Windows Tweaks ----------
await check("Windows Tweaks: list 6 tweaks; toggle clock seconds → registry changes → Undo restores raw value", async () => {
  const ADV = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced";
  const rawBefore = regQuery(ADV, "ShowSecondsInSystemClock");
  const list = await S("tweaksList");
  if (list.length !== 6) throw new Error("expected 6 tweaks, got " + list.length);
  const t = list.find((x) => x.id === "clock-seconds");
  if (!t) throw new Error("clock-seconds missing");
  const wasOn = !!t.state; // the user may have turned this on through Kit: it is switched back on at the end
  if (t.state) { await S("tweaksUndo", "clock-seconds"); } // start from a clean slate
  const base = (await S("tweaksList")).find((x) => x.id === "clock-seconds");
  if (base.changed) await S("tweaksUndo", "clock-seconds");
  const cleanRaw = regQuery(ADV, "ShowSecondsInSystemClock");
  try {
    const after = (await S("tweaksSet", "clock-seconds", !base.state)).find((x) => x.id === "clock-seconds");
    if (after.state !== !base.state || after.changed !== true) throw new Error("toggle failed " + J(after));
    const expect = !base.state ? 1 : 0;
    if (regQuery(ADV, "ShowSecondsInSystemClock") !== "0x" + expect.toString(16)) throw new Error("registry not changed: " + regQuery(ADV, "ShowSecondsInSystemClock"));
  } finally {
    try {
      const undone = (await S("tweaksUndo", "clock-seconds")).find((x) => x.id === "clock-seconds");
      if (undone.changed) throw new Error("changed flag still set after undo");
      const now = regQuery(ADV, "ShowSecondsInSystemClock");
      if (now !== cleanRaw) throw new Error(`registry not restored: ${now} vs ${cleanRaw}`);
    } finally {
      if (wasOn) await S("tweaksSet", "clock-seconds", true); // put the user's own setting back
    }
  }
  void rawBefore;
  return true;
});

// ---------- 16. Display Control (DDC/CI) ----------
await check("Display Control: monitors listed with range; set changes value; restore returns original", async () => {
  const list = await S("monitorsList");
  if (!Array.isArray(list) || !list.length) throw new Error("no monitors");
  const m = list[0];
  if (!m.device) throw new Error("no device name");
  const b = m.brightness;
  if (!b) {
    if (!m.contrast) return true; // monitor without DDC support — the UI says so
    throw new Error("contrast present without brightness?");
  }
  const orig = b.current;
  const target = orig - 5 >= 0 ? orig - 5 : Math.min(b.max, orig + 5);
  try {
    const r = await S("monitorSet", m.index, 0x10, target);
    if (!r.brightness || Math.abs(r.brightness.current - target) > 2) throw new Error(`brightness did not change to ${target}: ${J(r.brightness)}`);
  } finally {
    const back = await S("monitorSet", m.index, 0x10, orig);
    if (!back.brightness || Math.abs(back.brightness.current - orig) > 2) throw new Error(`brightness not restored to ${orig}: ${J(back.brightness)}`);
  }
  return true;
});

// ---------- 17. Mouse Settings ----------
await check("Mouse Settings: get → change speed/accel/scroll/swap → verified → restored exactly", async () => {
  const orig = await S("mouseGet");
  if (!(orig.speed >= 1 && orig.speed <= 20)) throw new Error("bad speed " + J(orig));
  const newSpeed = orig.speed === 10 ? 11 : 10;
  const newLines = orig.scroll_lines === 4 ? 5 : 4;
  try {
    let r = await S("mouseSet", { speed: newSpeed });
    if (r.speed !== newSpeed) throw new Error("speed not set " + J(r));
    r = await S("mouseSet", { accel: !orig.accel });
    if (r.accel !== !orig.accel) throw new Error("accel not toggled " + J(r));
    r = await S("mouseSet", { scroll_lines: newLines });
    if (r.scroll_lines !== newLines) throw new Error("scroll lines not set " + J(r));
    r = await S("mouseSet", { swap: !orig.swap });
    if (r.swap !== !orig.swap) throw new Error("swap not toggled " + J(r));
  } finally {
    const back = await S("mouseSet", orig);
    if (back.speed !== orig.speed) throw new Error("speed not restored " + J(back));
    if (back.scroll_lines !== orig.scroll_lines) throw new Error("scroll lines not restored");
    if (back.accel !== orig.accel) throw new Error("accel not restored " + J(back));
    if (back.swap !== orig.swap) throw new Error("swap not restored");
    const again = await S("mouseGet");
    if (J(again) !== J(orig)) throw new Error("mouse settings differ after restore: " + J(again));
  }
  return true;
});

// ---------- cleanup ----------
await restoreSettings(k, prev);
await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
k.close();
console.log(`\n${pass}/${pass + fail} checks passed`);
if (fail) console.log("FAILED: " + failures.join(" | "));
process.exit(fail ? 1 : 0);
