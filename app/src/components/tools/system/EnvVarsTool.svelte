<script lang="ts">
  import { untrack } from "svelte";
  import { ask, open } from "@tauri-apps/plugin-dialog";
  import ToolHeader from "../../ToolHeader.svelte";
  import { settings, saveSettings, toast } from "../../../lib/state.svelte";
  import { saveAndShow } from "../../../lib/toolkit";
  import { readText } from "../../../lib/backend";
  import {
    envBackupRead, envBackups, envCheckPaths, envRead, envRestore, envSave, envSnapshot, isElevated, restartAsAdmin,
    type EnvBackupInfo, type EnvPathCheck,
  } from "../../../lib/system";
  import { applyRead, systemSaveQuestion } from "../../../lib/envreload";
  import {
    changesFor, defaultExpand, diffSnapshots, envMap, expandVars, exportJson, findDuplicates, isListVar, joinList,
    lengthWarnings, moveItem, parseImport, removeDuplicates, splitList, validName, type EnvVar, type Scope, type VarDiff,
  } from "../../../lib/envvars";

  const OPT = "env-vars";
  const saved = (settings.toolOptions[OPT] ?? {}) as { tab?: Scope };
  let tab = $state<Scope>(saved.tab === "system" ? "system" : "user");
  $effect(() => {
    const opts = { tab };
    untrack(() => {
      settings.toolOptions[OPT] = opts;
      saveSettings();
    });
  });

  /** Debug builds: CDP tests set `window.__kitEnvTestRoot = "Software\\Kit\\SelfTest\\Env"` and press Refresh. */
  const testRoot = () => (import.meta.env.DEV ? (window as unknown as { __kitEnvTestRoot?: string }).__kitEnvTestRoot : undefined) || undefined;

  let orig = $state<{ user: EnvVar[]; system: EnvVar[] }>({ user: [], system: [] });
  let draft = $state<{ user: EnvVar[]; system: EnvVar[] }>({ user: [], system: [] });
  let processEnv = $state<Record<string, string>>({});
  let elevated = $state(false);
  let testMode = $state(false);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state("");
  let notice = $state("");
  let query = $state("");
  let selName = $state<string | null>(null);
  let asText = $state(false);
  let entries = $state<string[]>([]);
  let checks = $state<EnvPathCheck[]>([]);
  let dragFrom = $state(-1);
  let backups = $state<EnvBackupInfo[]>([]);
  let showBackups = $state(false);
  let proposal = $state<{ title: string; kind: "import" | "restore"; id?: string; diffs: VarDiff[]; user?: EnvVar[]; system?: EnvVar[] } | null>(null);

  const clone = (v: EnvVar[]) => v.map((x) => ({ ...x }));

  /** Re-read the registry. `only`: replace just that scope and keep unsaved edits in the other one. */
  async function load(only?: Scope) {
    loading = true;
    error = "";
    try {
      const s = await envRead(testRoot());
      const next = applyRead({ orig, draft }, { user: s.user, system: s.system }, only);
      orig = next.orig;
      draft = next.draft;
      processEnv = s.process;
      elevated = s.elevated;
      testMode = s.test;
      if (selName && !draft[tab].some((v) => v.name === selName)) selName = null;
      syncEntries();
      if (showBackups) backups = await envBackups(testRoot());
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    untrack(() => {
      load();
      isElevated().then((v) => (elevated = v)).catch(() => {});
    });
  });

  const list = $derived(draft[tab]);
  const filtered = $derived(
    list.filter((v) => !query || v.name.toLowerCase().includes(query.toLowerCase()) || v.value.toLowerCase().includes(query.toLowerCase())),
  );
  const sel = $derived(selName === null ? undefined : list.find((v) => v.name === selName));
  const changes = $derived({ user: changesFor(orig.user, draft.user), system: changesFor(orig.system, draft.system) });
  const pending = $derived(changes[tab]);
  const changedNames = $derived(new Set(pending.map((c) => c.name.toLowerCase())));
  /** Expansion map: Kit's environment, then System, then User (User wins like in a new session). */
  const map = $derived(envMap(processEnv, draft.system, draft.user));
  const isList = $derived(!!sel && !asText && isListVar(sel.name, sel.value));
  const dups = $derived(isList ? findDuplicates(entries, map) : new Map<number, number>());
  const preview = $derived(sel ? expandVars(sel.value, map) : { text: "", unresolved: [] as string[] });
  const warnings = $derived(sel ? lengthWarnings(sel.value, preview.text) : []);
  const combinedPath = $derived.by(() => {
    if (!sel || sel.name.toLowerCase() !== "path") return null;
    const sys = draft.system.find((v) => v.name.toLowerCase() === "path")?.value ?? "";
    const usr = draft.user.find((v) => v.name.toLowerCase() === "path")?.value ?? "";
    const text = expandVars([sys, usr].filter(Boolean).join(";"), map).text;
    return { length: text.length, warnings: lengthWarnings(text).filter((w) => w.level !== "error") };
  });

  function syncEntries() {
    entries = sel ? splitList(sel.value) : [];
  }
  function select(name: string) {
    selName = name;
    asText = false;
    syncEntries();
  }
  function setTab(t: Scope) {
    tab = t;
    selName = null;
    entries = [];
  }
  function setEntries(next: string[]) {
    entries = next;
    if (sel) sel.value = joinList(next);
  }

  // folder checks for list entries (worker thread in Rust), lightly debounced
  $effect(() => {
    const items = isList ? entries.map((e) => expandVars(e, map).text) : [];
    const t = setTimeout(() => {
      if (!items.length) return (checks = []);
      envCheckPaths(items).then((r) => (checks = r)).catch(() => (checks = []));
    }, 250);
    return () => clearTimeout(t);
  });

  function addVar() {
    let n = "NEW_VARIABLE";
    for (let i = 2; list.some((v) => v.name.toLowerCase() === n.toLowerCase()); i++) n = `NEW_VARIABLE_${i}`;
    draft[tab].push({ name: n, value: "", expand: false });
    select(n);
  }
  function removeVar(name: string) {
    draft[tab] = draft[tab].filter((v) => v.name !== name);
    if (selName === name) selName = null;
  }
  function rename(v: EnvVar, name: string) {
    v.name = name;
    selName = name;
  }
  const nameError = $derived(
    sel ? validName(sel.name) || (list.filter((v) => v.name.trim().toLowerCase() === sel.name.trim().toLowerCase()).length > 1 ? "Another variable already has this name" : "") : "",
  );
  const invalid = $derived(draft[tab].some((v) => validName(v.name)) || new Set(draft[tab].map((v) => v.name.trim().toLowerCase())).size !== draft[tab].length || draft[tab].some((v) => lengthWarnings(v.value).some((w) => w.level === "error")));

  async function browse(i: number | null) {
    const p = await open({ directory: true, multiple: false });
    if (typeof p !== "string") return;
    if (i === null) setEntries([...entries, p]);
    else setEntries(entries.map((e, j) => (j === i ? p : e)));
  }

  async function refresh() {
    if ((changes.user.length || changes.system.length) && !(await ask("You have unsaved edits. Refreshing discards them. Continue?", { title: "Kit", kind: "warning" }))) return;
    await load();
  }

  function discard() {
    draft[tab] = clone(orig[tab]);
    syncEntries();
  }

  async function afterSave(scope: Scope, mismatched: string[]) {
    if (mismatched.length) error = `Windows reports different values after saving: ${mismatched.join(", ")}. Check them and restore a backup if needed.`;
    notice = "Saved. Programs that are already open (terminals, editors, Explorer windows) must be restarted to see the change.";
    toast(`${scope === "user" ? "User" : "System"} variables saved — a backup was taken first`);
  }

  async function save() {
    if (!pending.length || invalid) return;
    const scope = tab;
    if (scope === "system" && !testMode) {
      const okay = await ask(systemSaveQuestion(pending.length, elevated), { title: "Kit", kind: "warning" });
      if (!okay) return;
    }
    busy = true;
    error = "";
    try {
      const r = await envSave(scope, pending.map((c) => ({ ...c, name: c.name.trim() })), "Before saving", testRoot());
      await load(scope);
      await afterSave(scope, r.mismatched);
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
    }
  }

  async function toggleBackups() {
    showBackups = !showBackups;
    if (showBackups) backups = await envBackups(testRoot()).catch((e) => ((error = String(e)), []));
  }

  async function exportAll() {
    try {
      const s = await envSnapshot(testRoot());
      await saveAndShow("environment-variables.json", exportJson(s));
    } catch (e) {
      error = String(e);
    }
  }

  async function importFile() {
    const p = await open({ multiple: false, filters: [{ name: "JSON", extensions: ["json"] }] });
    if (typeof p !== "string") return;
    try {
      const r = parseImport(await readText(p));
      if (!r.ok) return (error = r.error);
      const target = { user: r.user ?? orig.user, system: r.system ?? orig.system };
      proposal = { title: `Import ${p.split("\\").pop()}`, kind: "import", diffs: diffSnapshots(orig, target), user: r.user, system: r.system };
    } catch (e) {
      error = String(e);
    }
  }

  async function previewRestore(b: EnvBackupInfo) {
    try {
      const s = await envBackupRead(b.id, testRoot());
      proposal = { title: `Restore backup from ${new Date(b.created_ms).toLocaleString()}`, kind: "restore", id: b.id, diffs: diffSnapshots(orig, s), user: s.user, system: s.system };
    } catch (e) {
      error = String(e);
    }
  }

  async function applyProposal() {
    if (!proposal) return;
    if ((changes.user.length || changes.system.length) && !(await ask("You have unsaved edits. They will be discarded. Continue?", { title: "Kit", kind: "warning" }))) return;
    const p = proposal;
    const scopes = (["user", "system"] as const).filter((s) => p.diffs.some((d) => d.scope === s));
    busy = true;
    error = "";
    try {
      for (const s of scopes) {
        const r = p.kind === "restore" ? await envRestore(p.id!, s, testRoot()) : await envSave(s, changesFor(orig[s], p[s] ?? orig[s]), "Before import", testRoot());
        await afterSave(s, r.mismatched);
      }
      proposal = null;
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
      await load();
    }
  }

  const statusOf = (i: number) => {
    if (dups.has(i)) return { cls: "dup", text: `duplicate of #${dups.get(i)! + 1}` };
    const c = checks[i];
    if (!c) return null;
    if (c.expanded.includes("%")) return { cls: "missing", text: "unknown variable" };
    if (!c.exists) return { cls: "missing", text: "folder not found" };
    if (!c.is_dir) return { cls: "missing", text: "not a folder" };
    return null;
  };
  const short = (s: string) => (s.length > 120 ? s.slice(0, 120) + "…" : s);
