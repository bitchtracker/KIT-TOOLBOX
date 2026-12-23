<script lang="ts">
  import { hitStep } from "../../lib/keys.svelte";
  import { onDestroy, tick } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import {
    baseName, cancelProcess, engines, extOf, fileSize, listDir, makeDir, makeOutputDir, newProcId, readFile, removeFile, runCapture, runProcess,
    songidAnalyze, songidArtwork, songidCancel, songidLookup, songidOpen, songidRecognize, songidSample, stemOf, tempDir, uniquePath, writeFile, type SongIdTestHook,
  } from "../../lib/backend";
  import { AUDIO_EXT, VIDEO_EXT, fmtBytes, lastLines, parseTime } from "../../lib/media";
  import { settings, toast } from "../../lib/state.svelte";
  import { makeSignature, pcmFromBytes, peakCount, signatureUri, SAMPLE_RATE } from "../../lib/songsig";
  import {
    checkReply, clampSection, copyAllText, decodeError, defaultSection, ERROR_TITLES, fmtDuration, isSupportedName, lookupUrl,
    mapBackendError, mergeItunes, MAX_SECONDS, MIN_SECONDS, parseRecognition, SongIdError, type SongMatch,
  } from "../../lib/songid";
  import { copyText, onDrop } from "../../lib/toolkit";
  import {
    atSample, backoffMs, defaultLinkSamples, estimateScanSeconds, fmtEta, fmtPos, LINK_SAMPLE_SECS, linkCopyText, linkUrlError, mapYtdlpError,
    mergeScanHit, mergeTimedMatch, parseYtdlpInfo, scanSamples, DEFAULT_BACKOFF_MS, DEFAULT_THROTTLE_MS,
    type LinkMatch, type LinkSample,
  } from "../../lib/songidplan";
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
  /** cover art by URL: fetched by Rust (fixed image hosts only), shown from a local blob */
  let art = $state<Record<string, string>>({});
  const artAsked = new Set<string>();
  let leaving = false;
  function loadArt(url: string | undefined) {
    if (!url || artAsked.has(url)) return;
    artAsked.add(url);
    songidArtwork(newProcId("art"), url).then((bytes) => {
      if (!leaving) art[url] = URL.createObjectURL(new Blob([bytes]));
    }, () => {});
  }
  $effect(() => {
    loadArt(result?.artwork);
    for (const h of linkHits) loadArt(h.match.artwork);
  });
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
    // a link scan (yt-dlp, ffmpeg, a fingerprint request every few seconds) must not go on in the background
    if (linkBusy || linkChecking) cancelLink();
    leaving = true;
    for (const u of Object.values(art)) URL.revokeObjectURL(u);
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
    const l = hitStep(e, "song.left"), r = hitStep(e, "song.right");
    if (l) setSection(selStart - (l === "big" ? 5 : 0.5), selLen);
    else if (r) setSection(selStart + (r === "big" ? 5 : 0.5), selLen);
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

  // ---------------------------------------------------------------- result actions (file + link)
  let savingCover = $state(false);
  let savingTags = $state(false);

  async function saveCover(m: SongMatch) {
    if (!m.artwork) {
      toast("This result has no cover art.");
      return;
    }
    savingCover = true;
    try {
      const bytes = await songidArtwork(newProcId("art"), m.artwork);
      const dir = await makeOutputDir(settings.outputRoot);
      const safe = `${m.title} - ${m.artist}`.replace(/[\\/:*?"<>|]/g, "_").slice(0, 120).trim() || "cover";
      const path = await uniquePath(dir, `${safe} - cover.jpg`);
      await writeFile(path, bytes);
      toast(`Cover art saved: ${baseName(path)}`);
    } catch (e) {
      toast(`Could not save the cover art: ${e instanceof Error ? e.message : e}`);
    } finally {
      savingCover = false;
    }
  }

  /** Write the recognised fields to a copy of the local file (Tag Editor's ffmpeg-copy approach). */
  async function writeTags(m: SongMatch, srcPath: string) {
    if (!srcPath) return;
    savingTags = true;
    try {
      const ext = extOf(srcPath);
      const dir = await makeOutputDir(settings.outputRoot);
      const out = await uniquePath(dir, `${stemOf(baseName(srcPath))}-tagged.${ext}`);
      const val = (key: string) => m.fields.find((f) => f.key === key)?.value ?? "";
      const meta: string[] = [];
      const pairs: [string, string][] = [
        ["title", m.title], ["artist", m.artist], ["album", val("album")], ["date", val("date") || val("year")], ["genre", val("genre")],
      ];
      for (const [k, v] of pairs) if (v) meta.push("-metadata", `${k}=${v}`);
      const r = await runCapture("ffmpeg", [
        "-hide_banner", "-v", "error", "-y", "-i", srcPath, "-map", "0", "-map_metadata", "0", "-c", "copy",
        ...meta, ...(ext === "mp3" ? ["-id3v2_version", "3"] : []), out,
      ]);
      if (r.code !== 0) throw new Error(lastLines(r.stderr) || "ffmpeg could not write the tags");
      toast(`Tagged copy saved: ${baseName(out)}`);
    } catch (e) {
      toast(`Could not write the tags: ${e instanceof Error ? e.message : e}`);
    } finally {
      savingTags = false;
    }
  }

  // ---------------------------------------------------------------- link mode
  type LinkTab = "samples" | "at" | "scan";
  let tab = $state<"file" | "link">("file");
  let linkUrl = $state("");
  let linkInfo = $state<{ title: string; duration: number; uploader: string; thumbnail: string; isLive: boolean } | null>(null);
  let linkInfoUrl = $state("");
  let linkChecking = $state(false);
  let linkError = $state<SongIdError | null>(null);
  let linkMode = $state<LinkTab>("samples");
  let linkAt = $state("0:10");
  let linkInterval = $state(30);
  let linkBusy = $state(false);
  let linkStatus = $state("");
  let linkDone = $state(0);
  let linkTotal = $state(0);
  let linkHits = $state<LinkMatch[]>([]);
  let linkNoMatch = $state(false);
  let linkGen = 0;
  let linkDlId = "";
  let linkLastReqAt = 0;
  const linkReqIds = new Set<string>();

  const linkInfoCurrent = $derived(linkInfo && linkInfoUrl === linkUrl.trim() ? linkInfo : null);
  const linkSamplesPreview = $derived.by(() => {
    const info = linkInfoCurrent;
    if (!info || !(info.duration > 0)) return [] as LinkSample[];
    return linkMode === "scan" ? scanSamples(info.duration, linkInterval) : linkMode === "at" ? atSample(info.duration, parseTime(linkAt) ?? 0) : defaultLinkSamples(info.duration);
  });
  const scanEta = $derived.by(() => {
    if (linkMode !== "scan" || !linkInfoCurrent) return "";
    if (!(linkInfoCurrent.duration > 0)) return "Length is unknown until the audio is read; the clip is fetched once, then spot-checked.";
    const n = linkSamplesPreview.length;
    return `About ${fmtEta(estimateScanSeconds(n, import.meta.env.DEV ? ((window as any).__songidTest?.throttle_ms ?? DEFAULT_THROTTLE_MS) : DEFAULT_THROTTLE_MS))} for ${n} sample${n === 1 ? "" : "s"} (requests are spaced about ${Math.round((import.meta.env.DEV ? ((window as any).__songidTest?.throttle_ms ?? DEFAULT_THROTTLE_MS) : DEFAULT_THROTTLE_MS) / 100) / 10} s apart).`;
  });

  function linkHook(): SongIdTestHook | undefined {
    return import.meta.env.DEV ? ((window as any).__songidTest as SongIdTestHook | undefined) : undefined;
  }

  async function checkLink() {
    if (linkBusy) return;
    const u = linkUrl.trim();
    const bad = linkUrlError(u);
    if (bad) {
      linkError = bad;
      linkInfo = null;
      linkInfoUrl = "";
      return;
    }
    linkChecking = true;
    linkError = null;
    linkInfo = null;
    linkInfoUrl = "";
    linkHits = [];
    linkNoMatch = false;
    try {
      if (!navigator.onLine) throw new SongIdError("offline", "You seem to be offline. Connect to the internet and try again.");
      const r = await runCapture("yt-dlp", ["-J", "--no-warnings", "--no-playlist", "--ignore-config", u]);
      if (r.code !== 0) throw mapYtdlpError(r.stderr, navigator.onLine);
      let j: unknown;
      try { j = JSON.parse(r.stdout); } catch { throw new SongIdError("unexpected", "yt-dlp sent a response Kit doesn't understand."); }
      const info = parseYtdlpInfo(j, u);
      if (info.isLive) throw new SongIdError("live", "Live streams can't be identified. Wait until the video is a normal recording.");
      linkInfo = info;
      linkInfoUrl = u;
    } catch (e) {
      linkError = e instanceof SongIdError ? e : new SongIdError("download", e instanceof Error ? e.message : String(e));
    } finally {
      linkChecking = false;
    }
  }

  function cancelLink() {
    linkGen++;
    if (linkDlId) { void cancelProcess(linkDlId); linkDlId = ""; }
    for (const id of linkReqIds) void songidCancel(id);
    linkReqIds.clear();
    linkBusy = false;
    linkStatus = "";
    linkDone = 0;
  }

  function linkReset() {
    if (linkBusy || linkChecking) cancelLink();
    linkUrl = "";
    linkInfo = null;
    linkInfoUrl = "";
    linkError = null;
    linkHits = [];
    linkNoMatch = false;
    linkChecking = false;
    linkDone = 0;
    linkTotal = 0;
  }

  function switchTab(t: "file" | "link") {
    if (t === tab) return;
    if (busy || phase === "details") cancel();
    if (linkBusy || linkChecking) cancelLink();
    tab = t;
  }

  function linkAlive(my: number) {
    if (my !== linkGen) throw new SongIdError("cancelled", "");
  }

  function sleepAbortable(ms: number, my: number, tick: (left: number) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const end = Date.now() + ms;
      const check = () => {
        if (my !== linkGen) {
          clearInterval(iv);
          reject(new SongIdError("cancelled", ""));
          return;
        }
        const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
        tick(left);
        if (Date.now() >= end) {
          clearInterval(iv);
          resolve();
        }
      };
      const iv = setInterval(check, 200);
      check();
    });
  }

  async function downloadLinkClip(my: number, url: string, sample: LinkSample, dir: string, label: string): Promise<string> {
    const sub = await uniquePath(dir, "clip");
    await makeDir(sub);
    const bin = (await engines()).ffmpeg_dir; // the FFmpeg that runs now (updated or bundled)
    const id = newProcId("songid-dl");
    linkDlId = id;
    const args = ["--no-warnings", "--no-playlist", "--ignore-config", "--no-mtime", "--no-colors", "--newline", "--ffmpeg-location", bin, "-P", sub, "-o", "audio.%(ext)s", "-f", "ba/b"];
    if (!sample.whole) args.push("--download-sections", `*${sample.start.toFixed(2)}-${(sample.start + sample.length).toFixed(2)}`, "--force-keyframes-at-cuts");
    args.push(url);
    linkStatus = label;
    const r = await runProcess("yt-dlp", args, {
      id,
      onLine: (line) => {
        const m = /\[download\]\s+([\d.]+)%/.exec(line);
        if (m) linkStatus = `${label} ${Math.floor(Number(m[1]))}%`;
      },
    });
    if (linkDlId === id) linkDlId = "";
    linkAlive(my);
    if (r.cancelled) throw new SongIdError("cancelled", "");
    if (r.code !== 0) throw mapYtdlpError(r.stderr, navigator.onLine);
    const files = (await listDir(sub)).filter((e) => !e.is_dir && !/\.(part|ytdl|temp)$/i.test(e.name));
    linkAlive(my);
    if (!files.length) throw mapYtdlpError(r.stderr || "no output file", navigator.onLine);
    return files[0].path;
  }

  async function recognizeClip(my: number, path: string, start: number, length: number, reqId: string, label: string, test?: SongIdTestHook): Promise<SongMatch | null> {
    linkAlive(my);
    if (!(length >= MIN_SECONDS - 0.05)) return null;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await songidSample(reqId, path, start, length);
    } catch (e) {
      const m = mapBackendError(e);
      if (m.code === "corrupt" || m.code === "unsupported") return null;
      throw m;
    }
    linkAlive(my);
    const pcm = pcmFromBytes(bytes);
    const secs = pcm.length / SAMPLE_RATE;
    if (secs < MIN_SECONDS - 0.05) return null;
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
    if (peak < 100) return null;
    linkStatus = `${label}: making the audio fingerprint…`;
    const sig = makeSignature(pcm);
    if (peakCount(sig) < 10) return null;
    linkStatus = `${label}: asking the recognition service…`;
    let reply;
    try {
      reply = await songidRecognize(reqId, signatureUri(sig), Math.round((sig.samples / SAMPLE_RATE) * 1000), test);
    } catch (e) {
      throw mapBackendError(e);
    }
    linkAlive(my);
    return parseRecognition(checkReply(reply));
  }

  async function recognizeWithRetry(my: number, path: string, start: number, length: number, reqId: string, label: string, test?: SongIdTestHook): Promise<SongMatch | null> {
    const throttle = test?.throttle_ms ?? DEFAULT_THROTTLE_MS;
    const baseBackoff = test?.backoff_ms ?? DEFAULT_BACKOFF_MS;
    for (let attempt = 0; ; attempt++) {
      linkAlive(my);
      const waitMs = Math.max(0, linkLastReqAt + throttle - Date.now());
      if (waitMs > 0) {
        linkStatus = `Next request in ${Math.ceil(waitMs / 1000)} s…`;
        await sleepAbortable(waitMs, my, (left) => (linkStatus = `Next request in ${left} s…`));
      }
      linkAlive(my);
      linkLastReqAt = Date.now();
      try {
        return await recognizeClip(my, path, start, length, reqId, label, test);
      } catch (e) {
        if (e instanceof SongIdError && e.code === "ratelimit" && attempt < 4) {
          const wait = backoffMs(attempt + 1, baseBackoff);
          linkStatus = `Waiting for the service… retrying in ${Math.ceil(wait / 1000)} s`;
          await sleepAbortable(wait, my, (left) => (linkStatus = `Waiting for the service… retrying in ${left} s`));
          continue;
        }
        throw e;
      }
    }
  }

  async function identifyLink() {
    if (linkBusy || linkChecking) return;
    const info = linkInfoCurrent;
    const bad = linkUrlError(linkUrl);
    if (!info) {
      linkError = new SongIdError("invalid", "Check the link first so Kit can read its title and length.");
      return;
    }
    if (bad) {
      linkError = bad;
      return;
    }
    const url = linkUrl.trim();
    const atTime = parseTime(linkAt);
    if (linkMode === "at" && (atTime === null || atTime < 0)) {
      linkError = new SongIdError("invalid", "Enter the time to identify at (for example 0:12 or 1:05).");
      return;
    }
    if (linkMode === "at" && info.duration > 0 && atTime! >= info.duration) {
      linkError = new SongIdError("invalid", `The video is only ${fmtPos(info.duration)} long.`);
      return;
    }
    const test = linkHook();
    const my = ++linkGen;
    linkBusy = true;
    linkError = null;
    linkHits = [];
    linkNoMatch = false;
    linkDone = 0;
    linkTotal = 0;
    linkLastReqAt = 0;
    linkStatus = "Preparing…";
    let tmpRoot = "";
    try {
      if (!navigator.onLine) throw new SongIdError("offline", "You seem to be offline. Connect to the internet and try again.");
      tmpRoot = await uniquePath(await tempDir(), "kit-songid-link");
      await makeDir(tmpRoot);
      let duration = info.duration;
      let wholeLocal = "";
      const makeSamples = (dur: number) => linkMode === "scan" ? scanSamples(dur, linkInterval) : linkMode === "at" ? atSample(dur, atTime ?? 0) : defaultLinkSamples(dur);
      let samples: LinkSample[] = makeSamples(duration);
      if (!(duration > 0) || samples.some((s) => s.whole)) {
        wholeLocal = await downloadLinkClip(my, url, { start: 0, length: duration, whole: true, fpOffset: 0, fpLength: 0 }, tmpRoot, "Downloading the audio…");
        linkAlive(my);
        if (!(duration > 0)) {
          linkStatus = "Reading the audio length…";
          const aid = newProcId("songid-len");
          linkReqIds.add(aid);
          const a = await songidAnalyze(aid, wholeLocal, 32);
          linkReqIds.delete(aid);
          linkAlive(my);
          if (!(a.duration > 0)) throw new SongIdError("corrupt", "The downloaded audio couldn't be decoded.");
          duration = a.duration;
          samples = makeSamples(duration);
        }
        if (duration < MIN_SECONDS) throw new SongIdError("short", `The audio is only ${duration.toFixed(1)} s long. Song recognition needs at least ${MIN_SECONDS} seconds.`);
      }
      linkTotal = samples.length;
      for (let i = 0; i < samples.length; ) {
        linkAlive(my);
        const sample = samples[i];
        linkDone = i;
        const tLabel = fmtPos(sample.whole && linkMode !== "scan" ? sample.fpOffset : sample.start);
        const label = `Sample ${i + 1} of ${samples.length} at ${tLabel}`;
        let path: string;
        if (wholeLocal) {
          path = wholeLocal;
        } else {
          linkStatus = `${label}: downloading…`;
          path = await downloadLinkClip(my, url, sample, tmpRoot, `${label}: downloading…`);
        }
        linkAlive(my);
        const fpStart = wholeLocal ? (sample.whole ? sample.fpOffset : sample.start + sample.fpOffset) : sample.fpOffset;
        const fpLen = Math.max(0, Math.min(sample.fpLength || LINK_SAMPLE_SECS, duration > 0 ? duration - fpStart : sample.fpLength));
        const reqId = newProcId("songid-req");
        linkReqIds.add(reqId);
        let match: SongMatch | null = null;
        try {
          match = await recognizeWithRetry(my, path, fpStart, fpLen, reqId, label, test);
        } catch (e) {
          linkReqIds.delete(reqId);
          if (e instanceof SongIdError && (e.code === "nomatch" || e.code === "silent" || e.code === "short")) match = null;
          else throw e;
        }
        linkReqIds.delete(reqId);
        linkAlive(my);
        if (!wholeLocal) await removeFile(path).catch(() => {});
        if (match) {
          const time = sample.whole ? (linkMode === "scan" ? 0 : sample.fpOffset) : sample.start;
          if (linkMode === "scan") mergeScanHit(linkHits, time, sample.whole ? duration : sample.length, match);
          else mergeTimedMatch(linkHits, time, match);
          i += linkMode === "scan" ? 2 : 1;
        } else {
          i += 1;
        }
        linkAlive(my);
        if (i > samples.length) i = samples.length;
        linkDone = Math.min(i, samples.length);
      }
      if (!linkHits.length) {
        linkNoMatch = true;
      } else {
        linkStatus = "Looking up more details…";
        for (const hit of linkHits) {
          linkAlive(my);
          const u = lookupUrl(hit.match);
          if (!u) continue;
          const did = newProcId("songid-detail");
          linkReqIds.add(did);
          try {
            const r = await songidLookup(did, u);
            if (r.status === 200) hit.match = mergeItunes(hit.match, JSON.parse(r.body));
          } catch { /* extra details are optional */ }
          linkReqIds.delete(did);
        }
      }
    } catch (e) {
      if (my === linkGen) {
        if (e instanceof SongIdError && e.code === "cancelled") { /* cancelled */ }
        else linkError = e instanceof SongIdError ? e : mapBackendError(e);
      }
    } finally {
      if (my === linkGen) {
        linkBusy = false;
        linkStatus = "";
        linkDone = 0;
        linkTotal = 0;
      }
      linkDlId = "";
      if (tmpRoot) await removeFile(tmpRoot).catch(() => {});
    }
  }
