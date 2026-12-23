// Test fixture for ui2.test.ts: runs the app's regex / diff / SQL operations in a node worker thread, the same way the
// Web Workers do in the app (same handler code, same RPC protocol).
import { parentPort } from "node:worker_threads";
import initSqlJs from "sql.js";
import { evalRegex } from "../../src/lib/regexrun.ts";
import { computeDiff } from "../../src/lib/difflib.ts";
import { makeSqlOps } from "../../src/lib/sqlops.ts";
import { serve } from "../../src/lib/workerrpc.ts";

const ops = initSqlJs().then(makeSqlOps);
const sql = (op: string) => async (a: unknown) => ((await ops) as any)[op](a);
const handle = serve(
  { eval: evalRegex, diff: computeDiff, open: sql("open"), query: sql("query"), page: sql("page") },
  (r) => parentPort!.postMessage(r),
);
parentPort!.on("message", handle);
