// Regression test for "Show in folder" / "Open folder" / "Open": file names with spaces, brackets,
// commas, & and umlauts must open Explorer in the right folder with the file selected.
// Needs `tauri dev` with --remote-debugging-port=9333. Closes the Explorer windows it opened.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const DIR = join(ROOT, "test", "out", "reveal test, folder & more");
mkdirSync(DIR, { recursive: true });
const names = ["Me at the zoo [jNQXAC9IVRw].mp3", "a, b & c (2).mp4", "Grüße – ünïcödé.txt", "plain.txt"];
for (const n of names) writeFileSync(join(DIR, n), "x");

// Lists open Explorer windows: folder path + selected item names. Optionally closes windows on DIR.
const explorerState = (close = false) =>
  JSON.parse(
    execFileSync("powershell", ["-NoProfile", "-Command", `
      [Console]::OutputEncoding = [Text.Encoding]::UTF8
      $out = @()
      foreach ($w in (New-Object -ComObject Shell.Application).Windows()) {
        try { $p = $w.Document.Folder.Self.Path } catch { continue }
        $sel = @(); try { $sel = @($w.Document.SelectedItems() | ForEach-Object { $_.Name }) } catch {}
        $out += [pscustomobject]@{ path = $p; sel = ($sel -join '|') }
        if (${close ? "$true" : "$false"} -and $p -eq '${DIR.replace(/'/g, "''")}') { $w.Quit() }
      }
      ConvertTo-Json -Compress @($out)`]).toString() || "[]",
  );

const k = await connect();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
explorerState(true);
for (const n of names) {
  const file = join(DIR, n);
  const err = await k.evaluate(`window.__TAURI_INTERNALS__.invoke("reveal", { path: ${JSON.stringify(file)} }).then(() => "", e => String(e))`);
  let hit = null;
  for (let i = 0; i < 30 && !hit; i++) {
    await sleep(300);
    hit = explorerState().find((w) => w.path === DIR && w.sel.split("|").includes(n));
  }
  const pass = !err && !!hit;
  ok &&= pass;
  console.log(`${pass ? "PASS" : "FAIL"}  Show in folder: ${n}${err ? "  error: " + err : ""}${!hit ? "  (open windows: " + JSON.stringify(explorerState()) + ")" : ""}`);
  explorerState(true);
  await sleep(500);
}
// folder reveal (the green "Open folder" button on a folder result) + missing file error
const ferr = await k.evaluate(`window.__TAURI_INTERNALS__.invoke("reveal", { path: ${JSON.stringify(DIR)} }).then(() => "", e => String(e))`);
let fhit = false;
for (let i = 0; i < 30 && !fhit; i++) { await sleep(300); fhit = explorerState().some((w) => w.path === DIR); }
console.log(`${!ferr && fhit ? "PASS" : "FAIL"}  Open folder: ${DIR}`);
ok &&= !ferr && fhit;
explorerState(true);
const miss = await k.evaluate(`window.__TAURI_INTERNALS__.invoke("reveal", { path: "C:\\\\nope\\\\missing.mp4" }).then(() => "", e => String(e))`);
console.log(`${/no longer exists/.test(miss) ? "PASS" : "FAIL"}  missing file gives an error, not Documents (${miss})`);
ok &&= /no longer exists/.test(miss);
k.close();
process.exit(ok ? 0 : 1);
