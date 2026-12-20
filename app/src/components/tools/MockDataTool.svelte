<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import {
    appendFile, baseName, cancelProcess, engines, extOf, fileSize, makeOutputDir, newProcId, readText, recycle, removeFile, reveal, runProcess, tempDir, uniquePath,
  } from "../../lib/backend";
  import { fmtBytes } from "../../lib/media";
  import { saveSettings, settings, toast } from "../../lib/state.svelte";
  import { onDrop, saveTextOutput } from "../../lib/toolkit";
  import { soffice } from "../../lib/tools/docs";
  import type { RunCtx } from "../../lib/types";
  import {
    DATE_FORMATS, DIALECTS, EXCEL_MAX_ROWS, IBAN_COUNTRIES, LOCALES, LOCALE_IDS, MAX_ROWS, TYPES,
    cellText, compile, defaultSchema, excelColumnFormats, exportSchema, generate, newColumn, outputName, previewRows, randomSeed, sanitizeOutput, sanitizeSchema,
    type ColType, type Column, type Format, type Schema,
  } from "../../lib/mockdata";

  const TOOL_ID = "mock-data";
  interface SavedSchema { name: string; schema: Schema }

  // ---- persisted state (settings.toolOptions["mock-data"]) ----
  const stored = settings.toolOptions[TOOL_ID] ?? {};
  const loadSchema = (raw: unknown): Schema | null => {
    try {
      return sanitizeSchema(raw);
    } catch {
      return null;
    }
  };
  let schema = $state<Schema>(loadSchema(stored.schema) ?? defaultSchema());
  let out = $state(sanitizeOutput(stored.out));
  let rows = $state<number>(Number.isInteger(stored.rows) && stored.rows >= 1 && stored.rows <= MAX_ROWS ? stored.rows : 1000);
  let seedText = $state<string>(typeof stored.seed === "string" ? stored.seed : "");
  let saved = $state<SavedSchema[]>(
    (Array.isArray(stored.saved) ? stored.saved : []).flatMap((s: { name?: unknown; schema?: unknown }) => {
      const sc = typeof s?.name === "string" ? loadSchema(s.schema) : null;
      return sc ? [{ name: s.name as string, schema: sc }] : [];
    }),
  );
  /** Used when no seed is typed; shown so a run can be repeated. Preview and file always share it. */
  let autoSeed = $state(randomSeed());
  const seed = $derived(seedText.trim() || autoSeed);

  const plain = (s: Schema) => JSON.parse(exportSchema(s, ""));
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const snapshot = {
      schema: plain(schema),
      out: $state.snapshot(out),
      rows,
      seed: seedText,
      saved: saved.map((s) => ({ name: s.name, schema: plain(s.schema) })),
    };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      settings.toolOptions[TOOL_ID] = snapshot;
      saveSettings();
    }, 300);
  });

  // ---- compile + live preview ----
  const compiled = $derived(compile($state.snapshot(schema) as Schema));
  const preview = $derived.by(() => {
    if (!compiled.ok) return [];
    try {
      return previewRows(compiled, seed);
    } catch {
      return [];
    }
  });
  const rowCount = $derived(Math.max(1, Math.min(Math.floor(Number(rows) || 1), out.format === "xlsx" ? Math.min(MAX_ROWS, EXCEL_MAX_ROWS) : MAX_ROWS)));
  const usesIban = $derived(schema.columns.some((c) => c.type === "iban"));

  // ---- columns ----
  let addType = $state<ColType>("fullName");
  const groups = [...new Set(TYPES.map((t) => t.group))];
  function uniqueName(base: string) {
    const taken = new Set(schema.columns.map((c) => c.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    let k = 2;
    while (taken.has(`${base}_${k}`.toLowerCase())) k++;
    return `${base}_${k}`;
  }
  function addColumn() {
    const c = newColumn(addType);
    c.name = uniqueName(c.name);
    schema.columns.push(c);
  }
  function move(i: number, d: number) {
    const j = i + d;
    if (j < 0 || j >= schema.columns.length) return;
    const cols = schema.columns;
    [cols[i], cols[j]] = [cols[j], cols[i]];
  }
  /** Changing a column's type resets its parameters to that type's defaults (name and null % stay). */
  function setType(i: number, type: ColType) {
    const old = schema.columns[i];
    schema.columns[i] = { ...newColumn(type, old.name), id: old.id, nullPct: old.nullPct };
  }

  // ---- saved schemas ----
  let savedPick = $state("");
  let naming = $state(false);
  let newName = $state("");
  function loadSaved(name: string) {
    const s = saved.find((x) => x.name === name);
    if (!s) return;
    schema = loadSchema(plain(s.schema)) ?? schema;
    toast(`Loaded “${name}”`);
  }
  function saveCurrent() {
    const name = newName.trim();
    if (!name) return;
    const entry = { name, schema: loadSchema(plain(schema))! };
    const i = saved.findIndex((s) => s.name.toLowerCase() === name.toLowerCase());
    if (i >= 0) saved[i] = entry;
    else saved.push(entry);
    savedPick = name;
    naming = false;
    toast(`Saved schema “${name}”`);
  }
  function deleteSaved() {
    const name = savedPick;
    saved = saved.filter((s) => s.name !== name);
    savedPick = "";
    toast(`Removed “${name}” from the saved schemas`);
  }
  async function exportFile() {
    const name = savedPick || "mock-data";
    try {
      const p = await saveTextOutput(`${name}.schema.json`, exportSchema(schema, name));
      await reveal(p);
    } catch (e) {
      toast(String(e));
    }
  }
  async function importFile(path?: string) {
    try {
      if (!path) {
        const sel = await open({ filters: [{ name: "Mock data schema", extensions: ["json"] }] });
        if (!sel || Array.isArray(sel)) return;
        path = sel;
      }
      const raw = JSON.parse(await readText(path));
      schema = sanitizeSchema(raw);
      const name = typeof raw?.name === "string" && raw.name.trim() ? raw.name.trim() : baseName(path).replace(/(\.schema)?\.json$/i, "");
      toast(`Imported “${name}” (${schema.columns.length} columns)`);
    } catch (e) {
      toast(`Couldn't import: ${e instanceof SyntaxError ? "not a JSON file" : (e as Error).message ?? e}`);
    }
  }
  $effect(() => onDrop((paths) => {
    const p = paths.find((x) => extOf(x) === "json");
    if (p) importFile(p);
  }));

  // ---- LibreOffice (Excel output) ----
  let hasSoffice = $state<boolean | null>(null);
  engines().then((e) => (hasSoffice = !!e.soffice), () => (hasSoffice = false));

  // ---- generate ----
  let running = $state(false);
  let done = $state(0);
  let phase = $state("");
  let cancelRequested = false;
  let procId = "";
  let result = $state<{ path: string; rows: number; size: number; seed: string } | null>(null);
  class Cancelled extends Error {}

  /** CSV → .xlsx with the shared LibreOffice helper used by the Excel ⇄ CSV / JSON tool. */
  async function csvToExcel(csv: string, target: string, cols: Column[]) {
    const root = await tempDir();
    const temps: string[] = [];
    const ctx: Pick<RunCtx, "tmp" | "status" | "exec"> = {
      async tmp(name) {
        const p = await uniquePath(root, `mock-${Date.now().toString(36)}-${name}`);
        temps.push(p);
        return p;
      },
      status: (s) => (phase = s),
      async exec(program, args, onLine, cwd) {
        if (cancelRequested) throw new Cancelled();
        procId = newProcId(program);
        const r = await runProcess(program, args, { id: procId, onLine, cwd });
        procId = "";
        if (r.cancelled || cancelRequested) throw new Cancelled();
        return r;
      },
    };
    try {
      // soffice() only uses tmp/status/exec of the job context
      const jobCtx = ctx as RunCtx;
      await soffice({ path: csv, name: baseName(csv), size: 0 }, jobCtx, "xlsx:Calc MS Excel 2007 XML", "xlsx", target, "en-US", `CSV:44,34,76,1,${excelColumnFormats(cols)}`);
    } finally {
      for (const t of temps) removeFile(t).catch(() => {});
    }
  }

  async function run() {
    const c = compiled;
    if (!c.ok || running) return;
    const o = $state.snapshot(out);
    const total = rowCount;
    const runSeed = seed;
    running = true;
    cancelRequested = false;
    done = 0;
    result = null;
    phase = "Generating…";
    let target = "";
    let file = "";
    let created = false;
    try {
      const dir = await makeOutputDir(settings.outputRoot);
      target = await uniquePath(dir, outputName(o));
      file = o.format === "xlsx" ? await uniquePath(await tempDir(), `mock-${Date.now().toString(36)}.csv`) : target;
      const enc = new TextEncoder();
      for (const part of generate(c, o, runSeed, total)) {
        if (cancelRequested) throw new Cancelled();
        await appendFile(file, enc.encode(part.text), !created);
        created = true;
        done = part.rows;
      }
      if (o.format === "xlsx") await csvToExcel(file, target, c.columns);
      result = { path: target, rows: total, size: await fileSize(target), seed: runSeed };
      toast(`Saved ${baseName(target)}`);
      if (settings.openWhenDone) reveal(target).catch(() => {});
    } catch (e) {
      if (e instanceof Cancelled) {
        if (created && file === target) {
          const n = await recycle([target]).catch(() => 0);
          toast(n ? "Cancelled. The unfinished file was moved to the Recycle Bin." : "Cancelled.");
        } else toast("Cancelled.");
      } else toast(String(e instanceof Error ? e.message : e));
    } finally {
      if (file && file !== target) removeFile(file).catch(() => {});
      running = false;
      phase = "";
    }
  }
  function cancel() {
    cancelRequested = true;
    if (procId) cancelProcess(procId).catch(() => {});
  }

  const FORMATS: { value: Format; label: string }[] = [
    { value: "csv", label: "CSV" },
    { value: "json", label: "JSON" },
    { value: "jsonl", label: "JSON Lines" },
    { value: "sql", label: "SQL" },
    { value: "xlsx", label: "Excel" },
  ];
  const fmtN = (n: number) => n.toLocaleString("en-US");
  const typeLabel = (t: ColType) => TYPES.find((x) => x.type === t)?.label ?? t;
</script>

<ToolHeader />
<div class="pad ttool mock">
  <div class="bar">
    <div class="inline-opts">
      <label>Locale
        <select id="mock-locale" bind:value={schema.locale}>
          {#each LOCALE_IDS as id}<option value={id}>{LOCALES[id].label}</option>{/each}
        </select>
      </label>
      <label>Rows <input id="mock-rows" type="number" min="1" max={MAX_ROWS} step="1" bind:value={rows} /></label>
      <label title="Same seed + same columns + same rows = identical output. Leave empty for random data.">Seed
        <input id="mock-seed" type="text" bind:value={seedText} placeholder={`random (${autoSeed})`} spellcheck="false" />
      </label>
      {#if !seedText.trim()}
        <button id="mock-reroll" title="New random data" onclick={() => (autoSeed = randomSeed())}><Icon name="dice" />Shuffle</button>
      {/if}
    </div>
    <div class="flex">
      <select id="mock-saved" aria-label="Saved schemas" bind:value={savedPick} onchange={() => loadSaved(savedPick)}>
        <option value="">{saved.length ? "Saved schemas…" : "No saved schemas"}</option>
        {#each saved as s}<option value={s.name}>{s.name}</option>{/each}
      </select>
      {#if naming}
        <span class="inline-opts"><input id="mock-save-name" type="text" placeholder="Schema name" bind:value={newName} onkeydown={(e) => e.key === "Enter" && saveCurrent()} /></span>
        <button id="mock-save-confirm" class="primary" disabled={!newName.trim()} onclick={saveCurrent}>Save</button>
        <button onclick={() => (naming = false)}>Cancel</button>
      {:else}
        <button id="mock-save" onclick={() => { newName = savedPick; naming = true; }}>Save schema</button>
        {#if savedPick}<button id="mock-delete-saved" class="icon" aria-label="Remove saved schema" title="Remove this saved schema" onclick={deleteSaved}><Icon name="x" /></button>{/if}
      {/if}
      <button id="mock-import" title="Load a schema from a .json file (or drop one here)" onclick={() => importFile()}><Icon name="folder" />Import</button>
      <button id="mock-export" title="Save the schema as a .json file in the output folder" onclick={exportFile}><Icon name="file" />Export</button>
    </div>
  </div>

  <section class="panel cols" id="mock-columns">
    {#each schema.columns as col, i (col.id)}
      <div class="col" data-col={col.name} data-type={col.type}>
        <div class="row">
          <div class="order">
            <button class="icon" aria-label="Move up" title="Move up" disabled={i === 0} onclick={() => move(i, -1)}><Icon name="arrowUp" /></button>
            <button class="icon" aria-label="Move down" title="Move down" disabled={i === schema.columns.length - 1} onclick={() => move(i, 1)}><Icon name="arrowDown" /></button>
          </div>
          <div class="inline-opts grow">
            <input class="name mono" type="text" aria-label="Column name" bind:value={col.name} spellcheck="false" />
            <select class="type" aria-label="Column type" value={col.type} onchange={(e) => setType(i, e.currentTarget.value as ColType)}>
              {#each groups as g}
                <optgroup label={g}>{#each TYPES.filter((t) => t.group === g) as t}<option value={t.type}>{t.label}</option>{/each}</optgroup>
              {/each}
            </select>
            {#if col.type === "autoId"}
              <label>Start <input type="number" bind:value={col.start} /></label>
              <label>Step <input type="number" bind:value={col.step} /></label>
            {:else if col.type === "int" || col.type === "float"}
              <label>Min <input type="number" bind:value={col.min} /></label>
              <label>Max <input type="number" bind:value={col.max} /></label>
              {#if col.type === "float"}<label>Decimals <input type="number" min="0" max="10" bind:value={col.decimals} /></label>{/if}
            {:else if col.type === "boolean"}
              <label>True % <input type="number" min="0" max="100" bind:value={col.truePct} /></label>
            {:else if col.type === "date"}
              <label>From <input type="date" bind:value={col.from} /></label>
              <label>To <input type="date" bind:value={col.to} /></label>
              <select aria-label="Date format" bind:value={col.format}>
                {#each DATE_FORMATS as f}<option value={f.value}>{f.label}</option>{/each}
              </select>
            {:else if col.type === "enum"}
              <label class="wide">Values <textarea rows="2" bind:value={col.values} placeholder={"one per line, optional weight: paid|3"} spellcheck="false"></textarea></label>
            {:else if col.type === "regex"}
              <label class="wide">Pattern <input class="mono pattern" type="text" bind:value={col.pattern} spellcheck="false" placeholder={"[A-Z]{3}-\\d{4}"} /></label>
            {:else if col.type === "lorem"}
              <label>Words <input type="number" min="1" max="1000" bind:value={col.wordsMin} /> – <input type="number" min="1" max="1000" bind:value={col.wordsMax} /></label>
            {:else if col.type === "email"}
              <label>Domain <input type="text" bind:value={col.domain} placeholder="example.com/.org/.net" spellcheck="false" /></label>
            {:else if col.type === "phone"}
              <select aria-label="Phone format" bind:value={col.phoneFormat}><option value="national">National</option><option value="intl">International (+…)</option></select>
            {:else if col.type === "country"}
              <select aria-label="Which country" bind:value={col.countryMode}><option value="locale">Locale's country</option><option value="random">Random country</option></select>
              <select aria-label="Country format" bind:value={col.countryFormat}><option value="name">Name</option><option value="code">ISO code</option></select>
            {:else if col.type === "iban"}
              <select aria-label="IBAN country" bind:value={col.ibanCountry}>
                <option value="auto">Locale's country</option>
                {#each Object.entries(IBAN_COUNTRIES) as [cc, c]}<option value={cc}>{c.name} ({cc})</option>{/each}
              </select>
              <label><input type="checkbox" bind:checked={col.grouped} /> Groups of 4</label>
            {:else if col.type === "ipv4" || col.type === "ipv6"}
              <select aria-label="Address range" bind:value={col.ipRange}><option value="public">Public-looking</option><option value="private">Private</option><option value="doc">Documentation (safe)</option></select>
            {:else if col.type === "uuid" || col.type === "color"}
              <label><input type="checkbox" bind:checked={col.upper} /> Uppercase</label>
            {/if}
            <label title="Share of rows where this column is empty (NULL)">Null % <input class="null" type="number" min="0" max="100" bind:value={col.nullPct} /></label>
          </div>
          <button class="icon" aria-label="Remove column" title="Remove column" disabled={schema.columns.length === 1} onclick={() => schema.columns.splice(i, 1)}><Icon name="x" /></button>
        </div>
        {#if compiled.errors[i]}<small class="err col-err">{compiled.errors[i]}</small>{/if}
      </div>
    {/each}
    <div class="flex add">
      <select id="mock-add-type" aria-label="New column type" bind:value={addType}>
        {#each groups as g}
          <optgroup label={g}>{#each TYPES.filter((t) => t.group === g) as t}<option value={t.type}>{t.label}</option>{/each}</optgroup>
        {/each}
      </select>
      <button id="mock-add" onclick={addColumn}>Add column</button>
      <small>Names, emails, usernames and addresses in one row belong together.</small>
    </div>
    {#if usesIban}<small class="warn" id="mock-iban-note">IBANs are fake: they pass the length and mod-97 checks, but use bank codes no real bank has (e.g. 000…, “TEST”). Don't use them for payments.</small>{/if}
  </section>

  <section class="panel outp">
    <div class="bar">
      <div class="flex">
        <div class="seg" id="mock-format">
          {#each FORMATS as f}<button class:on={out.format === f.value} data-format={f.value} onclick={() => (out.format = f.value)}>{f.label}</button>{/each}
        </div>
        <div class="inline-opts">
          {#if out.format === "csv"}
            <label>Delimiter
              <select bind:value={out.delimiter}><option value=",">Comma ,</option><option value=";">Semicolon ;</option><option value={"\t"}>Tab</option><option value="|">Pipe |</option></select>
            </label>
            <label><input type="checkbox" bind:checked={out.header} /> Header row</label>
            <label><input type="checkbox" bind:checked={out.quoteAll} /> Quote every value</label>
            <label title="Cells starting with = + - or @ get a leading ' so spreadsheet apps don't run them as formulas (this also affects +49… phone numbers)"><input id="mock-neutralize" type="checkbox" bind:checked={out.neutralize} /> Neutralise formulas</label>
            <label title="Lets Excel detect UTF-8 when you double-click the file"><input type="checkbox" bind:checked={out.bom} /> UTF-8 BOM</label>
          {:else if out.format === "sql"}
            <label>Dialect <select id="mock-dialect" bind:value={out.dialect}>{#each DIALECTS as d}<option value={d.value}>{d.label}</option>{/each}</select></label>
            <label>Table <input id="mock-table" type="text" bind:value={out.table} spellcheck="false" /></label>
            <label title="Rows per INSERT statement (SQL Server allows at most 1000)">Rows per INSERT <input type="number" min="1" max="1000" bind:value={out.batch} /></label>
            <label><input type="checkbox" bind:checked={out.createTable} /> CREATE TABLE</label>
          {:else if out.format === "xlsx"}
            <small>Made with your installed LibreOffice. Excel holds at most {fmtN(EXCEL_MAX_ROWS)} rows plus the header. Text columns stay text, so nothing runs as a formula.</small>
          {:else}
            <small>{out.format === "json" ? "One JSON array, written in chunks." : "One JSON object per line."} NULL values are written as null.</small>
          {/if}
        </div>
      </div>
      <div class="flex">
        {#if running}<button id="mock-cancel" onclick={cancel}>Cancel</button>{/if}
        <button id="mock-generate" class="primary" disabled={running || !compiled.ok || (out.format === "xlsx" && hasSoffice === false)} onclick={run}>
          Generate {fmtN(rowCount)} {rowCount === 1 ? "row" : "rows"}
        </button>
      </div>
    </div>
    {#if out.format === "xlsx" && hasSoffice === false}<p class="warn" id="mock-no-soffice">Excel output needs LibreOffice. Install it (libreoffice.org), or pick CSV, which Excel opens too.</p>{/if}
    {#if running}
      <div class="track" id="mock-progress"><div style={`width: ${(done / rowCount) * 100}%`}></div></div>
      <small>{phase === "Generating…" ? `${fmtN(done)} / ${fmtN(rowCount)} rows` : phase}</small>
    {:else if result}
      <div class="line" id="mock-result">
        <Icon name="check" />
        <span class="grow cut" title={result.path}>{baseName(result.path)} · {fmtN(result.rows)} rows · {fmtBytes(result.size)} · seed <span class="mono">{result.seed}</span></span>
        <button id="mock-show" onclick={() => reveal(result!.path).catch((e) => toast(String(e)))}><Icon name="open" />Show in folder</button>
      </div>
    {/if}
  </section>

  <section class="preview">
    <div class="bar"><small>Preview: the first {Math.min(20, rowCount)} rows of the file (seed <span class="mono" id="mock-seed-used">{seed}</span>)</small></div>
    {#if !compiled.ok}
      <p class="err" id="mock-errors">{compiled.errors.filter(Boolean).length ? "Fix the highlighted columns to see the preview." : "Add a column."}</p>
    {:else}
      <div class="tablewrap">
        <table class="data" id="mock-preview">
          <thead><tr>{#each compiled.columns as c}<th title={typeLabel(c.type)}>{c.name}</th>{/each}</tr></thead>
          <tbody>
            {#each preview.slice(0, rowCount) as r}
              <tr>{#each r as v}<td class:nul={v === null} title={cellText(v)}>{cellText(v)}</td>{/each}</tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
</div>

<style>
  .mock { gap: var(--m); }
  .cols { display: grid; gap: var(--s); min-width: 0; }
  .col { display: grid; gap: 2px; padding-bottom: var(--s); border-bottom: 1px solid var(--line); min-width: 0; }
  .row { display: flex; align-items: flex-start; gap: var(--s); min-width: 0; }
  .row .grow { min-width: 0; }
  .order { display: flex; flex-direction: column; }
  .order :global(button.icon) { height: 16px; }
  .name { width: 150px !important; }
  .null { width: 56px !important; }
  .pattern { width: 220px !important; }
  .wide { flex: 1 1 260px; }
  .wide textarea { flex: 1; min-width: 0; height: 52px; padding: 4px 8px; font-size: var(--sm); }
  .wide input { flex: 1; min-width: 0; }
  .col-err { padding-left: 34px; }
  .add { flex-wrap: wrap; }
  .add small { color: var(--muted); }
  .outp { display: grid; gap: var(--s); }
  .preview { display: grid; gap: var(--s); min-width: 0; }
  .tablewrap { overflow: auto; max-height: 420px; min-width: 0; border: 1px solid var(--line); border-radius: var(--r); }
  .tablewrap td, .tablewrap th { white-space: nowrap; max-width: 240px; overflow: hidden; text-overflow: ellipsis; }
  td.nul { color: var(--quiet); font-style: italic; }
  .track { height: 4px; background: var(--line); border-radius: 2px; overflow: hidden; }
  .track div { height: 100%; background: var(--accent); transition: width 0.2s; }
  #mock-saved { max-width: 180px; }
</style>
