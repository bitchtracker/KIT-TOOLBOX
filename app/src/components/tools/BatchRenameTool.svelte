<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, dirName, expandPaths, movePath, pathExists, type FileEntry } from "../../lib/backend";
  import { toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";

  let files = $state<FileEntry[]>([]);
  let find = $state("");
  let repl = $state("");
  let useRegex = $state(false);
  let ignoreCase = $state(true);
  let prefix = $state("");
  let suffix = $state("");
  let caseMode = $state("keep");
  let spaces = $state("keep");
  let numbering = $state("none");
  let numStart = $state(1);
  let numDigits = $state(2);
  let numSep = $state(" ");
  let extMode = $state("keep");
  let newExt = $state("");
  let busy = $state(false);
  let undo = $state<{ from: string; to: string }[]>([]);

  const splitName = (n: string) => {
    const i = n.lastIndexOf(".");
    return i > 0 ? [n.slice(0, i), n.slice(i + 1)] : [n, ""];
  };
  const title = (s: string) => s.toLocaleLowerCase().replace(/(^|[\s_\-.(\[])(\p{L})/gu, (_m, a: string, b: string) => a + b.toLocaleUpperCase());

  const findRe = $derived.by(() => {
    if (!find) return null;
    try {
      return new RegExp(useRegex ? find : find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ignoreCase ? "gi" : "g");
    } catch {
      return undefined;
    }
  });

  function newName(f: FileEntry, i: number): string {
    let [stem, ext] = splitName(f.name);
    if (findRe) stem = stem.replace(findRe, repl);
    if (caseMode === "lower") stem = stem.toLocaleLowerCase();
    else if (caseMode === "upper") stem = stem.toLocaleUpperCase();
    else if (caseMode === "title") stem = title(stem);
    if (spaces !== "keep") stem = stem.replace(/\s+/g, spaces);
    stem = prefix + stem + suffix;
    if (numbering !== "none") {
      const n = String(Math.floor(numStart) + i).padStart(Math.max(1, Math.floor(numDigits)), "0");
      stem = numbering === "prefix" ? n + numSep + stem : numbering === "only" ? n : stem + numSep + n;
    }
    if (extMode === "lower") ext = ext.toLowerCase();
    else if (extMode === "upper") ext = ext.toUpperCase();
    else if (extMode === "new") ext = newExt.replace(/^\./, "");
    else if (extMode === "remove") ext = "";
    return (ext ? `${stem.trim()}.${ext}` : stem.trim());
  }

  const plan = $derived.by(() => {
    const rows = files.map((f, i) => {
      const to = newName(f, i);
      let problem = "";
      if (!to || /^\.+$/.test(to)) problem = "Empty name";
      else if (/[\\/:*?"<>|]/.test(to)) problem = 'Not allowed: \\ / : * ? " < > |';
      else if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(to)) problem = "Reserved Windows name";
      else if (to.length > 240) problem = "Too long";
      return { f, dir: dirName(f.path), to, problem, changed: to !== f.name };
    });
    // duplicates among the new names in the same folder
    const seen = new Map<string, number>();
    for (const r of rows) {
      const k = `${r.dir}\\${r.to}`.toLowerCase();
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    for (const r of rows) if (!r.problem && (seen.get(`${r.dir}\\${r.to}`.toLowerCase()) ?? 0) > 1) r.problem = "Same name twice";
    return rows;
  });
  const changes = $derived(plan.filter((r) => r.changed && !r.problem));
  const problems = $derived(plan.filter((r) => r.problem).length);

  async function addFiles() {
    const sel = await open({ multiple: true });
    if (sel) add(await expandPaths(Array.isArray(sel) ? sel : [sel]));
  }
  async function addFolder() {
    const sel = await open({ directory: true });
    if (typeof sel === "string") add(await expandPaths([sel]));
  }
  function add(list: FileEntry[]) {
    const have = new Set(files.map((f) => f.path.toLowerCase()));
    files = [...files, ...list.filter((f) => !have.has(f.path.toLowerCase()))];
    undo = [];
  }

  $effect(() => onDrop(async (paths) => add(await expandPaths(paths))));

  /** Two-phase rename (via temporary names) so swaps and chains like a→b, b→c work. */
  async function renameAll(moves: { from: string; to: string }[]): Promise<{ done: { from: string; to: string }[]; error: string }> {
    try {
      const sources = new Set(moves.map((m) => m.from.toLowerCase()));
      for (const m of moves) {
        if (!sources.has(m.to.toLowerCase()) && m.to.toLowerCase() !== m.from.toLowerCase() && (await pathExists(m.to))) return { done: [], error: `${baseName(m.to)} already exists in that folder.` };
      }
    } catch (e) {
      return { done: [], error: String(e) };
    }
    const stamp = Date.now().toString(36);
    const tmp: { from: string; tmp: string; to: string }[] = [];
    try {
      for (const [i, m] of moves.entries()) {
        const t = `${dirName(m.from)}\\.kit-rename-${stamp}-${i}`;
        await movePath(m.from, t);
        tmp.push({ from: m.from, tmp: t, to: m.to });
      }
    } catch (e) {
      for (const t of tmp.reverse()) await movePath(t.tmp, t.from).catch(() => {});
      return { done: [], error: String(e) };
    }
    const done: { from: string; to: string }[] = [];
    let error = "";
    for (const t of tmp) {
      try {
        await movePath(t.tmp, t.to);
        done.push({ from: t.from, to: t.to });
      } catch (e) {
        error ||= String(e);
        await movePath(t.tmp, t.from).catch(() => {});
      }
    }
    return { done, error };
  }

  async function apply() {
    busy = true;
    try {
      const moves = changes.map((r) => ({ from: r.f.path, to: `${r.dir}\\${r.to}` }));
      const { done, error } = await renameAll(moves);
      const map = new Map(done.map((d) => [d.from.toLowerCase(), d.to]));
      files = files.map((f) => (map.has(f.path.toLowerCase()) ? { ...f, path: map.get(f.path.toLowerCase())!, name: baseName(map.get(f.path.toLowerCase())!) } : f));
      undo = done;
      toast(error ? `Renamed ${done.length}; problem: ${error}` : `Renamed ${done.length} file${done.length === 1 ? "" : "s"}`);
    } catch (e) {
      toast(String(e));
    } finally {
      busy = false;
    }
  }
  async function revert() {
    busy = true;
    try {
      const pending = undo;
      const { done, error } = await renameAll(pending.map((u) => ({ from: u.to, to: u.from })));
      const map = new Map(done.map((d) => [d.from.toLowerCase(), d.to]));
      files = files.map((f) => (map.has(f.path.toLowerCase()) ? { ...f, path: map.get(f.path.toLowerCase())!, name: baseName(map.get(f.path.toLowerCase())!) } : f));
      // keep the entries that could not be undone so the user can try again
      const ok = new Set(done.map((d) => d.from.toLowerCase()));
      undo = pending.filter((u) => !ok.has(u.to.toLowerCase()));
      toast(error ? `Undo incomplete: ${error}` : `Restored ${done.length} name${done.length === 1 ? "" : "s"}`);
    } catch (e) {
      toast(String(e));
    } finally {
      busy = false;
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex"><button onclick={addFiles}><Icon name="file" />Add files</button><button onclick={addFolder}><Icon name="folder" />Add folder</button>{#if files.length}<button onclick={() => { files = []; undo = []; }}>Clear</button>{/if}</div>
    <div class="flex">
      {#if undo.length}<button id="rn-undo" disabled={busy} onclick={revert}>Undo rename</button>{/if}
      <button id="rn-apply" class="primary" disabled={busy || !changes.length} onclick={apply}>Rename {changes.length} file{changes.length === 1 ? "" : "s"}</button>
    </div>
  </div>
  <div class="panel" style="gap: var(--m)">
    <div class="inline-opts">
      <label>Find <input id="rn-find" type="text" bind:value={find} spellcheck="false" /></label>
      <label>Replace with <input id="rn-repl" type="text" bind:value={repl} spellcheck="false" /></label>
      <label><input type="checkbox" bind:checked={useRegex} /> Regex</label>
      <label><input type="checkbox" bind:checked={ignoreCase} /> Ignore case</label>
      {#if findRe === undefined}<span class="err">invalid regex</span>{/if}
    </div>
    <div class="inline-opts">
      <label>Prefix <input id="rn-prefix" type="text" bind:value={prefix} spellcheck="false" /></label>
      <label>Suffix <input type="text" bind:value={suffix} spellcheck="false" /></label>
      <label>Case <select bind:value={caseMode}><option value="keep">Keep</option><option value="lower">lower</option><option value="upper">UPPER</option><option value="title">Title</option></select></label>
      <label>Spaces <select bind:value={spaces}><option value="keep">Keep</option><option value="_">→ _</option><option value="-">→ -</option><option value="">Remove</option></select></label>
    </div>
    <div class="inline-opts">
      <label>Numbering <select id="rn-num" bind:value={numbering}><option value="none">None</option><option value="prefix">Before name</option><option value="suffix">After name</option><option value="only">Replace name</option></select></label>
      {#if numbering !== "none"}
        <label>Start <input type="number" bind:value={numStart} /></label>
        <label>Digits <input type="number" min="1" max="8" bind:value={numDigits} /></label>
        {#if numbering !== "only"}<label>Separator <input type="text" style="width: 50px" bind:value={numSep} /></label>{/if}
      {/if}
      <label>Extension <select bind:value={extMode}><option value="keep">Keep</option><option value="lower">lowercase</option><option value="upper">UPPERCASE</option><option value="new">Change to…</option><option value="remove">Remove</option></select></label>
      {#if extMode === "new"}<input type="text" style="width: 80px" placeholder="jpg" bind:value={newExt} />{/if}
    </div>
  </div>
  {#if files.length}
    <small>{changes.length} will change{problems ? ` · ` : ""}{#if problems}<span class="err">{problems} with problems (skipped)</span>{/if} · renames happen in place and can be undone right after</small>
    <table class="data" id="rn-table">
      <thead><tr><th>Current name</th><th>New name</th><th></th></tr></thead>
      <tbody>
        {#each plan as r}
          <tr class:bad={!!r.problem}><td class="mono">{r.f.name}</td><td class="mono" class:good={r.changed && !r.problem}>{r.to}</td><td><small>{r.problem}</small></td></tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <small>Add or drop the files you want to rename. Nothing changes until you press Rename.</small>
  {/if}
</div>