</script>

<ToolHeader />
<div class="pad ttool env">
  <div class="bar">
    <div class="flex">
      <div class="seg">
        <button id="env-tab-user" class:on={tab === "user"} onclick={() => setTab("user")}>User{changes.user.length ? ` •` : ""}</button>
        <button id="env-tab-system" class:on={tab === "system"} onclick={() => setTab("system")}>System{changes.system.length ? ` •` : ""}</button>
      </div>
      <button id="env-refresh" onclick={refresh} disabled={loading || busy}>{loading ? "Reading…" : "Refresh"}</button>
      <input id="env-search" class="search ctl-input" type="search" placeholder="Filter…" bind:value={query} />
    </div>
    <div class="flex">
      <button id="env-export" class="outline" onclick={exportAll}>Export JSON</button>
      <button id="env-import" class="outline" onclick={importFile} disabled={busy}>Import JSON</button>
      <button id="env-backups-toggle" class="outline" onclick={toggleBackups}>{showBackups ? "Hide backups" : "Backups"}</button>
    </div>
  </div>
  {#if testMode}<small class="warn" id="env-testmode">Test mode: using HKCU\{testRoot()} instead of the real variables.</small>{/if}
  {#if tab === "system" && !elevated && !testMode}
    <small class="warn" id="env-system-note">
      System variables apply to every user and need administrator rights. You can edit them here; saving asks Windows for permission once (UAC) —
      or <button class="link" onclick={() => restartAsAdmin()}>restart Kit as administrator</button>.
    </small>
  {/if}
  {#if error}<p class="err" id="env-error">{error}</p>{/if}
  {#if notice}<small class="good" id="env-notice">{notice}</small>{/if}

  <section class="panel stack">
    <div class="between">
      <b>{tab === "user" ? "User variables" : "System variables"} <small>({list.length})</small></b>
      <button id="env-add" onclick={addVar}>New variable</button>
    </div>
    <div class="scroll">
      <table class="data" id="env-list">
        <thead><tr><th>Name</th><th>Value</th><th></th></tr></thead>
        <tbody>
          {#each filtered as v (v)}
            <tr class:on={v.name === selName} data-env-name={v.name} onclick={() => select(v.name)}>
              <td class="name">{v.name}{#if changedNames.has(v.name.toLowerCase())}<span class="warn"> •</span>{/if}</td>
              <td class="mono val" title={v.value}>{short(v.value)}{#if v.expand}<small class="sub"> · expands</small>{/if}</td>
              <td class="act"><button class="outline sm" data-env-delete={v.name} onclick={(e) => (e.stopPropagation(), removeVar(v.name))}>Delete</button></td>
            </tr>
          {:else}
            <tr><td colspan="3"><small>{loading ? "Reading…" : "No variables."}</small></td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  </section>

  {#if sel}
    <section class="panel stack" id="env-editor">
      <div class="flex wrap">
        <label class="field grow">
          <small>Name</small>
          <input id="env-name" value={sel.name} oninput={(e) => rename(sel, e.currentTarget.value)} />
        </label>
        <label class="inline-opts" title="REG_EXPAND_SZ: %VAR% references inside the value are expanded by Windows">
          <input id="env-expand" type="checkbox" bind:checked={sel.expand} /> Expand %VAR% (REG_EXPAND_SZ)
        </label>
        <label class="inline-opts"><input id="env-astext" type="checkbox" bind:checked={asText} onchange={syncEntries} /> Edit as text</label>
      </div>
      {#if nameError}<small class="err">{nameError}</small>{/if}

      {#if isList}
        <div class="scroll" id="env-entries">
          {#each entries as e, i (i)}
            {@const st = statusOf(i)}
            <div
              class="entry {st?.cls ?? ''}"
              class:drag={dragFrom === i}
              role="listitem"
              draggable="true"
              data-entry-index={i}
              ondragstart={() => (dragFrom = i)}
              ondragover={(ev) => ev.preventDefault()}
              ondrop={() => (setEntries(moveItem(entries, dragFrom, i)), (dragFrom = -1))}
              ondragend={() => (dragFrom = -1)}
            >
              <span class="grip" title="Drag to reorder">⋮⋮</span>
              <input class="mono grow" value={e} oninput={(ev) => setEntries(entries.map((x, j) => (j === i ? ev.currentTarget.value : x)))} />
              {#if st}<small class="tag">{st.text}</small>{/if}
              <button class="outline sm" title="Move up" disabled={i === 0} onclick={() => setEntries(moveItem(entries, i, i - 1))}>↑</button>
              <button class="outline sm" title="Move down" disabled={i === entries.length - 1} onclick={() => setEntries(moveItem(entries, i, i + 1))}>↓</button>
              <button class="outline sm" title="Choose folder" onclick={() => browse(i)}>…</button>
              <button class="outline sm" title="Remove" data-entry-remove={i} onclick={() => setEntries(entries.filter((_, j) => j !== i))}>✕</button>
            </div>
          {/each}
        </div>
        <div class="flex wrap">
          <button id="env-entry-add" onclick={() => (entries = [...entries, ""])}>Add entry</button>
          <button id="env-entry-browse" class="outline" onclick={() => browse(null)}>Add folder…</button>
          <button id="env-dedupe" class="outline" disabled={!dups.size} onclick={() => setEntries(removeDuplicates(entries, map))}>Remove duplicates ({dups.size})</button>
        </div>
      {:else}
        <textarea id="env-value" class="mono short" bind:value={sel.value} oninput={() => { if (sel && !sel.expand && defaultExpand(sel.value) && !orig[tab].some((o) => o.name === sel.name)) sel.expand = true; }}></textarea>
      {/if}

      <div class="stack">
        <small class="sub">Preview ({sel.expand ? "as Windows expands it" : "stored as plain text, %VAR% is not expanded"}) · {sel.value.length.toLocaleString()} characters{preview.text !== sel.value ? ` · ${preview.text.length.toLocaleString()} expanded` : ""}</small>
        <div class="pre" id="env-preview">{preview.text || " "}</div>
        {#if preview.unresolved.length}<small class="warn">Unknown: {preview.unresolved.map((u) => `%${u}%`).join(", ")}</small>{/if}
        {#each warnings as w}<small class={w.level === "error" ? "err" : w.level === "warn" ? "warn" : "sub"} data-env-warning={w.level}>{w.message}</small>{/each}
        {#if combinedPath}
          <small class="sub">Effective PATH (System + User, expanded): {combinedPath.length.toLocaleString()} characters</small>
          {#each combinedPath.warnings as w}<small class={w.level === "warn" ? "warn" : "sub"}>{w.message}</small>{/each}
        {/if}
      </div>
    </section>
  {/if}

  {#if pending.length}
    <section class="panel stack" id="env-pending">
      <b>Unsaved changes ({pending.length})</b>
      <div class="mono list">
        {#each pending as c}<div>{c.value === null ? "− delete" : orig[tab].some((o) => o.name.toLowerCase() === c.name.toLowerCase()) ? "~ change" : "+ add"} {c.name}</div>{/each}
      </div>
      <div class="flex wrap">
        <button id="env-save" class="primary" onclick={save} disabled={busy || invalid}>{busy ? "Saving…" : tab === "system" && !elevated && !testMode ? "Save (asks for administrator)" : "Save"}</button>
        <button id="env-discard" class="outline" onclick={discard} disabled={busy}>Discard</button>
      </div>
      <small class="sub">A backup of all User and System variables is taken before saving. Already-open programs must be restarted to see the change.</small>
    </section>
  {/if}

  {#if proposal}
    <section class="panel stack" id="env-proposal">
      <b>{proposal.title}</b>
      {#if proposal.diffs.length}
        <div class="scroll">
          <table class="data">
            <thead><tr><th>Scope</th><th>Variable</th><th>Change</th></tr></thead>
            <tbody>
              {#each proposal.diffs as d}
                <tr data-diff={`${d.scope}:${d.name}:${d.kind}`}>
                  <td>{d.scope === "user" ? "User" : "System"}</td>
                  <td>{d.name}</td>
                  <td class="mono">
                    {#if d.before}<div class="diff-del">{short(d.before.value)}</div>{/if}
                    {#if d.after}<div class="diff-add">{short(d.after.value)}</div>{/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if proposal.diffs.some((d) => d.scope === "system") && !elevated && !testMode}<small class="warn">Includes System variables: Windows will ask for administrator permission.</small>{/if}
      {:else}
        <small>No differences from the current variables.</small>
      {/if}
      <div class="flex wrap">
        <button id="env-proposal-apply" class="primary" disabled={busy || !proposal.diffs.length} onclick={applyProposal}>{proposal.kind === "restore" ? "Restore" : "Apply import"}</button>
        <button id="env-proposal-cancel" class="outline" onclick={() => (proposal = null)}>Cancel</button>
      </div>
    </section>
  {/if}

  {#if showBackups}
    <section class="panel stack" id="env-backups">
      <b>Backups <small>(last 20, taken automatically before every save)</small></b>
      <div class="scroll">
        <table class="data">
          <tbody>
            {#each backups as b (b.id)}
              <tr data-backup-id={b.id}>
                <td>{new Date(b.created_ms).toLocaleString()}</td>
                <td><small class="sub">{b.reason} · {b.user_count} user, {b.system_count} system</small></td>
                <td class="act"><button class="outline sm" onclick={() => previewRestore(b)}>Review & restore…</button></td>
              </tr>
            {:else}
              <tr><td><small>No backups yet — one is taken before the first save.</small></td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}
</div>

<style>
  .env .search { min-width: 0; width: 180px; }
  .scroll { max-height: 280px; overflow: auto; min-width: 0; }
  table.data { table-layout: fixed; }
  table.data td.name { width: 30%; word-break: break-all; }
  table.data td.val { word-break: break-all; }
  table.data td.act { width: 90px; text-align: right; }
  table.data tbody tr { cursor: pointer; }
  table.data tr.on td { background: color-mix(in srgb, var(--accent) 12%, transparent); }
  .wrap { flex-wrap: wrap; gap: var(--s); align-items: center; }
  .field { display: grid; gap: 4px; min-width: 200px; }
  .entry { display: flex; gap: 6px; align-items: center; padding: 3px 0; min-width: 0; }
  .entry input { min-width: 0; height: 28px; }
  .entry.missing input { border-color: var(--rose); color: var(--rose); }
  .entry.dup input { border-color: var(--sand); color: var(--sand); }
  .entry.drag { opacity: 0.5; }
  .entry .tag { white-space: nowrap; color: var(--muted); }
  .entry.missing .tag { color: var(--rose); }
  .entry.dup .tag { color: var(--sand); }
  .grip { cursor: grab; color: var(--muted); user-select: none; }
  button.sm { padding: 0 8px; height: 26px; }
  button.link { background: none; border: none; padding: 0; color: var(--accent); text-decoration: underline; cursor: pointer; font: inherit; height: auto; }
  .pre { max-height: 140px; word-break: break-all; }
  .list { max-height: 140px; overflow: auto; }
</style>
