<script lang="ts">
  import { hit, kbText } from "../../lib/keys.svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import type { SqlValue } from "sql.js";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, fileSize, pathExists, readFile, stemOf } from "../../lib/backend";
  import { copyText, onDrop, saveAndShow } from "../../lib/toolkit";
  import * as Q from "../../lib/sqliteview";
  import type { OpenResult } from "../../lib/sqlops";
  import { RpcAbort, RpcClient, type WorkerLike } from "../../lib/workerrpc";

  // The database lives in a worker (sql.js is synchronous): a runaway query is stopped by terminating it, after
  // which the file is read again on demand.
  const client = new RpcClient(() => new Worker(new URL("../../lib/sqlite.worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike);
  let opened = false; // the worker currently holds the database of `path`
  let path = $state("");
  let size = $state(0);
  let info = $state<Q.DbInfo | null>(null);
  let objects = $state<Q.DbObject[]>([]);
  let schema = $state<Q.SchemaItem[]>([]);
  let warnings = $state<string[]>([]);
  let loading = $state(false);
  let error = $state("");
  let tab = $state<"data" | "schema" | "sql">("data");

  // data tab
  let current = $state("");
  let columns = $state<Q.ColumnInfo[]>([]);
  let page = $state(0);
  let sortCol = $state<string | null>(null);
  let sortDir = $state<"asc" | "desc">("asc");
  let filter = $state("");
  let result = $state.raw<Q.PageResult | null>(null);
  let dataError = $state("");

  // sql tab
  let sqlText = $state("");
  let sqlResult = $state.raw<(Q.ResultSet & { statements: number }) | null>(null);
  let sqlError = $state("");
  let sqlMs = $state(0);
  let sqlRunning = $state(false);

  $effect(() => () => client.dispose());

  /** Transfer the file bytes to the worker (no copy) and open them there. */
  function openBytes(bytes: Uint8Array<ArrayBuffer>): Promise<OpenResult> {
    return client.call<OpenResult>("open", bytes, { transfer: [bytes.buffer] });
  }
  /** Call the worker; after it was stopped (cancel / restart) the database is first loaded again from disk. */
  async function dbCall<T>(op: string, args: unknown): Promise<T> {
    if (!opened && path) {
      await openBytes(await readFile(path));
      opened = true;
    }
    try {
      return await client.call<T>(op, args);
    } catch (e) {
      if (e instanceof RpcAbort) opened = false;
      throw e;
    }
  }

  async function loadPath(p: string | undefined) {
    if (!p) return;
    error = "";
    warnings = [];
    loading = true;
    try {
      const n = await fileSize(p);
      if (n > Q.MAX_BYTES) throw new Error(`${baseName(p)} is ${Q.fmtSize(n)}. Files over ${Q.fmtSize(Q.MAX_BYTES)} are too large to open in memory.`);
      const warn: string[] = [];
      if (n > Q.WARN_BYTES) warn.push(`Large file (${Q.fmtSize(n)}): it is loaded into memory, which can take a while and use a lot of RAM.`);
      const bytes = await readFile(p);
      const opening = await openBytes(bytes); // throws a friendly "Not a SQLite database"; the previous database stays open
      opened = true;
      const nextInfo = opening.info;
      let walSize = 0;
      try {
        if (await pathExists(p + "-wal")) walSize = await fileSize(p + "-wal");
      } catch {
        /* ignore */
      }
      if (walSize > 0) warn.push(`A ${baseName(p)}-wal file (${Q.fmtSize(walSize)}) sits next to this database. Changes that are still in the WAL file are not shown; close the app that uses the database to merge them.`);
      else if (nextInfo.journal === "WAL") warn.push("This database uses WAL mode. Only the main file is read.");
      path = p;
      size = n;
      info = nextInfo;
      warnings = warn;
      objects = opening.objects;
      schema = opening.schema;
      sqlResult = null;
      sqlError = "";
      const firstTable = objects.find((o) => !o.name.startsWith("sqlite_")) ?? objects[0];
      sqlText = firstTable ? `SELECT * FROM ${Q.quoteIdent(firstTable.name)} LIMIT 100;` : "SELECT * FROM sqlite_master;";
      current = "";
      result = null;
      columns = [];
      if (firstTable) await selectObject(firstTable.name);
      else tab = "schema";
    } catch (e) {
      error = String(e instanceof Error ? e.message : e);
    } finally {
      loading = false;
    }
  }

  async function browse() {
    const sel = await open({ multiple: false, filters: [{ name: "SQLite database", extensions: Q.DB_EXTS }, { name: "All files", extensions: ["*"] }] });
    if (typeof sel === "string") loadPath(sel);
  }
  $effect(() => onDrop((p) => loadPath(p[0])));

  async function selectObject(name: string) {
    if (!info) return;
    current = name;
    page = 0;
    sortCol = null;
    sortDir = "asc";
    filter = "";
    tab = "data";
    try {
      columns = await dbCall<Q.ColumnInfo[]>("columns", name);
    } catch (e) {
      columns = [];
      dataError = String(e instanceof Error ? e.message : e);
    }
    await refresh();
  }

  const pageQuery = (): Q.PageQuery => ({ table: current, columns: columns.map((c) => c.name), sortCol, sortDir, filter, page, pageSize: Q.PAGE_SIZE });

  let refreshSeq = 0;
  async function refresh() {
    if (!info || !current) return;
    const my = ++refreshSeq;
    try {
      const r = await dbCall<Q.PageResult>("page", pageQuery());
      if (my !== refreshSeq) return; // a newer page/sort/filter request is on its way
      result = r;
      dataError = "";
    } catch (e) {
      if (my !== refreshSeq) return;
      result = null;
      dataError = String(e instanceof Error ? e.message : e);
    }
  }

  function sortBy(col: string) {
    if (sortCol !== col) {
      sortCol = col;
      sortDir = "asc";
    } else if (sortDir === "asc") sortDir = "desc";
    else sortCol = null;
    page = 0;
    refresh();
  }

  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  function onFilter() {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      page = 0;
      refresh();
    }, 200);
  }

  const pages = $derived(result ? Math.max(1, Math.ceil(result.total / Q.PAGE_SIZE)) : 1);
  function go(p: number) {
    page = Math.min(Math.max(0, p), pages - 1);
    refresh();
  }

  async function runSql() {
    if (!info || sqlRunning) return;
    sqlError = "";
    sqlRunning = true;
    const t = performance.now();
    try {
      sqlResult = await dbCall<Q.ResultSet & { statements: number }>("query", { sql: sqlText, limit: Q.QUERY_LIMIT });
    } catch (e) {
      sqlResult = null;
      sqlError = e instanceof RpcAbort && e.kind === "cancel" ? "Query cancelled." : String(e instanceof Error ? e.message : e);
    } finally {
      sqlRunning = false;
    }
    sqlMs = Math.round(performance.now() - t);
  }
  /** Stop the running query by terminating the worker; the database is reloaded from disk for the next action. */
  function cancelSql() {
    client.cancel();
    opened = false;
  }
  function sqlKey(e: KeyboardEvent) {
    if (hit(e, "sqlite.run")) {
      e.preventDefault();
      runSql();
    }
  }

  /** Whole table (with the current filter + sort) or the whole query result, not just the visible page. */
  async function exportRows(): Promise<{ name: string; columns: string[]; rows: SqlValue[][] } | null> {
    if (!info) return null;
    try {
      if (tab === "sql") {
        if (!sqlResult) return null;
        const r = await dbCall<Q.ResultSet>("query", { sql: sqlText, limit: Infinity });
        return { name: `${stemOf(baseName(path))} query`, columns: r.columns, rows: r.rows };
      }
      if (!current) return null;
      const q = Q.buildPageQuery({ ...pageQuery(), page: 0, pageSize: 0 }); // 0 = no LIMIT
      const r = await dbCall<Q.ResultSet>("statement", { sql: q.sql, params: q.params });
      return { name: `${stemOf(baseName(path))} - ${current}`, columns: r.columns.length ? r.columns : columns.map((c) => c.name), rows: r.rows };
    } catch (e) {
      sqlError = String(e instanceof Error ? e.message : e);
      return null;
    }
  }
  async function exportCsv() {
    const r = await exportRows();
    if (r) saveAndShow(`${r.name}.csv`, Q.toCsv(r.columns, r.rows));
  }
  async function exportJson() {
    const r = await exportRows();
    if (r) saveAndShow(`${r.name}.json`, Q.toJson(r.columns, r.rows));
  }
  const canExport = $derived(tab === "sql" ? !!sqlResult?.columns.length : tab === "data" && !!current && !!result);

  const typeOf = (name: string) => columns.find((c) => c.name === name);
  const isWide = (v: SqlValue) => typeof v === "string" && v.length > 80;
  const groupedSchema = $derived(["table", "view", "index", "trigger"].map((t) => ({ type: t, items: schema.filter((s) => s.type === t) })).filter((g) => g.items.length));
</script>

{#snippet cell(v: SqlValue)}
  {#if v === null}
    <span class="null">NULL</span>
  {:else if v instanceof Uint8Array}
    <span class="blob" title={Q.hexPreview(v)}>{Q.cellText(v)}</span>
  {:else if typeof v === "number"}
    <span class="num">{v}</span>
  {:else}
    <span class="txt" title={isWide(v) ? v : undefined}>{v}</span>
  {/if}
{/snippet}

<ToolHeader />
<div class="pad ttool sq">
  {#if !info}
    <button class="drop" onclick={browse} id="sq-drop"><Icon name="up" />Drop a SQLite database here or Open…<small>.sqlite, .sqlite3, .db, .db3 · opened read-only in memory, the file is never changed</small></button>
    {#if loading}<small>Opening…</small>{/if}
    {#if error}<p class="err" id="sq-error">✗ {error}</p>{/if}
  {:else}
    <div class="bar">
      <div class="flex">
        <button onclick={browse}><Icon name="open" />Open…</button>
        <span class="cut mono" title={path} id="sq-file">{baseName(path)}</span>
        <small id="sq-info">{Q.fmtSize(size)} · SQLite {info.sqliteVersion} · page size {info.pageSize} · {info.encoding} · user_version {info.userVersion}{info.journal === "WAL" ? " · WAL" : ""} · <span class="good">read-only</span></small>
      </div>
      <div class="flex">
        <div class="seg">
          <button class:on={tab === "data"} onclick={() => (tab = "data")} id="sq-tab-data">Data</button>
          <button class:on={tab === "schema"} onclick={() => (tab = "schema")} id="sq-tab-schema">Schema</button>
          <button class:on={tab === "sql"} onclick={() => (tab = "sql")} id="sq-tab-sql">SQL</button>
        </div>
        <button disabled={!canExport} onclick={exportCsv} id="sq-csv">Export CSV</button>
        <button disabled={!canExport} onclick={exportJson} id="sq-json">Export JSON</button>
      </div>
    </div>
    {#if error}<p class="err">✗ {error}</p>{/if}
    {#each warnings as w}<p class="warn sq-warn">⚠ {w}</p>{/each}
    <div class="sq-main">
      <nav class="sq-list" id="sq-tables" aria-label="Tables and views">
        {#each objects as o (o.name)}
          <button class:on={current === o.name && tab === "data"} data-name={o.name} onclick={() => selectObject(o.name)} title={o.name}>
            <Icon name={o.type === "view" ? "grid" : "table"} />
            <span class="grow cut">{o.name}</span>
            <small>{o.rows ?? "?"}</small>
          </button>
        {:else}
          <small>No tables</small>
        {/each}
      </nav>
      <section class="sq-pane">
        {#if tab === "data"}
          {#if current}
            <div class="bar">
              <input class="search" type="search" placeholder="Filter rows (any column contains…)" bind:value={filter} oninput={onFilter} id="sq-filter" aria-label="Filter rows" />
              {#if result}
                <div class="flex pager">
                  <small id="sq-count">{result.total ? `${page * Q.PAGE_SIZE + 1}–${Math.min((page + 1) * Q.PAGE_SIZE, result.total)} of ${result.total} rows` : "0 rows"}</small>
                  <button class="icon" aria-label="First page" disabled={page === 0} onclick={() => go(0)}>«</button>
                  <button class="icon" aria-label="Previous page" disabled={page === 0} onclick={() => go(page - 1)} id="sq-prev">‹</button>
                  <small>Page {page + 1} / {pages}</small>
                  <button class="icon" aria-label="Next page" disabled={page >= pages - 1} onclick={() => go(page + 1)} id="sq-next">›</button>
                  <button class="icon" aria-label="Last page" disabled={page >= pages - 1} onclick={() => go(pages - 1)}>»</button>
                </div>
              {/if}
            </div>
            {#if dataError}<p class="err">✗ {dataError}</p>{/if}
            {#if result}
              <div class="grid-wrap">
                <table class="data grid" id="sq-grid" data-table={current}>
                  <thead>
                    <tr>
                      {#each result.columns as c}
                        {@const ci = typeOf(c)}
                        <th>
                          <button class="hdr" onclick={() => sortBy(c)} title="Sort by {c}" data-col={c}>
                            <span>{c}{ci?.pk ? " 🔑" : ""}</span>
                            {#if ci?.type}<small>{ci.type}</small>{/if}
                            {#if sortCol === c}<span class="arrow">{sortDir === "asc" ? "▲" : "▼"}</span>{/if}
                          </button>
                        </th>
                      {/each}
                    </tr>
                  </thead>
                  <tbody>
                    {#each result.rows as r}
                      <tr>{#each r as v}<td>{@render cell(v)}</td>{/each}</tr>
                    {/each}
                  </tbody>
                </table>
                {#if !result.rows.length}<small class="empty">{filter ? "No rows match the filter." : "This table is empty."}</small>{/if}
              </div>
            {/if}
          {:else}
            <small>Pick a table or view on the left.</small>
          {/if}
        {:else if tab === "schema"}
          <div class="between"><small>{schema.length} objects</small><button onclick={() => copyText(Q.schemaText(schema), "Schema copied")}><Icon name="copy" />Copy schema</button></div>
          <div class="schema" id="sq-schema">
            {#each groupedSchema as g}
              <h2>{g.type === "index" ? "Indexes" : g.type[0].toUpperCase() + g.type.slice(1) + "s"} <small>{g.items.length}</small></h2>
              {#each g.items as s}
                <div class="schema-item">
                  <small>{s.name}{s.type !== "table" && s.type !== "view" ? ` · on ${s.table}` : ""}</small>
                  <div class="pre">{s.sql || "(created automatically by SQLite, e.g. for a UNIQUE or PRIMARY KEY constraint)"}</div>
                </div>
              {/each}
            {/each}
          </div>
        {:else}
          <textarea id="sq-sql" class="short" bind:value={sqlText} onkeydown={sqlKey} spellcheck="false" placeholder="SELECT * FROM table WHERE …"></textarea>
          <div class="between">
            <small>Read-only: SELECT, PRAGMA, EXPLAIN and WITH queries. {kbText("sqlite.run")} runs. Shows at most {Q.QUERY_LIMIT} rows.</small>
            {#if sqlRunning}
              <button id="sq-cancel" onclick={cancelSql}><Icon name="x" />Cancel</button>
            {:else}
              <button class="primary" id="sq-run" onclick={runSql}><Icon name="play" />Run</button>
            {/if}
          </div>
          {#if sqlError}<p class="err" id="sq-error">✗ {sqlError}</p>{/if}
          {#if sqlResult}
            <small id="sq-sql-info">{sqlResult.rows.length}{sqlResult.truncated ? `+ rows (showing the first ${Q.QUERY_LIMIT})` : " rows"} · {sqlMs} ms{sqlResult.statements > 1 ? ` · ${sqlResult.statements} statements, last result shown` : ""}</small>
            {#if sqlResult.columns.length}
              <div class="grid-wrap">
                <table class="data grid" id="sq-result">
                  <thead><tr>{#each sqlResult.columns as c}<th><span class="plain-hdr">{c}</span></th>{/each}</tr></thead>
                  <tbody>
                    {#each sqlResult.rows as r}
                      <tr>{#each r as v}<td>{@render cell(v)}</td>{/each}</tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          {/if}
        {/if}
      </section>
    </div>
  {/if}
</div>

<style>
  .sq { overflow: hidden; }
  .sq-main { flex: 1; min-height: 0; display: grid; grid-template-columns: clamp(170px, 20vw, 250px) minmax(0, 1fr); gap: var(--m); }
  .sq-list { display: flex; flex-direction: column; gap: 2px; overflow: auto; min-height: 0; border-right: 1px solid var(--line); padding-right: var(--s); }
  .sq-list button { justify-content: flex-start; gap: var(--s); height: 32px; padding: 0 var(--s); flex: none; font-weight: 400; }
  .sq-list button small { color: var(--quiet); font-variant-numeric: tabular-nums; }
  .sq-pane { display: flex; flex-direction: column; gap: var(--s); min-height: 0; min-width: 0; overflow: hidden; }
  .grid-wrap { flex: 1; min-height: 0; overflow: auto; border: 1px solid var(--line); border-radius: var(--r); }
  table.grid { width: max-content; min-width: 100%; }
  table.grid th { padding: 0; z-index: 1; }
  table.grid td { max-width: 360px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: var(--mono); font-size: 12.5px; padding: 4px 8px; }
  .hdr { height: auto; min-height: 34px; padding: 4px 8px; width: 100%; justify-content: flex-start; gap: 6px; font-weight: 500; color: var(--ink); border-radius: 0; }
  .hdr small { color: var(--quiet); font-weight: 400; font-size: var(--micro); }
  .hdr .arrow { color: var(--accent); font-size: 10px; }
  .plain-hdr { display: block; padding: 6px 8px; color: var(--ink); }
  .null { color: var(--quiet); opacity: 0.6; font-style: italic; }
  .blob { color: var(--sky); cursor: help; }
  .num { color: var(--lime); }
  .search { width: 280px; height: 34px; padding: 0 var(--m); border: 1px solid var(--edge); border-radius: var(--r); background: var(--rail); }
  .search:focus-visible { outline: none; border-color: var(--accent); }
  .pager { gap: 4px; }
  .pager .icon { width: 30px; padding: 0; }
  .empty { display: block; padding: var(--m); color: var(--muted); }
  .schema { overflow: auto; min-height: 0; flex: 1; display: grid; gap: var(--s); align-content: start; }
  .schema h2 { margin: var(--s) 0 0; }
  .schema-item { display: grid; gap: 4px; }
  .schema-item .pre { padding: var(--s) var(--m); }
  .sq-warn { margin: 0; font-size: var(--sm); }
  #sq-info { color: var(--muted); }
</style>
