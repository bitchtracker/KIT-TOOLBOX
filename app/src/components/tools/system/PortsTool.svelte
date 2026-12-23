<script lang="ts">
  import { untrack } from "svelte";
  import { ask } from "@tauri-apps/plugin-dialog";
  import ToolHeader from "../../ToolHeader.svelte";
  import { settings, saveSettings, toast } from "../../../lib/state.svelte";
  import { copyText } from "../../../lib/toolkit";
  import { reveal } from "../../../lib/backend";
  import { portsAlive, portsClose, portsList, portsTerminate, portsTerminateElevated, type PortRow } from "../../../lib/system";
  import { endpoint, filterRows, isCritical, remoteText, rowKey, rowText, sortRows, type PortFilters } from "../../../lib/ports";

  const saved = (settings.toolOptions["ports-processes"] ?? {}) as Partial<PortFilters & { auto: boolean }>;
  let filters = $state<PortFilters>({ listeningOnly: saved.listeningOnly ?? true, proto: saved.proto ?? "all", hideSystem: saved.hideSystem ?? false });
  let auto = $state(saved.auto ?? false);
  let query = $state("");
  let rows = $state<PortRow[]>([]);
  let loading = $state(false);
  let error = $state("");
  let busyPid = $state(0);

  $effect(() => {
    const opts = { ...filters, auto };
    untrack(() => {
      settings.toolOptions["ports-processes"] = opts;
      saveSettings();
    });
  });

  async function load() {
    loading = true;
    try {
      rows = await portsList();
      error = "";
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    untrack(load);
  });
  // auto-refresh every 2 s; the effect cleanup stops it when the tool closes
  $effect(() => {
    if (!auto) return;
    const t = setInterval(() => !loading && !busyPid && load(), 2000);
    return () => clearInterval(t);
  });

  const shown = $derived(sortRows(filterRows(rows, query, filters)));

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function goneWithin(pid: number, ms: number) {
    for (let t = 0; t < ms; t += 250) {
      if (!(await portsAlive(pid))) return true;
      await sleep(250);
    }
    return !(await portsAlive(pid));
  }

  async function kill(r: PortRow) {
    const who = `${r.name || "Unknown process"}\nPID ${r.pid}\n${r.path || "(path not readable)"}`;
    if (!(await ask(`End this process?\n\n${who}\n\nKit first asks it to close normally, so it can save its work.`, { title: "End process", kind: "warning", okLabel: "Close it", cancelLabel: "Cancel" }))) return;
    busyPid = r.pid;
    error = "";
    try {
      const asked = await portsClose(r.pid, r.name || undefined);
      let gone = asked > 0 && (await goneWithin(r.pid, 4000));
      if (!gone) {
        const msg = asked > 0 ? "didn't close after being asked to." : "has no window to close, so it can't be asked to quit.";
        if (!(await ask(`${r.name} (PID ${r.pid}) ${msg}\n\nForce it to end now? Unsaved work in it will be lost.`, { title: "Force end", kind: "warning", okLabel: "Force end", cancelLabel: "Leave it" }))) return;
        try {
          await portsTerminate(r.pid, r.name || undefined);
        } catch (e) {
          if (String(e) !== "access denied") throw e;
          if (!(await ask(`Windows denied access to ${r.name} (PID ${r.pid}); it runs as another user or with administrator rights.\n\nEnd just this process with administrator rights? Windows will ask for permission once.`, { title: "Needs administrator", kind: "warning", okLabel: "Continue", cancelLabel: "Cancel" }))) return;
          try {
            await portsTerminateElevated(r.pid, r.name || undefined);
          } catch (e2) {
            if (String(e2) === "cancelled") return toast("Cancelled — nothing was changed");
            throw e2;
          }
        }
        gone = await goneWithin(r.pid, 3000);
      }
      await load();
      // read back: the PID must be gone and its endpoints with it
      const still = rows.filter((x) => x.pid === r.pid);
      if (gone && !still.length) toast(`${r.name} (PID ${r.pid}) ended — port ${r.local_port} is free`);
      else if (gone) toast(`${r.name} ended; Windows still lists ${still.length} endpoint(s) for PID ${r.pid}, refresh in a moment`);
      else error = `${r.name} (PID ${r.pid}) is still running.`;
    } catch (e) {
      error = String(e);
    } finally {
      busyPid = 0;
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <div class="line between" style="flex-wrap: wrap; gap: var(--m)">
      <input id="pp-search" class="grow ctl-input" style="min-width: 220px" placeholder="Port, process name or PID — e.g. 3000, node, pid 1234" bind:value={query} />
      <button class="primary" id="pp-refresh" onclick={load} disabled={loading}>{loading ? "Reading…" : "Refresh"}</button>
    </div>
    <div class="line" style="flex-wrap: wrap; gap: var(--m)">
      <div class="seg" id="pp-proto">
        {#each [["all", "All"], ["tcp", "TCP"], ["udp", "UDP"]] as [v, l]}
          <button class:on={filters.proto === v} data-proto={v} onclick={() => (filters.proto = v as PortFilters["proto"])}>{l}</button>
        {/each}
      </div>
      <label class="flex"><button role="switch" class="switch" id="pp-listening" aria-label="Listening only" aria-checked={filters.listeningOnly} onclick={() => (filters.listeningOnly = !filters.listeningOnly)}></button> Listening only</label>
      <label class="flex"><button role="switch" class="switch" id="pp-hidesys" aria-label="Hide system processes" aria-checked={filters.hideSystem} onclick={() => (filters.hideSystem = !filters.hideSystem)}></button> Hide system</label>
      <label class="flex"><button role="switch" class="switch" id="pp-auto" aria-label="Auto-refresh" aria-checked={auto} onclick={() => (auto = !auto)}></button> Auto-refresh (2 s)</label>
      <small class="grow" style="text-align: right" id="pp-count">{shown.length} of {rows.length}</small>
    </div>
    {#if error}<p class="err" id="pp-error">{error}</p>{/if}
  </section>

  <section class="panel">
    <div class="pp-wrap">
      <table class="pp" id="pp-table">
        <thead>
          <tr><th>Proto</th><th>Local</th><th>Remote</th><th>State</th><th>PID</th><th>Process</th><th>User</th><th>Services</th><th></th></tr>
        </thead>
        <tbody>
          {#each shown as r, i (rowKey(r) + "#" + i)}
            <tr data-pid={r.pid} data-port={r.local_port} data-proto={r.proto}>
              <td>{r.proto}</td>
              <td class="mono">{endpoint(r.local_addr, r.local_port, r.proto)}</td>
              <td class="mono">{remoteText(r)}</td>
              <td>{r.state || "—"}</td>
              <td class="mono">{r.pid}</td>
              <td class="pp-name" title={r.path || "Path not readable without administrator rights"}><b>{r.name || "?"}</b>{#if r.path}<div class="sub cut">{r.path}</div>{/if}</td>
              <td class="sub">{r.user || "—"}</td>
              <td class="sub pp-svc" title={r.services.join("\n")}>{r.services.length ? r.services.join(", ") : "—"}</td>
              <td><div class="pp-act">
                <button class="outline" data-act="copy" title="Copy row" onclick={() => copyText(rowText(r))}>Copy</button>
                {#if r.path}<button class="outline" data-act="reveal" title="Open file location" onclick={() => reveal(r.path).catch((e) => (error = String(e)))}>Folder</button>{/if}
                {#if isCritical(r.pid, r.name)}
                  <small class="sub" data-act="protected" title="Windows system process: ending it would crash Windows or log you out, so Kit doesn't offer it. Stop the service instead (Services column) if you need the port.">Protected</small>
                {:else}
                  <button class="outline" data-act="kill" disabled={busyPid === r.pid} onclick={() => kill(r)}>{busyPid === r.pid ? "Ending…" : "End"}</button>
                {/if}
              </div></td>
            </tr>
          {:else}
            <tr><td colspan="9"><small>{loading ? "Reading…" : "Nothing matches."}</small></td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  </section>
  <small>Data comes straight from Windows' connection tables. System processes (System, svchost, csrss, lsass, …) are marked Protected and can't be ended here. Ending a process first asks it to close; force-ending and administrator rights are only used if you confirm.</small>
</div>

<style>
  .pp-wrap { overflow: auto; max-height: 60vh; max-width: 100%; }
  .pp { border-collapse: collapse; width: 100%; font-size: 0.9em; }
  .pp th { position: sticky; top: 0; background: var(--base); text-align: left; font-weight: 600; }
  .pp th, .pp td { padding: 4px 8px; border-bottom: 1px solid var(--line); vertical-align: top; white-space: nowrap; }
  .pp-name { max-width: 240px; }
  .pp-name :global(.cut) { max-width: 240px; }
  .pp-svc { max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
  #pp-refresh { height: var(--ctl); font-size: var(--body); color: var(--bar); }
  .pp-act { display: flex; gap: 4px; align-items: center; }
</style>
