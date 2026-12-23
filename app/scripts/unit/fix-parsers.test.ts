// Regression tests: lossless Data Converter numbers (AUD-014), SQL minifier dialects (AUD-015),
// recorder remux decision (AUD-012) and Transcribe microphone flow (AUD-016).
// Run: node scripts/unit/fix-parsers.test.ts
import assert from "node:assert/strict";
import { convertData, parseData, serializeData } from "../../src/lib/dataconv.ts";
import { minifySql } from "../../src/lib/codefmt.ts";
import { remuxSucceeded, watchRecording, type RecWatch, type RecStatus } from "../../src/lib/recordflow.ts";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; console.log("ok", name); };

// ---- AUD-014
t("json→json keeps big ints, 1e400 and -0", () => {
  const r = convertData('{"id":12345678901234567890,"n":1e400,"z":-0,"s":9007199254740993,"ok":42}', "json", "json");
  assert.equal(r.error, "");
  assert.deepEqual(JSON.parse(r.out.replace("12345678901234567890", '"x"').replace("1e400", '"y"').replace("9007199254740993", '"s"').replace("-0,", "0,")), { id: "x", n: "y", z: 0, s: "s", ok: 42 });
  assert.match(r.out, /"id": 12345678901234567890,/);
  assert.match(r.out, /"n": 1e400,/);
  assert.match(r.out, /"z": -0,/);
  assert.match(r.out, /"s": 9007199254740993,/);
  assert.match(r.out, /"ok": 42/);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /4 numbers/);
});
t("json→yaml/toml/xml keep digits", () => {
  const src = '{"id":12345678901234567890,"f":0.1234567890123456789}';
  assert.match(convertData(src, "json", "yaml").out, /^id: 12345678901234567890\nf: 0\.1234567890123456789\n$/);
  assert.match(convertData('{"id":9007199254740993}', "json", "toml").out, /id = 9007199254740993/);
  assert.match(convertData(src, "json", "xml").out, /<id>12345678901234567890<\/id>/);
});
t("yaml sources: big int, hex, 1e400, -0", () => {
  const r = convertData("a: 9223372036854775807\nb: 0xFFFFFFFFFFFFFFFF\nc: 1e400\nd: -0\ne: 1.50\nf: .5", "yaml", "json", { indent: 0, sortKeys: false, xmlAttributes: true, rootName: "root", xmlDeclaration: true });
  assert.equal(r.out, '{"a":9223372036854775807,"b":18446744073709551615,"c":1e400,"d":-0,"e":1.5,"f":0.5}');
  assert.equal(r.warnings.length, 1);
});
t("toml: int beyond int64 becomes quoted text with a warning", () => {
  const r = convertData('{"big":123456789012345678901234,"ok":1}', "json", "toml");
  assert.match(r.out, /big = "123456789012345678901234"/);
  assert.ok(r.warnings.some((w) => /64 bits/.test(w)));
});
t("toml bigint source keeps digits", () => {
  const r = convertData("id = 9223372036854775807", "toml", "json");
  assert.match(r.out, /"id": 9223372036854775807/);
});
t("sortKeys works with preserved numbers", () => {
  const o = { indent: 0 as const, sortKeys: true, xmlAttributes: true, rootName: "root", xmlDeclaration: true };
  assert.equal(convertData('{"b":12345678901234567890,"a":1}', "json", "json", o as never).out, '{"a":1,"b":12345678901234567890}');
});
t("xml decimals a double would round stay exact", () => {
  const r = convertData("<r><v>0.1234567890123456789</v><w>1.5</w></r>", "xml", "json");
  assert.match(r.out, /"v": 0\.1234567890123456789/);
  assert.match(r.out, /"w": 1\.5/);
});
t("xml numbers that don't print back exactly stay text", () => {
  const j = JSON.parse(convertData("<a><v>2.10</v><p>+49151</p><z>0042</z><n>7</n><f>1.5</f></a>", "xml", "json").out);
  assert.deepEqual(j.a, { v: "2.10", p: "+49151", z: "0042", n: 7, f: 1.5 });
});
t("ordinary numbers produce no warning and no change", () => {
  const r = convertData('{"a":1,"b":-2.5,"c":1e5,"d":0.1,"e":[1,2]}', "json", "json");
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(JSON.parse(r.out), { a: 1, b: -2.5, c: 1e5, d: 0.1, e: [1, 2] });
});
t("a string that looks like a marker survives", () => {
  const d = parseData('{"s":"KITLIT0X","n":12345678901234567890}', "json");
  assert.match(serializeData(d, "json"), /"s": "KITLIT0X",\n {2}"n": 12345678901234567890/);
});
t("infinity from yaml warns for json", () => {
  const r = convertData("a: .inf", "yaml", "json");
  assert.ok(r.warnings.some((w) => /Infinity/.test(w)));
});

// ---- AUD-015
t("minifySql: backslash is not an escape by default", () => {
  assert.equal(minifySql("SELECT 'C:\\' , 'a   b'  FROM t"), "SELECT 'C:\\','a   b' FROM t");
  assert.equal(minifySql("SELECT 'C:\\' , 'a   b'  FROM t", "postgresql"), minifySql("SELECT 'C:\\' , 'a   b'  FROM t", "sqlite"));
  assert.ok(minifySql("SELECT 'C:\\' , 'a   b'  FROM t", "transactsql").includes("'a   b'"));
});
t("minifySql: mysql keeps backslash escapes, postgres only for E'' strings", () => {
  assert.ok(minifySql("SELECT 'it\\'s   ok'  , 1", "mysql").includes("'it\\'s   ok'"));
  assert.ok(minifySql("SELECT E'it\\'s   ok'  , 1", "postgresql").includes("E'it\\'s   ok'"));
  assert.ok(minifySql("SELECT 'a\\'  , 'b   c'", "postgresql").includes("'b   c'"));
});
t("minifySql: /*! and /*+ comments are kept, plain comments removed", () => {
  const o = minifySql("/*!40101 SET NAMES utf8 */;\nSELECT /*+ INDEX(t i) */ 1 /* gone */ FROM t -- x\n");
  assert.ok(o.includes("/*!40101 SET NAMES utf8 */;"));
  assert.ok(o.includes("/*+ INDEX(t i) */"));
  assert.ok(!o.includes("gone") && !o.includes("-- x"));
});

// ---- AUD-012
t("remux: temp recording is deleted only when the output is good", () => {
  assert.equal(remuxSucceeded(0, 1000), true);
  assert.equal(remuxSucceeded(1, 1000), false);
  assert.equal(remuxSucceeded(0, 0), false);
});

// ---- AUD-016
t("transcribe mic: idle before the recorder starts is not a finish", () => {
  let w: RecWatch = { active: true, seen: false };
  const step = (s: RecStatus) => { const r = watchRecording(w, s); w = r.next; return r.finished; };
  assert.equal(step("idle"), false); // effect runs before startAudioRecording set the status
  assert.equal(step("idle"), false);
  assert.equal(step("recording"), false);
  assert.equal(step("finishing"), false);
  assert.equal(step("idle"), true);
  assert.equal(step("idle"), false); // only once
  assert.deepEqual(w, { active: false, seen: false });
});
t("transcribe mic: inactive watcher never finishes", () => {
  assert.equal(watchRecording({ active: false, seen: false }, "idle").finished, false);
  assert.equal(watchRecording({ active: false, seen: false }, "recording").finished, false);
});

console.log(`${n} passed`);
