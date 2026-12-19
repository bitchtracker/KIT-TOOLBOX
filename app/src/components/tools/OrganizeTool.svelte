<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, defaultOutputRoot, dirName, extOf, listDir, movePath, readText, reveal, uniquePath, type DirEntry } from "../../lib/backend";
  import { AUDIO_EXT, IMAGE_EXT, VIDEO_EXT } from "../../lib/media";
  import { toast } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";

  let folder = $state("");
  let mode = $state<"type" | "site" | "month">("type");
  let entries = $state<(DirEntry & { site: string })[]>([]);
  let loading = $state(false);
  let busy = $state(false);
  let undo = $state<{ from: string; to: string }[]>([]);

  const TYPES: [string, string[]][] = [
    ["Images", [...IMAGE_EXT, "svg", "ico", "psd", "raw", "cr2", "nef", "arw", "dng"]],
    ["Videos", VIDEO_EXT],
    ["Music", AUDIO_EXT],
    ["Documents", ["pdf", "doc", "docx", "odt", "rtf", "txt", "md", "xls", "xlsx", "ods", "csv", "ppt", "pptx", "odp", "epub", "pages", "numbers", "key"]],
    ["Archives", ["zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz", "zst", "iso", "cab"]],
    ["Programs", ["exe", "msi", "msix", "appx", "bat", "cmd", "ps1", "jar", "apk", "reg"]],
    ["Fonts", ["ttf", "otf", "woff", "woff2"]],
    ["Code", ["json", "xml", "html", "htm", "css", "js", "ts", "py", "sql", "yml", "yaml", "toml", "ini", "log"]],
    ["Torrents", ["torrent", "nzb"]],
  ];
  const SKIP = /\.(crdownload|part|partial|download|tmp|opdownload)$|^desktop\.ini$|^~\$|^\.kit-/i;

  /** Website a file came from, from the Zone.Identifier that browsers attach to downloads. */
  async function siteOf(path: string): Promise<string> {
    try {
      const z = await readText(`${path}:Zone.Identifier`);
      const get = (k: string) => new RegExp(`^${k}=(.+)$`, "mi").exec(z)?.[1]?.trim() ?? "";
      const host = (u: string) => {
        try {
          const h = new URL(u).hostname.replace(/^www\./, "");
          return h === "about" || !h ? "" : h;
        } catch {
          return "";
        }
      };
      // Prefer the page you were on (Referrer) over the CDN that served the file.
      return host(get("ReferrerUrl")) || host(get("HostUrl"));
    } catch {
      return "";
    }
  }

  async function load(keepUndo = false) {
    if (!folder) return;
    loading = true;
    if (!keepUndo) undo = [];
    try {
      const list = (await listDir(folder)).filter((e) => !e.is_dir && !SKIP.test(e.name));
      entries = await Promise.all(list.map(async (e) => ({ ...e, site: await siteOf(e.path) })));
    } catch (e) {
      entries = [];
      toast(String(e));
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    if (!folder) defaultOutputRoot().then((p) => { folder = dirName(p); load(); });
  });

  $effect(() => onDrop(async (paths) => {
    for (const p of paths) if (await listDir(p).then(() => true, () => false)) { folder = p; load(); return; }
  }));

  const target = (e: (typeof entries)[number]) => {
    if (mode === "type") return TYPES.find(([, ex]) => ex.includes(extOf(e.name)))?.[0] ?? "Other";
    if (mode === "site") return e.site ? e.site.replace(/[\\/:*?"<>|]/g, "_") : "Unknown source";
    const d = new Date(e.modified);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  };
  const plan = $derived(entries.map((e) => ({ e, dest: target(e) })));
  const summary = $derived(Object.entries(plan.reduce<Record<string, number>>((a, p) => ((a[p.dest] = (a[p.dest] ?? 0) + 1), a), {})).sort((a, b) => b[1] - a[1]));
  const withSite = $derived(entries.filter((e) => e.site).length);

  async function pick() {
    const sel = await open({ directory: true, defaultPath: folder });
    if (typeof sel === "string") { folder = sel; load(); }
  }
  async function apply() {
    busy = true;
    const done: { from: string; to: string }[] = [];
    let error = "";
    const folderCount = summary.length;
    try {
      for (const p of plan) {
        try {
          const to = await uniquePath(`${folder}\\${p.dest}`, p.e.name);
          await movePath(p.e.path, to);
          done.push({ from: p.e.path, to });
        } catch (e) {
          error ||= String(e);
        }
      }
      undo = done;
      entries = [];
      toast(error ? `Moved ${done.length}; problem: ${error}` : `Moved ${done.length} files into ${folderCount} folders`);
    } finally {
      busy = false;
    }
  }
  async function revert() {
    busy = true;
    let n = 0;
    const left: { from: string; to: string }[] = [];
    try {
      for (const u of undo) {
        try { await movePath(u.to, u.from); n++; } catch { left.push(u); }
      }
    } finally {
      undo = left;
      busy = false;
      toast(left.length ? `Moved ${n} files back; ${left.length} could not be moved back` : `Moved ${n} files back`);
      void load(true);
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button onclick={pick}><Icon name="folder" />Choose folder</button>
      <span class="cut mono" title={folder}>{folder}</span>
    </div>
    <div class="flex">
      {#if undo.length}<button id="org-undo" disabled={busy} onclick={revert}>Undo</button><button onclick={() => reveal(folder)}>Open folder</button>{/if}
      <button id="org-apply" class="primary" disabled={busy || loading || !plan.length} onclick={apply}>Organize {plan.length} files</button>
    </div>
  </div>
  <div class="seg">
    <button class:on={mode === "type"} onclick={() => (mode = "type")}>By type</button>
    <button class:on={mode === "site"} onclick={() => (mode = "site")}>By website</button>
    <button class:on={mode === "month"} onclick={() => (mode = "month")}>By month</button>
  </div>
  {#if mode === "site"}<small>Uses the source address Windows saves with each download. {withSite} of {entries.length} files have one.</small>{/if}
  {#if loading}
    <small>Reading folder…</small>
  {:else if plan.length}
    <div class="inline-opts" id="org-summary">{#each summary as [d, n]}<span><Icon name="folder" size={13} /> {d} <b>{n}</b></span>{/each}</div>
    <table class="data">
      <thead><tr><th>File</th><th>Moves to</th>{#if mode !== "site"}<th>Source</th>{/if}</tr></thead>
      <tbody>{#each plan as p}<tr><td class="mono">{p.e.name}</td><td>{p.dest}\</td>{#if mode !== "site"}<td><small>{p.e.site}</small></td>{/if}</tr>{/each}</tbody>
    </table>
    <small>Only files directly in this folder are moved; existing subfolders stay as they are. Unfinished downloads are skipped.</small>
  {:else if !undo.length}
    <small>No loose files in this folder.</small>
  {/if}
</div>
