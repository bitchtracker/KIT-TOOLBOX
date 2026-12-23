// Database operations of the SQLite viewer. They run inside a worker (see sqlite.worker.ts) that owns the sql.js
// database, so a runaway query (e.g. an endless recursive CTE) can be cancelled by terminating the worker.
// Erasable TypeScript only (runs in plain Node for the unit test). The sql.js module is passed in.
import type { Database, SqlJsStatic, SqlValue } from "sql.js";
import * as Q from "./sqliteview.ts";

export interface OpenResult { info: Q.DbInfo; objects: Q.DbObject[]; schema: Q.SchemaItem[] }

export function makeSqlOps(SQL: SqlJsStatic) {
  let db: Database | null = null;
  const need = (): Database => {
    if (!db) throw new Error("No database is open.");
    return db;
  };
  return {
    open(bytes: Uint8Array): OpenResult {
      const next = Q.openDatabase(SQL, bytes); // throws a friendly "Not a SQLite database"; the previous database stays open
      try {
        const res = { info: Q.dbInfo(next, bytes), objects: Q.listObjects(next), schema: Q.schemaOf(next) };
        db?.close();
        db = next;
        return res;
      } catch (e) {
        next.close();
        throw e;
      }
    },
    columns: (name: string) => Q.columnsOf(need(), name),
    page: (q: Q.PageQuery) => Q.fetchPage(need(), q),
    query: (a: { sql: string; limit: number }) => Q.runUserQuery(need(), a.sql, a.limit),
    statement: (a: { sql: string; params: SqlValue[] }) => Q.runStatement(need(), a.sql, a.params),
    close() {
      db?.close();
      db = null;
    },
  };
}
