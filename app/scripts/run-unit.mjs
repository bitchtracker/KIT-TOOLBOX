// Runs every scripts/unit/*.test.ts, one process per file (several suites set globals or exit on their own), and
// exits non-zero when any of them fails. Needs Node >= 22.18 (runs .ts by type stripping).
//   node scripts/run-unit.mjs [name-filter]
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dirname, "unit");
const filter = process.argv[2] ?? "";
const files = readdirSync(dir).filter((f) => f.endsWith(".test.ts") && f.includes(filter)).sort();
if (files.length === 0) {
  console.error(`no unit test files match "${filter}"`);
  process.exit(1);
}
const failed = [];
for (const f of files) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [join(dir, f)], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 300000, maxBuffer: 64 << 20 });
  const ok = r.status === 0;
  console.log(`${ok ? "ok  " : "FAIL"} ${f} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  if (!ok) {
    failed.push(f);
    console.log(`${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}`.split("\n").map((l) => "     " + l).join("\n"));
  }
}
console.log(`\n${files.length - failed.length}/${files.length} unit files passed`);
if (failed.length) {
  console.error(`failed: ${failed.join(", ")}`);
  process.exit(1);
}
