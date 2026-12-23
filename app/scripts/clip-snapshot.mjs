// Save and restore the user's clipboard around a test without ever putting its content into PowerShell source: the
// text goes through a temp file (UTF-8, byte for byte), and only the file path is interpolated into the commands.
// Non-text clipboards (image, files, audio) cannot be restored this way, so the caller is told and skips its test.
import { existsSync, readFileSync, rmSync } from "node:fs";

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * @param run  runs a PowerShell command (STA) and returns its trimmed stdout
 * @param file temp file that holds the saved text
 * @returns { kind: "text" | "empty" | "other", restore() }
 */
export function snapshotClipboard(run, file) {
  const kind = run(
    "Add-Type -AssemblyName System.Windows.Forms; $c = [System.Windows.Forms.Clipboard]; " +
      "if ($c::ContainsText()) { 'text' } elseif ($c::ContainsImage() -or $c::ContainsFileDropList() -or $c::ContainsAudio() -or $c::GetDataObject().GetFormats().Length -gt 0) { 'other' } else { 'empty' }",
  );
  if (kind === "text") {
    run(`[System.IO.File]::WriteAllText(${q(file)}, [string](Get-Clipboard -Raw -Format Text), (New-Object System.Text.UTF8Encoding $false))`);
    if (!existsSync(file)) return { kind: "other", restore() {} };
  }
  return {
    kind: kind === "text" || kind === "empty" ? kind : "other",
    restore() {
      if (kind === "text") run(`Set-Clipboard -Value ([System.IO.File]::ReadAllText(${q(file)}, (New-Object System.Text.UTF8Encoding $false)))`);
      else if (kind === "empty") run("Set-Clipboard -Value $null");
      rmSync(file, { force: true });
    },
    /** The saved text, for tests. */
    saved: () => (existsSync(file) ? readFileSync(file, "utf8") : null),
  };
}
