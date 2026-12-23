<script lang="ts">
  // Auto Blur (tool id blur-faces): local detectors for faces, license plates, people, text and screens (ONNX Runtime Web + Windows OCR).
  // Photos (batch) and video (tracked boxes, ffmpeg render).
  import { onMount, untrack } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../../Icon.svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import BlurFacesStage from "./BlurFacesStage.svelte";
  import { baseName, expandPaths, extOf, makeOutputDir, removeFile, reveal, stemOf, tempDir, uniquePath } from "../../../lib/backend";
  import { loadImagePath, saveCanvas } from "../../../lib/imaging";
  import { IMAGE_EXT, VIDEO_EXT, fmtTime } from "../../../lib/media";
  import { saveSettings, settings, toast } from "../../../lib/state.svelte";
  import { onDrop } from "../../../lib/toolkit";
  import { videoFileUrl } from "../../../lib/previewfile";
  import { encoderOption, loadEncoders } from "../../../lib/encoder.svelte";
  import { boxAt, padBox, staticTrack, trackFaces, type Box, type Det, type FaceMode, type Frame, type StageBox, type Track } from "../../../lib/faces";
  import { applyFaces, type Shape, type Src } from "../../../lib/facesrun";
  import { Stopper, detectVideo, renderVideo, stillAt, videoInfo, type FrameDetector, type VideoInfo } from "../../../lib/facesvideo";
  import { CATS, DEFAULT_CATS, TEXT_FILTERS, batchSummary, catInfo, catThreshold, textBoxes, type Cat, type CatDet, type OcrLine, type TextFilter } from "../../../lib/autoblur";
  import { AutoDetector } from "../../../lib/autorun";

  type Status = "idle" | "working" | "ready" | "saved" | "failed";
  interface Manual { id: number; box: Box; on: boolean }
  interface Item {
    id: number; path: string; name: string; kind: "image" | "video"; status: Status; error: string; w: number; h: number; out: string;
    /** detections of faces, plates, people, screens (text is derived from `lines` with the text filter) */
    dets: CatDet[] | null; off: number[]; offText: number[]; manual: Manual[];
    /** categories that have been looked for in this file */
    scanned: Cat[]; lines: OcrLine[] | null;
    info: VideoInfo | null; frames: Frame[] | null; frameText: { t: number; lines: OcrLine[] }[]; rate: number; offTracks: number[];
  }

  let items = $state<Item[]>([]);
  let sel = $state(-1);
  let nextId = 1;
  const imgs = new Map<number, HTMLImageElement>();

  // ---- remembered choices (settings.toolOptions) ----
  const TOOL = "blur-faces";
  interface Opts { cats: Record<Cat, boolean>; textFilter: TextFilter; mode: FaceMode; shape: Shape; strength: number; padding: number; sens: number }
  const saved = { cats: { ...DEFAULT_CATS }, textFilter: "all", mode: "blur", shape: "ellipse", strength: 6, padding: 30, sens: 54, ...(settings.toolOptions[TOOL] ?? {}) } as Opts;
  saved.cats = { ...DEFAULT_CATS, ...saved.cats };
  let cats = $state<Record<Cat, boolean>>(saved.cats);
  let textFilter = $state<TextFilter>(saved.textFilter);
  let mode = $state<FaceMode>(saved.mode);
  let shape = $state<Shape>(saved.shape);
  let strength = $state(saved.strength);
  let padding = $state(saved.padding);
  let sens = $state(saved.sens);
  $effect(() => {
    const snap: Opts = { cats: { ...cats }, textFilter, mode, shape, strength, padding, sens };
    // Untracked: saveSettings() reads all settings, which must not make this effect depend on its own write.
    untrack(() => {
      settings.toolOptions[TOOL] = snap;
      saveSettings();
    });
  });
  /** the categories that are switched on */
  const wanted = $derived(CATS.filter((c) => cats[c.id]).map((c) => c.id));
  /** detections below this score are ignored (sensitivity 0..100; faces 0.95..0.30, other detectors 0.60..0.15) */
  const keep = (d: Det) => cats[(d.cat ?? "face") as Cat] && d.score >= catThreshold(d.cat as Cat | undefined, sens);
  /** the padding setting applied to a category (OCR boxes and whole bodies need less) */
  const padOfCat = (c: string | undefined) => padding * catInfo(c as Cat | undefined).padScale;
  const padScale = Object.fromEntries(CATS.map((c) => [c.id, c.padScale]));
  let rate = $state(4);
  let encoder = $state("settings");
  const encOpt = encoderOption();

  let busy = $state(false);
  let step = $state("");
  let progress = $state(0);
  let batch = $state<{ done: number; total: number } | null>(null);
  let stopper: Stopper | null = null;
  let cancelled = false; // Stop pressed: photo batches end after the current file
  let showResult = $state(false);
  let previewUrl = $state("");
  let stageUrl = $state("");
  let stageW = $state(0);
  let stageH = $state(0);
  let info = $state("");
  let err = $state("");
  let t = $state(0);
  let clipUrl = $state("");
  let clipRevoke: (() => void) | null = null;

  const cur = $derived(items[sel] ?? null);
  const isVideo = $derived(cur?.kind === "video");
  const fps = $derived(cur?.info?.fps ?? 30);

  // ------------------------------------------------------------------ boxes of the current item
  let nextManual = 1;
  function tracksOf(it: Item): Track[] {
    if (!it.frames) return [];
    const text = cats.text ? new Map(it.frameText.map((x) => [x.t, textBoxes(x.lines, textFilter)])) : null;
    const frames = it.frames.map((f) => ({ t: f.t, boxes: [...f.boxes.filter(keep), ...(text?.get(f.t) ?? [])] }));
    return trackFaces(frames, 1 / it.rate);
  }
  const tracks = $derived(cur && cur.kind === "video" ? [...tracksOf(cur), ...cur.manual.map((m) => staticTrack(1000 + m.id, m.box, cur.info?.duration ?? 0))] : []);

  const SINGULAR: Record<Cat, string> = { face: "face", plate: "plate", person: "person", text: "text area", screen: "screen" };
  const PLURAL: Record<Cat, string> = { face: "faces", plate: "plates", person: "people", text: "text areas", screen: "screens" };
  const labelOf = (cat: string | undefined, n: number) => `${catInfo(cat as Cat | undefined).noun} ${n}`;

  /** Detections of an image that pass the category and sensitivity settings, with their ids ("d3" = it.dets[3], "x2" = text box 2). */
  function shown(it: Item): { id: string; d: CatDet; off: boolean }[] {
    const dets = (it.dets ?? []).flatMap((d, i) => (keep(d) ? [{ id: `d${i}`, d, off: it.off.includes(i) }] : []));
    const text = cats.text && it.lines ? textBoxes(it.lines, textFilter).map((d, i) => ({ id: `x${i}`, d, off: it.offText.includes(i) })) : [];
    return [...dets, ...text];
  }

  /** Boxes drawn over the current picture (padding included: that is the area that will be hidden). */
  const stageBoxes = $derived.by<StageBox[]>(() => {
    const it = cur;
    if (!it || !stageW) return [];
    const count: Record<string, number> = {};
    const n = (c: string | undefined) => (count[c ?? "face"] = (count[c ?? "face"] ?? 0) + 1);
    if (it.kind === "image") {
      const auto = shown(it).map((x) => ({ id: x.id, box: padBox(x.d, padOfCat(x.d.cat), it.w, it.h), on: !x.off, manual: false, label: labelOf(x.d.cat, n(x.d.cat)), cat: x.d.cat ?? "face" }));
      return [...auto, ...it.manual.map((m) => ({ id: `m${m.id}`, box: padBox(m.box, padding, it.w, it.h), on: m.on, manual: true, label: `Box ${m.id}` }))];
    }
    const w = it.info!.w, h = it.info!.h;
    return tracks.flatMap((tr) => {
      const b = boxAt(tr, t);
      if (!b) return [];
      const on = tr.manual ? !!it.manual.find((m) => 1000 + m.id === tr.id)?.on : !it.offTracks.includes(tr.id);
      return [{ id: `t${tr.id}`, box: padBox(b, padOfCat(tr.cat), w, h), on, manual: !!tr.manual, label: tr.manual ? `Box ${tr.id - 1000}` : labelOf(tr.cat, n(tr.cat)), cat: tr.cat ?? "face" }];
    });
  });

  // ------------------------------------------------------------------ files
  async function add(paths: string[]) {
    const entries = await expandPaths(paths);
    const have = new Set(items.map((i) => i.path.toLowerCase()));
    const fresh = entries.filter((e) => (IMAGE_EXT.includes(extOf(e.path)) || VIDEO_EXT.includes(extOf(e.path))) && !have.has(e.path.toLowerCase()));
    if (!fresh.length) {
      if (entries.length) toast("No photos or videos in there.");
      return;
    }
    for (const e of fresh) {
      items.push({ id: nextId++, path: e.path, name: baseName(e.path), kind: VIDEO_EXT.includes(extOf(e.path)) ? "video" : "image", status: "idle", error: "", w: 0, h: 0, out: "", dets: null, off: [], offText: [], manual: [], scanned: [], lines: null, info: null, frames: null, frameText: [], rate: 4, offTracks: [] });
    }
    if (sel < 0) await select(0);
  }

  async function pick() {
    const r = await open({ multiple: true, filters: [{ name: "Photos and videos", extensions: [...IMAGE_EXT, ...VIDEO_EXT] }] });
    if (Array.isArray(r) && r.length) await add(r);
  }

  function revokeStage() {
    if (stageUrl) URL.revokeObjectURL(stageUrl);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    stageUrl = previewUrl = "";
    stageW = stageH = 0;
  }
  function remove(i: number) {
    imgs.delete(items[i].id);
    items.splice(i, 1);
    if (!items.length) { sel = -1; revokeStage(); } else void select(Math.min(i < sel ? sel - 1 : sel, items.length - 1));
  }
  function clearAll() { items = []; imgs.clear(); sel = -1; revokeStage(); closeClip(); }

  async function imageOf(it: Item): Promise<HTMLImageElement> {
    let img = imgs.get(it.id);
    if (!img) {
      img = await loadImagePath(it.path);
      imgs.set(it.id, img);
      it.w = img.naturalWidth;
      it.h = img.naturalHeight;
    }
    return img;
  }

  let detector: AutoDetector | null = null;
  /** Open the models of `list` (first-use download dialog per model). */
  async function getDetector(list: Cat[]): Promise<AutoDetector> {
    detector ??= new AutoDetector(settings.ai.gpu);
    if (!(await detector.prepare(list))) throw new Error("cancelled");
    info = `Detectors on ${detector.where}`;
    return detector;
  }
  /** Categories that are switched on but not looked for in this file yet. */
  const missing = (it: Item) => wanted.filter((c) => !it.scanned.includes(c));

  async function detectImage(it: Item) {
    const need = missing(it);
    if (!need.length) return;
    it.status = "working";
    try {
      const img = await imageOf(it);
      const t0 = performance.now();
      const d = await getDetector(need);
      const r = await d.run(img as Src, need);
      it.dets = [...(it.dets ?? []), ...r.dets];
      if (r.lines) it.lines = r.lines;
      it.scanned = [...it.scanned, ...need];
      info += ` · ${Math.round(performance.now() - t0)} ms`;
      it.status = "ready";
    } catch (e) {
      it.status = it.dets ? "ready" : "failed";
      it.error = e instanceof Error ? e.message : String(e);
      throw e;
    }
  }

  async function detectClip(it: Item) {
    if (it.frames && it.rate === rate && !missing(it).length) return;
    it.status = "working";
    step = `Looking for ${wanted.map((c) => PLURAL[c]).join(", ")}…`;
    progress = 0;
    stopper = new Stopper();
    try {
      const d = await getDetector(wanted);
      const inf = it.info ?? (it.info = await videoInfo(it.path));
      const scanCats = [...wanted];
      const text: { t: number; lines: OcrLine[] }[] = [];
      const perFrame: FrameDetector = async (bmp, file, t, k) => {
        const r = await d.run(bmp as unknown as Src, scanCats, { tiles: false, floor: 0.1, ocrPath: file });
        if (r.lines) text.push({ t, lines: r.lines.map((l) => ({ words: l.words.map((w) => ({ text: w.text, x: w.x * k, y: w.y * k, w: w.w * k, h: w.h * k })) })) });
        return r.dets.map((x) => ({ ...x, x: x.x * k, y: x.y * k, w: x.w * k, h: x.h * k }));
      };
      it.frames = await detectVideo(it.path, inf, perFrame, rate, stopper, (f) => (progress = f));
      it.frameText = text;
      it.scanned = scanCats;
      it.rate = rate;
      it.offTracks = [];
      it.status = "ready";
    } catch (e) {
      it.status = "idle";
      throw e;
    } finally {
      stopper = null;
      step = "";
    }
  }

  async function showStill(it: Item, at: number) {
    const url = await stillAt(it.path, at);
    if (cur !== it) { URL.revokeObjectURL(url); return; }
    const old = stageUrl;
    stageUrl = url;
    if (old) URL.revokeObjectURL(old);
    stageW = it.info!.w; stageH = it.info!.h;
  }

  async function select(i: number) {
    sel = i;
    revokeStage();
    closeClip();
    err = "";
    showResult = false;
    const it = items[i];
    if (!it) return;
    try {
      if (it.kind === "image") {
        const img = await imageOf(it);
        if (sel !== i) return;
        const c = document.createElement("canvas");
        const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
        const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
        if (sel !== i) return;
        stageUrl = blob ? URL.createObjectURL(blob) : "";
        stageW = it.w; stageH = it.h;
        await detectImage(it);
      } else {
        it.info ??= await videoInfo(it.path);
        t = 0;
        await showStill(it, 0);
      }
    } catch (e) {
      if (!(e instanceof Error && e.message === "cancelled")) err = e instanceof Error ? e.message : String(e);
    }
  }

  // ------------------------------------------------------------------ editing the boxes
  function toggle(id: string) {
    const it = cur;
    if (!it) return;
    if (id[0] === "m") { const m = it.manual.find((x) => `m${x.id}` === id); if (m) m.on = !m.on; }
    else if (id[0] === "d") { const n = Number(id.slice(1)); const k = it.off.indexOf(n); if (k >= 0) it.off.splice(k, 1); else it.off.push(n); }
    else if (id[0] === "x") { const n = Number(id.slice(1)); const k = it.offText.indexOf(n); if (k >= 0) it.offText.splice(k, 1); else it.offText.push(n); }
    else if (id[0] === "t") {
      const n = Number(id.slice(1));
      if (n >= 1000) { const m = it.manual.find((x) => 1000 + x.id === n); if (m) m.on = !m.on; }
      else { const k = it.offTracks.indexOf(n); if (k >= 0) it.offTracks.splice(k, 1); else it.offTracks.push(n); }
    }
    showResult = false;
  }
  function addBox(b: Box) {
    if (!cur) return;
    // the box is drawn over the final (padded) area: store it as the face box so padding is not applied twice
    const k = padding / 100;
    const inner = { x: b.x + (b.w * k) / (1 + 2 * k), y: b.y + (b.h * k) / (1 + 2 * k), w: b.w / (1 + 2 * k), h: b.h / (1 + 2 * k) };
    cur.manual.push({ id: nextManual++, box: inner, on: true });
    showResult = false;
  }

  /** What will be hidden in an image (padded, in image pixels); only faces keep the chosen shape, the rest are rectangles. */
  function imageBoxes(it: Item): (Box & { rect?: boolean })[] {
    const auto = shown(it).flatMap((x) => (x.off ? [] : [{ ...padBox(x.d, padOfCat(x.d.cat), it.w, it.h), rect: (x.d.cat ?? "face") !== "face" }]));
    return [...auto, ...it.manual.filter((m) => m.on).map((m) => padBox(m.box, padding, it.w, it.h))];
  }

  async function updateResult() {
    const it = cur;
    if (!it || it.kind !== "image") return;
    const img = await imageOf(it);
    const k = Math.min(1, 1600 / Math.max(it.w, it.h));
    const s = document.createElement("canvas");
    s.width = Math.round(it.w * k); s.height = Math.round(it.h * k);
    s.getContext("2d")!.drawImage(img, 0, 0, s.width, s.height);
    const scaled = imageBoxes(it).map((b) => ({ x: b.x * k, y: b.y * k, w: b.w * k, h: b.h * k }));
    const c = applyFaces(s, scaled, { mode, strength, shape });
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
    if (cur !== it || !blob) return;
    const old = previewUrl;
    previewUrl = URL.createObjectURL(blob);
    if (old) URL.revokeObjectURL(old);
  }
  $effect(() => {
    void [showResult, mode, shape, strength, padding, sens, wanted.join(), textFilter, cur?.off.length, cur?.offText.length, cur?.lines, cur?.manual.length, cur?.manual.map((m) => m.on).join(), cur?.dets];
    if (showResult && cur?.kind === "image") void updateResult();
  });

  // video scrub: new still frame (debounced)
  let stillTimer: ReturnType<typeof setTimeout> | undefined;
  function scrub() {
    clearTimeout(stillTimer);
    const it = cur;
    if (!it || it.kind !== "video") return;
    stillTimer = setTimeout(() => void showStill(it, t).catch(() => {}), 200);
  }

  // ------------------------------------------------------------------ output
  const outFmt = (it: Item) => (/^(jpe?g|jfif)$/.test(extOf(it.path)) ? "jpg" : extOf(it.path) === "webp" ? "webp" : "png") as "jpg" | "png" | "webp";

  /** Path of the saved copy, or null when nothing was found to hide (then no file is written). */
  async function exportImage(it: Item): Promise<string | null> {
    await detectImage(it);
    const boxes = imageBoxes(it);
    if (!boxes.length) { it.status = "ready"; return null; }
    const img = await imageOf(it);
    const c = applyFaces(img as Src, boxes, { mode, strength, shape });
    const p = await saveCanvas(c, `${stemOf(it.path)}-blurred`, outFmt(it));
    it.out = p;
    it.status = "saved";
    return p;
  }

  /** Path of the saved copy, or null when nothing was found to hide (then no file is written). */
  async function exportVideo(it: Item): Promise<string | null> {
    await detectClip(it);
    const inf = it.info!;
    const dir = await makeOutputDir(settings.outputRoot);
    const out = await uniquePath(dir, `${stemOf(it.path).replace(/[\\/:*?"<>|]/g, "_")}-blurred.mp4`);
    step = "Rendering…";
    progress = 0;
    stopper = new Stopper();
    try {
      const tr = tracksOf(it).filter((x) => !it.offTracks.includes(x.id));
      const man = it.manual.filter((m) => m.on).map((m) => staticTrack(1000 + m.id, m.box, inf.duration));
      if (!tr.length && !man.length) { it.status = "ready"; return null; }
      const r = await renderVideo(it.path, out, inf, [...tr, ...man], { mode, strength, padding, padScale, encoder }, stopper, (f) => (progress = f));
      info = `Encoder: ${r.enc.label}`;
      it.out = out;
      it.status = "saved";
      return out;
    } catch (e) {
      await removeFile(out).catch(() => {});
      throw e;
    } finally {
      stopper = null;
      step = "";
    }
  }

  async function run(list: Item[]) {
    if (busy || !list.length) return;
    busy = true;
    batch = { done: 0, total: list.length };
    cancelled = false;
    let ok = 0, failed = 0, nothing = 0, stopped = false;
    for (const it of list) {
      if (cancelled) { stopped = true; break; }
      try {
        const out = it.kind === "image" ? await exportImage(it) : await exportVideo(it);
        if (out) ok++; else nothing++;
      } catch (e) {
        if (e instanceof Error && e.message === "cancelled") { stopped = true; it.status = "idle"; break; }
        failed++;
        it.status = "failed";
        it.error = e instanceof Error ? e.message : String(e);
        err = it.error;
      } finally {
        if (it.kind === "image" && it !== cur) imgs.delete(it.id); // a big batch must not keep every decoded photo
      }
      batch = { done: batch.done + 1, total: batch.total };
    }
    batch = null;
    busy = false;
    toast(batchSummary({ ok, failed, nothing, stopped: stopped || cancelled }));
  }

  async function findFaces() {
    const it = cur;
    if (!it || busy) return;
    busy = true;
    err = "";
    try {
      await detectClip(it);
      await showStill(it, t);
    } catch (e) {
      if (!(e instanceof Error && e.message === "cancelled")) err = e instanceof Error ? e.message : String(e);
    } finally { busy = false; }
  }

  function closeClip() {
    clipRevoke?.();
    clipRevoke = null;
    clipUrl = "";
  }
  async function previewClip() {
    const it = cur;
    if (!it || it.kind !== "video" || busy) return;
    busy = true;
    err = "";
    closeClip();
    const inf = it.info!;
    const tmp = await uniquePath(await tempDir(), "faces-preview.mp4");
    stopper = new Stopper();
    step = "Rendering a 5 s preview…";
    progress = 0;
    try {
      await detectClip(it);
      const tr = tracksOf(it).filter((x) => !it.offTracks.includes(x.id));
      const man = it.manual.filter((m) => m.on).map((m) => staticTrack(1000 + m.id, m.box, inf.duration));
      await renderVideo(it.path, tmp, inf, [...tr, ...man], { mode, strength, padding, padScale, encoder, range: { start: t, duration: 5 } }, stopper, (f) => (progress = f));
      const v = await videoFileUrl(tmp);
      clipUrl = v.url;
      clipRevoke = v.revoke;
    } catch (e) {
      if (!(e instanceof Error && e.message === "cancelled")) err = e instanceof Error ? e.message : String(e);
    } finally {
      stopper = null; step = ""; busy = false;
      await removeFile(tmp).catch(() => {});
    }
  }

  function stop() { cancelled = true; stopper?.stop(); }

  onMount(() => {
    void loadEncoders();
    const w = window as unknown as { __kitBlurFaces?: unknown };
    if (import.meta.env.DEV) {
      w.__kitBlurFaces = { state: () => ({ items: $state.snapshot(items), sel, info, mode, tracks: $state.snapshot(tracks), stageBoxes: $state.snapshot(stageBoxes) }) };
    }
    return () => { revokeStage(); closeClip(); clearTimeout(stillTimer); stopper?.stop(); if (import.meta.env.DEV) delete w.__kitBlurFaces; };
  });
  $effect(() => onDrop((p) => void add(p)));
  /** "3 faces, 1 plate" (what is found of the switched-on categories) */
  const summary = $derived.by(() => {
    const n: Record<string, number> = {};
    const list = cur?.kind === "image" ? stageBoxes.filter((b) => !b.manual).map((b) => b.cat) : tracks.filter((x) => !x.manual).map((x) => x.cat);
    for (const c of list) n[c ?? "face"] = (n[c ?? "face"] ?? 0) + 1;
    const parts = CATS.filter((c) => cats[c.id]).map((c) => `${n[c.id] ?? 0} ${(n[c.id] ?? 0) === 1 ? SINGULAR[c.id] : PLURAL[c.id]}`);
    return parts.join(", ");
  });
  // switching a category on looks for it in the open photo (videos: "Scan again")
  $effect(() => {
    void wanted.join();
    untrack(() => {
      const it = cur;
      if (it?.kind === "image" && stageW && it.status !== "working" && missing(it).length) {
        const need = missing(it);
        void detectImage(it).catch((e) => {
          if (e instanceof Error && e.message === "cancelled") for (const c of need) cats[c] = false;
          else err = e instanceof Error ? e.message : String(e);
        });
      }
    });
  });
