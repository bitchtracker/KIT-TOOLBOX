// SQLite viewer logic on top of sql.js: header check, safe SQL building, read-only statement check,
// paging/sorting/filtering queries, schema + info, CSV/JSON export.
// Erasable TypeScript only (runs in plain Node for the unit test). The sql.js module is passed in,
// so Vite-specific wasm imports stay in the Svelte component.
import type { Database, SqlJsStatic, SqlValue } from "sql.js";

export const DB_EXTS = ["sqlite", "sqlite3", "db", "db3", "s3db", "sl3"];
export const WARN_BYTES = 500 * 1024 * 1024;
export const MAX_BYTES = 1.5 * 1024 * 1024 * 1024;
export const PAGE_SIZE = 100;
export const QUERY_LIMIT = 1000;

const HEADER = "SQLite format 3\0";

/** True when the first 16 bytes are the SQLite 3 magic string. */
export function isSqliteHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 100) return false;
  for (let i = 0; i < 16; i++) if (bytes[i] !== HEADER.charCodeAt(i)) return false;
  return true;
}

/** Header bytes 18/19 (write/read version) are 2 for WAL-mode databases. */
export function isWalHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 20 && (bytes[18] === 2 || bytes[19] === 2);
}

/** Quote an identifier for SQLite: "name" with embedded quotes doubled. */
export function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** Quote a string literal: 'text' with embedded quotes doubled. */
export function quoteLiteral(s: string): string {
  return `'${String(s).replace(/'/g, "''")}'`;
}

// ---------- tokenizer-ish helpers (comments, strings, statements) ----------

