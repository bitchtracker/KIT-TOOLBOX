<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../../Icon.svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import { baseName, expandPaths, extOf, listCaptureDevices, makeOutputDir, readFile, removeFile, reveal, runCapture, stemOf, tempDir, uniquePath, writeText } from "../../../lib/backend";
  import { AUDIO_EXT, VIDEO_EXT, fmtBytes, lastLines } from "../../../lib/media";
  import { settings, nav, saveSettings, toast } from "../../../lib/state.svelte";
  import { cloudProvider, keyName } from "../../../lib/ai";
  import { keys, refreshKey } from "../../../lib/aiclient.svelte";
  import { formatBytes, MODELS } from "../../../lib/aimodels";
  import { installedPath, refreshModels } from "../../../lib/aimodels.svelte";
  import { ENGINE_CPU, ENGINE_CUDA } from "../../../lib/aimodels/transcribe.models";
  import { elapsed, rec, startAudioRecording, stopRecording } from "../../../lib/recorder.svelte";
  import { watchRecording, type RecWatch } from "../../../lib/recordflow";
  import { handOff } from "../../../lib/handoff";
  import { CLOUD_TRANSCRIBERS, transcribeFile } from "../../../lib/transcriberun";
  import { FORMATS, LANGUAGES, languageName, render, segmentAt, shortStamp, type Format, type Segment, type Transcript } from "../../../lib/transcribe";
  import { copyText } from "../../../lib/toolkit";
  import { ctl, tr, type TranscribeItem as Item } from "../../../lib/transcribestore.svelte";

  const EXTS = [...AUDIO_EXT, "oga", "weba", ...VIDEO_EXT];
  const PLAYABLE: Record<string, string> = {
    mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
    m4a: "audio/mp4", m4b: "audio/mp4", aac: "audio/aac", weba: "audio/webm", webm: "video/webm", mp4: "video/mp4", m4v: "video/mp4",
  };
  const MAX_DIRECT_PREVIEW = 200 * 1024 * 1024;

  const whisperModels = MODELS.filter((m) => m.task === "transcribe" && m.id.startsWith("whisper-") && !m.id.startsWith("whisper-cpp"));
  const engineCpu = MODELS.find((m) => m.id === ENGINE_CPU)!;
  const engineCuda = MODELS.find((m) => m.id === ENGINE_CUDA)!;
  const saved = settings.toolOptions.transcribe ?? {};

  let model = $state<string>(typeof saved.model === "string" && whisperModels.some((m) => m.id === saved.model) ? saved.model : "whisper-base");
  let language = $state<string>(typeof saved.language === "string" ? saved.language : "auto");
  let translate = $state(saved.translate === true);
  let gpuPack = $state(saved.gpuPack === true);
  let formats = $state<Format[]>(Array.isArray(saved.formats) ? saved.formats.filter((f: unknown): f is Format => FORMATS.some((x) => x.id === f)) : ["txt", "srt"]);
  let cloudBase = "";

  let mics = $state<string[]>([]);
  let mic = $state("");
  let recording = $state(false);
  let watch = $state.raw<RecWatch>({ active: false, seen: false });
  let showRecord = $state(false);
  let now = $state(Date.now());

  const cloud = $derived(settings.ai.engines.transcribe === "cloud");
  const provider = $derived(cloudProvider(settings.ai.cloud.provider));
  const cloudSpec = $derived(CLOUD_TRANSCRIBERS[provider.id]);
  const cloudKey = $derived(!!keys[keyName.cloud(provider.id)]);
  const cur = $derived(tr.items[tr.sel] as Item | undefined);
  const selDef = $derived(whisperModels.find((m) => m.id === model)!);
  const need = $derived.by(() => {
    if (cloud) return 0;
    const eng = gpuPack && settings.ai.gpu === "auto" ? engineCuda : engineCpu;
    return (installedPath(eng.id) ? 0 : eng.bytes) + (installedPath(model) ? 0 : selDef.bytes);
  });
  const queued = $derived(tr.items.filter((i) => i.status === "queued" || i.status === "failed" || i.status === "cancelled").length);

  $effect(() => {
    const o = { model, language, translate, gpuPack, formats: [...formats] };
    untrack(() => {
      settings.toolOptions.transcribe = o;
      saveSettings();
    });
  });
  onMount(() => {
    void refreshModels();
    void refreshKey(keyName.cloud(settings.ai.cloud.provider));
    listCaptureDevices().then((d) => { mics = d; mic = d[0] ?? ""; }).catch(() => {});
    const t = setInterval(() => (now = Date.now()), 500);
    const drop = (e: Event) => void addPaths((e as CustomEvent<{ paths: string[] }>).detail.paths);
    window.addEventListener("kit-drop", drop);
    const w = window as unknown as { __kitTranscribe?: unknown };
    if (import.meta.env.DEV) w.__kitTranscribe = { setCloudBase: (u: string) => (cloudBase = u), items: () => $state.snapshot(tr.items), selected: () => tr.sel };
    return () => { clearInterval(t); window.removeEventListener("kit-drop", drop); revoke(); if (import.meta.env.DEV) delete w.__kitTranscribe; };
  });

  async function addPaths(paths: string[]) {
    const entries = await expandPaths(paths);
    let skipped = 0;
    for (const e of entries) {
      if (!EXTS.includes(extOf(e.path))) { skipped++; continue; }
      if (tr.items.some((i) => i.path === e.path)) continue;
      tr.items.push({ id: tr.nextId++, path: e.path, name: e.name, size: e.size, status: "queued", progress: 0, note: "", error: "", transcript: null, live: [], lang: "", rev: 0, saved: {} });
    }
    if (skipped) toast(`${skipped} file${skipped > 1 ? "s" : ""} skipped: not audio or video`);
    if (tr.items.length && !cur) tr.sel = 0;
  }
  async function pick() {
    try {
      const p = await open({ multiple: true, filters: [{ name: "Audio and video", extensions: EXTS }] });
      if (Array.isArray(p)) await addPaths(p);
      else if (typeof p === "string") await addPaths([p]);
    } catch (e) {
      toast(String(e));
    }
  }
  function remove(i: number) {
    if (tr.running && tr.items[i].status === "running") return;
    tr.items.splice(i, 1);
    if (tr.sel >= tr.items.length) tr.sel = Math.max(0, tr.items.length - 1);
  }

  // ---------------------------------------------------------------- recording (reuses Record Audio's recorder)
  async function startRec() {
    if (!mic) return toast("No microphone found.");
    if (rec.status !== "idle") return;
    recording = true;
    watch = { active: true, seen: false };
    startAudioRecording({ mic, format: "wav" }).catch((e) => {
      toast(String(e));
      if (!watch.seen) { recording = false; watch = { active: false, seen: false }; }
    });
  }
  $effect(() => {
    // the recorder sets its status only after a few async calls: idle before it has started is not "finished"
    const w = watchRecording(watch, rec.status);
    if (w.next !== watch) watch = w.next;
    if (w.finished) {
      recording = false;
      const out = rec.lastOutput;
      if (out) void addPaths([out]).then(() => { tr.sel = tr.items.findIndex((i) => i.path === out); showRecord = false; });
    }
  });

  // ---------------------------------------------------------------- run
  async function start() {
    if (tr.running) return;
    if (cloud && !cloudSpec) return toast(`${provider.name} has no speech-to-text service Kit can use.`);
    if (cloud && !cloudKey) return toast(`Add your ${provider.name} API key in Settings → AI first.`);
    tr.running = true;
    ctl.ac = new AbortController();
    const signal = ctl.ac.signal;
    try {
      for (const item of tr.items) {
        if (item.status === "done" || signal.aborted) continue;
        item.status = "running";
        item.error = "";
        item.progress = 0;
        item.live = [];
        tr.sel = tr.items.indexOf(item);
        try {
          const t = await transcribeFile(
            item.path,
            { engine: cloud ? "cloud" : "local", model, language, translate, gpuPack, gpu: settings.ai.gpu, cloud: settings.ai.cloud, cloudBase: cloudBase || undefined },
            { status: (s) => (tr.status = s), progress: (f) => (item.progress = f), segment: (s) => item.live.push(s), language: (c) => (item.lang = c) },
            signal,
          );
          item.transcript = t;
          item.lang = t.language || item.lang;
          item.progress = 1;
          if (!t.segments.length) item.note = "No speech was found in this file.";
          else if (formats.length) await save(item, formats);
          item.status = "done";
        } catch (e) {
          if (signal.aborted || (e as { code?: string }).code === "cancelled") item.status = "cancelled";
          else { item.status = "failed"; item.error = e instanceof Error ? e.message : String(e); }
        }
      }
    } finally {
      tr.running = false;
      tr.status = "";
      ctl.ac = null;
    }
  }
  const stop = () => ctl.ac?.abort();

  async function save(item: Item, fs: Format[]): Promise<string[]> {
    if (!item.transcript) return [];
    tr.outDir = await makeOutputDir(settings.outputRoot);
    const out: string[] = [];
    for (const f of fs) {
      const p = await uniquePath(tr.outDir, `${stemOf(item.name)}.${f}`);
      await writeText(p, render(f, item.transcript, item.name));
      item.saved[f] = { path: p, rev: item.rev };
      out.push(p);
    }
    return out;
  }
  async function saveNow() {
    if (!cur?.transcript) return;
    try {
      const out = await save(cur, formats.length ? formats : ["txt"]);
      toast(`Saved ${out.map(baseName).join(", ")}`);
    } catch (e) {
      toast(String(e));
    }
  }
  /** a file of `f` that matches the text as it is now (saved again after edits) */
  async function current(item: Item, f: Format): Promise<string> {
    const s = item.saved[f];
    if (s && s.rev === item.rev) return s.path;
    return (await save(item, [f]))[0];
  }

  async function burn() {
    if (!cur?.transcript) return;
    try {
      const srt = await current(cur, "srt");
      if (!(await handOff("burn-subtitles", [cur.path], { subs: srt }))) toast("Burn In Subtitles is not available.");
    } catch (e) { toast(String(e)); }
  }
  async function translateSubs() {
    if (!cur?.transcript) return;
    try {
      const srt = await current(cur, "srt");
      if (!(await handOff("translator", [srt]))) toast("The Translator tool is not available.");
    } catch (e) { toast(String(e)); }
  }
  async function summarize() {
    if (!cur?.transcript) return;
    try {
      const txt = await current(cur, "txt");
      if (!(await handOff("summarize", [txt]))) toast("The Summarize tool is not available.");
    } catch (e) { toast(String(e)); }
  }
  const isVideo = (i: Item) => VIDEO_EXT.includes(extOf(i.path));

  // ---------------------------------------------------------------- editor / player
  let media = $state<HTMLVideoElement | undefined>();
  let previewUrl = $state("");
  let previewNote = $state("");
  let current_t = $state(0);
  let playing = $state(false);
  let loadedFor = "";
  let gen = 0;
  const segs = $derived(cur?.transcript?.segments ?? cur?.live ?? []);
  const active = $derived(cur?.transcript ? segmentAt(cur.transcript.segments, current_t) : -1);

  function revoke() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
  }
  $effect(() => {
    const path = cur?.path ?? "";
    if (path === loadedFor) return;
    loadedFor = path;
    revoke();
    previewNote = "";
    current_t = 0;
    if (path) void loadPreview(path, cur!.size, ++gen);
  });
  async function loadPreview(path: string, size: number, my: number) {
    const ext = extOf(path);
    try {
      if (PLAYABLE[ext] && size <= MAX_DIRECT_PREVIEW) {
        const bytes = await readFile(path);
        if (my === gen) previewUrl = URL.createObjectURL(new Blob([bytes], { type: PLAYABLE[ext] }));
        return;
      }
      previewNote = "Preparing a preview…";
      const tmp = await uniquePath(await tempDir(), "kit-transcribe-preview.m4a");
      try {
        const r = await runCapture("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", path, "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "128k", tmp]);
        if (r.code !== 0) throw new Error(lastLines(r.stderr));
        const bytes = await readFile(tmp);
        if (my === gen) { previewUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/mp4" })); previewNote = "Listening preview only (audio)."; }
      } finally {
        await removeFile(tmp).catch(() => {});
      }
    } catch {
      if (my === gen) previewNote = "This file can't be played here, but it can still be transcribed.";
    }
  }
  function seek(t: number) {
    if (!media) return;
    media.currentTime = Math.max(0, t);
    void media.play().catch(() => {});
  }
  function edit(i: number, text: string) {
    if (!cur?.transcript) return;
    const s = cur.transcript.segments[i];
    s.text = text;
    s.words = undefined; // word times no longer match the edited text
    cur.rev++;
  }
  $effect(() => {
    const a = active;
    if (playing && a >= 0) void tick().then(() => document.querySelector(`[data-seg="${a}"]`)?.scrollIntoView({ block: "nearest" }));
  });
  const eta = $derived(cur?.status === "running" ? `${Math.round(cur.progress * 100)}%` : "");
</script>

<ToolHeader />
<div class="pad ttool">
  {#if !tr.items.length}
    <button class="drop" id="tr-drop" onclick={pick}>
      <Icon name="wave" /><span>Drop audio or video files here, or click to choose</span>
      <small>MP3, WAV, M4A, FLAC, OGG, MP4, MKV, MOV and more. Speech is turned into text on this computer.</small>
    </button>
    <div class="flex"><button id="tr-record" onclick={() => (showRecord = !showRecord)}><Icon name="wave" />Record from the microphone</button></div>
  {/if}

  {#if showRecord || recording}
    <section class="panel stack recbox">
      {#if recording}
        <div class="flex"><span class="dot"></span><b id="tr-rec-time">{rec.status === "recording" ? elapsed(now) : "…"}</b><small class="muted">{rec.status === "finishing" ? "Saving…" : "Recording"}</small></div>
        <button id="tr-rec-stop" class="primary" disabled={rec.status !== "recording"} onclick={stopRecording}>Stop and transcribe</button>
      {:else}
        <label class="row"><small>Microphone</small><select bind:value={mic} id="tr-mic">{#each mics as m}<option>{m}</option>{/each}</select></label>
        {#if !mics.length}<p class="warn">No microphone found. Check Windows Settings › Privacy › Microphone.</p>{/if}
        <div class="flex"><button class="primary" id="tr-rec-start" disabled={!mic || rec.status !== "idle"} onclick={startRec}><span class="dot"></span>Start recording</button><button onclick={() => (showRecord = false)}>Close</button></div>
        {#if rec.status !== "idle"}<small class="muted">Another recording is running. Stop it first.</small>{/if}
      {/if}
    </section>
  {/if}

  {#if tr.items.length}
    <div class="work2">
      <div class="stack side">
        <section class="panel stack">
          <div class="between"><b>Files</b><div class="flex"><button disabled={tr.running} onclick={pick}><Icon name="file" />Add</button><button id="tr-record2" disabled={tr.running} onclick={() => (showRecord = !showRecord)}><Icon name="wave" />Record</button></div></div>
          <div class="files">
            {#each tr.items as it, i (it.id)}
              <div class="line file" class:selected={i === tr.sel} role="button" tabindex="0" data-file={it.name} data-status={it.status} onclick={() => (tr.sel = i)} onkeydown={(e) => e.key === "Enter" && (tr.sel = i)}>
                <Icon name={isVideo(it) ? "play" : "music"} />
                <div class="grow nm"><span class="cut">{it.name}</span>
                  {#if it.status === "running"}<div class="bar"><div style={`width:${Math.round(it.progress * 100)}%`}></div></div>
                  {:else if it.status === "failed"}<small class="bad">{it.error}</small>
                  {:else}<small class="muted">{fmtBytes(it.size)}{it.status === "done" ? ` · ${it.transcript?.segments.length ?? 0} segments${it.lang ? ` · ${languageName(it.lang)}` : ""}` : it.status === "cancelled" ? " · cancelled" : ""}</small>{/if}
                </div>
                {#if it.status !== "running"}<button class="icon" aria-label="Remove" onclick={(e) => { e.stopPropagation(); remove(i); }}><Icon name="x" /></button>{/if}
              </div>
            {/each}
          </div>
        </section>

        <section class="panel stack opts">
          {#if cloud}
            <div class="note" id="tr-cloud-note">
              {#if cloudSpec}Cloud engine: <b>{provider.name}</b> ({cloudSpec.model}). Audio is uploaded to {provider.name}.{cloudKey ? "" : " No API key yet."}
              {:else}<span class="warn">{provider.name} has no speech-to-text service Kit can use. Choose OpenAI or Groq in Settings → AI, or switch to the local engine.</span>{/if}
              <button class="link" onclick={() => (nav.view = "settings")}>Open Settings</button>
            </div>
          {:else}
            <label><small>Model</small>
              <select id="tr-model" bind:value={model} disabled={tr.running}>
                {#each whisperModels as m}<option value={m.id}>{m.name.replace("Whisper ", "")} · {formatBytes(m.bytes)}{installedPath(m.id) ? " · installed" : ""}</option>{/each}
              </select>
              <small class="muted">{selDef.note}{need ? ` First use downloads ${formatBytes(need)}.` : ""}</small>
            </label>
          {/if}
          <label><small>Spoken language</small>
            <select id="tr-lang" bind:value={language} disabled={tr.running}><option value="auto">Detect automatically</option>{#each LANGUAGES as [c, n]}<option value={c}>{n}</option>{/each}</select>
          </label>
          <label class="inline-opts"><span class="switch"><input id="tr-translate" type="checkbox" bind:checked={translate} disabled={tr.running} /></span> Translate to English</label>
          {#if !cloud && settings.ai.gpu === "auto"}
            <label class="inline-opts"><input id="tr-gpu" type="checkbox" bind:checked={gpuPack} disabled={tr.running} /> NVIDIA GPU engine ({formatBytes(engineCuda.bytes)} download, untested)</label>
          {/if}
          <div><small>Save when done</small>
            <div class="flex wrap">{#each FORMATS as f}<label class="inline-opts"><input type="checkbox" checked={formats.includes(f.id)} onchange={(e) => (formats = e.currentTarget.checked ? [...formats, f.id] : formats.filter((x) => x !== f.id))} /> {f.label}</label>{/each}</div>
          </div>
          {#if tr.running}
            <button id="tr-cancel" class="primary danger" onclick={stop}>Cancel</button>
            <small class="muted" id="tr-status">{tr.status} {eta}</small>
          {:else}
            <button id="tr-start" class="primary" disabled={!queued} onclick={start}>Transcribe{queued > 1 ? ` ${queued} files` : ""}</button>
          {/if}
          <small class="muted">Speaker labels are not offered: no small local diarization model with a permissive licence works reliably with whisper.cpp yet.</small>
        </section>
      </div>

      <section class="panel stack editor">
        {#if cur}
          <div class="between"><b class="cut" id="tr-title">{cur.name}</b>
            {#if cur.transcript}<small class="muted" id="tr-info">{cur.transcript.segments.length} segments{cur.lang ? ` · ${languageName(cur.lang)}` : ""}</small>{/if}</div>
          {#if previewUrl}
            <!-- svelte-ignore a11y_media_has_caption -->
            <video bind:this={media} src={previewUrl} controls class:audio={!isVideo(cur) || previewNote.startsWith("Listening")} ontimeupdate={() => (current_t = media?.currentTime ?? 0)} onplay={() => (playing = true)} onpause={() => (playing = false)} id="tr-media"></video>
          {:else if previewNote}<small class="muted">{previewNote}</small>{/if}

          {#if cur.status === "running" && !cur.transcript}
            <small class="muted">{tr.status} {eta}</small>
          {/if}
          {#if cur.status === "cancelled"}<p class="warn">Cancelled. Press Transcribe to run it again.</p>{/if}
          {#if cur.status === "failed"}<p class="warn" id="tr-error">{cur.error}</p>{/if}
          {#if cur.note}<p class="warn">{cur.note}</p>{/if}

          <div class="segs" id="tr-segs">
            {#each segs as s, i}
              <div class="seg-row" class:on={cur.transcript && i === active} data-seg={i}>
                <button class="ts" title="Play from here" aria-label={`Play from ${shortStamp(s.start)}`} onclick={() => seek(s.start)}>{shortStamp(s.start)}</button>
                {#if cur.transcript}
                  <input class="txt" value={s.text} aria-label={`Segment ${i + 1}`} oninput={(e) => edit(i, e.currentTarget.value)} />
                {:else}<span class="txt live">{s.text}</span>{/if}
              </div>
            {/each}
            {#if !segs.length && cur.status !== "running"}<small class="muted">The transcript appears here. Click a time to play from there; click a line to correct it.</small>{/if}
          </div>

          {#if cur.transcript?.segments.length}
            <div class="flex wrap actions">
              <button id="tr-save" onclick={saveNow}><Icon name="file" />Save {formats.length ? formats.map((f) => f.toUpperCase()).join(" + ") : "TXT"}</button>
              <button id="tr-copy" onclick={() => copyText(render("txt", cur.transcript!))}><Icon name="copy" />Copy text</button>
              {#if tr.outDir}<button onclick={() => reveal(Object.values(cur.saved)[0]?.path ?? tr.outDir).catch((e) => toast(String(e)))}><Icon name="folder" />Show files</button>{/if}
              <span class="grow"></span>
              {#if isVideo(cur)}<button id="tr-burn" onclick={burn}><Icon name="text" />Burn into video</button>{/if}
              <button id="tr-translate-subs" onclick={translateSubs}><Icon name="globe" />Translate subtitles</button>
              <button id="tr-summarize" onclick={summarize}><Icon name="sparkle" />Summarize</button>
            </div>
          {/if}
        {/if}
      </section>
    </div>
  {/if}
</div>

<style>
  .work2 { display: grid; grid-template-columns: 340px minmax(0, 1fr); gap: var(--xl); align-items: start; }
  .side { min-width: 0; }
  .files { display: grid; max-height: 230px; overflow: auto; }
  .file { cursor: pointer; padding: var(--s) var(--s); border-radius: var(--r); }
  .nm { min-width: 0; display: grid; gap: 2px; }
  .nm small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { height: 5px; background: var(--line); border-radius: 3px; overflow: hidden; }
  .bar div { height: 100%; background: var(--accent); transition: width 0.2s; }
  .muted { color: var(--muted); }
  .bad { color: var(--rose); white-space: normal !important; }
  .warn { color: var(--sand); margin: 0; }
  .opts label { display: grid; gap: 4px; }
  .opts label.inline-opts { display: flex; align-items: center; gap: var(--s); }
  .opts select { background: var(--base); color: var(--ink); border: 1px solid var(--edge); border-radius: 6px; }
  .wrap { flex-wrap: wrap; gap: var(--m); }
  .danger { background: var(--rose); }
  .link { color: var(--sky); height: auto; padding: 0 var(--s); }
  .note { display: grid; gap: var(--s); font-size: var(--sm); }
  .editor { min-height: 520px; }
  video { width: 100%; max-height: 240px; background: #000; border-radius: var(--r); }
  video.audio { height: 44px; }
  .segs { display: grid; gap: 2px; max-height: 330px; overflow: auto; align-content: start; }
  .seg-row { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: var(--s); align-items: center; padding: 2px var(--s); border-radius: var(--r); }
  .seg-row.on { background: color-mix(in srgb, var(--accent) 16%, transparent); }
  .ts { font-variant-numeric: tabular-nums; color: var(--sky); height: 28px; padding: 0 var(--s); justify-content: flex-start; }
  .txt { height: 30px; padding: 0 var(--s); border-radius: var(--r); background: transparent; border: 1px solid transparent; color: var(--ink); }
  .txt:hover, .txt:focus { border-color: var(--edge); background: var(--base); }
  .txt.live { color: var(--muted); }
  .actions { padding-top: var(--s); border-top: 1px solid var(--line); }
  .recbox { max-width: 460px; }
  .row { display: grid; grid-template-columns: 100px 1fr; align-items: center; gap: var(--m); }
  .dot { width: 12px; height: 12px; border-radius: 50%; background: var(--rose); display: inline-block; animation: blink 1.2s infinite; }
  @keyframes blink { 50% { opacity: 0.25; } }
</style>
