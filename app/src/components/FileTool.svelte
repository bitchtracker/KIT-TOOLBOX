<script lang="ts">
  import { hit, kbTip } from "../lib/keys.svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "./Icon.svelte";
  import ToolHeader from "./ToolHeader.svelte";
  import Options from "./Options.svelte";
  import JobView from "./JobView.svelte";
  import { expandPaths } from "../lib/backend";
  import { jobs, startJob } from "../lib/jobs.svelte";
  import { fmtBytes, fmtTime, probe, VIDEO_EXT, AUDIO_EXT } from "../lib/media";
  import { addFiles, rememberOptions, saveSettings, settings, toast, toolState } from "../lib/state.svelte";
  import type { ToolDef } from "../lib/types";
  import { midcut } from "../lib/tooltips";

  let { tool }: { tool: ToolDef } = $props();
  const st = toolState(tool);
  const job = $derived(st.jobId ? jobs.find((j) => j.id === st.jobId) : undefined);

  const minFiles = $derived(tool.minFiles ?? 1);
  const problem = $derived(
    st.files.length < minFiles
      ? minFiles > 1 ? `Add at least ${minFiles} files.` : ""
      : (tool.validate?.(st.files, st.opts) ?? ""),
  );
  const anyType = $derived(tool.accept?.includes("*"));
  const acceptLabel = $derived(anyType ? "Any file" : (tool.accept ?? []).slice(0, 6).map((e) => e.toUpperCase()).join(", ") + ((tool.accept?.length ?? 0) > 6 ? " …" : ""));
  const today = new Date().toISOString().slice(0, 10);
  const inPlace = $derived(!!tool.inPlace?.(st.opts));

  // durations for media files, probed lazily
  let durations = $state<Record<string, string>>({});
  $effect(() => {
    for (const f of st.files) {
      const e = f.name.split(".").pop()?.toLowerCase() ?? "";
      if (!(f.path in durations) && (VIDEO_EXT.includes(e) || AUDIO_EXT.includes(e))) {
        durations[f.path] = "…";
        probe(f.path).then((p) => (durations[f.path] = fmtTime(p.duration))).catch(() => (durations[f.path] = "?"));
      }
    }
  });

  async function browse() {
    const sel = await open({
      multiple: true,
      filters: anyType ? undefined : [{ name: tool.name, extensions: tool.accept ?? [] }],
    });
    if (!sel) return;
    addFiles(tool, await expandPaths(Array.isArray(sel) ? sel : [sel]));
  }

  async function browseFolder() {
    const sel = await open({ directory: true, multiple: true });
    if (!sel) return;
    const entries = await expandPaths(Array.isArray(sel) ? sel : [sel]);
    if (!entries.length) toast("That folder is empty.");
    else addFiles(tool, entries);
  }

  async function changeFolder() {
    const dir = await open({ directory: true, defaultPath: settings.outputRoot });
    if (typeof dir === "string") {
      settings.outputRoot = dir;
      saveSettings();
    }
  }

  function move(i: number, d: number) {
    const j = i + d;
    if (j < 0 || j >= st.files.length) return;
    [st.files[i], st.files[j]] = [st.files[j], st.files[i]];
  }

  function start() {
    if (problem || !st.files.length) {
      if (problem) toast(problem);
      return;
    }
    rememberOptions(tool, st.opts);
    const j = startJob(tool, $state.snapshot(st.files), $state.snapshot(st.opts));
    st.jobId = j.id;
  }

  function newJob() {
    st.jobId = "";
    st.files = [];
  }

  function onKey(e: KeyboardEvent) {
    if (hit(e, "tool.start") && !job) start();
  }
</script>

<svelte:window onkeydown={onKey} />

<ToolHeader />
{#if job}
  <JobView {job} onNew={newJob} />
{:else}
  <div class="scroll pad">
    <div class="work">
      <section class="stack">
        <button class="drop" class:short={st.files.length > 0} onclick={browse}>
          <Icon name="up" />Drop files{tool.folders ? " or folders" : ""} here or click to browse<small>{acceptLabel}</small>
        </button>
        {#if tool.folders}
          <div class="flex"><button class="outline" id="add-folder" onclick={browseFolder}><Icon name="folder" />Add folder…</button></div>
        {/if}
        <div>
          <div class="between">
            <h2>Files <small>&ensp;{st.files.length}</small></h2>
            {#if st.files.length}<button onclick={() => (st.files = [])}>Clear all</button>{/if}
          </div>
          {#each st.files as f, i (f.path)}
            <div class="line">
              <Icon name={tool.cat === "PDF" ? "PDF" : tool.cat} />
              <span class="grow cut" title={f.path} use:midcut={f.name}></span>
              <small>{fmtBytes(f.size)}</small>
              {#if durations[f.path]}<small>{durations[f.path]}</small>{/if}
              {#if tool.ordered && st.files.length > 1}
                <button class="icon" aria-label="Move up" title="Move up" disabled={i === 0} onclick={() => move(i, -1)}><Icon name="arrowUp" /></button>
                <button class="icon" aria-label="Move down" title="Move down" disabled={i === st.files.length - 1} onclick={() => move(i, 1)}><Icon name="arrowDown" /></button>
              {/if}
              <button class="icon" aria-label="Remove file" title="Remove" onclick={() => st.files.splice(i, 1)}><Icon name="x" /></button>
            </div>
          {:else}
            <small>No files added{minFiles > 1 ? ` · needs at least ${minFiles}` : ""}</small>
          {/each}
          {#if tool.ordered && st.files.length > 1}<small class="hintline">Files are joined in this order.</small>{/if}
        </div>
        {#if tool.preview && st.files.length}
          <tool.preview files={st.files} opts={st.opts} />
        {/if}
      </section>
      <section class="panel options">
        <h2>Options</h2>
        {#if tool.options?.length}
          <Options options={tool.options} values={st.opts} />
        {:else}
          <small>No settings needed.</small>
        {/if}
        {#if tool.note}<small class="note">{tool.note}</small>{/if}
        {#if problem && st.files.length}<small class="problem">{problem}</small>{/if}
      </section>
    </div>
  </div>
  <footer>
    <div class="flex grow">
      {#if inPlace}
        <Icon name="alert" /><span class="cut" id="inplace-note">Originals will be overwritten · backup kept as NAME.ext_original</span>
      {:else}
        <Icon name="folder" /><span class="cut" title={settings.outputRoot}>{settings.outputRoot} › {today}</span>
        <button class="outline" onclick={changeFolder}>Change</button>
      {/if}
    </div>
    <button id="start" class="primary" title={kbTip("Start", "tool.start")} disabled={!st.files.length || !!problem} onclick={start}>Start <Icon name="play" size={13} /></button>
  </footer>
{/if}

<style>
  .note {
    border-top: 1px solid var(--edge);
    padding-top: var(--m);
  }
  .problem {
    color: var(--rose);
  }
  .hintline {
    display: block;
    margin-top: var(--s);
  }
</style>