/**
 * Split SQL into statements on top-level semicolons, with comments removed and
 * strings / quoted identifiers ('..', "..", `..`, [..]) kept intact. Empty statements are dropped.
 */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    if (c === "-" && d === "-") {
      while (i < n && sql[i] !== "\n") i++;
      cur += " ";
      continue;
    }
    if (c === "/" && d === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      cur += " ";
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      for (;;) {
        if (j >= n) break;
        if (sql[j] === close) {
          if (close !== "]" && sql[j + 1] === close) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      cur += sql.slice(i, Math.min(j + 1, n));
      i = j + 1;
      continue;
    }
    if (c === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Remove comments; keep strings intact. */
export function stripSqlComments(sql: string): string {
  return splitStatements(sql).join("; ");
}

/** Replace string literals and quoted identifiers with placeholders so keyword scans can't be fooled. */
function blankQuoted(stmt: string): string {
  return stmt.replace(/'(?:[^']|'')*'?|"(?:[^"]|"")*"?|`(?:[^`]|``)*`?|\[[^\]]*\]?/g, " _q_ ");
}

const ALLOWED_START = /^(SELECT|PRAGMA|EXPLAIN|WITH|VALUES)\b/i;
const WRITE_WORDS = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|ATTACH|DETACH|VACUUM|REPLACE|REINDEX|ANALYZE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|UPSERT)\b(\s*\()?/gi;

export type ReadOnlyCheck = { ok: true; statements: string[] } | { ok: false; reason: string };

// Function-style PRAGMAs that only read metadata; any other PRAGMA name(...) may be an assignment.
const READ_PRAGMA_FNS: Record<string, true> = {
  table_info: true, table_xinfo: true, table_list: true, index_list: true, index_info: true, index_xinfo: true,
  foreign_key_list: true, foreign_key_check: true, integrity_check: true, quick_check: true, database_list: true,
  compile_options: true, function_list: true, module_list: true, pragma_list: true, collation_list: true,
};

/**
 * Only SELECT / PRAGMA (reading) / EXPLAIN / WITH / VALUES statements are allowed.
 * Comments, leading whitespace and multiple statements are handled; keywords inside strings are ignored;
 * replace(...) as a function call is fine.
 */
export function checkReadOnly(sql: string): ReadOnlyCheck {
  const statements = splitStatements(sql);
  if (!statements.length) return { ok: false, reason: "Type a query first, e.g. SELECT * FROM sqlite_master" };
  for (const st of statements) {
    const s = st.trim();
    if (!ALLOWED_START.test(s)) {
      const word = (/^\s*([A-Za-z]+)/.exec(s)?.[1] ?? s.slice(0, 12)).toUpperCase();
      return { ok: false, reason: `${word} statements are not allowed: this viewer is read-only. Use SELECT, PRAGMA, EXPLAIN or WITH.` };
    }
    const bare = blankQuoted(s);
    WRITE_WORDS.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WRITE_WORDS.exec(bare))) {
      const w = m[1].toUpperCase();
      if (w === "REPLACE" && m[2]) continue; // replace(x, y, z) string function
      return { ok: false, reason: `The query contains ${w}, which would modify the database. This viewer is read-only.` };
    }
    // Function-style PRAGMA name(arg) can also assign (PRAGMA x(y)); only allow the metadata readers.
    const pm = /^PRAGMA\s+(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)\s*\(/i.exec(bare);
    if (/^PRAGMA\b/i.test(s) && (/=/.test(bare) || (pm && !Object.hasOwn(READ_PRAGMA_FNS, pm[1].toLowerCase())))) {
      return { ok: false, reason: "PRAGMA assignments change settings and are not allowed: this viewer is read-only." };
    }
  }
  return { ok: true, statements };
}

// ---------- open / info ----------

export class NotSqliteError extends Error {}

/** Open bytes read-only in memory. WAL-mode files get their header patched in the in-memory copy so sql.js can read them. */
export function openDatabase(SQL: SqlJsStatic, bytes: Uint8Array): Database {
  if (!isSqliteHeader(bytes)) throw new NotSqliteError("Not a SQLite database (or it is encrypted). The file does not start with the SQLite 3 header.");
  let data = bytes;
  if (isWalHeader(bytes)) {
    data = bytes.slice();
    data[18] = 1;
    data[19] = 1;
  }
  const db = new SQL.Database(data);
  try {
    db.exec("PRAGMA query_only = ON");
    db.exec("SELECT count(*) FROM sqlite_master");
  } catch (e) {
    db.close();
    throw new NotSqliteError(`This SQLite file could not be read: ${(e as Error)?.message ?? e}`);
  }
  return db;
}

export interface DbInfo {
  sqliteVersion: string;
  pageSize: number;
  pageCount: number;
  encoding: string;
  userVersion: number;
  journal: "WAL" | "rollback";
}

const scalar = (db: Database, sql: string): SqlValue => {
  const r = db.exec(sql);
  return r[0]?.values[0]?.[0] ?? null;
};

export function dbInfo(db: Database, bytes: Uint8Array): DbInfo {
  return {
    sqliteVersion: String(scalar(db, "SELECT sqlite_version()")),
    pageSize: Number(scalar(db, "PRAGMA page_size")),
    pageCount: Number(scalar(db, "PRAGMA page_count")),
    encoding: String(scalar(db, "PRAGMA encoding")),
    userVersion: Number(scalar(db, "PRAGMA user_version")),
    journal: isWalHeader(bytes) ? "WAL" : "rollback",
  };
}

export interface DbObject {
  name: string;
  type: "table" | "view";
  rows: number | null;
}

/** Tables and views (internal sqlite_* tables last) with row counts. */
export function listObjects(db: Database): DbObject[] {
  const r = db.exec("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') ORDER BY name LIKE 'sqlite\\_%' ESCAPE '\\', type, name COLLATE NOCASE");
  const objs: DbObject[] = (r[0]?.values ?? []).map((v) => ({ name: String(v[0]), type: v[1] === "view" ? "view" : "table", rows: null }));
  for (const o of objs) {
    try {
      o.rows = Number(scalar(db, `SELECT count(*) FROM ${quoteIdent(o.name)}`));
    } catch {
      o.rows = null; // e.g. virtual tables whose module isn't compiled in, broken views
    }
  }
  return objs;
}

export interface ColumnInfo {
  name: string;
  type: string;
  pk: boolean;
  notNull: boolean;
}

export function columnsOf(db: Database, name: string): ColumnInfo[] {
  const r = db.exec(`PRAGMA table_info(${quoteIdent(name)})`);
  return (r[0]?.values ?? []).map((v) => ({ name: String(v[1]), type: String(v[2] ?? ""), notNull: v[3] === 1, pk: Number(v[5]) > 0 }));
}

export interface SchemaItem {
  type: string;
  name: string;
  table: string;
  sql: string;
}

/** CREATE statements from sqlite_master: tables, views, indexes, triggers (auto-indexes have no SQL and are listed without). */
export function schemaOf(db: Database): SchemaItem[] {
  const r = db.exec("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 WHEN 'index' THEN 2 ELSE 3 END, name");
  return (r[0]?.values ?? []).map((v) => ({ type: String(v[0]), name: String(v[1]), table: String(v[2]), sql: v[3] == null ? "" : String(v[3]) }));
}

export function schemaText(items: SchemaItem[]): string {
  return items.filter((i) => i.sql).map((i) => i.sql.trim() + ";").join("\n\n");
}

// ---------- paging / sorting / filtering ----------

export interface PageQuery {
  table: string;
  columns: string[];
  sortCol?: string | null;
  sortDir?: "asc" | "desc";
  filter?: string;
  page?: number;
  /** Rows per page; 0 means no LIMIT (used for exporting the whole filtered/sorted table). */
  pageSize?: number;
}

/** Escape LIKE wildcards with backslash (used with ESCAPE '\'). */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
}

