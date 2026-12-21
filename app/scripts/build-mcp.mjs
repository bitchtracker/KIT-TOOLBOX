// Builds kit-mcp.exe (the stdio bridge of the MCP server) and copies it to src-tauri/bin/, where the installer, the portable
// ZIP and the dev app find it:  node scripts/build-mcp.mjs [--debug]
// Runs before `tauri build` / `tauri dev` (beforeBuildCommand / beforeDevCommand); cargo skips the work when nothing changed.
import { copyFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const crate = join(ROOT, "kit-mcp");
const debug = process.argv.includes("--debug");
execFileSync("cargo", ["build", ...(debug ? [] : ["--release"])], { cwd: crate, stdio: "inherit" });
const exe = join(crate, "target", debug ? "debug" : "release", "kit-mcp.exe");
mkdirSync(join(ROOT, "src-tauri", "bin"), { recursive: true });
copyFileSync(exe, join(ROOT, "src-tauri", "bin", "kit-mcp.exe"));
console.log(`kit-mcp.exe → src-tauri/bin (${debug ? "debug" : "release"})`);
