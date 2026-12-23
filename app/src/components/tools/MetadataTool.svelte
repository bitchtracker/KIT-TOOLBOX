<script lang="ts">
  // Metadata viewer + editor powered by the bundled ExifTool (offline). Shows every tag ExifTool can read,
  // grouped by category; edits are staged, validated, written by ExifTool into a copy (or, if the user
  // explicitly chooses, into the original with ExifTool's FILE_original backup) and verified by re-reading.
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import ExifViewerTool from "./ExifViewerTool.svelte";
  import { baseName, exiftoolRun, extOf, listDir, makeOutputDir, openWebUrl, pathExists, removeFile, reveal, stemOf, uniquePath } from "../../lib/backend";
  import { loadImagePath } from "../../lib/imaging";
  import { settings, toast } from "../../lib/state.svelte";
  import { copyText, onDrop, saveAndShow } from "../../lib/toolkit";
  import * as M from "../../lib/exiftoolview";

  const PREVIEWABLE = ["jpg", "jpeg", "jfif", "png", "webp", "gif", "bmp", "avif", "tif", "tiff", "heic", "heif"];
  const COMMON_TAGS = ["XMP-dc:Title", "XMP-dc:Description", "XMP-dc:Creator", "XMP-dc:Rights", "XMP-dc:Subject", "XMP-xmp:Rating", "XMP-photoshop:Headline",
    "IPTC:Keywords", "IPTC:Caption-Abstract", "IPTC:By-line", "IPTC:CopyrightNotice", "IPTC:City", "IPTC:Country-PrimaryLocationName",
    "IFD0:Artist", "IFD0:Copyright", "IFD0:ImageDescription", "IFD0:Software", "IFD0:Make", "IFD0:Model",
    "ExifIFD:DateTimeOriginal", "ExifIFD:CreateDate", "ExifIFD:UserComment", "ExifIFD:LensModel", "PNG:Title", "PNG:Author", "PNG:Description", "PNG:Comment", "File:Comment"];

  type Pending = M.Change & { key?: string };

  let available = $state<boolean | null>(null);
  let unavailableMsg = $state("");
  let version = $state("");
  let path = $state("");
  let origPath = $state("");
  let rows = $state.raw<M.MetaRow[]>([]);
  let fileWritable = $state(false);
  let writable = $state.raw<Set<string>>(new Set()); // row keys that can be edited
  let preview = $state("");
  let noPreview = $state(false);
  let loading = $state(false);
  let error = $state("");
  let readWarnings = $state.raw<string[]>([]);
  let query = $state("");
  let raw = $state(false);
  let openCats = $state<Record<string, boolean>>({});
  let expanded = $state<Record<string, boolean>>({});
  let pending = $state.raw<Pending[]>([]);
  let editing = $state<{ key: string; value: string; raw: boolean; err: string } | null>(null);
  let addTag = $state("");
  let addValue = $state("");
  let addErr = $state("");
  let overwrite = $state(false);
  let keepIcc = $state(true);
  let confirmStrip = $state(false);
  let saving = $state(false);
  let result = $state<{ path: string; ok: boolean; lines: { tag: string; ok: boolean; note: string }[]; warnings: string[]; errors: string[] } | null>(null);
  let seq = 0;

  // ExifTool answers that don't depend on the file are cached for the session
  const listwCache = new Map<string, Promise<Set<string>>>();
  let listwf: Promise<Set<string>> | null = null;
  const listw = (g: string) => {
    if (!listwCache.has(g)) listwCache.set(g, exiftoolRun(["-listw", `-${g}:All`]).then((r) => M.parseListw(r.stdout)).catch(() => new Set<string>()));
    return listwCache.get(g)!;
  };

  $effect(() => {
    exiftoolRun(["-ver"], 30)
      .then((r) => {
        if (r.code === 0 && /^\d+\.\d+/.test(r.stdout.trim())) { version = r.stdout.trim(); available = true; }
        else { available = false; unavailableMsg = (r.stderr || r.stdout).trim() || "ExifTool did not start."; }
      })
      .catch((e) => { available = false; unavailableMsg = String(e instanceof Error ? e.message : e); });
  });

  function setPreview(url: string) {
    if (preview) URL.revokeObjectURL(preview);
    preview = url;
  }
  $effect(() => () => { if (preview) URL.revokeObjectURL(preview); });

  async function read(p: string) {
    const r = await exiftoolRun([...M.READ_ARGS, p], 300);
    if (!r.stdout.trim()) throw new Error((r.stderr.replace(/^Error:\s*/m, "").trim() || "ExifTool could not read this file.").split(/\r?\n/)[0]);
    return M.parseExiftoolJson(r.stdout);
  }

  async function loadPath(p: string | undefined, keepResult = false) {
    if (!p) return;
    const my = ++seq;
    loading = true;
    error = "";
    if (!keepResult) result = null;
    try {
      const parsed = await read(p);
      if (my !== seq) return;
      path = p;
      if (!keepResult) origPath = p;
      rows = parsed.rows;
      readWarnings = parsed.warnings;
      if (parsed.errors.length) error = parsed.errors.join(" · ");
      pending = [];
      editing = null;
      confirmStrip = false;
      expanded = {};
      openCats = Object.fromEntries(M.buildCategories(parsed.rows).map((c) => [c.id, ["AI", "EXIF", "GPS", "XMP", "IPTC", "PNG"].includes(c.id)]));
      computeWritable(p, parsed.rows, my);
      setPreview("");
      noPreview = false;
      if (PREVIEWABLE.includes(extOf(p))) {
        loadImagePath(p).then((img) => { if (my === seq) setPreview(img.src); else URL.revokeObjectURL(img.src); }).catch(() => { if (my === seq) noPreview = true; });
      } else noPreview = true;
    } catch (e) {
      if (my === seq) error = String(e instanceof Error ? e.message : e);
    } finally {
      if (my === seq) loading = false;
    }
  }

  async function computeWritable(p: string, rs: M.MetaRow[], my: number) {
    writable = new Set();
    listwf ??= exiftoolRun(["-listwf"]).then((r) => M.parseListwf(r.stdout)).catch(() => new Set<string>());
    const types = await listwf;
    const ok = types.has(extOf(p).toUpperCase());
    if (my !== seq) return;
    fileWritable = ok;
    if (!ok) return;
    const groups = [...new Set(rs.map(M.listwGroup).filter(Boolean))];
    const sets = new Map(await Promise.all(groups.map(async (g) => [g, await listw(g)] as const)));
    if (my !== seq) return;
    writable = new Set(rs.filter((r) => { const g = M.listwGroup(r); return g && M.isWritable(r, sets.get(g)); }).map((r) => r.key));
  }

  async function browse() {
    const sel = await open({ multiple: false });
    if (typeof sel === "string") loadPath(sel);
  }
  $effect(() => onDrop((p) => { if (available) loadPath(p[0]); }));

  const cats = $derived(M.buildCategories(rows));
  const filtered = $derived(cats.map((c) => ({ ...c, rows: M.filterRows(c.rows, query) })));
  const total = $derived(rows.length);
  const matches = $derived(filtered.filter((c) => c.id !== "AI").reduce((n, c) => n + c.rows.length, 0));
  const summary = $derived(M.buildSummary(rows));
  const gps = $derived(M.gpsInfo(rows));
  const findings = $derived(M.privacyFindings(rows));
  const fileName = $derived(path ? baseName(path) : "");
  const pendingFor = (r: M.MetaRow) => pending.find((c) => c.key === r.key);
  const addSuggestions = $derived([...new Set([...COMMON_TAGS, ...rows.filter((r) => writable.has(r.key)).map(M.writeTag)])].sort());

  // ---------- editing ----------
  function startEdit(r: M.MetaRow) {
    const p = pendingFor(r);
    editing = { key: r.key, value: p && p.op === "set" ? p.value : M.rowText(r, raw), raw: raw && r.num !== undefined, err: "" };
    setTimeout(() => (document.querySelector(`[data-edit="${CSS.escape(r.key)}"]`) as HTMLElement | null)?.focus());
  }
  function stage(c: Pending) {
    pending = [...pending.filter((x) => (c.key ? x.key !== c.key : x.tag.toLowerCase() !== c.tag.toLowerCase())), c];
  }
  function applyEdit(r: M.MetaRow) {
    if (!editing) return;
    const tag = M.writeTag(r);
    const err = M.validateChange(tag, editing.value, editing.raw, r);
    if (err) { editing.err = err; return; }
    if (editing.value === M.rowText(r, editing.raw)) { pending = pending.filter((x) => x.key !== r.key); editing = null; return; }
    stage({ key: r.key, tag, op: "set", value: editing.value, raw: editing.raw, list: r.list });
    editing = null;
  }
  function removeTag(r: M.MetaRow) {
    stage({ key: r.key, tag: M.writeTag(r), op: "del" });
  }
  function unstage(c: Pending) {
    pending = pending.filter((x) => x !== c);
  }
  function stageAdd() {
    addErr = "";
    const tag = addTag.trim();
    const existing = rows.find((r) => M.writeTag(r).toLowerCase() === tag.toLowerCase());
    const err = M.validateChange(tag, addValue, false, existing);
    if (err) { addErr = err; return; }
    if (!tag.includes(":")) { addErr = "Include the group, e.g. XMP-dc:Title, IPTC:Keywords or IFD0:Artist."; return; }
    stage({ key: existing?.key, tag, op: "set", value: addValue, raw: false, list: existing?.list ?? /^(XMP-dc:(Subject|Creator|Contributor|Publisher|Language|Relation|Type)|IPTC:(Keywords|SupplementalCategories|Contact))$/i.test(tag) });
    addTag = "";
    addValue = "";
  }

  // ---------- saving ----------
  async function target(suffix: string) {
    if (overwrite) return { overwrite: true as const };
    const dir = await makeOutputDir(settings.outputRoot);
    const ext = extOf(path);
    return { out: await uniquePath(dir, `${stemOf(baseName(path))}${suffix}${ext ? "." + ext : ""}`) };
  }
  async function write(args: string[], t: { out: string } | { overwrite: true }, changes: M.Change[]) {
    saving = true;
    result = null;
    const dest = "out" in t ? t.out : path;
    try {
      const r = await exiftoolRun(args, 600);
      const res = M.parseWriteResult(r.stdout, r.stderr, r.code);
      if (!res.ok) {
        // ExifTool still writes an unchanged copy with -o when every change was rejected: don't leave it behind
        if ("out" in t && (await pathExists(t.out))) await removeFile(t.out);
        result = { path: "", ok: false, lines: [], warnings: res.warnings, errors: res.errors.length ? res.errors : ["Nothing was changed. " + (res.warnings[0] ?? (r.stdout.trim() || r.stderr.trim()))] };
        return;
      }
      // re-read the written file and check every change actually landed
      const after = await read(dest);
      const lines = changes.length ? M.verifyChanges(after.rows, changes) : [{ tag: "All metadata", ok: true, note: `${after.rows.filter((x) => !["File", "Composite", "ExifTool"].includes(x.g0)).length} stored tags left` }];
      await loadPath(dest, true); // show the saved file, then the verification next to it
      result = { path: dest, ok: lines.every((l) => l.ok), lines, warnings: res.warnings, errors: [] };
    } catch (e) {
      result = { path: "", ok: false, lines: [], warnings: [], errors: [String(e instanceof Error ? e.message : e)] };
    } finally {
      saving = false;
    }
  }
  async function saveChanges() {
    if (!pending.length || saving) return;
    const changes: M.Change[] = pending.map(({ key: _k, ...c }) => c as M.Change);
    const t = await target("-edited");
    await write(M.buildWriteArgs(path, changes, t), t, changes);
  }
  async function stripAll() {
    confirmStrip = false;
    const t = await target("-no-metadata");
    await write(M.buildStripArgs(path, keepIcc, t), t, []);
  }

  async function extract(r: M.MetaRow) {
    try {
      const dir = await makeOutputDir(settings.outputRoot);
      const before = new Set((await listDir(dir)).map((e) => e.name));
      const pattern = `${dir.replace(/%/g, "%%")}\\%f_${r.name}%-c.%s`;
      const res = await exiftoolRun(["-b", "-W", pattern, `-${r.g1}:${r.name}`, path]);
      const made = (await listDir(dir)).filter((e) => !before.has(e.name) && e.name.includes(`_${r.name}`));
      if (!made.length) throw new Error((res.stderr || res.stdout).trim() || "Nothing was extracted.");
      toast(`Saved ${made[0].name}`);
      await reveal(made[0].path);
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }

  function exportJson() {
    const data = rows.map((r) => ({ group: `${r.g0}:${r.g1}`, tag: r.name, description: r.desc, value: r.val, ...(r.num !== undefined ? { raw: r.num } : {}) }));
    saveAndShow(`${stemOf(fileName)} metadata.json`, JSON.stringify({ file: path, exiftool: version, tags: data }, null, 2));
  }
  function exportText() {
    const lines = cats.filter((c) => c.id !== "AI").flatMap((c) => [`[${c.label}]`, ...c.rows.map((r) => `${r.g0}:${r.g1}:${r.name} = ${M.rowText(r, raw).replace(/\n/g, "\n    ")}`), ""]);
    copyText(`${fileName}\n\n${lines.join("\n")}`, "Metadata copied as text");
  }
  const LONG = 600;
</script>

{#if available === false}
  <ExifViewerTool notice={`ExifTool is not available (${unavailableMsg}). Showing the basic built-in viewer instead; editing needs ExifTool.`} />
{:else}
<ToolHeader />
<div class="pad ttool" id="exif-root">
  {#if path}
    <div class="bar">
      <div class="flex">
        <button onclick={browse}><Icon name="open" />Open…</button>
        <span class="cut mono" title={path} id="exif-file">{fileName}</span>
        {#if path !== origPath}<small class="muted" title={origPath}>saved copy</small>{/if}
      </div>
      <div class="flex">
        <input class="search" type="search" placeholder="Filter tags…" bind:value={query} id="exif-filter" aria-label="Filter tags" />
        <span class="flex sk" title="Show ExifTool's raw stored values instead of the readable ones">Raw values <button role="switch" aria-label="Raw values" aria-checked={raw} class="switch" id="exif-raw" onclick={() => (raw = !raw)}></button></span>
        <button disabled={!total} onclick={exportText} id="exif-copy"><Icon name="copy" />Copy as text</button>
        <button disabled={!total} onclick={exportJson} id="exif-json">Save .json</button>
      </div>
    </div>
    {#if error}<p class="err" id="exif-error">✗ {error}</p>{/if}
    {#if readWarnings.length}<small class="warn">ExifTool: {readWarnings.join(" · ")}</small>{/if}
    {#if findings.length}
      <div class="privacy" id="exif-privacy">
        <Icon name="shield" />
        <span class="grow">This file contains {findings.join(", ")}. Remove it before sharing publicly.</span>
      </div>
    {/if}
    <div class="exif-top">
      <div class="preview">
        {#if preview}<img src={preview} alt="Preview of {fileName}" />{:else if noPreview}<small>No preview for this format</small>{:else}<small>Loading preview…</small>{/if}
      </div>
      <div class="panel summary">
        <h2>Summary</h2>
        {#if summary.length}
          <table class="data" id="exif-summary"><tbody>
            {#each summary as r (r.label)}<tr><th scope="row">{r.label}</th><td data-key={r.label}>{r.value}</td></tr>{/each}
          </tbody></table>
        {:else}<small>No summary fields.</small>{/if}
        {#if gps}
          <div class="gps" id="exif-gps">
            <span class="grow"><b>Location</b> <span class="mono" data-key="Latitude">{gps.lat}</span>, <span class="mono" data-key="Longitude">{gps.lon}</span>{#if gps.alt !== null} · {Math.round(gps.alt)} m{/if}</span>
            <button onclick={() => openWebUrl(gps!.url).catch((e) => toast(String(e)))} id="exif-map"><Icon name="globe" />OpenStreetMap (online)</button>
          </div>
        {/if}
      </div>
    </div>

    <div class="panel editbar">
      <div class="between">
        <small id="exif-count">
          {query.trim() ? `${matches} of ${total} tags match` : `${total} tags in ${cats.filter((c) => c.id !== "AI").length} groups`}
          · ExifTool {version}
          {#if !fileWritable && rows.length} · ExifTool can't write this file type (read-only){:else} · <span class="ed-mark">✎</span> editable, everything else is read-only (file-system info or calculated){/if}
        </small>
        {#if fileWritable}
          <div class="flex">
            {#if confirmStrip}
              <span class="sk">Remove every removable tag?</span>
              <label class="inline-opts"><input type="checkbox" bind:checked={keepIcc} /> keep color profile</label>
              <button class="danger" id="exif-strip-yes" disabled={saving} onclick={stripAll}>Remove all</button>
              <button onclick={() => (confirmStrip = false)}>Cancel</button>
            {:else}
              <button id="exif-strip" disabled={saving} onclick={() => (confirmStrip = true)}>Remove all metadata…</button>
            {/if}
          </div>
        {/if}
      </div>
      {#if fileWritable}
        <div class="addrow">
          <input id="exif-add-tag" list="exif-tag-list" placeholder="Add a tag, e.g. XMP-dc:Title" bind:value={addTag} aria-label="Tag to add" />
          <datalist id="exif-tag-list">{#each addSuggestions as t}<option value={t}></option>{/each}</datalist>
          <textarea id="exif-add-value" rows="1" placeholder="Value (lists: one item per line)" bind:value={addValue} aria-label="Value"></textarea>
          <button id="exif-add" disabled={!addTag.trim()} onclick={stageAdd}>Add</button>
        </div>
        {#if addErr}<small class="err" id="exif-add-err">{addErr}</small>{/if}
      {/if}
      {#if pending.length}
        <div class="pending" id="exif-pending">
          <b>{pending.length} change{pending.length > 1 ? "s" : ""} to save</b>
          {#each pending as c}
            <div class="line pline"><span class="mono grow cut">{c.op === "del" ? "Remove" : c.key ? "Set" : "Add"} {c.tag}{#if c.op === "set"} = <i>{c.value.length > 80 ? c.value.slice(0, 80) + "…" : c.value}</i>{/if}</span>
              <button class="icon" aria-label="Undo this change" title="Undo this change" onclick={() => unstage(c)}><Icon name="x" /></button></div>
          {/each}
          <div class="between">
            <label class="inline-opts" title="Off: a copy with the changes is saved to your output folder. On: the original file is changed; ExifTool keeps the untouched file next to it as NAME.ext_original.">
              <input type="checkbox" id="exif-overwrite" bind:checked={overwrite} /> Overwrite the original (keeps a <span class="mono">_original</span> backup)</label>
            <div class="flex">
              <button onclick={() => (pending = [])}>Discard</button>
              <button class="primary" id="exif-save" disabled={saving} onclick={saveChanges}>{saving ? "Saving…" : overwrite ? "Save to original" : "Save as copy"}</button>
            </div>
          </div>
        </div>
      {/if}
      {#if result}
        <div class="result" class:bad={!result.ok} id="exif-result">
          {#if result.path}
            <div class="between"><span>{result.ok ? "✓" : "!"} Saved and re-read: <span class="mono">{baseName(result.path)}</span></span>
              <button onclick={() => reveal(result!.path)}><Icon name="folder" />Show in folder</button></div>
            {#each result.lines as l}<small class="vline" class:okl={l.ok}>{l.ok ? "✓" : "✗"} {l.tag}: {l.note}</small>{/each}
          {/if}
          {#each result.errors as e}<small class="err">✗ {e}</small>{/each}
          {#each result.warnings as w}<small class="warn">ExifTool warning: {w}</small>{/each}
        </div>
      {/if}
    </div>

    {#each filtered as c (c.id)}
      {#if c.rows.length}
        <details class="panel raw-group" class:ai={c.id === "AI"} data-group={c.id} open={query.trim() ? true : openCats[c.id]} ontoggle={(e) => { if (!query.trim()) openCats[c.id] = (e.currentTarget as HTMLDetailsElement).open; }}>
          <summary><b>{c.label}</b> <small>{c.rows.length}</small></summary>
          {#if openCats[c.id] || query.trim()}
            <table class="data tags"><tbody>
              {#each c.rows as r (r.key)}
                {@const p = pendingFor(r)}
                {@const canEdit = writable.has(r.key)}
                {@const text = M.rowText(r, raw)}
                <tr class:pend={!!p} class:editable={canEdit} data-tag={r.key}>
                  <th scope="row" title={r.desc}>
                    <span class="mono tname">{r.name}</span>
                    <small class="grp">{r.g0 === r.g1 ? r.g0 : `${r.g0}:${r.g1}`}</small>
                  </th>
                  <td>
                    {#if editing && editing.key === r.key}
                      <textarea class="edit" data-edit={r.key} rows={Math.min(8, Math.max(1, editing.value.split("\n").length))} bind:value={editing.value}
                        onkeydown={(e) => { if (e.key === "Enter" && !e.shiftKey && !r.list) { e.preventDefault(); applyEdit(r); } if (e.key === "Escape") editing = null; }}></textarea>
                      <div class="flex edit-actions">
                        {#if r.num !== undefined}<label class="inline-opts"><input type="checkbox" bind:checked={editing.raw} onchange={() => { if (editing) editing.value = M.rowText(r, editing.raw); }} /> raw value</label>{/if}
                        {#if r.list}<small>One item per line.</small>{/if}
                        <button class="primary" data-apply={r.key} onclick={() => applyEdit(r)}>OK</button><button onclick={() => (editing = null)}>Cancel</button>
                      </div>
                      {#if editing.err}<small class="err">{editing.err}</small>{/if}
                    {:else}
                      <div class="valrow">
                        <div class="val mono" class:struck={p?.op === "del"}>
                          {#if p?.op === "set"}<span class="newval">{p.value}</span>{:else if text.length > LONG && !expanded[r.key]}{text.slice(0, LONG)}… <button class="link" onclick={() => (expanded[r.key] = true)}>Show all ({text.length.toLocaleString()} characters)</button>{:else}{text}{/if}
                        </div>
                        <div class="acts">
                          {#if r.binary}<button class="icon" title="Extract to the output folder" aria-label="Extract" onclick={() => extract(r)}><Icon name="up" /></button>{/if}
                          <button class="icon" title="Copy value" aria-label="Copy value" data-copy={r.key} onclick={() => copyText(M.rowText(r, raw), "Value copied")}><Icon name="copy" /></button>
                          {#if canEdit}
                            {#if p}<button class="icon" title="Undo this change" aria-label="Undo change" onclick={() => unstage(p)}><Icon name="back" /></button>{/if}
                            <button class="icon" title="Edit" aria-label="Edit" data-editbtn={r.key} onclick={() => startEdit(r)}><Icon name="rename" /></button>
                            <button class="icon" title="Remove this tag" aria-label="Remove tag" data-del={r.key} onclick={() => removeTag(r)}><Icon name="x" /></button>
                          {:else}
                            <span class="ro" title="Read-only"><Icon name="lock" size={12} /></span>
                          {/if}
                        </div>
                      </div>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody></table>
          {/if}
        </details>
      {/if}
    {/each}
  {:else}
    <button class="drop" onclick={browse} id="exif-drop"><Icon name="up" />Drop a file here or Open…<small>Every EXIF, XMP, IPTC, GPS, ICC, MakerNote, PNG text and AI-generation tag, read and written by ExifTool (offline). Photos, RAW, PNG, HEIC, PDF, video and more.</small></button>
    {#if loading || available === null}<small>{available === null ? "Starting ExifTool…" : "Reading metadata…"}</small>{/if}
    {#if error}<p class="err" id="exif-error">✗ {error}</p>{/if}
  {/if}
</div>
{/if}

<style>
  .exif-top { display: grid; grid-template-columns: minmax(160px, 260px) minmax(0, 1fr); gap: var(--m); align-items: start; }
  .preview { background: var(--rail); border: 1px solid var(--line); border-radius: var(--lg); min-height: 160px; display: flex; align-items: center; justify-content: center; padding: var(--s); overflow: hidden; }
  .preview img { max-width: 100%; max-height: 300px; object-fit: contain; border-radius: var(--r); }
  .preview small, .muted { color: var(--muted); }
  .summary h2 { margin: 0 0 var(--s); }
  th[scope="row"] { width: 230px; color: var(--muted); font-weight: 500; text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; position: static; background: none; word-break: break-all; }
  .tname { color: var(--ink); display: block; }
  .grp { color: var(--muted); font-size: 11px; }
  .raw-group { padding: var(--m) var(--l); }
  .raw-group summary { display: flex; gap: var(--s); align-items: baseline; cursor: pointer; }
  .raw-group summary b { color: var(--heading); font-weight: 500; }
  .raw-group.ai summary b { color: var(--sand); }
  .raw-group table { margin-top: var(--s); }
  .tags td { vertical-align: top; }
  tr.editable th { box-shadow: inset 2px 0 0 color-mix(in srgb, var(--accent) 70%, transparent); }
  tr.pend td { background: color-mix(in srgb, var(--accent) 8%, transparent); }
  .valrow { display: flex; gap: var(--s); align-items: flex-start; }
  .val { flex: 1; min-width: 0; white-space: pre-wrap; word-break: break-word; font-size: 13px; }
  .val.struck { text-decoration: line-through; opacity: 0.6; }
  .newval { color: var(--accent); }
  .acts { display: flex; gap: 2px; flex: none; opacity: 0.55; }
  tr:hover .acts { opacity: 1; }
  .acts .icon { width: 26px; height: 26px; }
  .ro { display: inline-grid; place-items: center; width: 26px; height: 26px; color: var(--muted); }
  .link { background: none; border: none; padding: 0; height: auto; min-width: 0; color: var(--accent); font-size: 12px; text-decoration: underline; cursor: pointer; }
  textarea.edit { width: 100%; min-height: 32px; font-family: var(--mono); font-size: 13px; padding: 6px 8px; resize: vertical; }
  .edit-actions { margin-top: 4px; justify-content: flex-end; }
  .privacy { display: flex; gap: var(--m); align-items: center; padding: var(--s) var(--m); border: 1px solid color-mix(in srgb, var(--sand) 45%, transparent); background: color-mix(in srgb, var(--sand) 10%, transparent); border-radius: var(--r); color: var(--sand); }
  .gps { display: flex; gap: var(--m); align-items: center; margin-top: var(--m); padding-top: var(--s); border-top: 1px solid var(--line); }
  .search { width: 180px; height: 34px; padding: 0 var(--m); border: 1px solid var(--edge); border-radius: var(--r); background: var(--rail); }
  .search:focus-visible { outline: none; border-color: var(--accent); }
  .sk { color: var(--muted); font-size: var(--sm); }
  .editbar { display: flex; flex-direction: column; gap: var(--s); }
  .ed-mark { color: var(--accent); }
  .addrow { display: grid; grid-template-columns: minmax(180px, 260px) 1fr auto; gap: var(--s); align-items: start; }
  .addrow input, .addrow textarea { height: 34px; min-height: 34px; padding: 6px 8px; border: 1px solid var(--edge); border-radius: var(--r); background: var(--rail); resize: vertical; }
  .pending { display: flex; flex-direction: column; gap: 4px; border-top: 1px solid var(--line); padding-top: var(--s); }
  .pline { min-height: 28px; }
  .result { display: flex; flex-direction: column; gap: 2px; border-top: 1px solid var(--line); padding-top: var(--s); }
  .vline { color: var(--rose); }
  .vline.okl { color: var(--muted); }
  .err { color: var(--rose); }
  .warn { color: var(--sand); }
  .danger { border-color: var(--rose); color: var(--rose); }
  @media (max-width: 760px) { .exif-top { grid-template-columns: 1fr; } .addrow { grid-template-columns: 1fr; } }
</style>
