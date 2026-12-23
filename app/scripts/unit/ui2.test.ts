// Unit tests for the UI-thread audit fixes (AUD-092, 094, 095, 096, 097): worker RPC with time limit / cancel for the
// regex tester, Diff tool and SQLite viewer, duplicate grouping, Auto Blur batch summary, spectrogram loop planning.
// Run: node scripts/unit/ui2.test.ts   (from app/)
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import initSqlJs from "sql.js";
import { RpcAbort, RpcClient, type WorkerLike } from "../../src/lib/workerrpc.ts";
import { evalRegex } from "../../src/lib/regexrun.ts";
import { computeDiff, computePatch } from "../../src/lib/difflib.ts";
import { pathKey, sizeCandidates } from "../../src/lib/dupes.ts";
import { batchSummary } from "../../src/lib/autoblur.ts";
import { loopRepeats, minLoopFrames, tileInto, usableLoop } from "../../src/components/tools/spectrogram/looplan.ts";

function nodeWorker(): WorkerLike {
  const w = new Worker(new URL("./ui2.worker.ts", import.meta.url));
  const o: WorkerLike = {
    postMessage: (m, t) => w.postMessage(m, t as any),
    terminate: () => void w.terminate(),
    onmessage: null,
    onerror: null,
  };
  w.on("message", (d) => o.onmessage?.({ data: d }));
  w.on("error", (e: Error) => o.onerror?.({ message: e.message }));
  return o;
}

// ---------- regex (AUD-095) ----------
{
  const r = evalRegex({ pattern: "(\\w+)@(?<dom>\\w+)\\.com", flags: "gu", text: "anna@example.com ben@test.com", replace: "$<dom>:$1", withReplace: true, max: 1000 });
  assert.equal(r.matches.length, 2);
  assert.deepEqual(r.matches[1], { index: 17, text: "ben@test.com", groups: ["ben", "test"], named: { dom: "test" } });
  assert.equal(r.replaced, "example:anna test:ben");
  // without g: first match only, replace only the first
  const one = evalRegex({ pattern: "a", flags: "", text: "aaa", replace: "b", withReplace: true, max: 1000 });
  assert.equal(one.matches.length, 1);
  assert.equal(one.replaced, "baa");
  // empty matches advance and the cap holds
  assert.equal(evalRegex({ pattern: "x*", flags: "g", text: "abc", replace: "", withReplace: false, max: 1000 }).matches.length, 4);
  assert.equal(evalRegex({ pattern: "a", flags: "g", text: "a".repeat(50), replace: "", withReplace: false, max: 10 }).matches.length, 10);
  assert.throws(() => evalRegex({ pattern: "(", flags: "g", text: "x", replace: "", withReplace: false, max: 1 }), /Invalid regular expression/);
}

// ---------- diff ----------
{
  const lines = computeDiff({ a: "one\ntwo\nthree", b: "one\nTWO\nthree", mode: "lines", ignoreWs: false, ignoreCase: false });
  assert.deepEqual(lines.map((p) => [!!p.added, !!p.removed, p.value]), [[false, false, "one"], [false, true, "two"], [true, false, "TWO"], [false, false, "three"]]);
  const ic = computeDiff({ a: "one\ntwo", b: "ONE\ntwo", mode: "lines", ignoreWs: false, ignoreCase: true });
  assert.ok(ic.every((p) => !p.added && !p.removed));
  assert.equal(ic[0].value, "one\ntwo", "the output stays the original text");
  assert.ok(computeDiff({ a: "abc", b: "abd", mode: "chars", ignoreWs: false, ignoreCase: false }).some((p) => p.added));
  assert.match(computePatch({ a: "x\r\n", b: "y\n", aName: "A", bName: "B" }), /^--- A/m);
}

