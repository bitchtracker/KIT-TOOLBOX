// Regression tests for AUD-005 (control characters in Env Vars names).
// Run: node scripts/unit/fix-system.test.ts
import * as E from "../../src/lib/envvars.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };

const inject = "X\r\n[-HKEY_LOCAL_MACHINE\\SOFTWARE\\KitProbe]\r\nY";
for (const bad of [inject, "A\n", "\nA", "A\rB", "A\tB", "A\u0000B", "A\u007fB", "A\u0085B"]) {
  ok(E.validName(bad) !== "", `validName accepts ${JSON.stringify(bad)}`);
  const r = E.parseImport(JSON.stringify({ system: [{ name: bad, value: "1" }] }));
  ok(!r.ok, `parseImport accepts ${JSON.stringify(bad)}`);
  const u = E.parseImport(JSON.stringify({ user: [{ name: bad, value: "1" }] }));
  ok(!u.ok, `parseImport (user) accepts ${JSON.stringify(bad)}`);
}
ok(E.validName("n".repeat(E.LIMITS.name)) === "", "longest allowed name");
ok(E.validName("n".repeat(E.LIMITS.name + 1)) !== "", "name over the registry limit");
ok(!E.parseImport(JSON.stringify({ user: [{ name: "n".repeat(E.LIMITS.name + 1), value: "1" }] })).ok, "parseImport name over the limit");
ok(E.validName("Fine_Name 1") === "" && E.validName("Path") === "", "normal names pass");
const good = E.parseImport(JSON.stringify({ user: [{ name: " Fine ", value: "1" }] }));
ok(good.ok && good.user?.[0].name === "Fine", "normal import still works");

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
