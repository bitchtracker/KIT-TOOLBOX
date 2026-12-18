<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import JobView from "../JobView.svelte";
  import { baseName, expandPaths, extOf, runCapture, stemOf, tempDir, type FileEntry } from "../../lib/backend";
  import { jobs, startJob } from "../../lib/jobs.svelte";
  import { AUDIO_EXT, fmtBytes, lastLines } from "../../lib/media";
  import { loadImagePath } from "../../lib/imaging";
  import { toast, toolState } from "../../lib/state.svelte";
  import { onDrop } from "../../lib/toolkit";
  import type { InFile, ToolDef } from "../../lib/types";

  let { tool }: { tool: ToolDef } = $props();
  const st = toolState(tool);
  const job = $derived(st.jobId ? jobs.find((j) => j.id === st.jobId) : undefined);

  // ffmpeg metadata keys (ffmpeg maps them to ID3 / MP4 atoms / Vorbis comments per container)
  const FIELDS = [
    { key: "title", label: "Title" }, { key: "artist", label: "Artist" }, { key: "album", label: "Album" },
    { key: "album_artist", label: "Album artist" }, { key: "date", label: "Year" }, { key: "track", label: "Track" },
    { key: "disc", label: "Disc" }, { key: "genre", label: "Genre" }, { key: "composer", label: "Composer" }, { key: "comment", label: "Comment" },
  ];
  const COVER_OK = ["mp3", "m4a", "m4b", "flac", "mp4", "aac"];
  const EXTS = AUDIO_EXT.filter((e) => !["amr", "ac3", "alac"].includes(e));

  interface Item { file: FileEntry; tags: Record<string, string>; cover: string; hasCover: boolean }
  let items = $state<Item[]>([]);
  let sel = $state<Record<string, boolean>>({});
  let edits = $state<Record<string, string>>({}); // only fields the user changed
  let coverAction = $state<"keep" | "replace" | "remove">("keep");
  let newCover = $state("");
  let newCoverUrl = $state("");
  let loading = $state(false);

  const selected = $derived(items.filter((i) => sel[i.file.path]));
  /** Value shown for a field: the common value, or null when the selected files differ. */
  function common(key: string): string | null {
    const vals = new Set(selected.map((i) => i.tags[key] ?? ""));
    return vals.size === 1 ? [...vals][0] : null;
  }

  async function readTags(f: FileEntry): Promise<Item> {
    const r = await runCapture("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", f.path]);
    if (r.code !== 0) throw new Error(`${f.name}: ${lastLines(r.stderr) || "can't read"}`);
    const j = JSON.parse(r.stdout || "{}");
    const tags: Record<string, string> = {};
    // container tags, plus stream tags (Ogg/Opus keep Vorbis comments on the stream)
    const audio = (j.streams ?? []).find((s: any) => s.codec_type === "audio");
    for (const src of [audio?.tags ?? {}, j.format?.tags ?? {}]) {
      for (const [k, v] of Object.entries(src)) tags[k.toLowerCase()] = String(v);
    }
    if (!tags.date && tags.year) tags.date = tags.year;
    if (!tags.album_artist && tags["album artist"]) tags.album_artist = tags["album artist"];
    if (!tags.track && tags.tracknumber) tags.track = tags.tracknumber;
    if (!tags.disc && tags.discnumber) tags.disc = tags.discnumber;
    const coverStream = (j.streams ?? []).find((s: any) => s.disposition?.attached_pic);
    return { file: f, tags, cover: "", hasCover: !!coverStream };
  }

  async function add(paths: string[]) {
    loading = true;
    try {
      const entries = (await expandPaths(paths)).filter((e) => EXTS.includes(extOf(e.name)) && !items.some((i) => i.file.path === e.path));
      if (!entries.length) toast("No audio files there.");
      for (const e of entries) {
        try {
          const it = await readTags(e);
          items.push(it);
          sel[e.path] = true;
        } catch (err) {
          toast(String(err));
        }
      }
      if (items.length) void showCover(items.find((i) => sel[i.file.path]) ?? items[0]);
    } finally {
      loading = false;
    }
  }

  let coverPreview = $state("");
  async function showCover(it: Item) {
    coverPreview = "";
    if (!it.hasCover) return;
    const out = `${await tempDir()}\\cover-${Date.now()}.jpg`;
    const r = await runCapture("ffmpeg", ["-v", "error", "-y", "-i", it.file.path, "-an", "-map", "0:v:0", "-frames:v", "1", "-update", "1", out]);
    if (r.code === 0) coverPreview = (await loadImagePath(out)).src;
  }

  async function addFiles() {
    const p = await open({ multiple: true, filters: [{ name: "Audio", extensions: EXTS }] });
    if (p) await add(Array.isArray(p) ? p : [p]);
  }
  $effect(() => onDrop((paths) => add(paths)));

  async function pickCover() {
    const p = await open({ multiple: false, filters: [{ name: "Image", extensions: ["jpg", "jpeg", "png"] }] });
    if (typeof p !== "string") return;
    newCover = p;
    newCoverUrl = (await loadImagePath(p)).src;
    coverAction = "replace";
  }

  function setField(key: string, value: string) {
    edits[key] = value;
  }

  const changes = $derived(Object.keys(edits).length + (coverAction !== "keep" ? 1 : 0));

  function save() {
    if (!selected.length || !changes) return;
    const snapshot = { edits: { ...edits }, coverAction, newCover };
    const runner: ToolDef = {
      ...tool,
      kind: "file",
      batch: "each",
      async runEach(f: InFile, ctx) {
        const ext = extOf(f.name);
        const canCover = COVER_OK.includes(ext);
        const out = await ctx.out(f.name);
        const meta: string[] = [];
        for (const [k, v] of Object.entries(snapshot.edits)) meta.push("-metadata", `${k}=${v.trim()}`);
        const it = items.find((i) => i.file.path === f.path);
        let args: string[];
        if (snapshot.coverAction === "replace" && canCover) {
          // keep audio + tags, swap the picture
          args = ["-i", f.path, "-i", snapshot.newCover, "-map", "0:a", "-map", "1:v", "-c", "copy", "-disposition:v:0", "attached_pic",
            "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)", ...(ext === "mp3" ? ["-id3v2_version", "3"] : [])];
        } else if (snapshot.coverAction === "remove" || (snapshot.coverAction === "replace" && !canCover)) {
          args = ["-i", f.path, "-map", "0:a", "-c", "copy"];
          if (snapshot.coverAction === "replace") ctx.note(`${f.name}: ${ext.toUpperCase()} files can't hold a cover picture here; tags were still saved.`);
        } else {
          args = ["-i", f.path, "-map", "0", "-c", "copy", ...(it?.hasCover ? ["-disposition:v:0", "attached_pic"] : []), ...(ext === "mp3" ? ["-id3v2_version", "3"] : [])];
        }
        await ctx.ffmpeg([...args, "-map_metadata", "0", ...meta, out]);
        ctx.addOutput(out);
      },
    };
    const files: InFile[] = selected.map((i) => ({ path: i.file.path, name: i.file.name, size: i.file.size }));
    st.jobId = startJob(runner, files, {}).id;
  }

  function reset() {
    st.jobId = "";
    edits = {};
    coverAction = "keep";
    newCover = "";
    newCoverUrl = "";
  }
