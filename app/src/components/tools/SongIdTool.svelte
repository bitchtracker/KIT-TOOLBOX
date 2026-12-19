<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import {
    baseName, extOf, fileSize, newProcId, readFile, removeFile, runCapture, songidAnalyze, songidCancel, songidLookup,
    songidOpen, songidRecognize, songidSample, tempDir, uniquePath, type SongIdTestHook,
  } from "../../lib/backend";
  import { AUDIO_EXT, VIDEO_EXT, fmtBytes, lastLines, parseTime } from "../../lib/media";
  import { makeSignature, pcmFromBytes, peakCount, signatureUri, SAMPLE_RATE } from "../../lib/songsig";
  import {
    checkReply, clampSection, copyAllText, decodeError, defaultSection, ERROR_TITLES, fmtDuration, isSupportedName, lookupUrl,
    mapBackendError, mergeItunes, MAX_SECONDS, MIN_SECONDS, parseRecognition, SongIdError, type SongMatch,
  } from "../../lib/songid";
  import { copyText, onDrop } from "../../lib/toolkit";
  import type { ToolDef } from "../../lib/types";

  let { tool }: { tool: ToolDef } = $props();

  const EXTS = [...AUDIO_EXT, "oga", "weba", ...VIDEO_EXT];
  /** formats WebView2 plays directly; everything else is converted for the preview only */
  const PLAYABLE: Record<string, string> = {
    mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
    m4a: "audio/mp4", m4b: "audio/mp4", aac: "audio/aac", weba: "audio/webm", webm: "audio/webm", mp4: "video/mp4",
  };
  const MAX_DIRECT_PREVIEW = 200 * 1024 * 1024;

  interface Loaded { path: string; name: string; size: number; duration: number; peaks: number[]; codec: string }
  let file = $state<Loaded | null>(null);
  let loading = $state("");
  let previewUrl = $state("");
  let previewNote = $state("");
  /** true once the preview was converted (or a conversion already failed), so an error never re-converts forever */
  let previewTried = false;
  let audio = $state<HTMLAudioElement | undefined>();
  let playing = $state(false);
  let current = $state(0);
  let selStart = $state(0);
  let selLen = $state(0);
  let startText = $state("0:00");

  type Phase = "idle" | "decoding" | "fingerprint" | "sending" | "details";
  let phase = $state<Phase>("idle");
  let result = $state<SongMatch | null>(null);
  let detailsNote = $state("");
  let error = $state<SongIdError | null>(null);
  let opId = "";
  let waveId = "";
  let gen = 0;
  let loadGen = 0;
  const busy = $derived(phase !== "idle" && phase !== "details");

  const PHASE_TEXT: Record<Phase, string> = {
    idle: "", decoding: "Decoding the selected section…", fingerprint: "Making the audio fingerprint…",
    sending: "Asking the recognition service…", details: "Looking up more details…",
  };
  const PHASE_STEP: Record<Phase, number> = { idle: 0, decoding: 1, fingerprint: 2, sending: 3, details: 4 };

  function fmtClock(sec: number) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    return `${m}:${s.toFixed(1).padStart(4, "0")}`;
  }

  // ---------------------------------------------------------------- loading

  async function pick() {
    const p = await open({ multiple: false, filters: [{ name: "Audio", extensions: EXTS }] });
    if (typeof p === "string") await load(p);
  }
  $effect(() => onDrop((paths) => { if (paths[0]) void load(paths[0]); }));

  function releasePreview() {
    audio?.pause();
    playing = false;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
    previewNote = "";
  }

  async function load(path: string) {
    // a lookup for the previous file may still be running while phase === "details"
    if (busy || phase === "details") cancel();
    const my = ++loadGen;
    previewTried = false;
    if (waveId) void songidCancel(waveId); // stop decoding a file that is being replaced
    releasePreview();
    file = null;
    result = null;
    error = null;
    detailsNote = "";
    const name = baseName(path);
    if (!isSupportedName(name, EXTS)) {
      error = new SongIdError("unsupported", `${name}: Kit can't read this file type. Use MP3, WAV, FLAC, AAC, M4A, OGG, Opus, WMA, AIFF or a video file.`);
      return;
    }
    loading = "Reading the audio…";
    try {
      const size = await fileSize(path);
      if (!size) throw new SongIdError("corrupt", `${name} is empty.`);
      const pr = await runCapture("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", path]);
      if (my !== loadGen) return;
      if (pr.code !== 0) throw decodeError(lastLines(pr.stderr, 1));
      const codec = pr.stdout.trim().split(/\r?\n/)[0] ?? "";
      if (!codec) throw new SongIdError("unsupported", `${name} has no audio track.`);
      waveId = newProcId("songid-wave");
      const a = await songidAnalyze(waveId, path, 600);
      if (my !== loadGen) return;
      if (a.duration < 0.5) throw new SongIdError("short", `${name} has only ${a.duration.toFixed(1)} s of audio. Song recognition needs at least ${MIN_SECONDS} seconds.`);
      file = { path, name, size, duration: a.duration, peaks: a.peaks, codec };
      const d = defaultSection(a.duration);
      setSection(d.start, d.length);
      current = 0;
      void loadPreview(path, my);
    } catch (e) {
      if (my === loadGen) error = e instanceof SongIdError ? e : mapBackendError(e);
    } finally {
      if (my === loadGen) loading = "";
    }
  }

  async function loadPreview(path: string, my: number) {
    const ext = extOf(path);
    try {
      if (PLAYABLE[ext] && (file?.size ?? 0) <= MAX_DIRECT_PREVIEW) {
        const bytes = await readFile(path);
        if (my !== loadGen) return;
        previewUrl = URL.createObjectURL(new Blob([bytes], { type: PLAYABLE[ext] }));
      } else {
        previewTried = true; // already converted: if it still can't play, don't convert again
        await convertedPreview(path, my);
      }
    } catch {
      if (my === loadGen) previewNote = "Preview isn't available for this file, but it can still be identified.";
    }
  }

  /** Formats the webview can't play (WMA, AIFF, AMR, AC3, ALAC…): convert to a temporary M4A for listening only. */
  async function convertedPreview(path: string, my: number) {
    previewNote = "Preparing a preview…";
    const tmp = await uniquePath(await tempDir(), "kit-songid-preview.m4a");
    try {
      const r = await runCapture("ffmpeg", ["-hide_banner", "-v", "error", "-y", "-i", path, "-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "160k", tmp]);
      if (r.code !== 0) throw new Error(lastLines(r.stderr));
      const bytes = await readFile(tmp);
      if (my !== loadGen) return;
      previewUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/mp4" }));
      previewNote = "";
    } finally {
      await removeFile(tmp); // never keep copies of the user's audio
    }
  }

  async function onAudioError() {
    if (!file || !previewUrl) return;
    if (previewTried) {
      // the converted preview failed too: stop instead of converting in a loop
      releasePreview();
      previewNote = "Preview isn't available for this file, but it can still be identified.";
      return;
    }
    previewTried = true;
    const my = loadGen;
    releasePreview();
    try {
      await convertedPreview(file.path, my);
    } catch {
      if (my === loadGen) previewNote = "Preview isn't available for this file, but it can still be identified.";
    }
  }

  onDestroy(() => {
    if (busy) cancel();
    if (waveId) void songidCancel(waveId);
    releasePreview();
    loadGen++;
  });

  // ---------------------------------------------------------------- playback + section

  function togglePlay() {
    if (!audio || !previewUrl) return;
    if (audio.paused) void audio.play();
    else audio.pause();
  }
  function seek(t: number) {
    if (!file) return;
    current = Math.max(0, Math.min(file.duration, t));
    if (audio && previewUrl) audio.currentTime = current;
  }
  function playSection() {
    seek(selStart);
    if (audio && previewUrl && audio.paused) void audio.play();
  }
  function setSection(start: number, len: number) {
    if (!file) return;
    const c = clampSection(start, len, file.duration);
    selStart = c.start;
    selLen = c.length;
    startText = fmtClock(c.start);
  }
  function applyStartText() {
    try {
      const t = parseTime(startText);
      if (t !== null) setSection(t, selLen);
      else startText = fmtClock(selStart);
    } catch {
      startText = fmtClock(selStart);
    }
  }

  let wave = $state<HTMLDivElement | undefined>();
  let canvas = $state<HTMLCanvasElement | undefined>();
  let waveW = $state(0);
  let dpr = $state(1);
  const pct = (t: number) => (file && file.duration > 0 ? (t / file.duration) * 100 : 0);

  $effect(() => {
    // redraw the waveform when the file, size or DPI changes
    const c = canvas, f = file, w = waveW;
    void dpr; // re-run when the display scale changes (moving the window to another monitor)
    const ratio = window.devicePixelRatio || 1;
    if (!c || !f || !w) return;
    const h = c.clientHeight;
    c.width = Math.round(w * ratio);
    c.height = Math.round(h * ratio);
    const g = c.getContext("2d")!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    g.fillStyle = getComputedStyle(c).getPropertyValue("--quiet").trim() || "#969594";
    g.globalAlpha = 0.55;
    const bars = Math.max(1, Math.floor(w / 3));
    for (let i = 0; i < bars; i++) {
      const a = Math.floor((i / bars) * f.peaks.length);
      const b = Math.max(a + 1, Math.floor(((i + 1) / bars) * f.peaks.length));
      let v = 0;
      for (let k = a; k < b && k < f.peaks.length; k++) v = Math.max(v, f.peaks[k]);
      const bh = Math.max(1, Math.sqrt(v) * (h - 6));
      g.fillRect(i * 3, (h - bh) / 2, 2, bh);
    }
  });

  let drag: { mode: "move" | "left" | "right" | "new" | "seek"; x0: number; s0: number; l0: number; moved: boolean } | null = null;
  function timeAt(clientX: number) {
    const r = wave!.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * (file?.duration ?? 0);
  }
  function onDown(e: PointerEvent) {
    if (!file || busy || e.button !== 0) return;
    const el = e.target as HTMLElement;
    const mode = el.dataset.handle === "left" ? "left" : el.dataset.handle === "right" ? "right" : el.closest(".sel") ? "move" : "seek";
    drag = { mode, x0: e.clientX, s0: selStart, l0: selLen, moved: false };
    wave!.setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function onMove(e: PointerEvent) {
    if (!drag || !file) return;
    const dt = timeAt(e.clientX) - timeAt(drag.x0);
    if (Math.abs(e.clientX - drag.x0) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.mode === "move") setSection(drag.s0 + dt, drag.l0);
    else if (drag.mode === "left") {
      const end = drag.s0 + drag.l0;
      const lo = Math.max(0, end - MAX_SECONDS), hi = Math.max(lo, end - Math.min(MIN_SECONDS, file.duration));
      const s = Math.max(lo, Math.min(hi, drag.s0 + dt));
      setSection(s, end - s);
    } else if (drag.mode === "right") setSection(drag.s0, drag.l0 + dt);
    else {
      // drag on the background draws a new section
      const a = timeAt(drag.x0), b = timeAt(e.clientX);
      const s = Math.min(a, b);
      setSection(s, Math.max(MIN_SECONDS, Math.abs(b - a)));
    }
  }
  function onUp(e: PointerEvent) {
    if (!drag) return;
    if (!drag.moved && drag.mode === "seek") seek(timeAt(e.clientX));
    drag = null;
  }
  function onSelKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 5 : 0.5;
    if (e.key === "ArrowLeft") setSection(selStart - step, selLen);
    else if (e.key === "ArrowRight") setSection(selStart + step, selLen);
    else return;
    e.preventDefault();
  }

  // ---------------------------------------------------------------- identify

  async function identify() {
    if (!file || busy) return;
    const my = ++gen;
    const f = file;
    opId = newProcId("songid");
    result = null;
    error = null;
    detailsNote = "";
    phase = "decoding";
    const test: SongIdTestHook | undefined = import.meta.env.DEV ? (window as any).__songidTest : undefined;
    try {
      if (selLen < Math.min(MIN_SECONDS, f.duration) || f.duration < MIN_SECONDS) {
        throw new SongIdError("short", `The audio is only ${f.duration.toFixed(1)} s long. Song recognition needs at least ${MIN_SECONDS} seconds.`);
      }
      const bytes = await songidSample(opId, f.path, selStart, selLen);
      if (my !== gen) return;
      const pcm = pcmFromBytes(bytes);
      const secs = pcm.length / SAMPLE_RATE;
      if (secs < MIN_SECONDS - 0.05) {
        throw new SongIdError("short", `The selected section only has ${secs.toFixed(1)} s of audio. Select at least ${MIN_SECONDS} seconds.`);
      }
      let peak = 0;
      for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
      if (peak < 100) throw new SongIdError("silent", "The selected section is silent. Select a part where the music plays.");
      phase = "fingerprint";
      await tick();
      await new Promise((r) => setTimeout(r, 0));
      const sig = makeSignature(pcm);
      if (peakCount(sig) < 10) throw new SongIdError("silent", "The selected section is too quiet or has no clear sound. Select a part where the music plays.");
      if (my !== gen) return;
      phase = "sending";
      const reply = await songidRecognize(opId, signatureUri(sig), Math.round((sig.samples / SAMPLE_RATE) * 1000), test);
      if (my !== gen) return;
      const match = parseRecognition(checkReply(reply));
      if (!match) throw new SongIdError("nomatch", "The recognition service didn't find this song. Try a different section (ideally 10 seconds with a clear melody or vocals), or the recording may not be in its catalogue.");
      result = match;
      void tick().then(() => document.querySelector("#songid-result")?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
      const url = lookupUrl(match);
      if (url) {
        phase = "details";
        try {
          const r = await songidLookup(opId + "-details", url);
          if (my !== gen) return;
          if (r.status === 200) result = mergeItunes(match, JSON.parse(r.body));
          else detailsNote = `Extra details from Apple Music aren't available (HTTP ${r.status}).`;
        } catch (e) {
          if (my !== gen) return;
          const m = mapBackendError(e);
          if (m.code !== "cancelled") detailsNote = "Extra details from Apple Music couldn't be loaded.";
        }
      }
    } catch (e) {
      if (my !== gen) return;
      error = e instanceof SongIdError ? e : mapBackendError(e);
    } finally {
      if (my === gen) phase = "idle";
    }
  }

  function cancel() {
    gen++;
    void songidCancel(opId);
    void songidCancel(opId + "-details");
    if (phase !== "details") error = new SongIdError("cancelled", "Identification was cancelled. Nothing more will be sent.");
    phase = "idle";
  }

  function reset() {
    if (busy || phase === "details") cancel();
    if (waveId) void songidCancel(waveId);
    loadGen++;
    previewTried = false;
    releasePreview();
    file = null;
    result = null;
    error = null;
    detailsNote = "";
    loading = "";
  }

  async function openLink(url: string) {
    try {
      await songidOpen(url);
    } catch (e) {
      error = new SongIdError("unexpected", String(e));
    }
  }

  const matchedAt = $derived(result?.offset !== undefined ? fmtDuration(result.offset) : "");
</script>

<svelte:window bind:devicePixelRatio={dpr} />
<ToolHeader />
<div class="scroll pad" id="songid-root">
  <div class="songid">
    {#if !file}
      <button class="drop" id="songid-drop" onclick={pick} disabled={!!loading}>
        <Icon name="songid" size={28} />
        <strong>{loading || "Drop a song here or click to choose"}</strong>
        <small>MP3, WAV, FLAC, AAC, M4A, OGG, Opus, WMA, AIFF… or a video. File names and tags are never used.</small>
      </button>
    {:else}
      <section class="panel player" id="songid-player">
        <div class="flex head">
          <button class="icon play" id="songid-play" aria-label={playing ? "Pause" : "Play"} title={playing ? "Pause" : "Play"} onclick={togglePlay} disabled={!previewUrl}>
            <Icon name={playing ? "pause" : "play"} size={16} />
          </button>
          <div class="grow">
            <strong class="cut" title={file.path}>{file.name}</strong>
            <small class="sub">{fmtClock(current)} / {fmtClock(file.duration)} · {file.codec.toUpperCase()} · {fmtBytes(file.size)}{previewNote ? ` · ${previewNote}` : ""}</small>
          </div>
          <button onclick={pick} disabled={busy}><Icon name="file" />Choose another</button>
        </div>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="wave" id="songid-wave" bind:this={wave} bind:clientWidth={waveW} onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp} onpointercancel={() => (drag = null)} class:locked={busy}>
          <canvas bind:this={canvas}></canvas>
          <div class="played" style={`width:${pct(current)}%`}></div>
          <div class="sel" id="songid-sel" style={`left:${pct(selStart)}%;width:${pct(selLen)}%`} tabindex="0" role="slider"
            aria-label="Section to identify" aria-valuemin={0} aria-valuemax={file.duration} aria-valuenow={selStart}
            aria-valuetext={`${fmtClock(selStart)} to ${fmtClock(selStart + selLen)}`} onkeydown={onSelKey}>
            <span class="handle left" data-handle="left"></span>
            <span class="len">{selLen.toFixed(1)} s</span>
            <span class="handle right" data-handle="right"></span>
          </div>
          <div class="head-line" style={`left:${pct(current)}%`}></div>
        </div>
        <div class="flex controls">
          <label class="inline-opts">Start <input id="songid-start" type="text" bind:value={startText} onchange={applyStartText} disabled={busy} spellcheck="false" /></label>
          <label class="inline-opts">Length
            <input id="songid-len" type="number" min={MIN_SECONDS} max={MAX_SECONDS} step="0.5" value={selLen} disabled={busy}
              onchange={(e) => setSection(selStart, Number((e.target as HTMLInputElement).value))} /> s</label>
          <button onclick={() => setSection(current, selLen)} disabled={busy} title="Start the section at the play position">Use play position</button>
          <button onclick={playSection} disabled={!previewUrl}>Play section</button>
          <span class="grow"></span>
          <small class="muted">Drag the green section, or its edges, along the waveform.</small>
        </div>
        <audio bind:this={audio} src={previewUrl || undefined} preload="auto" onplay={() => (playing = true)} onpause={() => (playing = false)} onended={() => (playing = false)}
          ontimeupdate={() => { if (audio && !drag) current = audio.currentTime; }} onerror={onAudioError}></audio>
      </section>
    {/if}

    {#if busy || phase === "details"}
      <section class="panel progress" id="songid-progress" aria-live="polite">
        <div class="flex">
          <span class="spinner" aria-hidden="true"></span>
          <strong class="grow">{PHASE_TEXT[phase]}</strong>
          <small class="muted">Step {PHASE_STEP[phase]} of 4</small>
          <button id="songid-cancel" onclick={cancel}>Cancel</button>
        </div>
        <progress max="4" value={PHASE_STEP[phase] - 0.5}></progress>
      </section>
    {/if}

    {#if error}
      <section class="panel error" id="songid-error" data-code={error.code} class:soft={error.code === "cancelled" || error.code === "nomatch"} role="alert">
        <Icon name={error.code === "cancelled" ? "info" : "alert"} size={18} />
        <div class="grow">
          <strong>{ERROR_TITLES[error.code]}</strong>
          <p>{error.message}</p>
        </div>
        {#if file && error.code !== "unsupported" && error.code !== "corrupt"}<button onclick={identify}>Try again</button>{/if}
      </section>
    {/if}

    {#if result}
      <section class="panel result" id="songid-result">
        <div class="art">
          {#if result.artwork}<img src={result.artwork} alt={`Cover of ${result.title}`} referrerpolicy="no-referrer" onerror={(e) => ((e.target as HTMLImageElement).style.display = "none")} />{/if}
          <Icon name="music" size={40} />
        </div>
        <div class="info">
          <div class="flex titlebar">
            <div class="grow">
              <h2 id="songid-title">{result.title}</h2>
              {#if result.artist}<p class="artist" id="songid-artist">{result.artist}</p>{/if}
            </div>
            <button class="primary" id="songid-copyall" onclick={() => copyText(copyAllText(result!), "Song information copied")}><Icon name="copy" size={14} />Copy All Information</button>
          </div>
          <dl id="songid-fields">
            {#each result.fields as f (f.key)}
              <div class="field-row" data-key={f.key}>
                <dt>{f.label}</dt>
                <dd><span class="val" class:mono={f.key === "isrc"}>{f.value}</span>{#if f.source !== "Shazam"}<small class="src" title="From the iTunes Search API">{f.source}</small>{/if}</dd>
                <button class="icon copy" aria-label={`Copy ${f.label}`} title={`Copy ${f.label}`} onclick={() => copyText(f.value, `${f.label} copied`)}><Icon name="copy" size={14} /></button>
              </div>
            {/each}
          </dl>
          <div class="links" id="songid-links">
            {#each result.links as l (l.key)}
              <button class="link" data-key={l.key} title={l.url} onclick={() => openLink(l.url)}><Icon name={l.search ? "search" : "open"} size={14} />{l.label}{#if l.search}<small>search</small>{/if}</button>
            {/each}
          </div>
          <small class="muted note">
            Identified by Shazam{matchedAt ? `, matched at ${matchedAt} in the song` : ""}. Shazam doesn't report a confidence score, so none is shown.
            {#if result.candidates > 1}It matched {result.candidates} recordings with this audio and shows its best guess; if this isn't the right song (covers and re-uploads exist), try another section.{/if}
            {#if result.fields.some((f) => f.source === "Apple Music")}Fields marked “Apple Music” come from Apple's public iTunes Search API.{/if}
            {detailsNote}
          </small>
        </div>
      </section>
    {/if}

    <p class="privacy" id="songid-privacy">
      <Icon name="globe" size={14} />
      <span><b>Online recognition.</b> Nothing leaves your PC until you click <i>Identify Song</i>. Then Kit decodes only the selected
        {selLen ? `${selLen.toFixed(1)} seconds` : "seconds"} locally, turns them into an audio fingerprint (a list of spectral peaks; it can't be played back)
        and sends just that fingerprint to Shazam's recognition service: no audio, file name, tags or location. If a song is found, its cover
        image and extra details are loaded from Apple. Nothing is saved, and there is no history.</span>
    </p>
  </div>
</div>
<footer>
  <div class="flex grow"><Icon name="songid" /><span>{file ? (result ? `Found: ${result.title}` : `Section ${fmtClock(selStart)}–${fmtClock(selStart + selLen)}`) : "No file yet"}</span></div>
  {#if file || result || error}<button id="songid-reset" onclick={reset}><Icon name="reset" size={14} />Reset</button>{/if}
  {#if result}<button id="songid-another" onclick={() => { reset(); void pick(); }}>Identify another song</button>{/if}
  {#if busy}
    <button class="primary" onclick={cancel}>Cancel</button>
  {:else}
    <button class="primary" id="songid-identify" disabled={!file || !!loading} onclick={identify}>Identify Song <Icon name="songid" size={14} /></button>
  {/if}
</footer>

<style>
  .songid { display: grid; gap: var(--l); max-width: 1100px; }
  .drop { height: clamp(150px, 28vh, 240px); gap: var(--s); }
  .drop small { color: var(--muted); }
  .player { display: grid; gap: var(--m); }
  .head strong { display: block; }
  .play { width: 38px; height: 38px; border-radius: 50%; background: var(--accent); color: var(--bar); }
  .play:hover:not(:disabled) { background: var(--accent); color: var(--bar); filter: brightness(1.09); }
  .wave { position: relative; height: 96px; border-radius: var(--r); background: var(--base); border: 1px solid var(--line); cursor: pointer; touch-action: none; user-select: none; overflow: hidden; }
  .wave.locked { pointer-events: none; opacity: 0.8; }
  .wave canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
  .played { position: absolute; left: 0; top: 0; bottom: 0; background: color-mix(in srgb, var(--sky) 10%, transparent); pointer-events: none; }
  .head-line { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--sky); pointer-events: none; }
  .sel { position: absolute; top: 0; bottom: 0; min-width: 14px; background: color-mix(in srgb, var(--accent) 22%, transparent); border: 2px solid var(--accent); border-radius: var(--r); cursor: grab; display: flex; align-items: flex-end; justify-content: center; }
  .sel:focus-visible { outline: 2px solid var(--ink); outline-offset: 1px; }
  .sel .len { font-size: var(--micro); color: var(--bar); background: var(--accent); padding: 0 6px; border-radius: var(--xs) var(--xs) 0 0; pointer-events: none; }
  .handle { position: absolute; top: 0; bottom: 0; width: 12px; cursor: ew-resize; }
  .handle.left { left: -7px; }
  .handle.right { right: -7px; }
  .handle::after { content: ""; position: absolute; top: 34%; bottom: 34%; left: 4px; width: 4px; border-radius: 2px; background: var(--accent); }
  .controls { flex-wrap: wrap; gap: var(--m); }
  .controls input[type="text"] { width: 72px; }
  .controls input[type="number"] { width: 64px; }
  .controls input { border: 1px solid var(--edge); border-radius: var(--r); height: 30px; padding: 0 var(--s); background: var(--base); }
  .muted { color: var(--muted); }
  .progress .spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--edge); border-top-color: var(--accent); animation: spin 0.8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .error { display: flex; flex-direction: row; gap: var(--m); align-items: flex-start; border-color: color-mix(in srgb, var(--rose) 45%, var(--line)); color: var(--rose); }
  .error.soft { border-color: var(--edge); color: var(--sand); }
  .error p { margin: 4px 0 0; color: var(--ink); }
  .result { display: grid; grid-template-columns: clamp(160px, 22vw, 260px) minmax(0, 1fr); gap: var(--xl); align-items: start; }
  .art { position: relative; aspect-ratio: 1; border-radius: var(--lg); background: var(--base); border: 1px solid var(--line); display: grid; place-items: center; overflow: hidden; color: var(--edge); }
  .art img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .info { display: grid; gap: var(--m); min-width: 0; }
  .titlebar { align-items: flex-start; gap: var(--m); }
  .info h2 { margin: 0; font-size: 26px; line-height: 1.15; color: var(--heading); overflow-wrap: anywhere; }
  .artist { margin: 4px 0 0; font-size: 17px; color: var(--accent); }
  dl { margin: 0; display: grid; }
  .field-row { display: grid; grid-template-columns: 130px minmax(0, 1fr) 30px; align-items: center; gap: var(--s); padding: 4px 0; border-bottom: 1px solid var(--line); }
  dt { color: var(--muted); font-size: var(--sm); }
  dd { margin: 0; display: flex; gap: var(--s); align-items: baseline; min-width: 0; overflow-wrap: anywhere; }
  .src { color: var(--quiet); font-size: var(--micro); border: 1px solid var(--edge); border-radius: var(--pill); padding: 0 6px; white-space: nowrap; }
  .copy { width: 30px; height: 30px; padding: 0; color: var(--muted); }
  .links { display: flex; flex-wrap: wrap; gap: var(--s); }
  .link { border: 1px solid var(--edge); background: var(--rail); height: 32px; }
  .link small { color: var(--quiet); font-size: var(--micro); }
  .note { line-height: 1.5; }
  .privacy { display: flex; gap: var(--s); align-items: flex-start; margin: 0; color: var(--muted); font-size: var(--sm); line-height: 1.5; max-width: 900px; }
  .privacy :global(svg) { flex: none; margin-top: 3px; }
</style>