// ---------- workers: time limit, cancel, restart ----------
const rpc = new RpcClient(nodeWorker);
try {
  const evil = { pattern: "(a+)+$", flags: "g", text: "a".repeat(40) + "!", replace: "", withReplace: false, max: 1000 };
  const t0 = Date.now();
  await assert.rejects(rpc.call("eval", evil, { timeoutMs: 600 }), (e: any) => e instanceof RpcAbort && e.kind === "timeout");
  assert.ok(Date.now() - t0 < 5000, "the catastrophic regex was stopped, not run to the end");
  // the next call gets a fresh worker and works
  const ok: any = await rpc.call("eval", { ...evil, pattern: "a+", text: "caab" }, { timeoutMs: 20000 });
  assert.equal(ok.matches[0].text, "aa");

  // a worker-side error rejects with its message and leaves the worker usable
  await assert.rejects(rpc.call("eval", { ...evil, pattern: "(" }, { timeoutMs: 20000 }), /Invalid regular expression/);
  await assert.rejects(rpc.call("nope", {}, { timeoutMs: 20000 }), /Unknown operation/);

  // cancel: stops a running call (a newer edit supersedes a stuck regex)
  const stuck = rpc.call("eval", evil);
  await new Promise((r) => setTimeout(r, 100));
  rpc.cancel();
  await assert.rejects(stuck, (e: any) => e instanceof RpcAbort && e.kind === "cancel");
  assert.equal(rpc.busy, 0);
  assert.equal(((await rpc.call("eval", { ...evil, pattern: "b", text: "abc" }, { timeoutMs: 20000 })) as any).matches.length, 1);

  // ---------- SQL (AUD-095): an endless recursive CTE is stopped, and a restarted worker needs the database again ----------
  const SQL = await initSqlJs();
  const src = new SQL.Database();
  src.run("CREATE TABLE t(a INTEGER, b TEXT); INSERT INTO t VALUES (1,'x'),(2,'y');");
  const bytes = src.export();
  src.close();
  const open: any = await rpc.call("open", bytes, { transfer: [bytes.buffer], timeoutMs: 20000 });
  assert.deepEqual(open.objects.map((o: any) => [o.name, o.rows]), [["t", 2]]);
  const q: any = await rpc.call("query", { sql: "SELECT b FROM t ORDER BY a", limit: 10 }, { timeoutMs: 20000 });
  assert.deepEqual(q.rows, [["x"], ["y"]]);
  const forever = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT count(*) FROM c";
  const t1 = Date.now();
  await assert.rejects(rpc.call("query", { sql: forever, limit: 10 }, { timeoutMs: 700 }), (e: any) => e instanceof RpcAbort && e.kind === "timeout");
  assert.ok(Date.now() - t1 < 5000);
  await assert.rejects(rpc.call("query", { sql: "SELECT 1", limit: 10 }, { timeoutMs: 20000 }), /No database is open/);

  // ---------- diff in the worker: same result as in-process ----------
  const req = { a: "a\nb", b: "a\nc", mode: "lines", ignoreWs: false, ignoreCase: false };
  assert.deepEqual(await rpc.call("diff", req, { timeoutMs: 20000 }), computeDiff(req as any));
} finally {
  rpc.dispose();
}

// ---------- duplicates (AUD-094) ----------
{
  const f = (path: string, size: number) => ({ path, size });
  // Overlapping folders list the same file twice (and with other case / separators): it is one file, not a duplicate of itself.
  const all = [f("D:\\Photos\\a.jpg", 10), f("D:\\Photos\\2024\\b.jpg", 10), f("D:\\Photos\\2024\\b.jpg", 10), f("d:/photos/2024/B.JPG", 10), f("D:\\Photos\\c.jpg", 20)];
  const c = sizeCandidates(all, 0);
  assert.deepEqual(c.map((x) => x.path), ["D:\\Photos\\a.jpg", "D:\\Photos\\2024\\b.jpg"]);
  // a single physical file is never a candidate
  assert.deepEqual(sizeCandidates([f("D:\\x\\a", 5), f("D:\\x\\a", 5), f("d:\\X\\A", 5)], 0), []);
  assert.deepEqual(sizeCandidates([f("a", 0), f("b", 0)], 1), [], "ignore-under threshold");
  assert.equal(pathKey("C:\\Dir\\"), pathKey("c:/dir"));
  // many same-size files stay fast (was quadratic)
  const many = Array.from({ length: 200000 }, (_, i) => f(`D:\\m\\${i}.bin`, 7));
  const t = Date.now();
  assert.equal(sizeCandidates(many, 0).length, 200000);
  assert.ok(Date.now() - t < 3000, "grouping 200k same-size files is linear");
}

// ---------- Auto Blur summary (AUD-092) ----------
assert.equal(batchSummary({ ok: 3, failed: 0, nothing: 0, stopped: false }), "Saved 3 files");
assert.equal(batchSummary({ ok: 1, failed: 1, nothing: 2, stopped: false }), "Saved 1 file, 2 files had nothing to hide and were not saved, 1 failed");
assert.equal(batchSummary({ ok: 0, failed: 0, nothing: 1, stopped: false }), "Saved 0 files, 1 file had nothing to hide and was not saved");
assert.equal(batchSummary({ ok: 4, failed: 0, nothing: 0, stopped: true }), "Stopped after 4 files");

// ---------- spectrogram loop (AUD-097) ----------
{
  const rate = 48000;
  assert.equal(minLoopFrames(rate), 960);
  assert.equal(usableLoop({ start: 0, end: 2 }, rate), null, "a couple of samples are not looped");
  assert.deepEqual(usableLoop({ start: 100, end: 100 + 960 }, rate), { start: 100, end: 1060 });
  // the worst allowed loop becomes <= ~546 repeats in ONE buffer instead of ~288,000 one-pass nodes
  const CHUNK = 1 << 19;
  assert.equal(loopRepeats(960, CHUNK), Math.ceil(CHUNK / 960));
  assert.ok(loopRepeats(960, CHUNK) * 960 >= CHUNK);
  assert.equal(loopRepeats(CHUNK, CHUNK), 1);
  assert.equal(loopRepeats(CHUNK * 3, CHUNK), 1);
  const out = new Float32Array(6);
  tileInto(out, Float32Array.of(1, 2), 3);
  assert.deepEqual([...out], [1, 2, 1, 2, 1, 2]);
}

console.log("ui2 tests passed");