</script>

<ToolHeader />
{#if job}
  <JobView {job} onNew={reset} />
{:else}
  <div class="scroll pad" id="tag-root">
    {#if !items.length}
      <button class="drop" onclick={addFiles}>
        <Icon name="music" size={28} />
        <strong>{loading ? "Reading tags…" : "Drop audio files here or click to choose"}</strong>
        <small>MP3, M4A, FLAC, OGG, Opus, WAV… Edits are saved as new copies in your output folder.</small>
      </button>
    {:else}
      <div class="work">
        <section class="stack">
          <div class="flex">
            <strong class="grow">{selected.length} of {items.length} selected</strong>
            <button onclick={() => items.forEach((i) => (sel[i.file.path] = true))}>All</button>
            <button onclick={addFiles}><Icon name="file" />Add</button>
          </div>
          <ul class="files" id="tag-files">
            {#each items as it (it.file.path)}
              <li>
                <label>
                  <input type="checkbox" bind:checked={sel[it.file.path]} onchange={() => sel[it.file.path] && showCover(it)} />
                  <span class="grow cut" title={it.file.path}>{it.file.name}</span>
                  <small>{it.tags.artist ?? ""}{it.tags.title ? ` – ${it.tags.title}` : ""}</small>
                  <small>{fmtBytes(it.file.size)}</small>
                </label>
              </li>
            {/each}
          </ul>
        </section>
        <section class="panel options">
          <h2>Tags {selected.length > 1 ? `for ${selected.length} files` : ""}</h2>
          {#each FIELDS as fld}
            {@const c = common(fld.key)}
            <label class="row">
              <span>{fld.label}</span>
              <input id={`tag-${fld.key}`} value={edits[fld.key] ?? c ?? ""} placeholder={c === null ? "(different – leave to keep)" : ""}
                class:changed={fld.key in edits} oninput={(e) => setField(fld.key, (e.target as HTMLInputElement).value)} spellcheck="false" />
            </label>
          {/each}
          <div class="cover">
            {#if coverAction === "replace" && newCoverUrl}<img src={newCoverUrl} alt="new cover" />
            {:else if coverAction !== "remove" && coverPreview}<img src={coverPreview} alt="cover" />
            {:else}<div class="nocover"><Icon name="music" size={22} /></div>{/if}
            <div class="stack">
              <small>Cover picture</small>
              <div class="flex">
                <button onclick={pickCover}>Choose…</button>
                <button class:on={coverAction === "remove"} onclick={() => (coverAction = coverAction === "remove" ? "keep" : "remove")}>Remove</button>
                {#if coverAction !== "keep"}<button onclick={() => { coverAction = "keep"; newCover = ""; newCoverUrl = ""; }}>Undo</button>{/if}
              </div>
            </div>
          </div>
        </section>
      </div>
    {/if}
  </div>
  {#if items.length}
    <footer>
      <div class="flex grow"><Icon name="music" /><span>{changes ? `${changes} change${changes === 1 ? "" : "s"}` : "No changes yet"}</span></div>
      <button onclick={() => { items = []; sel = {}; edits = {}; coverAction = "keep"; }}>Clear</button>
      <button class="primary" id="tag-save" disabled={!selected.length || !changes} onclick={save}>Save copies <Icon name="play" size={13} /></button>
    </footer>
  {/if}
{/if}

<style>
  .drop {
    width: 100%;
    min-height: 260px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 1px dashed var(--line);
    background: none;
  }
  .files {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 60vh;
    overflow: auto;
  }
  .files label {
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 6px 4px;
    border-bottom: 1px solid var(--line);
  }
  .files input[type="checkbox"] {
    flex: none;
  }
  .row {
    display: grid;
    grid-template-columns: 110px 1fr;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }
  .changed {
    border-color: var(--accent);
  }
  .cover {
    display: flex;
    gap: 12px;
    align-items: center;
    margin-top: 10px;
  }
  .cover img,
  .nocover {
    width: 84px;
    height: 84px;
    object-fit: cover;
    border-radius: 6px;
    border: 1px solid var(--line);
    display: grid;
    place-items: center;
  }
</style>
