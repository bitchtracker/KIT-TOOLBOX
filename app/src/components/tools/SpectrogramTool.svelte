<script lang="ts">
  import { hit } from "../../lib/keys.svelte";
  import { untrack } from "svelte";
  import { open, save } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, cancelProcess, expandPaths, extOf, newProcId, reveal, runCapture, runProcess, stemOf, writeFile } from "../../lib/backend";
  import { AUDIO_EXT, VIDEO_EXT, lastLines } from "../../lib/media";
  import { saveSettings, settings, toast } from "../../lib/state.svelte";
  import { copyText, onDrop, saveAndShow } from "../../lib/toolkit";
  import {
    COLOR_MAPS, FFT_SIZES, WINDOWS, ampToDb, decodeFormat, dequantDb, fmtDb, fmtHz, fmtTime, freqAtY, levelColors, noteName, parseLoudnorm,
    parseProbe, rowBins, statsText, trackLabel, type AudioTrack, type ColorMapName, type Loudness, type ProbeInfo, type StatsBlock, type WindowKind,
  } from "../../lib/spectro";
  import { onVizProgress, vizClose, vizOpen, vizPeaks, vizStats, type Clip, type OpenInfo, type RangeStats } from "./spectrogram/api";
  import { SpecBuf, SpecEngine, SpecImage, pumpColumns } from "./spectrogram/compute";
  import {
    GUT, RGUT, RULER, drawOverlay, drawSpec, drawWave, specRows, type Layer, type PeakSet,
  } from "./spectrogram/draw";
  import { Player } from "./spectrogram/player";
  import type { Lane } from "./spectrogram/spectro.worker";

  const TOOL_ID = "spectrogram";
  const MIN_SPP = 0.125;
  const SPEC_H = 320;
  const EXT = [...AUDIO_EXT, ...VIDEO_EXT];

  // ---------------------------------------------------------------- options (remembered)
  const saved = (settings.toolOptions[TOOL_ID] ?? {}) as Record<string, any>;
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && v >= lo && v <= hi ? v : d);
  const o = $state({
    log: saved.log !== false,
    fft: ((FFT_SIZES as readonly number[]).includes(saved.fft) ? saved.fft : 2048) as number,
    win: (WINDOWS.some((w) => w.value === saved.win) ? saved.win : "hann") as WindowKind,
    cmap: (COLOR_MAPS.some((c) => c.value === saved.cmap) ? saved.cmap : "magma") as ColorMapName,
    dbMin: num(saved.dbMin, -150, -20, -100),
    dbMax: num(saved.dbMax, -40, 0, 0),
    ms: saved.ms === true,
    lane: (["mid", "left", "right", "side"].includes(saved.lane) ? saved.lane : "mid") as Lane,
    follow: saved.follow !== false,
    loop: saved.loop === true,
    volume: num(saved.volume, 0, 1, 1),
  });
  $effect(() => {
    const v = $state.snapshot(o);
    untrack(() => {
      settings.toolOptions[TOOL_ID] = v;
      saveSettings();
    });
  });

  // ---------------------------------------------------------------- session state
  type Phase = "idle" | "probing" | "decoding" | "ready" | "error";
  let phase = $state<Phase>("idle");
  let errMsg = $state("");
  let file = $state<{ path: string; name: string } | null>(null);
  let probe = $state.raw<ProbeInfo | null>(null);
  let trackIdx = $state(0);
  let info = $state.raw<OpenInfo | null>(null);
  let decoded = $state(0);
  let estFrames = $state(0);
  let fmt = $state({ rate: 48000, channels: 2 as 1 | 2 });
  let sid = "";
  let openGen = 0;
  let idSeq = 0;

  const stereo = $derived(fmt.channels === 2);
  const laneNames = $derived(stereo ? (o.ms ? ["Mid", "Side"] : ["Left", "Right"]) : ["Mono"]);
  const allLaneNames = $derived(stereo ? ["Left", "Right", "Mid", "Side"] : ["Mono"]);
  const waveH = $derived(RULER + laneNames.length * (stereo ? 100 : 150));
  const duration = $derived(info ? info.frames / info.rate : decoded / fmt.rate);
  const clips = $derived<Clip[]>(info ? [...info.clips].sort((a, b) => a.start - b.start) : []);

  const totalFrames = () => (info ? info.frames : Math.max(estFrames, decoded));

  // ---------------------------------------------------------------- view (shared by waveform and spectrogram)
  let stageEl = $state<HTMLElement>();
  let cw = $state(0);
  let waveCv = $state<HTMLCanvasElement>();
  let specCv = $state<HTMLCanvasElement>();
  const plotW = $derived(Math.max(100, cw - GUT - RGUT));
  let view = $state.raw({ start: 0, spp: 1 });
  let fitted = true;

  const maxSpp = () => Math.max(MIN_SPP, totalFrames() / plotW);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

  function setView(start: number, spp: number) {
    const s = clamp(spp, MIN_SPP, maxSpp());
    const old = view;
    view = { start: clamp(start, 0, Math.max(0, totalFrames() - s * plotW)), spp: s };
    fitted = s >= maxSpp() - 1e-9;
    if (view.start === old.start && view.spp === old.spp) return;
    requestPeaks();
    if (specBuf && specBuf.cols === plotW && view.spp === old.spp) {
      const d = Math.round((view.start - specBuf.start) / view.spp);
      if (Math.abs(specBuf.start + d * view.spp - view.start) < view.spp * 1e-6) {
        specBuf.shift(d);
        specRepaint();
        scheduleCompute();
        requestDraw();
        return;
      }
    }
    specReset();
    requestDraw();
  }
  const fit = () => setView(0, maxSpp());
  function panTo(start: number) {
    setView(view.start + Math.round((start - view.start) / view.spp) * view.spp, view.spp);
  }
  function zoomAt(factor: number, anchorPx: number) {
    const f = view.start + anchorPx * view.spp;
    const spp = clamp(view.spp * factor, MIN_SPP, maxSpp());
    setView(f - anchorPx * spp, spp);
  }
  const zoomBy = (factor: number) => zoomAt(factor, plotW / 2);
  function zoomSelection() {
    if (!sel) return;
    setView(sel.a, Math.max(MIN_SPP, (sel.b - sel.a) / plotW));
  }
  const center = (f: number) => panTo(f - (view.spp * plotW) / 2);
  const ensureVisible = (f: number) => {
    if (f < view.start || f > view.start + view.spp * plotW) center(f);
  };

  // ---------------------------------------------------------------- waveform peaks
  let peaks: PeakSet | null = null;
  let peaksSeq = 0;
  let peaksTimer: ReturnType<typeof setTimeout> | undefined;
  const requestPeaks = () => {
    clearTimeout(peaksTimer);
    peaksTimer = setTimeout(fetchPeaks, 15);
  };
  async function fetchPeaks() {
    if (!sid || plotW < 50) return;
    const my = ++peaksSeq, v = view, id = sid;
    const ms = o.ms && fmt.channels === 2;
    try {
      const data = await vizPeaks(id, v.start, v.start + v.spp * plotW, plotW, ms);
      if (my !== peaksSeq || id !== sid) return;
      peaks = { data, start: v.start, spp: v.spp, cols: plotW, lanes: fmt.channels === 2 ? 2 : 1 };
      requestDraw();
    } catch {
      /* session closed meanwhile */
    }
  }

  // ---------------------------------------------------------------- spectrogram pipeline
  let engine: SpecEngine | null = null;
  let specBuf: SpecBuf | null = null;
  let specImg: SpecImage | null = null;
  let ghost: Layer | null = null;
  let ranges: Int32Array = new Int32Array(0);
  let colors: Uint32Array = new Uint32Array(256);
  let ticket = 0;
  let computeTimer: ReturnType<typeof setTimeout> | undefined;
  let specBusy = $state(false);

  function buildStyle() {
    if (!specBuf) return;
    ranges = rowBins(specRows(SPEC_H), specBuf.nb, fmt.rate / 2, o.log);
    colors = levelColors(o.cmap, o.dbMin, o.dbMax);
  }
  function specReset() {
    if (phase !== "ready" || !info || plotW < 50) return;
    if (specBuf?.any && specImg) ghost = { canvas: specImg.snapshot(), start: specBuf.start, spp: specBuf.spp, width: specBuf.cols };
    specBuf = new SpecBuf(plotW, o.fft / 2 + 1, view.start, view.spp);
    const rows = specRows(SPEC_H);
    if (!specImg || specImg.w !== plotW || specImg.rows !== rows) specImg = new SpecImage(plotW, rows);
    else {
      specImg.clear();
      specImg.flush();
    }
    buildStyle();
    scheduleCompute();
    requestDraw();
  }
  function specRepaint() {
    if (!specBuf || !specImg) return;
    buildStyle();
    specImg.clear();
    specImg.paint(specBuf, 0, specBuf.cols, ranges, colors);
    specImg.flush();
    requestDraw();
  }
  function scheduleCompute() {
    ticket++;
    clearTimeout(computeTimer);
    computeTimer = setTimeout(runPump, 90);
  }
  function runPump() {
    const buf = specBuf, img = specImg;
    if (!buf || !img || !sid || phase !== "ready") return;
    engine ??= new SpecEngine();
    const my = ++ticket;
    const alive = () => my === ticket && specBuf === buf;
    specBusy = true;
    pumpColumns({
      id: sid, engine, buf, channels: fmt.channels, size: o.fft, window: o.win, lane: o.lane, alive,
      onBatch: (c0, c1) => {
        img.paint(buf, c0, c1, ranges, colors);
        img.flush();
        requestDraw();
      },
    })
      .then(() => {
        if (!alive()) return;
        specBusy = false;
        if (buf.complete) ghost = null;
        requestDraw();
      })
      .catch((e) => {
        if (alive()) {
          specBusy = false;
          toast(`Spectrogram: ${e instanceof Error ? e.message : e}`);
        }
      });
  }

  // effects reacting to option changes
  $effect(() => {
    o.fft; o.win; o.lane;
    untrack(specReset);
  });
  $effect(() => {
    o.log; o.cmap; o.dbMin; o.dbMax;
    untrack(specRepaint);
  });
  $effect(() => {
    o.ms;
    untrack(requestPeaks);
  });
  $effect(() => {
    const v = o.volume;
    untrack(() => player?.setVolume(v));
  });
  // measure the stage; a new width or lane count needs a redraw (resizing a canvas clears it)
  $effect(() => {
    const el = stageEl;
    if (!el) return;
    const ro = new ResizeObserver(() => (cw = Math.floor(el.clientWidth)));
    ro.observe(el);
    cw = Math.floor(el.clientWidth);
    return () => ro.disconnect();
  });
  $effect(() => {
    cw; waveH;
    untrack(() => {
      if (!stageEl || cw < GUT + RGUT + 100) return;
      if (fitted) setView(0, maxSpp());
      else setView(view.start, view.spp);
      requestPeaks();
      specReset();
      draw();
    });
  });

  // ---------------------------------------------------------------- selection, cursor, readouts
  let sel = $state.raw<{ a: number; b: number } | null>(null);
  let cursor = $state(0);
  let playPos = $state(0);
  let playing = $state(false);
  let hoverX: number | null = null;
  let hoverY: number | null = null;
  let hoverWhich: "wave" | "spec" | null = null;
  let hoverText = $state("");
  let cursorStyle = $state("crosshair");

  const frameAt = (x: number) => view.start + (x - GUT) * view.spp;
  const xOf = (f: number) => GUT + (f - view.start) / view.spp;

  let selStats = $state.raw<RangeStats | null>(null);
  let selTimer: ReturnType<typeof setTimeout> | undefined;
  let selSeq = 0;
  function scheduleSelStats() {
    selStats = null;
    selLoud = null;
    clearTimeout(selTimer);
    const s = sel;
    if (!s || phase !== "ready") return;
    const my = ++selSeq, id = sid;
    selTimer = setTimeout(async () => {
      try {
        const r = await vizStats(id, s.a, s.b);
        if (my === selSeq && id === sid) selStats = r;
      } catch {
        /* closed */
      }
    }, 150);
  }

  function updateHover(which: "wave" | "spec", x: number, y: number) {
    const f = frameAt(x);
    const total = totalFrames();
    if (x < GUT || x > GUT + plotW || f < 0 || f > total || !info) {
      hoverText = "";
      return;
    }
    const t = f / info.rate;
    if (which === "wave") {
      if (y < RULER) { hoverText = fmtTime(t, 0.001); return; }
      const nl = laneNames.length, laneH = (waveH - RULER) / nl;
      const k = Math.min(nl - 1, Math.floor((y - RULER) / laneH));
      const yc = RULER + laneH * (k + 0.5);
      const amp = (yc - y) / (laneH / 2 - 3);
      hoverText = `${fmtTime(t, 0.001)} · ${laneNames[k]} ${amp.toFixed(3)} (${fmtDb(ampToDb(Math.abs(amp)))})`;
    } else {
      const rows = specRows(SPEC_H);
      if (y > rows) { hoverText = fmtTime(t, 0.001); return; }
      const nyq = info.rate / 2;
      const hz = freqAtY(y, rows, nyq, o.log);
      let level = "";
      if (specBuf) {
        const c = Math.floor((f - specBuf.start) / specBuf.spp);
        const r = Math.min(rows - 1, Math.max(0, Math.floor(y)));
        if (c >= 0 && c < specBuf.cols && specBuf.done[c] && ranges.length >= rows * 2) {
          let q = 0;
          for (let b = ranges[r * 2]; b < ranges[r * 2 + 1]; b++) q = Math.max(q, specBuf.cache[c * specBuf.nb + b]);
          level = ` · ${fmtDb(dequantDb(q), "dB")}`;
        }
      }
      const note = noteName(hz);
      hoverText = `${fmtHz(hz)}${note ? ` (${note})` : ""} · ${fmtTime(t, 0.001)}${level}`;
    }
  }

  // ---------------------------------------------------------------- canvas drawing
  let raf = 0;
  const requestDraw = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };
  function draw() {
    raf = 0;
    const w = cw;
    if (!w || !waveCv || !specCv) return;
    const cur = playing ? playPos : cursor;
    const ov = { w, start: view.start, spp: view.spp, sel, cursor: cur, playing, hoverX, hoverY };
    const g = waveCv.getContext("2d")!;
    drawWave(g, { w, h: waveH, start: view.start, spp: view.spp, rate: fmt.rate, peaks, laneNames, clips });
    drawOverlay(g, { ...ov, top: RULER, bottom: waveH, hoverY: hoverWhich === "wave" ? hoverY : null, hoverX: hoverWhich ? hoverX : null });
    const s = specCv.getContext("2d")!;
    const layers: Layer[] = [];
    if (ghost) layers.push(ghost);
    if (specBuf && specImg) layers.push({ canvas: specImg.canvas, start: specBuf.start, spp: specBuf.spp, width: specBuf.cols });
    drawSpec(s, { w, h: SPEC_H, start: view.start, spp: view.spp, rate: fmt.rate, layers, log: o.log, cmap: o.cmap, dbMin: o.dbMin, dbMax: o.dbMax });
    if (phase !== "ready") {
      s.fillStyle = "#a19f9c";
      s.font = '13px "Segoe UI", system-ui, sans-serif';
      s.textAlign = "center";
      s.fillText("The spectrogram appears when decoding has finished.", GUT + plotW / 2, specRows(SPEC_H) / 2);
    }
    drawOverlay(s, { ...ov, top: 0, bottom: specRows(SPEC_H), hoverY: hoverWhich === "spec" ? hoverY : null, hoverX: hoverWhich ? hoverX : null });
  }

  // ---------------------------------------------------------------- pointer interaction
  type Drag = { kind: "new" | "edge"; x0: number; f0: number; anchor: number; moved: boolean };
  let drag: Drag | null = null;
  const clampF = (f: number) => clamp(f, 0, totalFrames());

  function onDown(e: PointerEvent, which: "wave" | "spec") {
    if (e.button !== 0 || phase !== "ready") return;
    const x = e.offsetX;
    if (x < GUT || x > GUT + plotW) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    hoverWhich = which;
    const f = clampF(frameAt(x));
    if (sel) {
      if (Math.abs(xOf(sel.a) - x) <= 5) drag = { kind: "edge", x0: x, f0: f, anchor: sel.b, moved: true };
      else if (Math.abs(xOf(sel.b) - x) <= 5) drag = { kind: "edge", x0: x, f0: f, anchor: sel.a, moved: true };
    }
    drag ??= { kind: "new", x0: x, f0: f, anchor: f, moved: false };
  }
  function onMove(e: PointerEvent, which: "wave" | "spec") {
    const x = e.offsetX, y = e.offsetY;
    hoverX = clamp(x, GUT, GUT + plotW);
    hoverY = y;
    hoverWhich = which;
    if (drag) {
      const f = clampF(frameAt(x));
      if (drag.kind === "new" && !drag.moved && Math.abs(x - drag.x0) > 3) drag.moved = true;
      if (drag.moved) sel = { a: Math.min(drag.anchor, f), b: Math.max(drag.anchor, f) };
    } else {
      cursorStyle = sel && (Math.abs(xOf(sel.a) - x) <= 5 || Math.abs(xOf(sel.b) - x) <= 5) ? "col-resize" : "crosshair";
    }
    updateHover(which, x, y);
    requestDraw();
  }
  function onUp() {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.kind === "new" && !d.moved) {
      seek(clampF(d.f0));
      return;
    }
    if (sel && sel.b - sel.a < view.spp * 2) sel = null;
    scheduleSelStats();
    if (playing) void restartPlay();
    requestDraw();
  }
  function onLeave() {
    hoverX = hoverY = null;
    hoverWhich = null;
    hoverText = "";
    requestDraw();
  }
  function onWheel(e: WheelEvent) {
    if (phase === "idle" || phase === "probing") return;
    e.preventDefault();
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      panTo(view.start + (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * view.spp);
    } else {
      zoomAt(Math.exp(e.deltaY * 0.0015), clamp(e.offsetX - GUT, 0, plotW));
    }
  }
  function wheelAction(node: HTMLElement) {
    node.addEventListener("wheel", onWheel, { passive: false });
    return { destroy: () => node.removeEventListener("wheel", onWheel) };
  }
  function clearSel() {
    sel = null;
    scheduleSelStats();
    if (playing) void restartPlay();
    requestDraw();
  }

  // ---------------------------------------------------------------- playback
  let player: Player | null = null;
  let playRaf = 0;

  async function startPlay(from?: number) {
    if (!player || !info) return;
    const total = info.frames;
    let f = from ?? cursor;
    let end = total;
    let loop: { start: number; end: number } | null = null;
    const s = sel;
    if (s) {
      if (from === undefined && (f < s.a || f >= s.b)) f = s.a;
      if (f >= s.a && f < s.b) {
        end = s.b;
        if (o.loop) loop = { start: s.a, end: s.b };
      }
    } else if (o.loop) loop = { start: 0, end: total };
    if (f >= end - 1) f = s && end === s.b ? s.a : 0;
    cursor = f;
    playPos = f;
    playing = true;
    if (!playRaf) playRaf = requestAnimationFrame(playTick);
    try {
      await player.play(f, end, loop);
    } catch (e) {
      playing = false;
      toast(`Playback failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  function playTick() {
    playRaf = 0;
    if (!playing || !player) return;
    const p = player.position();
    if (p !== null) {
      playPos = p;
      if (o.follow && !drag && (p < view.start || p > view.start + view.spp * (plotW - 24))) panTo(p - view.spp * plotW * 0.05);
    }
    draw();
    playRaf = requestAnimationFrame(playTick);
  }
  function pausePlay() {
    const p = player?.pause();
    if (p !== null && p !== undefined) cursor = p;
    playing = false;
    requestDraw();
  }
  const togglePlay = () => (playing ? pausePlay() : void startPlay());
  async function restartPlay() {
    const p = player?.position();
    if (p !== null && p !== undefined) await startPlay(p);
  }
  function seek(f: number) {
    cursor = f;
    if (playing) void startPlay(f);
    else requestDraw();
  }
  function rewind() {
    const f = sel ? sel.a : 0;
    if (playing) void startPlay(f);
    else cursor = f;
    ensureVisible(f);
    requestDraw();
  }
  function onEnded() {
    playing = false;
    requestDraw();
  }
  function jumpClip(dir: 1 | -1) {
    const here = playing ? playPos : cursor;
    const c = dir > 0 ? clips.find((x) => x.start > here + 1) : [...clips].reverse().find((x) => x.start < here - 1);
    if (!c) {
      toast(dir > 0 ? "No clipped place after the cursor." : "No clipped place before the cursor.");
      return;
    }
    seek(c.start);
    ensureVisible(c.start);
  }

  function onKey(e: KeyboardEvent) {
    if (phase !== "ready" || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement;
    if (["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(t.tagName)) return;
    if (hit(e, "spectro.play")) togglePlay();
    else if (hit(e, "spectro.clear")) { if (!sel) return; clearSel(); e.stopPropagation(); } // no selection: Esc goes back to Home as usual
    else if (hit(e, "spectro.loop")) { o.loop = !o.loop; if (playing) void restartPlay(); }
    else if (hit(e, "spectro.zoomIn") || hit(e, "spectro.zoomInAlt")) zoomBy(0.5);
    else if (hit(e, "spectro.zoomOut")) zoomBy(2);
    else if (hit(e, "spectro.rewind")) rewind();
    else return;
    e.preventDefault();
  }

  // ---------------------------------------------------------------- loudness (ffmpeg loudnorm)
  let loud = $state.raw<Loudness | null>(null);
  let loudBusy = $state(false);
  let loudFail = $state(false);
  let selLoud = $state.raw<Loudness | null>(null);
  let selLoudBusy = $state(false);
  const procs = new Set<string>();

  async function loudness(range?: { from: number; len: number }): Promise<Loudness | null> {
    if (!file) return null;
    const args = ["-hide_banner", "-nostdin", "-vn"];
    if (range) args.push("-ss", range.from.toFixed(3), "-t", range.len.toFixed(3));
    args.push("-i", file.path, "-map", `0:a:${trackIdx}`, "-af", "loudnorm=print_format=json", "-f", "null", "-");
    const pid = newProcId("viz");
    procs.add(pid);
    try {
      const r = await runProcess("ffmpeg", args, { id: pid, keepLines: 4000 });
      return r.cancelled ? null : parseLoudnorm(r.stderr);
    } finally {
      procs.delete(pid);
    }
  }
  async function measureWhole() {
    const id = sid;
    loud = null;
    loudFail = false;
    loudBusy = true;
    try {
      const r = await loudness();
      if (id !== sid) return;
      loud = r;
      loudFail = !r;
    } catch {
      if (id === sid) loudFail = true;
    } finally {
      if (id === sid) loudBusy = false;
    }
  }
  async function measureSelection() {
    const s = sel;
    if (!s || !info) return;
    const id = sid;
    selLoudBusy = true;
    try {
      const r = await loudness({ from: s.a / info.rate, len: (s.b - s.a) / info.rate });
      if (id !== sid || sel !== s) return;
      selLoud = r;
      if (!r) toast("Couldn't measure the loudness of this selection (it may be too short; at least 0.4 s is needed).");
    } catch (e) {
      toast(String(e));
    } finally {
      selLoudBusy = false;
    }
  }

  // ---------------------------------------------------------------- opening files
  async function teardown() {
    ticket++;
    clearTimeout(computeTimer);
    clearTimeout(peaksTimer);
    clearTimeout(selTimer);
    peaksSeq++;
    selSeq++;
    player?.dispose();
    player = null;
    playing = false;
    for (const p of procs) void cancelProcess(p).catch(() => {});
    procs.clear();
    specBuf = null;
    specImg = null;
    ghost = null;
    peaks = null;
    specBusy = false;
    const old = sid;
    sid = "";
    if (old) await vizClose(old).catch(() => {});
  }

  async function openFile(path: string) {
    await teardown();
    const my = ++openGen;
    file = { path, name: baseName(path) };
    phase = "probing";
    errMsg = "";
    probe = null;
    info = null;
    sel = null;
    selStats = null;
    selLoud = null;
    loud = null;
    loudFail = false;
    cursor = 0;
    hoverText = "";
    try {
      const pr = await runCapture("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path]);
      if (my !== openGen) return;
      if (pr.code !== 0) throw new Error(lastLines(pr.stderr) || "Can't read this file.");
      const p = parseProbe(pr.stdout);
      if (!p.tracks.length) throw new Error("This file has no audio track.");
      probe = p;
      await startDecode(0, my);
    } catch (e) {
      if (my === openGen) fail(e);
    }
  }
  function fail(e: unknown) {
    phase = "error";
    errMsg = e instanceof Error ? e.message : String(e);
    requestDraw();
  }

  async function startDecode(track: number, my: number) {
    if (!probe || !file) return;
    await teardown();
    if (my !== openGen) return;
    trackIdx = track;
    fmt = decodeFormat(probe.tracks[track]);
    const id = `v${Date.now().toString(36)}${(idSeq++).toString(36)}`;
    sid = id;
    phase = "decoding";
    info = null;
    sel = null;
    selStats = null;
    selLoud = null;
    loud = null;
    cursor = 0;
    decoded = 0;
    estFrames = Math.round(probe.duration * fmt.rate);
    fitted = true;
    view = { start: 0, spp: Math.max(MIN_SPP, estFrames / plotW) };
    requestPeaks();
    requestDraw();
    try {
      const r = await vizOpen(id, file.path, track, fmt.rate, fmt.channels);
      if (id !== sid) return;
      info = r;
      phase = "ready";
      player = new Player(id, r.rate, r.channels, onEnded);
      player.setVolume(o.volume);
      if (fitted) setView(0, maxSpp());
      else setView(view.start, view.spp);
      requestPeaks();
      specReset();
      void measureWhole();
    } catch (e) {
      if (id === sid) fail(e);
    }
  }
  function pickTrack(i: number) {
    void startDecode(i, openGen).catch((e) => fail(e));
  }

  async function pickFile() {
    const p = await open({
      multiple: false,
      filters: [{ name: "Audio and video", extensions: EXT }, { name: "All files", extensions: ["*"] }],
    });
    if (typeof p === "string") await openFile(p);
  }

  $effect(() =>
    onDrop((paths) => {
      void (async () => {
        const entries = await expandPaths(paths).catch(() => []);
        const hit = entries.find((e) => EXT.includes(extOf(e.name))) ?? entries[0];
        if (hit) await openFile(hit.path);
        else toast("Drop an audio or video file.");
      })();
    }),
  );

  // decoding progress
  let lastProg = 0;
  $effect(() => {
    let un: (() => void) | undefined;
    let gone = false;
    void onVizProgress((p) => {
      if (p.id !== sid || phase !== "decoding") return;
      decoded = p.frames;
      const now = performance.now();
      if (now - lastProg < 250) return;
      lastProg = now;
      if (fitted) setView(0, maxSpp());
      else requestPeaks();
    }).then((u) => (gone ? u() : (un = u)));
    return () => {
      gone = true;
      un?.();
    };
  });

  $effect(() => () => {
    cancelAnimationFrame(raf);
    cancelAnimationFrame(playRaf);
    engine?.dispose();
    engine = null;
    void teardown();
  });

  // ---------------------------------------------------------------- statistics
  const pct = (v: number) => (v <= 0 ? 0 : v);
  function blocks(): StatsBlock[] {
    if (!info) return [];
    const mk = (peak: number[], rms: number[]) => allLaneNames.map((name, i) => ({ name, peak: pct(peak[i] ?? 0), rms: pct(rms[i] ?? 0) }));
    const out: StatsBlock[] = [{ label: "Whole file", from: 0, to: info.frames / info.rate, lanes: mk(info.peak, info.rms), clips: info.clip_total, loudness: loud }];
    if (sel && selStats) out.push({ label: "Selection", from: sel.a / info.rate, to: sel.b / info.rate, lanes: mk(selStats.peak, selStats.rms), clips: selStats.clips, loudness: selLoud });
    return out;
  }
  function metaLine() {
    const t = probe?.tracks[trackIdx];
    return `${info!.rate} Hz · ${info!.channels === 1 ? "mono" : "stereo"} · ${fmtTime(info!.frames / info!.rate, 0.01)}${t ? ` · ${trackLabel(t)}` : ""}`;
  }
  const report = () => statsText(file!.name, metaLine(), blocks());
  const saveStats = () => void saveAndShow(`${stemOf(file!.name)}-stats.txt`, report());
  const copyStats = () => void copyText(report(), "Statistics copied");

  const overallPeak = $derived(info ? Math.max(...info.peak.slice(0, info.channels)) : 0);
  const overallRms = $derived(info ? Math.sqrt(info.rms.slice(0, info.channels).reduce((s, v) => s + v * v, 0) / info.channels) : 0);

  // ---------------------------------------------------------------- PNG export
  let exp = $state({ open: false, what: "both" as "both" | "wave" | "spec", w: 1600, h: 700, range: "view" as "view" | "all", busy: false, prog: 0 });

  async function exportPng() {
    if (!info || !file || exp.busy) return;
    const W = Math.round(clamp(exp.w || 1600, 600, 8000)), H = Math.round(clamp(exp.h || 700, 200, 4000));
    const p = await save({ defaultPath: `${stemOf(file.name)}-${exp.what === "both" ? "view" : exp.what === "wave" ? "waveform" : "spectrogram"}.png`, filters: [{ name: "PNG", extensions: ["png"] }] });
    if (!p) return;
    exp.busy = true;
    exp.prog = 0;
    const eng = new SpecEngine();
    const id = sid;
    try {
      const a = exp.range === "view" ? view.start : 0;
      const b = exp.range === "view" ? Math.min(info.frames, view.start + view.spp * plotW) : info.frames;
      const pw = W - GUT - RGUT;
      const spp = Math.max(1e-6, (b - a) / pw);
      const cv = document.createElement("canvas");
      cv.width = W;
      cv.height = H;
      const g = cv.getContext("2d")!;
      const withWave = exp.what !== "spec", withSpec = exp.what !== "wave";
      const wh = !withSpec ? H : withWave ? Math.max(RULER + 60, Math.round(H * 0.34)) : 0;
      const sh = !withWave ? H : H - wh;
      if (withWave) {
        const ms = o.ms && info.channels === 2;
        const data = await vizPeaks(id, a, b, pw, ms);
        drawWave(g, { w: W, h: wh, start: a, spp, rate: info.rate, peaks: { data, start: a, spp, cols: pw, lanes: info.channels === 2 ? 2 : 1 }, laneNames, clips });
      }
      if (withSpec) {
        const rows = specRows(sh);
        const buf = new SpecBuf(pw, o.fft / 2 + 1, a, spp);
        const img = new SpecImage(pw, rows);
        const rg = rowBins(rows, buf.nb, info.rate / 2, o.log);
        const col = levelColors(o.cmap, o.dbMin, o.dbMax);
        await pumpColumns({
          id, engine: eng, buf, channels: info.channels, size: o.fft, window: o.win, lane: o.lane, alive: () => true,
          onBatch: (c0, c1) => {
            img.paint(buf, c0, c1, rg, col);
            exp.prog = c1 / pw;
          },
        });
        img.flush();
        g.save();
        g.translate(0, wh);
        drawSpec(g, { w: W, h: sh, start: a, spp, rate: info.rate, layers: [{ canvas: img.canvas, start: a, spp, width: pw }], log: o.log, cmap: o.cmap, dbMin: o.dbMin, dbMax: o.dbMax });
        g.restore();
      }
      const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, "image/png"));
      if (!blob) throw new Error("The browser couldn't encode the image.");
      await writeFile(p, new Uint8Array(await blob.arrayBuffer()));
      toast(`Saved ${baseName(p)}`);
      await reveal(p).catch(() => {});
    } catch (e) {
      toast(`Export failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      eng.dispose();
      exp.busy = false;
    }
  }

  const tracks = $derived<AudioTrack[]>(probe?.tracks ?? []);
  const curTime = $derived((playing ? playPos : cursor) / fmt.rate);
  const pctDecoded = $derived(estFrames > 0 ? Math.min(99, Math.round((decoded / estFrames) * 100)) : 0);
  const maxStart = $derived(Math.max(0, totalFrames() - view.spp * plotW));
  const zoomText = $derived(`${view.spp >= 10 ? Math.round(view.spp) : +view.spp.toFixed(2)} samples/px`);
</script>

<svelte:window onkeydowncapture={onKey} />

<ToolHeader />
<div class="pad ttool" id="spectro-root" data-phase={phase}>
  <div class="bar">
    <div class="flex">
      <button class="primary" id="spectro-open" onclick={pickFile}><Icon name="spectrum" /> {file ? "Open another file" : "Open file"}</button>
      {#if file}<strong class="cut" title={file.path}>{file.name}</strong>{/if}
      {#if tracks.length > 1}
        <label class="inline-opts" title="Audio track to analyse">
          Track
          <select id="spectro-track" value={trackIdx} onchange={(e) => pickTrack(Number(e.currentTarget.value))}>
            {#each tracks as t (t.index)}<option value={t.index}>{trackLabel(t)}</option>{/each}
          </select>
        </label>
      {/if}
    </div>
    {#if phase === "ready"}
      <div class="flex">
        <button class="outline" id="spectro-export-png" onclick={() => (exp.open = !exp.open)}>Export PNG…</button>
        <button class="outline" id="spectro-copy-stats" onclick={copyStats}><Icon name="copy" /> Copy stats</button>
        <button class="outline" id="spectro-save-stats" onclick={saveStats}>Save stats…</button>
      </div>
    {/if}
  </div>

  {#if !file}
    <button class="drop" id="spectro-drop" onclick={pickFile}>
      <Icon name="spectrum" size={28} />
      <strong>Drop an audio or video file here, or click to choose</strong>
      <small>Shows the waveform and spectrogram, measures peak, RMS and loudness, finds clipping. Video files use their audio track. Nothing leaves your PC.</small>
    </button>
  {:else if phase === "probing"}
    <p class="sub">Reading the file…</p>
  {:else if phase === "error"}
    <p class="err" id="spectro-error">✗ {errMsg}</p>
  {/if}

  {#if info?.warning && phase === "ready"}
    <p class="err" id="spectro-warning">⚠ Only part of this file could be decoded, so all measurements cover just the first {fmtTime(info.frames / info.rate)}. {info.warning}</p>
  {/if}

  {#if file && (phase === "decoding" || phase === "ready")}
    {#if phase === "decoding"}
      <div class="between">
        <small class="sub" id="spectro-progress">Decoding… {estFrames > 0 ? `${pctDecoded} %` : fmtTime(decoded / fmt.rate)}{probe?.hasVideo ? " (audio track of a video)" : ""}</small>
        <progress max={Math.max(1, estFrames)} value={decoded}></progress>
      </div>
    {/if}

    <section class="panel transport" id="spectro-transport">
      <div class="flex wrap">
        <button class="primary" id="spectro-play" disabled={phase !== "ready"} onclick={togglePlay} aria-label={playing ? "Pause" : "Play"} title="Play / pause (Space)">
          <Icon name={playing ? "pause" : "play"} /> {playing ? "Pause" : "Play"}
        </button>
        <button class="icon" id="spectro-rewind" disabled={phase !== "ready"} onclick={rewind} aria-label="Back to start" title="Back to start (Home)"><Icon name="reset" /></button>
        <label class="inline-opts" title="Repeat the selection (or the whole file) (L)">
          <input type="checkbox" id="spectro-loop" bind:checked={o.loop} onchange={() => playing && queueMicrotask(() => void restartPlay())} /> Loop
        </label>
        <label class="inline-opts" title="Volume"><Icon name="volume" />
          <input type="range" id="spectro-volume" min="0" max="1" step="0.01" bind:value={o.volume} />
        </label>
        <label class="inline-opts" title="Scroll with the playhead">
          <input type="checkbox" id="spectro-follow" bind:checked={o.follow} /> Follow
        </label>
        <span class="mono" id="spectro-time">{fmtTime(curTime, 0.01)} / {fmtTime(duration, 0.01)}</span>
        {#if sel}
          <span class="mono sub" id="spectro-sel">Selection {fmtTime(sel.a / fmt.rate, 0.001)} – {fmtTime(sel.b / fmt.rate, 0.001)} ({fmtTime((sel.b - sel.a) / fmt.rate, 0.001)})</span>
          <button class="outline" id="spectro-sel-zoom" onclick={zoomSelection}>Zoom to selection</button>
          <button class="outline" id="spectro-sel-clear" onclick={clearSel}><Icon name="x" /> Clear</button>
        {/if}
      </div>
      <div class="flex wrap">
        <button class="icon" id="spectro-zoom-out" onclick={() => zoomBy(2)} aria-label="Zoom out" title="Zoom out (−)">−</button>
        <button class="icon" id="spectro-zoom-in" onclick={() => zoomBy(0.5)} aria-label="Zoom in" title="Zoom in (+)">+</button>
        <button class="outline" id="spectro-fit" onclick={fit}>Fit</button>
        <small class="sub" id="spectro-zoom">{zoomText}</small>
        {#if stereo}
          <div class="seg" title="Waveform channels">
            <button id="spectro-lr" class:on={!o.ms} onclick={() => (o.ms = false)}>Left / Right</button>
            <button id="spectro-ms" class:on={o.ms} onclick={() => (o.ms = true)}>Mid / Side</button>
          </div>
        {/if}
        <span class="clipinfo" id="spectro-clips" class:warn={info && info.clip_total > 0}>
          {#if info}
            {info.clip_total ? `${info.clip_total}${info.clip_total >= 10000 ? "+" : ""} clipped place${info.clip_total === 1 ? "" : "s"}` : "No clipping"}
          {:else}
            Clipping…
          {/if}
        </span>
        {#if clips.length}
          <button class="icon" id="spectro-clip-prev" onclick={() => jumpClip(-1)} aria-label="Previous clipped place" title="Previous clipped place">‹</button>
          <button class="icon" id="spectro-clip-next" onclick={() => jumpClip(1)} aria-label="Next clipped place" title="Next clipped place">›</button>
        {/if}
      </div>
      <div class="flex wrap">
        <div class="seg" title="Frequency axis">
          <button id="spectro-lin" class:on={!o.log} onclick={() => (o.log = false)}>Linear</button>
          <button id="spectro-log" class:on={o.log} onclick={() => (o.log = true)}>Log</button>
        </div>
        <label class="inline-opts">FFT
          <select id="spectro-fft" bind:value={o.fft}>{#each FFT_SIZES as n}<option value={n}>{n}</option>{/each}</select>
        </label>
        <label class="inline-opts">Window
          <select id="spectro-window" bind:value={o.win}>{#each WINDOWS as w}<option value={w.value}>{w.label}</option>{/each}</select>
        </label>
        <label class="inline-opts">Colours
          <select id="spectro-cmap" bind:value={o.cmap}>{#each COLOR_MAPS as c}<option value={c.value}>{c.label}</option>{/each}</select>
        </label>
        {#if stereo}
          <label class="inline-opts" title="Which channel the spectrogram is computed from">Channel
            <select id="spectro-lane" bind:value={o.lane}>
              <option value="mid">Mid</option><option value="left">Left</option><option value="right">Right</option><option value="side">Side</option>
            </select>
          </label>
        {/if}
        <label class="inline-opts" title="Level shown as the darkest colour">Floor
          <input type="range" id="spectro-dbmin" min="-150" max="-20" step="1" value={o.dbMin} oninput={(e) => (o.dbMin = Math.min(Number(e.currentTarget.value), o.dbMax - 10))} />
          <span class="mono val">{o.dbMin} dB</span>
        </label>
        <label class="inline-opts" title="Level shown as the brightest colour">Ceiling
          <input type="range" id="spectro-dbmax" min="-40" max="0" step="1" value={o.dbMax} oninput={(e) => (o.dbMax = Math.max(Number(e.currentTarget.value), o.dbMin + 10))} />
          <span class="mono val">{o.dbMax} dB</span>
        </label>
        {#if specBusy}<small class="sub">Computing…</small>{/if}
      </div>
    </section>

    <div class="readout mono" id="spectro-readout" aria-live="off">{hoverText || "Hover for time, frequency and level · click to place the cursor · drag to select · wheel to zoom · Shift+wheel to scroll"}</div>

    <div class="stage" bind:this={stageEl}>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <canvas
        id="spectro-wave"
        bind:this={waveCv}
        width={cw}
        height={waveH}
        style="width:{cw}px;height:{waveH}px;cursor:{cursorStyle}"
        use:wheelAction
        onpointerdown={(e) => onDown(e, "wave")}
        onpointermove={(e) => onMove(e, "wave")}
        onpointerup={onUp}
        onpointercancel={onUp}
        onpointerleave={onLeave}
        ondblclick={clearSel}
      ></canvas>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <canvas
        id="spectro-spec"
        bind:this={specCv}
        width={cw}
        height={SPEC_H}
        style="width:{cw}px;height:{SPEC_H}px;cursor:{cursorStyle}"
        use:wheelAction
        onpointerdown={(e) => onDown(e, "spec")}
        onpointermove={(e) => onMove(e, "spec")}
        onpointerup={onUp}
        onpointercancel={onUp}
        onpointerleave={onLeave}
        ondblclick={clearSel}
      ></canvas>
    </div>
    <input
      class="scroller"
      id="spectro-scroll"
      type="range"
      min="0"
      max={maxStart}
      step="1"
      value={view.start}
      disabled={maxStart <= 0}
      aria-label="Scroll"
      oninput={(e) => panTo(Number(e.currentTarget.value))}
    />

    {#if exp.open && phase === "ready"}
      <section class="panel" id="spectro-export">
        <div class="flex wrap">
          <div class="seg" title="What to export">
            <button class:on={exp.what === "both"} onclick={() => (exp.what = "both")}>Both</button>
            <button class:on={exp.what === "wave"} onclick={() => (exp.what = "wave")}>Waveform</button>
            <button class:on={exp.what === "spec"} onclick={() => (exp.what = "spec")}>Spectrogram</button>
          </div>
          <div class="seg" title="Time range">
            <button class:on={exp.range === "view"} onclick={() => (exp.range = "view")}>Current view</button>
            <button class:on={exp.range === "all"} onclick={() => (exp.range = "all")}>Whole file</button>
          </div>
          <label class="inline-opts">Width <input type="number" id="spectro-exp-w" min="600" max="8000" step="50" bind:value={exp.w} /> px</label>
          <label class="inline-opts">Height <input type="number" id="spectro-exp-h" min="200" max="4000" step="50" bind:value={exp.h} /> px</label>
          <button class="primary" id="spectro-exp-go" disabled={exp.busy} onclick={exportPng}>{exp.busy ? `Rendering… ${Math.round(exp.prog * 100)} %` : "Save PNG…"}</button>
        </div>
        <small class="sub">The image uses the current FFT size, window, colour map, dB range and frequency scale.</small>
      </section>
    {/if}

    {#if phase === "ready" && info}
      <section class="panel" id="spectro-stats">
        <div class="stats">
          <div class="stat"><small>Peak</small><b id="spectro-peak">{fmtDb(ampToDb(overallPeak), "dBFS")}</b><small>whole file</small></div>
          <div class="stat"><small>RMS</small><b id="spectro-rms">{fmtDb(ampToDb(overallRms), "dBFS")}</b><small>whole file</small></div>
          <div class="stat">
            <small>Loudness (LUFS)</small>
            <b id="spectro-lufs">{loud ? fmtDb(loud.i, "LUFS") : loudBusy ? "Measuring…" : "n/a"}</b>
            <small>{loud ? `True peak ${fmtDb(loud.tp, "dBTP")} · LRA ${Number.isFinite(loud.lra) ? loud.lra.toFixed(1) : "–"} LU` : loudFail ? "Couldn't be measured" : "Integrated, EBU R128"}</small>
          </div>
          <div class="stat"><small>Clipping</small><b id="spectro-clip-count" class:warn={info.clip_total > 0}>{info.clip_total}{info.clip_total >= 10000 ? "+" : ""}</b><small>clipped place{info.clip_total === 1 ? "" : "s"}</small></div>
          {#if sel}
            <div class="stat"><small>Selection peak</small><b id="spectro-sel-peak">{selStats ? fmtDb(ampToDb(Math.max(...selStats.peak.slice(0, info.channels)))) : "…"}</b><small>{fmtTime((sel.b - sel.a) / info.rate, 0.001)}</small></div>
            <div class="stat">
              <small>Selection RMS</small>
              <b id="spectro-sel-rms">{selStats ? fmtDb(ampToDb(Math.sqrt(selStats.rms.slice(0, info.channels).reduce((s, v) => s + v * v, 0) / info.channels))) : "…"}</b>
              <small>{selStats ? `${selStats.clips} clipped place${selStats.clips === 1 ? "" : "s"}` : " "}</small>
            </div>
            <div class="stat">
              <small>Selection loudness</small>
              <b id="spectro-sel-lufs">{selLoud ? fmtDb(selLoud.i, "LUFS") : selLoudBusy ? "Measuring…" : "–"}</b>
              <small>
                {#if selLoud}True peak {fmtDb(selLoud.tp, "dBTP")}{:else}<button class="linkish" id="spectro-sel-measure" disabled={selLoudBusy} onclick={measureSelection}>Measure selection</button>{/if}
              </small>
            </div>
          {/if}
        </div>
        <table class="data lanes" id="spectro-lanes">
          <thead><tr><th>Channel</th><th>Peak</th><th>RMS</th>{#if sel && selStats}<th>Selection peak</th><th>Selection RMS</th>{/if}</tr></thead>
          <tbody>
            {#each allLaneNames as name, i (name)}
              <tr>
                <td>{name}</td>
                <td class="mono">{fmtDb(ampToDb(info.peak[i] ?? 0))}</td>
                <td class="mono">{fmtDb(ampToDb(info.rms[i] ?? 0))}</td>
                {#if sel && selStats}
                  <td class="mono">{fmtDb(ampToDb(selStats.peak[i] ?? 0))}</td>
                  <td class="mono">{fmtDb(ampToDb(selStats.rms[i] ?? 0))}</td>
                {/if}
              </tr>
            {/each}
          </tbody>
        </table>
        <small class="sub">RMS is unweighted (a full-scale sine reads −3.0 dBFS). Mid = (L+R)/2, Side = (L−R)/2.</small>
      </section>
    {/if}
  {/if}
</div>

<style>
  .stage {
    flex: none;
    border: 1px solid var(--line);
    border-radius: var(--r);
    overflow: hidden;
    background: #0e0e0f;
    width: 100%;
  }
  .stage canvas {
    display: block;
    touch-action: none;
    user-select: none;
  }
  .stage canvas + canvas {
    border-top: 1px solid var(--edge);
  }
  .transport {
    display: grid;
    gap: var(--s);
  }
  .wrap {
    flex-wrap: wrap;
    gap: var(--m);
  }
  .readout {
    flex: none;
    min-height: 20px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .scroller {
    flex: none;
    width: calc(100% - 102px);
    margin: 0 46px 0 56px;
    accent-color: var(--accent);
  }
  .val {
    min-width: 58px;
  }
  .clipinfo {
    font-size: var(--sm);
    color: var(--muted);
  }
  .clipinfo.warn {
    color: var(--rose);
  }
  .linkish {
    padding: 0;
    color: var(--sky);
    font-size: inherit;
  }
  .linkish:hover:not(:disabled) {
    text-decoration: underline;
  }
  .lanes {
    margin: var(--m) 0 var(--s);
  }
  progress {
    width: 180px;
  }
  .cut {
    max-width: 360px;
  }
</style>
