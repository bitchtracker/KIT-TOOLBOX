<script lang="ts">
  import { ask } from "@tauri-apps/plugin-dialog";
  import ToolHeader from "../../ToolHeader.svelte";
  import { fmtBytes } from "../../../lib/media";
  import { recycle, recycleBinEnabled } from "../../../lib/backend";
  import { toast } from "../../../lib/state.svelte";
  import {
    dirSize, findLeftoverCandidates, installedApps, leftoverFolders, uninstallLaunch, type InstalledApp, type LeftoverMatch,
  } from "../../../lib/system";

  let apps = $state<InstalledApp[]>([]);
  let loading = $state(true);
  let query = $state("");
  let error = $state("");
  let busy = $state("");

  let target = $state<InstalledApp | null>(null);
  let matches = $state<LeftoverMatch[]>([]);
  let sizes = $state<Record<string, number>>({});
  let scanning = $state(false);
  let binOn = $state(true);
  let scannedFor = $state("");

  async function load() {
    loading = true;
    error = "";
    try {
      apps = await installedApps();
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    load();
  });

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter((a) => `${a.name} ${a.publisher} ${a.version}`.toLowerCase().includes(q));
  });

  async function uninstall(a: InstalledApp) {
    const ok = await ask(`Start the uninstaller for “${a.name}”?\n\nWindows or the app's own uninstaller will open and may ask for permission or more questions. Kit does not remove anything itself here.`, {
      title: "Uninstall App",
      kind: "warning",
    });
    if (!ok) return;
    busy = a.id;
    error = "";
    try {
      await uninstallLaunch(a.hive, a.key);
      toast("Uninstaller started — finish it, then scan for leftovers");
      target = a;
      matches = [];
      scannedFor = "";
    } catch (e) {
      error = String(e);
    } finally {
      busy = "";
    }
  }

  function scanTarget() {
    if (target) scanLeftovers(target);
  }
  async function scanLeftovers(a: InstalledApp) {
    scanning = true;
    error = "";
    target = a;
    matches = [];
    sizes = {};
    try {
      const all = await leftoverFolders();
      const found = findLeftoverCandidates(a.name, all);
      matches = found;
      scannedFor = a.name;
      binOn = await recycleBinEnabled(found[0]?.path ?? all[0]?.path ?? "C:\\").catch(() => true);
      const s: Record<string, number> = {};
      await Promise.all(
        found.map((m) =>
          dirSize(m.path)
            .then((n) => (s[m.path] = n))
            .catch(() => {}),
        ),
      );
      sizes = s;
    } catch (e) {
      error = String(e);
    } finally {
      scanning = false;
    }
  }

  async function recycleOne(m: LeftoverMatch) {
    const size = sizes[m.path] ? ` (${fmtBytes(sizes[m.path])})` : "";
    const ok = await ask(`Move “${m.name}”${size} from ${m.root} to the Recycle Bin?`, { title: "Remove leftover", kind: "warning" });
    if (!ok) return;
    try {
      await recycle([m.path]);
      matches = matches.filter((x) => x.path !== m.path);
      toast(`Moved ${m.name} to the Recycle Bin`);
    } catch (e) {
      error = String(e);
    }
  }
  async function recycleAll() {
    const paths = matches.map((m) => m.path);
    if (!paths.length) return;
    const ok = await ask(`Move all ${paths.length} matching folder${paths.length === 1 ? "" : "s"} to the Recycle Bin? Check the list first.`, {
      title: "Remove leftovers",
      kind: "warning",
    });
    if (!ok) return;
    try {
      await recycle(paths);
      matches = [];
      toast("Leftover folders moved to the Recycle Bin");
    } catch (e) {
      error = String(e);
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <div class="field grow" style="width: 320px"><input bind:value={query} placeholder="Search installed apps…" spellcheck="false" /></div>
      <button class="outline" onclick={load} disabled={loading}>{loading ? "Reading…" : "Refresh"}</button>
    </div>
    <small>{filtered.length} of {apps.length} apps</small>
  </div>
  {#if error}<p class="err">{error}</p>{/if}

  {#if target}
    <section class="panel stack" id="un-leftovers">
      <div class="between">
        <div>
          <b>Leftover scan for “{target.name}”</b>
          <div class="sub">{scannedFor === target.name ? `${matches.length} possible leftover folder${matches.length === 1 ? "" : "s"} in AppData, ProgramData and Program Files` : "Run the uninstaller first, then look for files it left behind."}</div>
        </div>
        <div class="flex">
          <button class="outline" id="un-scan" disabled={scanning} onclick={scanTarget}>{scanning ? "Scanning…" : "Scan for leftovers"}</button>
          {#if matches.length}<button class="outline" onclick={recycleAll}>Move all to Recycle Bin</button>{/if}
          <button class="outline" onclick={() => (target = null)}>Close</button>
        </div>
      </div>
      {#each matches as m (m.path)}
        <div class="line">
          <div class="grow" style="min-width: 0">
            <b>{m.name}</b> <small>· {m.root}</small>
            <div class="sub cut mono" title={m.path}>{m.path}</div>
          </div>
          <small>{sizes[m.path] != null ? fmtBytes(sizes[m.path]) : "…"}</small>
          <button class="outline" onclick={() => recycleOne(m)}>Move to Recycle Bin</button>
        </div>
      {:else}
        {#if scannedFor === target.name && !scanning}<small>No folders with a similar name were found. The app may not have left anything behind (or it kept data under another name).</small>{/if}
      {/each}
      {#if matches.length}<small class="warn">Only remove folders you recognise as belonging to {target.name}. They go to the {binOn ? "Recycle Bin" : "review folder — the Recycle Bin is off for this drive"}; nothing is deleted immediately.</small>{/if}
    </section>
  {/if}

  <section class="panel stack">
    {#each filtered as a (a.id)}
      <div class="line" data-app-id={a.id} style="align-items: flex-start">
        <div class="grow" style="min-width: 0">
          <b>{a.name}</b> {#if a.version}<small>· {a.version}</small>{/if}
          <div class="sub">{a.publisher || "Unknown publisher"}{a.size_kb ? ` · ${fmtBytes(a.size_kb * 1024)}` : ""}{a.install_location ? ` · ${a.install_location}` : ""}</div>
        </div>
        <div class="flex" style="flex: none">
          <button class="outline" onclick={() => scanLeftovers(a)} disabled={scanning}>Leftovers</button>
          <button class="outline" data-uninstall={a.name} disabled={busy === a.id} onclick={() => uninstall(a)}>{busy === a.id ? "Starting…" : "Uninstall…"}</button>
        </div>
      </div>
    {:else}
      {#if !loading}<small>No installed apps match.</small>{/if}
    {/each}
  </section>
  <small>Reads the list Windows keeps in the registry (Control Panel → Programs). “Uninstall” starts the app's own uninstaller; Kit never removes program files itself. “Leftovers” only suggests folders whose names match the app — you confirm each one, and they go to the Recycle Bin{binOn ? "" : " (or review folder when the Recycle Bin is off)"}.</small>
</div>
