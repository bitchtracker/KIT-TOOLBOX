<script lang="ts">
  import NetworkBadge from "./NetworkBadge.svelte";
  import { openUrl } from "../lib/backend";
  import { checkAll, eng, installEngine, refreshList, rollbackEngine, statusOf, updatesOff, type EngineRow } from "../lib/engines.svelte";
  import { shortVersion, type CheckInterval, type UpdateMode } from "../lib/engineupdate";
  import { saveSettings, settings, toast } from "../lib/state.svelte";

  const prefs = settings.engineUpdates;
  const MODES: { v: UpdateMode; label: string; help: string }[] = [
    { v: "off", label: "Off", help: "Kit never asks the internet about engine versions." },
    { v: "notify", label: "Notify me", help: "Checks and asks before installing." },
    { v: "auto", label: "Install automatically", help: "Checks and installs (waits until no job is running); you still see the notification." },
  ];
  const INTERVALS: { v: CheckInterval; label: string }[] = [
    { v: "startup", label: "On startup" },
    { v: "daily", label: "Daily" },
    { v: "weekly", label: "Weekly" },
  ];

  $effect(() => {
    void refreshList().catch(() => {});
  });

  function setMode(v: UpdateMode) {
    prefs.mode = v;
    saveSettings();
    if (v !== "off") void checkAll(false);
  }
  function setInterval_(v: CheckInterval) {
    prefs.interval = v;
    saveSettings();
  }
  async function checkNow() {
    await checkAll(true);
    toast(eng.rows.some((r) => r.error) ? "Some checks failed. See the status column." : "Checked for updates");
  }

  const when = (ms: number | null) => {
    if (!ms) return "never";
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
    return new Date(ms).toLocaleDateString();
  };
  const statusText = (r: EngineRow) => {
    switch (statusOf(r)) {
      case "installing": return "Updating…";
      case "available": return `Update available: ${shortVersion(r.id, r.latest?.version)}`;
      case "uptodate": return "Up to date";
      case "error": return r.error;
      case "checking": return "Checking…";
      case "off": return "Updates are off";
      default: return updatesOff() ? "Updates are off" : "Not checked yet";
    }
  };
  const canUpdate = (r: EngineRow) => !updatesOff() && statusOf(r) === "available";
</script>

<section class="panel stack" id="engine-updates">
  <div class="between">
    <h2>Engine updates</h2>
    <NetworkBadge network="required" note="Asks GitHub and exiftool.org for new versions and downloads them when you allow it" />
  </div>
  <small>The free programs that do the actual work. Updated copies are kept in <code>%LOCALAPPDATA%\Kit\engines</code>; the copies installed with Kit are never changed and stay as the fallback.</small>

  <div class="stack-s" role="radiogroup" aria-label="Engine updates">
    {#each MODES as m (m.v)}
      <label class="mode" class:on={prefs.mode === m.v}>
        <input type="radio" name="engine-mode" value={m.v} checked={prefs.mode === m.v} onchange={() => setMode(m.v)} />
        <span><b>{m.label}</b><small class="block">{m.help}</small></span>
      </label>
    {/each}
  </div>

  <div class="between">
    <div class="flex">
      <label for="engine-interval">Check</label>
      <select id="engine-interval" value={prefs.interval} disabled={updatesOff()} onchange={(e) => setInterval_((e.currentTarget as HTMLSelectElement).value as CheckInterval)}>
        {#each INTERVALS as i (i.v)}<option value={i.v}>{i.label}</option>{/each}
      </select>
    </div>
    <button class="outline" id="engine-check-now" disabled={updatesOff() || eng.checking} title={updatesOff() ? "Turn updates on to check" : "Ask for new versions now"} onclick={checkNow}>{eng.checking ? "Checking…" : "Check now"}</button>
  </div>
  <small>Automatic checks happen at most once a day per engine; “Check now” always asks.</small>

  <div class="tablewrap">
    <table class="data" id="engine-table">
      <thead><tr><th>Engine</th><th>Installed</th><th>Latest</th><th>Source</th><th>Checked</th><th>Status</th><th></th></tr></thead>
      <tbody>
        {#each eng.rows as r (r.id)}
          {@const st = statusOf(r)}
          <tr data-engine={r.id} data-status={st}>
            <td><b>{r.name}</b></td>
            <td title={r.source === "updated" ? `Updated copy; bundled: ${r.bundled ?? "?"}` : "Installed with Kit"}>{shortVersion(r.id, r.installed)}<small class="block">{r.source === "updated" ? "updated" : "bundled"}</small></td>
            <td>{r.latest ? shortVersion(r.id, r.latest.version) : "—"}{#if r.latest && !r.latest.sha256}<small class="block warn" title="The publisher lists no checksum for this download">not checksum-verified</small>{/if}</td>
            <td><small class="cut">{r.latest?.source ?? "—"}</small></td>
            <td><small>{when(r.checkedAt)}</small></td>
            <td class:err={st === "error"} class:good={st === "uptodate"} class:warn={st === "available"}><small class="status" title={st === "error" ? r.error : ""}>{statusText(r)}</small></td>
            <td>
              <div class="acts">
              {#if canUpdate(r)}<button class="outline" data-act="update" disabled={!!eng.installing[r.id]} onclick={() => installEngine(r.id)}>Update</button>{/if}
              {#if r.source === "updated"}<button data-act="rollback" disabled={!!eng.installing[r.id]} title={r.previous === "bundled" ? "Back to the version installed with Kit" : `Back to ${shortVersion(r.id, r.previous)}`} onclick={() => rollbackEngine(r.id)}>Roll back</button>{/if}
              {#if r.latest}<button class="icon" aria-label="Release notes" title="Release notes" onclick={() => openUrl(r.latest!.notesUrl).catch(() => toast("Could not open the release notes"))}>↗</button>{/if}
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <small>Updates are checked against the publisher's checksum where one is published, tested (FFmpeg must still have every encoder and filter Kit uses) and only then switched on, never while a job is using that engine. Roll back returns to the previous version.</small>
</section>

<style>
  .mode {
    display: flex;
    align-items: flex-start;
    gap: var(--m);
    padding: var(--s) var(--m);
    border: 1px solid var(--line);
    border-radius: var(--r);
    background: var(--base);
    cursor: pointer;
  }
  .mode.on {
    border-color: var(--accent);
    background: var(--active);
  }
  .mode input {
    margin-top: 3px;
  }
  .mode b {
    font-weight: 600;
  }
  .block {
    display: block;
  }
  .tablewrap {
    overflow-x: auto;
  }
  table {
    min-width: 640px;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    justify-content: flex-end;
    align-items: center;
  }
  .acts button {
    height: 28px;
    font-size: var(--sm);
    min-width: 0;
  }
  .acts .icon {
    width: 28px;
  }
  .status {
    white-space: normal;
  }
  code {
    font: 12px var(--mono);
  }
</style>
