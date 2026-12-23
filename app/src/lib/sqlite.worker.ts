// Web Worker for the SQLite viewer: owns the sql.js database (and its wasm) off the UI thread.
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { makeSqlOps } from "./sqlops.ts";
import { serve } from "./workerrpc.ts";

const ops = initSqlJs({ locateFile: () => wasmUrl }).then(makeSqlOps);
type Ops = Awaited<typeof ops>;
const call = (op: keyof Ops) => async (args: any) => (((await ops) as any)[op] as (a: any) => unknown)(args);
const handle = serve(
  { open: call("open"), columns: call("columns"), page: call("page"), query: call("query"), statement: call("statement"), close: call("close") },
  (r) => self.postMessage(r),
);
self.onmessage = (e: MessageEvent) => handle(e.data);
