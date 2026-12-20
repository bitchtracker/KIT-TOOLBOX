<script lang="ts">
  import { ask } from "@tauri-apps/plugin-dialog";
  import ToolHeader from "../../ToolHeader.svelte";
  import { saveSettings, settings, toast } from "../../../lib/state.svelte";
  import {
    hostsBackupText,
    hostsBackups,
    hostsFlushDns,
    hostsRead,
    hostsRestore,
    hostsSave,
    type HostsBackup,
    type HostsFile,
    type HostsTest,
  } from "../../../lib/system";
  import { hasErrors, newEntry, parseHosts, serializeHosts, splitHosts, validateHosts, type HostsLine } from "../../../lib/hosts";

  const TOOL = "hosts-editor";
  // Debug builds only: CDP tests set window.__kitHostsTest = { path, backup_dir } to work on a temp file.
  const test = (): HostsTest | undefined => (import.meta.env.DEV ? (window as any).__kitHostsTest : undefined);

  let file = $state<HostsFile | null>(null);
  let lines = $state<HostsLine[]>([]);
  let raw = $state("");
  let mode = $state<"table" | "raw">(settings.toolOptions[TOOL]?.mode === "raw" ? "raw" : "table");
  let loading = $state(true);
  let busy = $state("");
  let error = $state("");
  let dns = $state("");
  let backups = $state<HostsBackup[]>([]);
  let preview = $state<{ name: string; text: string } | null>(null);

  const text = $derived(mode === "raw" ? raw : serializeHosts(lines));
  const dirty = $derived(file !== null && text !== file.text);
  const issues = $derived(validateHosts(mode === "raw" ? parseHosts(raw) : lines));
  const entries = $derived(lines.filter((l) => l.kind === "entry"));
  const issuesFor = (id: number) => issues.filter((i) => i.id === id);

  async function load() {
    loading = true;
    error = "";
    try {
      file = await hostsRead(test());
      lines = parseHosts(file.text);
      raw = file.text;
      backups = await hostsBackups(test());
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    load();
  });

  function setMode(m: "table" | "raw") {
    if (m === mode) return;
    // Switching keeps edits: table → text serialises, text → table re-parses.
    if (m === "raw") raw = serializeHosts(lines);
    else lines = parseHosts(raw);
    mode = m;
    settings.toolOptions[TOOL] = { ...(settings.toolOptions[TOOL] ?? {}), mode: m };
    saveSettings();
  }

  function add() {
    lines.push(newEntry("127.0.0.1", ""));
    setTimeout(() => document.querySelector<HTMLInputElement>("#hosts-table tr:last-child input.h-host")?.focus());
  }
  function remove(l: HostsLine) {
    lines = lines.filter((x) => x.id !== l.id);
  }

  async function flush() {
    busy = "flush";
    try {
      dns = `${await hostsFlushDns()} at ${new Date().toLocaleTimeString()}`;
      toast("DNS cache flushed");
    } catch (e) {
      dns = "";
      error = String(e);
    } finally {
      busy = "";
    }
  }

  async function afterWrite(msg: string) {
    toast(msg);
    await load();
    await flush();
  }

  async function save() {
    if (!file || hasErrors(issues)) return;
    const warns = issues.filter((i) => i.level === "warn").length;
    const okd = await ask(
      `Save the hosts file?\n\nA backup of the current file is made first, so you can restore it from the list.${file.elevated || file.test ? "" : "\nWindows will ask for administrator permission for this save only."}${warns ? `\n\n${warns} warning${warns === 1 ? "" : "s"} — check them before saving.` : ""}`,
      { title: "Save hosts file", kind: warns ? "warning" : "info" },
    );
    if (!okd) return;
    busy = "save";
    error = "";
    try {
      await hostsSave(text, file.encoding, file.eol, test());
      await afterWrite("Hosts file saved — backup made");
    } catch (e) {
      error = String(e);
    } finally {
      busy = "";
    }
  }

  async function restore(b: HostsBackup) {
    const okd = await ask(
      `Restore the backup from ${new Date(b.ts_ms).toLocaleString()}?\n\nThe current hosts file is backed up first${dirty ? " and your unsaved edits are discarded" : ""}.`,
      { title: "Restore hosts backup", kind: "warning" },
    );
    if (!okd) return;
    busy = "restore";
    error = "";
    try {
      await hostsRestore(b.name, test());
      preview = null;
      await afterWrite("Backup restored — the previous state was backed up");
    } catch (e) {
      error = String(e);
    } finally {
      busy = "";
    }
  }

  async function showBackup(b: HostsBackup) {
    if (preview?.name === b.name) return (preview = null);
    try {
      preview = { name: b.name, text: await hostsBackupText(b.name, test()) };
    } catch (e) {
      error = String(e);
    }
  }

  const encLabel: Record<string, string> = { utf8: "UTF-8", utf8bom: "UTF-8 with BOM", utf16le: "UTF-16 LE", ansi: "ANSI" };
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <div class="bar">
      <div class="flex">
        <div class="seg" role="group" aria-label="View">
          <button id="hosts-mode-table" class:on={mode === "table"} onclick={() => setMode("table")}>Table</button>
          <button id="hosts-mode-raw" class:on={mode === "raw"} onclick={() => setMode("raw")}>Text</button>
        </div>
        {#if mode === "table"}<button class="outline" id="hosts-add" onclick={add} disabled={!file}>Add entry</button>{/if}
        <button class="outline" id="hosts-reload" onclick={load} disabled={loading || !!busy}>{dirty ? "Discard changes" : "Reload"}</button>
      </div>
      <div class="flex">
        <button class="outline" id="hosts-flush" onclick={flush} disabled={!!busy}>{busy === "flush" ? "Flushing…" : "Flush DNS"}</button>
        <button class="primary" id="hosts-save" onclick={save} disabled={!dirty || hasErrors(issues) || !!busy} data-dirty={dirty}>
          {busy === "save" ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
    {#if file}
      <small class="sub">
        <span class="mono">{file.path}</span> · {encLabel[file.encoding]} · {file.eol === "\n" ? "LF" : "CRLF"}
        {#if file.test}· <b class="warn">test file</b>{/if}
        {#if !file.elevated && !file.test}· saving asks for administrator permission once{/if}
      </small>
    {/if}
    {#if error}<p class="err" id="hosts-error" style="white-space: pre-wrap">{error}</p>{/if}
    {#if dns}<small class="ok" id="hosts-dns">✓ {dns}</small>{/if}
    {#if hasErrors(issues)}<small class="err">Fix the errors before saving.</small>{/if}
  </section>

  <section class="panel stack">
    {#if loading && !file}
      <small>Reading…</small>
    {:else if mode === "raw"}
      <textarea id="hosts-raw" class="mono" spellcheck="false" rows="18" bind:value={raw}></textarea>
      {#if issues.length}
        <ul class="issues" id="hosts-issues">
          {#each issues as i}<li class={i.level === "error" ? "err" : "warn"}>{i.msg}</li>{/each}
        </ul>
      {/if}
    {:else}
      <div class="tablewrap">
        <table id="hosts-table">
          <thead><tr><th>On</th><th>IP address</th><th>Hostname(s)</th><th>Comment</th><th></th></tr></thead>
          <tbody>
            {#each entries as l (l.id)}
              {@const iss = issuesFor(l.id)}
              <tr data-hosts-id={l.id} class:off={!l.enabled}>
                <td>
                  <button role="switch" class="switch" aria-checked={l.enabled} aria-label="Enable entry" onclick={() => (l.enabled = !l.enabled)}></button>
                </td>
                <td><input class="mono h-ip" bind:value={l.ip} spellcheck="false" aria-label="IP address" /></td>
                <td>
                  <input
                    class="mono h-host"
                    value={l.hosts.join(" ")}
                    oninput={(e) => (l.hosts = splitHosts(e.currentTarget.value))}
                    spellcheck="false"
                    aria-label="Hostnames"
                    placeholder="example.local"
                  />
                  {#each iss as i}<div class="{i.level === 'error' ? 'err' : 'warn'} small" data-issue={i.level}>{i.msg}</div>{/each}
                </td>
                <td><input class="h-comment" bind:value={l.comment} aria-label="Comment" /></td>
                <td><button class="outline h-remove" title="Remove entry" onclick={() => remove(l)}>Remove</button></td>
              </tr>
            {:else}
              <tr><td colspan="5"><small>No entries. Comments and blank lines are kept as they are (see Text view).</small></td></tr>
            {/each}
          </tbody>
        </table>
      </div>
      <small class="sub">Comment lines and blank lines aren't shown here but are kept exactly as they are. Disabled entries are saved as <span class="mono">#</span> lines.</small>
    {/if}
  </section>

  <section class="panel stack" id="hosts-backups">
    <b>Backups <small>({backups.length}, newest first, last 10 kept)</small></b>
    {#each backups as b (b.name)}
      <div class="line" data-backup={b.name}>
        <div class="grow"><b>{new Date(b.ts_ms).toLocaleString()}</b> <small>· {b.size} bytes</small></div>
        <button class="outline" onclick={() => showBackup(b)}>{preview?.name === b.name ? "Hide" : "View"}</button>
        <button class="outline h-restore" onclick={() => restore(b)} disabled={!!busy}>Restore</button>
      </div>
      {#if preview?.name === b.name}<pre class="mono prev">{preview.text}</pre>{/if}
    {:else}
      <small>No backups yet — one is made automatically before every save.</small>
    {/each}
  </section>

  <small>
    The hosts file maps hostnames to IP addresses before DNS is asked. Saving makes a backup first, then flushes the DNS cache so changes apply
    right away (browsers may keep their own cache for a minute). If saving is blocked, Windows Security or another antivirus is protecting the
    file — allow the change in its Protection history.
  </small>
</div>

<style>
  .tablewrap {
    overflow: auto;
    max-height: 60vh;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  th {
    text-align: left;
    font-weight: 600;
    color: var(--muted);
    position: sticky;
    top: 0;
    background: var(--base);
  }
  th,
  td {
    padding: 4px 6px;
    border-bottom: 1px solid var(--line);
    vertical-align: top;
  }
  td input {
    width: 100%;
    min-width: 90px;
  }
  tr.off input {
    opacity: 0.55;
  }
  .ok {
    color: var(--mint);
  }
  .small {
    font-size: 12px;
    margin-top: 2px;
  }
  .issues {
    margin: 0;
    padding-left: 18px;
    font-size: 13px;
  }
  textarea {
    width: 100%;
    min-height: 300px;
    resize: vertical;
  }
  .prev {
    max-height: 240px;
    overflow: auto;
    white-space: pre;
    margin: 0;
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
  }
</style>