</script>

<ToolHeader />
<div class="pad ttool bf">
  <div class="bar">
    <div class="flex">
      <button id="bf-add" onclick={pick}><Icon name="file" />Add photos or videos</button>
      {#if items.length}<button onclick={clearAll} disabled={busy}>Clear</button>{/if}
    </div>
    <div class="flex">
      {#if batch || step}
        <small id="bf-progress">{step || "Working…"} {Math.round(progress * 100)}%{batch && batch.total > 1 ? ` · file ${Math.min(batch.done + 1, batch.total)} of ${batch.total}` : ""}</small>
        <button id="bf-stop" class="outline" onclick={stop}>Stop</button>
      {:else}
        <button id="bf-save" class="primary" disabled={busy || !items.length || !wanted.length} onclick={() => run(items)}>{items.length > 1 ? `Hide in all ${items.length}` : "Hide and save"}</button>
        {#if items.length > 1}<button id="bf-save-one" disabled={busy || !cur} onclick={() => run(cur ? [cur] : [])}>Only this one</button>{/if}
      {/if}
    </div>
  </div>

  {#if !items.length}
    <button class="drop" id="bf-drop" onclick={pick}><Icon name="shield" /><span>Drop photos or videos here or click to add</span><small>Faces, plates, people, text and screens are found on this PC. Nothing is uploaded.</small></button>
  {:else}
    <div class="layout">
      <section class="main">
        <div class="files" role="listbox" aria-label="Files">
          {#each items as it, i (it.id)}
            <div class="file" class:on={i === sel} role="option" aria-selected={i === sel} data-status={it.status}>
              <button class="name" title={it.path} onclick={() => select(i)}>
                <span class="st" class:ok={it.status === "saved"} class:bad={it.status === "failed"}>{it.status === "working" ? "…" : it.status === "saved" ? "✓" : it.status === "failed" ? "!" : ""}</span>{#if it.kind === "video"}<Icon name="play" />{/if}{it.name}
              </button>
              {#if it.out}<button class="icon" aria-label="Show in folder" title="Show in folder" onclick={() => reveal(it.out)}><Icon name="folder" /></button>{/if}
              <button class="icon" aria-label="Remove" title="Remove from the list" disabled={busy} onclick={() => remove(i)}><Icon name="x" /></button>
            </div>
          {/each}
        </div>

        {#if cur}
          {#if err}<p class="err" role="alert" id="bf-error">{err}</p>{/if}
          <div class="between">
            <small id="bf-found">
              {#if !wanted.length}Switch on something to look for{:else if cur.kind === "image"}{cur.status === "working" ? "Looking…" : `${summary} found`}{:else if cur.frames}{`${summary} tracked`}{missing(cur).length ? ` · scan again to include ${missing(cur).map((c) => PLURAL[c]).join(", ")}` : ""}{:else}Not scanned yet{/if}
              · click a box to switch it off, drag on the picture to add one
            </small>
            {#if cur.kind === "image"}
              <div class="seg" role="group" aria-label="Preview"><button id="bf-view-boxes" class:on={!showResult} onclick={() => (showResult = false)}>Boxes</button><button id="bf-view-result" class:on={showResult} onclick={() => (showResult = true)}>Result</button></div>
            {:else}
              <div class="flex">
                <button id="bf-find" disabled={busy} onclick={findFaces}>{cur.frames && cur.rate === rate ? "Scan again" : "Find"}</button>
                <button id="bf-clip" disabled={busy} onclick={previewClip} title="Render 5 seconds from the position below with the current settings">Preview 5 s</button>
              </div>
            {/if}
          </div>

          {#if stageUrl}
            <div class="center">
              {#if showResult && previewUrl && cur.kind === "image"}
                <img class="result" id="bf-result" src={previewUrl} alt="Result preview" />
              {:else}
                <BlurFacesStage src={stageUrl} w={stageW} h={stageH} boxes={stageBoxes} shape={isVideo ? "rect" : shape} ontoggle={toggle} onadd={addBox} />
              {/if}
            </div>
          {:else}
            <small>Loading…</small>
          {/if}

          {#if cur.kind === "video" && cur.info}
            <label class="inline-opts scrub">{fmtTime(t)} / {fmtTime(cur.info.duration)}
              <input id="bf-scrub" type="range" min="0" max={Math.max(0.1, cur.info.duration - 0.05)} step="0.05" bind:value={t} oninput={scrub} />
            </label>
            {#if clipUrl}
              <!-- svelte-ignore a11y_media_has_caption -->
              <video id="bf-clipview" src={clipUrl} controls loop autoplay muted></video>
            {/if}
          {/if}
          {#if info}<small class="info" id="bf-info">{info}</small>{/if}

          <div class="chips" id="bf-faces">
            {#if cur.kind === "image"}
              {#each stageBoxes as b (b.id)}
                <label class="chip" class:off={!b.on}><input type="checkbox" checked={b.on} onchange={() => toggle(b.id)} />{b.label}</label>
              {/each}
            {:else}
              {#each tracks as tr (tr.id)}
                {@const on = tr.manual ? !!cur.manual.find((m) => 1000 + m.id === tr.id)?.on : !cur.offTracks.includes(tr.id)}
                <label class="chip" class:off={!on}>
                  <input type="checkbox" checked={on} onchange={() => toggle(`t${tr.id}`)} />
                  {#if tr.manual}Box {tr.id - 1000} · whole video{:else}{catInfo(tr.cat as Cat | undefined).noun} {tr.id} · {fmtTime(Math.max(0, tr.keys[0].t))}–{fmtTime(tr.keys[tr.keys.length - 1].t)}{/if}
                </label>
              {/each}
            {/if}
            {#if cur.kind === "image"}
              {#each cur.manual as m (m.id)}
                <button class="chip del" aria-label={`Delete box ${m.id}`} title="Delete this box" onclick={() => { cur!.manual = cur!.manual.filter((x) => x.id !== m.id); }}><Icon name="x" />{`Box ${m.id}`}</button>
              {/each}
            {/if}
          </div>
        {/if}
      </section>

      <aside class="panel stack opts">
        <div class="f" id="bf-cats">Look for
          {#each CATS as c (c.id)}
            <label class="cat" title={c.hint}><input type="checkbox" id={`bf-cat-${c.id}`} bind:checked={cats[c.id]} /><i style:background={c.colour}></i>{c.label}</label>
          {/each}
          {#if cats.text}
            <label class="inline-opts">Text <select id="bf-text-filter" bind:value={textFilter}>{#each TEXT_FILTERS as f (f.id)}<option value={f.id}>{f.label}</option>{/each}</select></label>
            <small>Text is found with Windows' text recognition. With a filter only the matching words are hidden (patterns of the Extractor tool).</small>
          {/if}
          <small>Each switch loads its detector once (a download the first time, you see its size and licence first). Plates are found best on US plates.</small>
        </div>
        <div class="f">Hide with
          <div class="seg" role="group" aria-label="Style">
            <button id="bf-mode-blur" class:on={mode === "blur"} onclick={() => (mode = "blur")}>Blur</button>
            <button id="bf-mode-pixelate" class:on={mode === "pixelate"} onclick={() => (mode = "pixelate")}>Pixelate</button>
            <button id="bf-mode-black" class:on={mode === "black"} onclick={() => (mode = "black")}>Black box</button>
          </div>
          {#if mode !== "black"}<label class="inline-opts">Strength <input id="bf-strength" type="range" min="1" max="10" bind:value={strength} /><b>{strength}</b></label>{/if}
          <label class="inline-opts">Padding <input id="bf-padding" type="range" min="0" max="80" step="5" bind:value={padding} /><b>{padding}%</b></label>
          {#if isVideo}
            <small>Videos always use rectangles (the edges of blur and pixelation are softened).</small>
          {:else}
            <div class="seg" role="group" aria-label="Shape">
              <button id="bf-shape-rect" class:on={shape === "rect"} onclick={() => (shape = "rect")}>Rectangle</button>
              <button id="bf-shape-ellipse" class:on={shape === "ellipse"} onclick={() => (shape = "ellipse")}>Oval</button>
            </div>
          {/if}
        </div>
        <div class="f">Detection
          <label class="inline-opts">Sensitivity <input id="bf-score" type="range" min="0" max="100" step="2" bind:value={sens} /><b>{sens}</b></label>
          <small>Higher finds more (and more false) boxes. Small, hidden or unusual things can be missed: add a box by dragging, and always check the result.</small>
        </div>
        <div class="f">Video
          <div class="seg" role="group" aria-label="Scans per second">
            {#each [2, 4, 8] as r}<button id={`bf-rate-${r}`} class:on={rate === r} onclick={() => (rate = r)}>{r}/s</button>{/each}
          </div>
          <div class="seg" role="group" aria-label="Frames to check">
            {#each [1, 2, 3] as n}<button id={`bf-rate-f${n}`} class:on={Math.abs(rate - fps / n) < 0.01} onclick={() => (rate = fps / n)} title={n === 1 ? "Check every frame (slow on long videos)" : `Check every ${n === 2 ? "2nd" : "3rd"} frame`}>{n === 1 ? "Every frame" : `Every ${n === 2 ? "2nd" : "3rd"}`}</button>{/each}
          </div>
          <small>How often things are looked for; boxes are followed in between. Every frame is the most exact, every 2nd or 3rd frame is faster for long videos.</small>
          {#if encOpt.type === "select" && encOpt.choices.length > 3}
            <label class="inline-opts">Encoder <select id="bf-encoder" bind:value={encoder}>{#each encOpt.choices as c}<option value={c.value}>{c.label}</option>{/each}</select></label>
          {/if}
        </div>
        <small>Originals are never changed. Results go to your output folder as “name-blurred”. Photos are re-saved without their metadata (location, camera).</small>
      </aside>
    </div>
  {/if}
</div>

<style>
  .layout { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: var(--m); align-items: start; }
  .main { display: grid; gap: var(--s); min-width: 0; }
  .opts { gap: var(--m); min-width: 0; overflow: hidden; }
  .opts :global(.seg) { display: flex; }
  .opts :global(.seg button) { flex: 1 1 auto; padding: 0 8px; }
  .f :global(label.inline-opts) { white-space: nowrap; }
  .opts :global(select) { width: 100%; }
  .f { display: grid; gap: 8px; color: var(--muted); font-size: var(--sm); }
  .cat { display: flex; align-items: center; gap: 8px; color: var(--ink); font-size: var(--sm); }
  .cat i { width: 10px; height: 10px; border-radius: 3px; flex: none; }
  .f small, .info { color: var(--muted); line-height: 1.4; }
  .files { display: flex; flex-wrap: wrap; gap: 6px; max-height: 96px; overflow: auto; }
  .file { display: flex; align-items: center; border: 1px solid var(--edge); border-radius: 6px; background: var(--panel); max-width: 260px; }
  .file.on { border-color: var(--accent); }
  .file .name { height: 28px; padding: 0 8px; background: none; border: 0; color: var(--ink); max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--sm); gap: 4px; }
  .file .name :global(svg) { width: 12px; height: 12px; flex: none; }
  .file .icon { width: 24px; height: 28px; }
  .st { display: inline-block; min-width: 12px; color: var(--muted); }
  .st.ok { color: var(--accent); }
  .st.bad { color: var(--rose); }
  .center { display: flex; justify-content: center; }
  .result { max-width: 100%; max-height: 520px; border: 1px solid var(--edge); border-radius: 6px; }
  video { width: 100%; max-height: 360px; border-radius: 6px; background: #000; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border: 1px solid var(--edge); border-radius: 999px; font-size: var(--sm); color: var(--ink); height: 26px; }
  .chip.off { color: var(--muted); text-decoration: line-through; }
  .chip.del { background: none; cursor: pointer; }
  .chip.del :global(svg) { width: 11px; height: 11px; }
  .scrub input { flex: 1; }
  b { color: var(--heading); font-weight: 500; min-width: 28px; text-align: right; }
  input[type="range"] { accent-color: var(--accent); flex: 1; min-width: 80px; }
  .inline-opts { flex-wrap: nowrap; }
  .bar { flex-wrap: wrap; }
</style>
