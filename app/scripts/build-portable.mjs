// Builds Kit_<version>_x64-portable.zip from the release build (run `npx tauri build` first):
//   node scripts/build-portable.mjs
// The zip holds one folder, Kit\, with kit.exe, the engines exactly as the installer lays them out (the `bundle.resources`
// of tauri.conf.json) and `portable.txt`. That marker file next to the exe is what switches portable mode on: everything
// Kit writes then goes to Kit\data\ (see src-tauri/src/paths.rs). The zip is made with the bundled 7-Zip.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { resourceMatches } from "./bundle-match.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const TAURI = join(ROOT, "src-tauri");
const conf = JSON.parse(readFileSync(join(TAURI, "tauri.conf.json"), "utf8"));
const version = conf.version;
const release = join(TAURI, "target", "release");
const outDir = join(release, "bundle", "portable");
const stage = join(outDir, "stage");
const dest = join(stage, "Kit");
const zip = join(outDir, `Kit_${version}_x64-portable.zip`);

const exe = join(release, "kit.exe");
if (!existsSync(exe)) throw new Error("No release build: run `npx tauri build` first.");
rmSync(stage, { recursive: true, force: true });
rmSync(zip, { force: true });
mkdirSync(dest, { recursive: true });
copyFileSync(exe, join(dest, "kit.exe"));

// the same files the installer copies (an explicit allow-list, so a developer's yt-dlp.exe or stray file in bin\ never ships): "bin/ff*.exe": "bin/", "bin/exiftool_files/": "bin/exiftool_files/"
let n = 0;
for (const [src, to] of Object.entries(conf.bundle.resources)) {
  const target = join(dest, to);
  if (src.endsWith("/")) {
    cpSync(join(TAURI, src), target, { recursive: true });
    n++;
    continue;
  }
  const slash = src.lastIndexOf("/");
  const dir = join(TAURI, src.slice(0, slash));
  if (!src.includes("*")) {
    // a single file: the target is its full path inside the package, like Tauri maps it
    mkdirSync(dirname(join(dest, to)), { recursive: true });
    copyFileSync(join(TAURI, src), join(dest, to));
    n++;
    continue;
  }
  mkdirSync(target, { recursive: true });
  for (const f of readdirSync(dir)) {
    if (resourceMatches(src, f) && statSync(join(dir, f)).isFile()) {
      copyFileSync(join(dir, f), join(target, f));
      n++;
    }
  }
}
writeFileSync(join(dest, "portable.txt"), "This file turns on Kit's portable mode.\r\nEverything Kit saves goes to the data folder next to kit.exe.\r\nDelete this file to use Kit the normal way (data in %APPDATA%\\Kit).\r\n");

const sevenZ = join(TAURI, "bin", "7z.exe");
execFileSync(sevenZ, ["a", "-tzip", "-mx=7", zip, "Kit"], { cwd: stage, stdio: "ignore" });
rmSync(stage, { recursive: true, force: true });
console.log(`${zip}\n${(statSync(zip).size / 1048576).toFixed(1)} MiB, ${n} resource entries`);
