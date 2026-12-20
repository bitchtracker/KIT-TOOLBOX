// Unit tests for the Environment Variables editor pure logic.
// Run: node scripts/unit/envvars.test.ts
import * as E from "../../src/lib/envvars.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// split / join
eq(E.splitList("C:\\a; C:\\b;;C:\\c;"), ["C:\\a", "C:\\b", "C:\\c"], "split drops empties and trims");
eq(E.joinList([" C:\\a", "", "C:\\b "]), "C:\\a;C:\\b", "join");
ok(E.isListVar("Path", "C:\\x") && E.isListVar("FOO", "a;b") && !E.isListVar("TEMP", "C:\\t"), "isListVar");
ok(E.defaultExpand("%USERPROFILE%\\x") && !E.defaultExpand("C:\\x"), "defaultExpand");

// expansion
const map = E.envMap({ USERPROFILE: "C:\\Users\\al" }, [{ name: "Foo", value: "bar", expand: false }]);
eq(E.expandVars("%userprofile%\\bin;%FOO%;%NOPE%", map), { text: "C:\\Users\\al\\bin;bar;%NOPE%", unresolved: ["NOPE"] }, "expandVars case-insensitive, unknown kept");
eq(E.expandVars("100% sure", map).text, "100% sure", "lone percent untouched");

// duplicates
const entries = ["C:\\Tools", "c:\\tools\\", "%USERPROFILE%\\bin", "C:\\Users\\AL\\bin/", "\"C:\\Tools\"", "D:\\", "d:\\"];
const d = E.findDuplicates(entries, map);
eq([...d.entries()], [[1, 0], [3, 2], [4, 0], [6, 5]], "duplicates: case, trailing slash, %VAR%, quotes, drive root");
eq(E.removeDuplicates(entries, map), ["C:\\Tools", "%USERPROFILE%\\bin", "D:\\"], "removeDuplicates keeps first");
eq(E.entryKey("D:\\"), "d:\\", "drive root keeps its slash");
eq(E.moveItem(["a", "b", "c"], 0, 2), ["b", "c", "a"], "moveItem");
eq(E.moveItem(["a", "b"], 0, 5), ["a", "b"], "moveItem out of range");

// length warnings
eq(E.lengthWarnings("x".repeat(100)), [], "short: no warnings");
eq(E.lengthWarnings("x".repeat(2100)).map((w) => w.level), ["info"], "over 2047: info");
eq(E.lengthWarnings("x".repeat(9000)).map((w) => w.level), ["warn"], "over 8191: warn");
eq(E.lengthWarnings("x".repeat(30000)).map((w) => w.level), ["warn", "warn"], "near max");
eq(E.lengthWarnings("x".repeat(40000))[0].level, "error", "over max: error");
eq(E.lengthWarnings("%A%", "x".repeat(9000)).map((w) => w.level), ["warn"], "expanded length counts");

// diff / changes
const a = { user: [{ name: "A", value: "1", expand: false }, { name: "B", value: "2", expand: false }], system: [{ name: "S", value: "s", expand: false }] };
const b = { user: [{ name: "a", value: "1", expand: true }, { name: "C", value: "3", expand: false }], system: [{ name: "S", value: "s", expand: false }] };
eq(E.diffSnapshots(a, b).map((x) => `${x.scope}:${x.name}:${x.kind}`), ["user:a:changed", "user:B:removed", "user:C:added"], "diffSnapshots");
eq(E.changesFor(a.user, b.user), [
  { name: "a", value: "1", expand: true },
  { name: "B", value: null, expand: false },
  { name: "C", value: "3", expand: false },
], "changesFor");
eq(E.changesFor(a.system, b.system), [], "no changes");

// export / import
const exp = E.exportJson(a, 5);
const imp = E.parseImport(exp);
ok(imp.ok && JSON.stringify(imp.user) === JSON.stringify(a.user) && JSON.stringify(imp.system) === JSON.stringify(a.system), "export round trip");
ok(!E.parseImport("{nope").ok, "invalid json");
ok(!E.parseImport('{"kind":"other","user":[]}').ok, "wrong kind");
ok(!E.parseImport("{}").ok, "empty");
ok(!E.parseImport('{"user":[{"name":"A=B","value":""}]}').ok, "bad name");
ok(!E.parseImport('{"user":[{"name":"A","value":1}]}').ok, "bad value type");
ok(!E.parseImport('{"user":[{"name":"A","value":""},{"name":"a","value":""}]}').ok, "duplicate names");
const p = E.parseImport('{"system":[{"name":"P","value":"%X%"}]}');
ok(p.ok && p.user === undefined && p.system?.[0].expand === true, "missing scope left out; expand defaults from %");
eq(E.validName(" "), "Enter a name", "validName empty");
eq(E.validName("OK"), "", "validName ok");

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
