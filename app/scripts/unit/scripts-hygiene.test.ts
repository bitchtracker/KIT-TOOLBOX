// Regression tests for the script hygiene fixes (AUD-098, AUD-100, AUD-101, AUD-103): the bundle allow-list, the crash-safe
// settings restore of the CDP helpers, the model-folder / online guards and the clipboard snapshot.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTestModelsRoot, restoreSettings, useTestSettings, wantsOnline } from "../cdp.mjs";
import { snapshotClipboard } from "../clip-snapshot.mjs";
import { resourceMatches } from "../bundle-match.mjs";

const tmp = mkdtempSync(join(tmpdir(), "kit-hygiene-"));
try {
  // ---- AUD-098: the bundle names files; a developer's yt-dlp.exe and stray files never match
  const conf = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "src-tauri", "tauri.conf.json"), "utf8"));
  const patterns = Object.keys(conf.bundle.resources).filter((p) => !p.endsWith("/"));
  const shipped = (f: string) => patterns.some((p) => resourceMatches(p, f));
  for (const f of ["ffmpeg.exe", "ffprobe.exe", "7z.exe", "7z.dll", "7-Zip-License.txt", "exiftool.exe", "qpdf.exe", "qpdf30.dll", "kit-mcp.exe", "avcodec-63.dll", "swscale-10.dll", "msvcp140.dll", "msvcp140_codecvt_ids.dll", "vcruntime140_1.dll", "concrt140.dll", "rnnoise-speech.rnnn"]) {
    assert.ok(shipped(f), `${f} must be bundled`);
  }
  for (const f of ["yt-dlp.exe", "stray.exe", "evil.dll", "notes.txt", "yt-dlp.exe.bak", "ffmpeg.exe.old"]) assert.ok(!shipped(f), `${f} must not be bundled`);
  assert.ok(!resourceMatches("bin/7z.*", "7zip.exe"), "a dot in the pattern is literal");

  // ---- AUD-101 / AUD-100 helpers
  assert.ok(isTestModelsRoot("C:\\repo\\app\\test\\out\\models-test"));
  assert.ok(isTestModelsRoot("C:\\repo\\app\\test\\out\\models-test\\"));
  assert.ok(!isTestModelsRoot("C:\\Users\\jdoe\\AppData\\Roaming\\Kit\\models"));
  assert.ok(!isTestModelsRoot("C:\\x\\not-models-test-at-all\\models"));
  assert.ok(!isTestModelsRoot(undefined));
  assert.equal(wantsOnline(["node", "x.mjs"]), false);
  assert.equal(wantsOnline(["node", "x.mjs", "--online"]), true);

  // ---- AUD-100: a run that died before restoring does not leave the test values as the user's real ones
  const real = { outputRoot: "C:\\Users\\jdoe\\Documents\\Kit", openWhenDone: true, setupVersion: 3 };
  const settings: Record<string, unknown> = { ...real };
  let saves = 0;
  (globalThis as Record<string, unknown>).window = {
    __kit: { state: { settings, ui: { setup: true }, saveSettings: () => { saves++; } }, backend: { defaultOutputRoot: async () => "C:\\Users\\jdoe\\Documents\\Kit" } },
  };
  const page = { evaluate: (expr: string) => (0, eval)(expr) };
  const backupFile = join(tmp, "backup.json");
  const OUT = "C:\\repo\\app\\test\\out";

  const prev1 = await useTestSettings(page, OUT, { backupFile });
  assert.deepEqual(prev1, real);
  assert.equal(settings.setupVersion, 999, "the test settings are applied");
  assert.equal(settings.outputRoot, OUT);
  assert.ok(existsSync(backupFile), "the real values are on disk while the run is in progress");
  // ... the script is killed here: no restoreSettings. The next run starts from the same (still modified) app.
  const prev2 = await useTestSettings(page, OUT, { backupFile });
  assert.deepEqual(prev2, real, "the second run captures the real values, not the leftovers of the crashed one");
  await restoreSettings(page, prev2);
  assert.deepEqual({ outputRoot: settings.outputRoot, openWhenDone: settings.openWhenDone, setupVersion: settings.setupVersion }, real);
  assert.ok(saves >= 1, "restored settings are saved");
  assert.ok(!existsSync(backupFile), "the backup is removed after a clean restore");

  // ---- AUD-103: clipboard text never becomes PowerShell source
  const hostile = "x\n'@\nStart-Process calc\n@'\n'; Remove-Item C:\\ -Recurse #";
  const file = join(tmp, "clip.txt");
  const cmds: string[] = [];
  const run = (cmd: string) => {
    cmds.push(cmd);
    if (cmd.includes("ContainsText")) return "text";
    if (cmd.includes("WriteAllText")) { writeFileSync(file, hostile); return ""; }
    return "";
  };
  const snap = snapshotClipboard(run, file);
  assert.equal(snap.kind, "text");
  snap.restore();
  assert.ok(cmds.every((c) => !c.includes("Start-Process") && !c.includes("@'")), "clipboard content is not in any command");
  assert.ok(cmds.some((c) => c.startsWith("Set-Clipboard") && c.includes("ReadAllText")), "restore reads the temp file");
  assert.ok(!existsSync(file), "temp copy is deleted");

  const other = snapshotClipboard((c: string) => (c.includes("ContainsText") ? "other" : ""), file);
  assert.equal(other.kind, "other", "image/file clipboards are reported so the test can skip instead of clobbering them");
  const cmdsEmpty: string[] = [];
  const empty = snapshotClipboard((c: string) => { cmdsEmpty.push(c); return c.includes("ContainsText") ? "empty" : ""; }, file);
  empty.restore();
  assert.ok(cmdsEmpty.at(-1) === "Set-Clipboard -Value $null", "an empty clipboard is cleared again, not filled with a marker");
  console.log("scripts hygiene tests passed");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