</script>

<svelte:window bind:devicePixelRatio={dpr} />
<ToolHeader />
<div class="scroll pad" id="songid-root">
  <div class="songid">
    <div class="tabs seg" role="tablist" aria-label="Input type">
      <button id="songid-tab-file" role="tab" aria-selected={tab === "file"} class:on={tab === "file"} onclick={() => switchTab("file")}>File</button>
      <button id="songid-tab-link" role="tab" aria-selected={tab === "link"} class:on={tab === "link"} onclick={() => switchTab("link")}>Link</button>
    </div>
    {#if tab === "file"}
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
          {#if result.artwork && art[result.artwork]}<img src={art[result.artwork]} alt={`Cover of ${result.title}`} referrerpolicy="no-referrer" onerror={(e) => ((e.target as HTMLImageElement).style.display = "none")} />{/if}
          <Icon name="music" size={40} />
        </div>
        <div class="info">
          <div class="flex titlebar">
            <div class="grow">
              <h2 id="songid-title">{result.title}</h2>
              {#if result.artist}<p class="artist" id="songid-artist">{result.artist}</p>{/if}
            </div>
            <div class="flex result-actions">
              <button class="primary" id="songid-copyall" onclick={() => copyText(copyAllText(result!), "Song information copied")}><Icon name="copy" size={14} />Copy All Information</button>
              {#if result.artwork}<button id="songid-save-cover" disabled={savingCover} onclick={() => saveCover(result!)}><Icon name="folder" size={14} />Save cover art</button>{/if}
              {#if file}<button id="songid-write-tags" disabled={savingTags} onclick={() => writeTags(result!, file!.path)}><Icon name="file" size={14} />Write to tags</button>{/if}
            </div>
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
    {:else}
      {#if !linkInfoCurrent}
        <section class="panel stack">
          <label for="songid-link-url"><strong>Video link</strong> <small>YouTube, TikTok, Instagram, X, SoundCloud… anything Download Video supports</small></label>
          <div class="flex">
            <div class="field grow"><Icon name="link" /><input id="songid-link-url" placeholder="https://…" bind:value={linkUrl}
              onkeydown={(e) => { if (e.key === "Enter") void checkLink(); }}
              onpaste={() => setTimeout(() => { if (linkUrl.trim()) void checkLink(); }, 60)}
              spellcheck="false" autocomplete="off" disabled={linkBusy} /></div>
            <button id="songid-link-check" class="outline" disabled={!linkUrl.trim() || linkChecking || linkBusy} onclick={checkLink}>{linkChecking ? "Checking…" : "Check link"}</button>
          </div>
          <small>Kit downloads only short audio sections and sends just their fingerprints to Shazam. Temporary audio is deleted afterwards.</small>
        </section>
      {:else}
        <section class="panel flex" id="songid-link-meta">
          {#if linkInfoCurrent.thumbnail}<img class="thumb" src={linkInfoCurrent.thumbnail} alt="" referrerpolicy="no-referrer" />{:else}<div class="thumb"><Icon name="play" /></div>{/if}
          <div class="grow">
            <strong class="cut" id="songid-link-title">{linkInfoCurrent.title}</strong>
            <small>{linkInfoCurrent.uploader}{linkInfoCurrent.duration ? ` · ${fmtDuration(linkInfoCurrent.duration)}` : " · length unknown"}</small>
          </div>
          <button onclick={linkReset} disabled={linkBusy}>Change link</button>
        </section>
        <section class="panel stack" id="songid-link-options">
          <div class="between">
            <strong>What to identify</strong>
            <div class="seg" role="radiogroup" aria-label="What to identify">
              <button id="songid-mode-samples" class:on={linkMode === "samples"} onclick={() => (linkMode = "samples")} disabled={linkBusy}>3 samples</button>
              <button id="songid-mode-at" class:on={linkMode === "at"} onclick={() => (linkMode = "at")} disabled={linkBusy}>Identify at…</button>
              <button id="songid-mode-scan" class:on={linkMode === "scan"} onclick={() => (linkMode = "scan")} disabled={linkBusy}>Scan whole video</button>
            </div>
          </div>
          {#if linkMode === "at"}
            <div class="flex controls"><label class="inline-opts">Time <input id="songid-link-at" type="text" bind:value={linkAt} placeholder="0:12" disabled={linkBusy} spellcheck="false" /></label><small>Start of the section to identify</small></div>
          {/if}
          {#if linkMode === "scan"}
            <div class="flex controls"><label class="inline-opts">Every <input id="songid-link-interval" type="number" min="5" max="600" step="5" bind:value={linkInterval} disabled={linkBusy} /> s</label><small id="songid-scan-eta">{scanEta}</small></div>
          {/if}
          {#if linkMode === "samples"}<small>Checks about 20%, 50% and 80% into the video. Short clips (under 30 s) are fetched whole.</small>{/if}
          {#if linkMode === "at"}<small>Downloads one ~15 s section at that time and identifies it.</small>{/if}
          {#if linkMode === "scan"}<small>Samples every {linkInterval} s and merges consecutive matches of the same song. Requests are throttled to avoid rate limits.</small>{/if}
        </section>
      {/if}
      {#if linkError}
        <section class="panel error" id="songid-link-error" data-code={linkError.code} class:soft={linkError.code === "cancelled" || linkError.code === "nomatch"} role="alert">
          <Icon name="alert" size={18} />
          <div class="grow">
            <strong>{ERROR_TITLES[linkError.code]}</strong>
            <p>{linkError.message}</p>
          </div>
        </section>
      {/if}
      {#if linkBusy}
        <section class="panel progress" id="songid-link-progress" aria-live="polite">
          <div class="flex">
            <span class="spinner" aria-hidden="true"></span>
            <strong class="grow" id="songid-link-status">{linkStatus || "Working…"}</strong>
            {#if linkTotal > 0}<small class="muted">Sample {Math.min(linkDone + 1, linkTotal)} of {linkTotal}</small>{/if}
            <button id="songid-link-cancel" onclick={cancelLink}>Cancel</button>
          </div>
          <progress max={linkTotal || 1} value={Math.min(linkDone, linkTotal)}></progress>
        </section>
      {/if}
      {#if linkNoMatch}
        <section class="panel error soft" id="songid-link-nomatch" role="status">
          <Icon name="info" size={18} />
          <div class="grow">
            <strong>Couldn't identify a song</strong>
            <p>No match was found in the checked parts. The music may be too quiet under speech, or the song may not be in Shazam's catalogue. Try "Identify at…" with a timestamp where the music is clear.</p>
          </div>
        </section>
      {/if}
      {#if linkHits.length}
        <div id="songid-link-results" class="stack">
          {#each linkHits as hit, hi (hi)}
            <section class="panel result link-result" data-index={hi}>
              <div class="art">
                {#if hit.match.artwork && art[hit.match.artwork]}<img src={art[hit.match.artwork]} alt={`Cover of ${hit.match.title}`} referrerpolicy="no-referrer" onerror={(e) => ((e.target as HTMLImageElement).style.display = "none")} />{/if}
                <Icon name="music" size={40} />
              </div>
              <div class="info">
                <div class="flex titlebar">
                  <div class="grow">
                    <h2 class="link-title">{hit.match.title}</h2>
                    {#if hit.match.artist}<p class="artist link-artist">{hit.match.artist}</p>{/if}
                  </div>
                  <div class="flex result-actions">
                    <button class="primary link-copy" onclick={() => copyText(linkCopyText(hit, linkInfoCurrent?.title ?? linkUrl), "Song information copied")}><Icon name="copy" size={14} />Copy result</button>
                    {#if hit.match.artwork}<button class="link-save-cover" disabled={savingCover} onclick={() => saveCover(hit.match)}><Icon name="folder" size={14} />Save cover art</button>{/if}
                  </div>
                </div>
                {#if linkMode === "scan" && hit.ranges.length}
                  <p class="found-at" id={hi === 0 ? "songid-link-times" : undefined}>In the video: {hit.ranges.map((r) => `${fmtPos(r.start)}–${fmtPos(r.end)}`).join(", ")}</p>
                {:else if hit.times.length}
                  <p class="found-at" id={hi === 0 ? "songid-link-times" : undefined}>Matched at {hit.times.map(fmtPos).join(", ")}</p>
                {/if}
                <dl class="link-fields">
                  {#each hit.match.fields as f (f.key)}
                    <div class="field-row" data-key={f.key}>
                      <dt>{f.label}</dt>
                      <dd><span class="val" class:mono={f.key === "isrc"}>{f.value}</span>{#if f.source !== "Shazam"}<small class="src">{f.source}</small>{/if}</dd>
                      <button class="icon copy" aria-label={`Copy ${f.label}`} title={`Copy ${f.label}`} onclick={() => copyText(f.value, `${f.label} copied`)}><Icon name="copy" size={14} /></button>
                    </div>
                  {/each}
                </dl>
                <div class="links">
                  {#each hit.match.links as l (l.key)}
                    <button class="link" data-key={l.key} title={l.url} onclick={() => openLink(l.url)}><Icon name={l.search ? "search" : "open"} size={14} />{l.label}{#if l.search}<small>search</small>{/if}</button>
                  {/each}
                </div>
              </div>
            </section>
          {/each}
        </div>
      {/if}
      <p class="privacy" id="songid-link-privacy">
        <Icon name="globe" size={14} />
        <span><b>Online recognition.</b> Kit reads the link's title and length with yt-dlp, downloads only short audio sections, turns each into an audio
          fingerprint locally and sends just that fingerprint to Shazam's recognition service: no audio, link, tags or location. If a song is found, its
          cover image and extra details are loaded from Apple. Temporary audio files are deleted afterwards, and there is no history.</span>
      </p>
    {/if}
  </div>
</div>
<footer>
  {#if tab === "file"}
    <div class="flex grow"><Icon name="songid" /><span>{file ? (result ? `Found: ${result.title}` : `Section ${fmtClock(selStart)}–${fmtClock(selStart + selLen)}`) : "No file yet"}</span></div>
    {#if file || result || error}<button id="songid-reset" onclick={reset}><Icon name="reset" size={14} />Reset</button>{/if}
    {#if result}<button id="songid-another" onclick={() => { reset(); void pick(); }}>Identify another song</button>{/if}
    {#if busy}
      <button class="primary" onclick={cancel}>Cancel</button>
    {:else}
      <button class="primary" id="songid-identify" disabled={!file || !!loading} onclick={identify}>Identify Song <Icon name="songid" size={14} /></button>
    {/if}
  {:else}
    <div class="flex grow"><Icon name="songid" /><span>{linkBusy ? (linkStatus || "Working…") : linkHits.length ? `Found ${linkHits.length} song${linkHits.length === 1 ? "" : "s"}` : linkNoMatch ? "No match" : linkInfoCurrent ? linkInfoCurrent.title : "No link checked"}</span></div>
    {#if linkUrl || linkInfo || linkHits.length || linkError}<button id="songid-link-reset" onclick={linkReset}><Icon name="reset" size={14} />Reset</button>{/if}
    {#if linkBusy}
      <button class="primary" onclick={cancelLink}>Cancel</button>
    {:else}
      <button class="primary" id="songid-link-identify" disabled={!linkInfoCurrent || linkChecking} onclick={identifyLink}>{linkMode === "scan" ? "Scan whole video" : "Identify Song"} <Icon name="songid" size={14} /></button>
    {/if}
  {/if}
</footer>

<style>
  .songid { display: grid; gap: var(--l); max-width: 1100px; }
  .tabs { justify-self: start; }
  .result-actions { flex-wrap: wrap; justify-content: flex-end; }
  .thumb { width: 128px; height: 72px; object-fit: cover; border-radius: var(--r); background: var(--base); flex: none; }
  div.thumb { display: grid; place-items: center; color: var(--muted); }
  .found-at { margin: 0; color: var(--accent); font-weight: 500; }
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