function whereClause(q: PageQuery): { sql: string; params: SqlValue[] } {
  const f = (q.filter ?? "").trim();
  if (!f || !q.columns.length) return { sql: "", params: [] };
  const pat = likePattern(f);
  const parts = q.columns.map((c) => `CAST(${quoteIdent(c)} AS TEXT) LIKE ? ESCAPE '\\'`);
  return { sql: ` WHERE (${parts.join(" OR ")})`, params: q.columns.map(() => pat) };
}

export function buildCountQuery(q: PageQuery): { sql: string; params: SqlValue[] } {
  const w = whereClause(q);
  return { sql: `SELECT count(*) FROM ${quoteIdent(q.table)}${w.sql}`, params: w.params };
}

export function buildPageQuery(q: PageQuery): { sql: string; params: SqlValue[] } {
  const w = whereClause(q);
  const size = q.pageSize ?? PAGE_SIZE;
  const page = Math.max(0, q.page ?? 0);
  let sql = `SELECT * FROM ${quoteIdent(q.table)}${w.sql}`;
  if (q.sortCol && q.columns.includes(q.sortCol)) sql += ` ORDER BY ${quoteIdent(q.sortCol)} ${q.sortDir === "desc" ? "DESC" : "ASC"}`;
  if (size > 0) sql += ` LIMIT ${Math.floor(size)} OFFSET ${Math.floor(page * size)}`; // pageSize 0 = everything (export)
  return { sql, params: w.params };
}

export interface ResultSet {
  columns: string[];
  rows: SqlValue[][];
  truncated: boolean;
}

/** Run one statement with bound params and collect at most `limit` rows. */
export function runStatement(db: Database, sql: string, params: SqlValue[] = [], limit = Infinity): ResultSet {
  const st = db.prepare(sql);
  try {
    if (params.length) st.bind(params);
    const rows: SqlValue[][] = [];
    let truncated = false;
    while (st.step()) {
      if (rows.length >= limit) {
        truncated = true;
        break;
      }
      rows.push(st.get());
    }
    return { columns: st.getColumnNames(), rows, truncated };
  } finally {
    st.free();
  }
}

export interface PageResult extends ResultSet {
  total: number;
}

export function fetchPage(db: Database, q: PageQuery): PageResult {
  const c = buildCountQuery(q);
  const total = Number(runStatement(db, c.sql, c.params).rows[0]?.[0] ?? 0);
  const p = buildPageQuery(q);
  const r = runStatement(db, p.sql, p.params);
  return { ...r, columns: r.columns.length ? r.columns : q.columns, total };
}

/** Free SQL box: read-only check, then run every statement; the last one that returns columns is shown. */
export function runUserQuery(db: Database, sql: string, limit = QUERY_LIMIT): ResultSet & { statements: number } {
  const chk = checkReadOnly(sql);
  if (!chk.ok) throw new Error(chk.reason);
  let last: ResultSet = { columns: [], rows: [], truncated: false };
  for (const st of chk.statements) {
    const r = runStatement(db, st, [], limit);
    if (r.columns.length) last = r;
  }
  return { ...last, statements: chk.statements.length };
}

// ---------- display / export ----------

export function hexPreview(b: Uint8Array, max = 64): string {
  const hex = Array.from(b.subarray(0, max), (x) => x.toString(16).padStart(2, "0").toUpperCase()).join(" ");
  return b.length > max ? `${hex} … (${b.length} bytes)` : hex;
}

/** Grid text for a cell: NULL, <BLOB n bytes>, numbers, text. */
export function cellText(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return "NULL";
  if (v instanceof Uint8Array) return `<BLOB ${v.length} bytes>`;
  return String(v);
}

const blobHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0").toUpperCase()).join("");

/** RFC 4180 field quoting: quote when the value has the delimiter, quotes, CR/LF or leading/trailing spaces. */
export function csvField(v: SqlValue | undefined, delim = ","): string {
  if (v === null || v === undefined) return "";
  const s = v instanceof Uint8Array ? `X'${blobHex(v)}'` : String(v);
  return s.includes(delim) || /["\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV with UTF-8 BOM (so Excel reads umlauts) and CRLF line endings. NULL → empty, BLOB → X'HEX'. */
export function toCsv(columns: string[], rows: SqlValue[][], delim = ","): string {
  const lines = [columns.map((c) => csvField(c, delim)).join(delim), ...rows.map((r) => r.map((v) => csvField(v, delim)).join(delim))];
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/** JSON array of row objects. BLOBs become {"$blob": "HEX"}; duplicate column names get a suffix. */
export function toJson(columns: string[], rows: SqlValue[][]): string {
  const seen = new Map<string, number>();
  const keys = columns.map((c) => {
    const n = seen.get(c) ?? 0;
    seen.set(c, n + 1);
    return n ? `${c}_${n + 1}` : c;
  });
  const objs = rows.map((r) => Object.fromEntries(keys.map((k, i) => {
    const v = r[i];
    return [k, v instanceof Uint8Array ? { $blob: blobHex(v) } : v ?? null];
  })));
  return JSON.stringify(objs, null, 2);
}

export function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}
