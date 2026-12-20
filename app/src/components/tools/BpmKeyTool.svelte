<script module lang="ts">
  // Analysis state lives at module level, like jobs: a batch keeps running (and its results stay) while you switch tools.
  import { cancelProcess, expandPaths, extOf, newProcId, readFile, removeFile, runCapture, runProcess, tempDir, uniquePath } from "../../lib/backend";
  import { ANALYSIS_RATE, analysisWindow, type Analysis } from "../../lib/bpmkey";
  import type { BpmKeyReply, BpmKeyRequest } from "../../lib/bpmkey.worker";
  import { AUDIO_EXT, lastLines } from "../../lib/media";
  import { toast } from "../../lib/state.svelte";

  type Status = "queued" | "reading" | "decoding" | "analysing" | "done" | "failed" | "cancelled";
  interface Row {
    path: string;
    name: string;
    size: number;
    ext: string;
    status: Status;
    error: string;
    result: Analysis | null;
    hasCover: boolean;
    /** analysed section start (s) */
    start: number;
  }

  const S = $state({ rows: [] as Row[], running: false, selected: "" });
  /** bumped by Cancel/Clear; a queue loop only runs while its generation is current */
  let gen = 0;
  let loopGen = -1;
  const procs = new Set<string>();
  let worker: Worker | null = null;
  let pending: { id: number; resolve: (a: Analysis) => void; reject: (e: Error) => void } | null = null;
  let seq = 0;

  class Stopped extends Error {}

  function analyseInWorker(bytes: Uint8Array<ArrayBuffer>): Promise<Analysis> {
    if (!worker) {
      const w = new Worker(new URL("../../lib/bpmkey.worker.ts", import.meta.url), { type: "module" });
      w.onmessage = (e: MessageEvent<BpmKeyReply>) => {
        if (!pending || e.data.id !== pending.id) return;
        const p = pending;
        pending = null;
        if ("error" in e.data) p.reject(new Error(e.data.error));
        else p.resolve(e.data.result);
      };
      w.onerror = (e) => {
        e.preventDefault();
        pending?.reject(new Error("The analysis stopped unexpectedly."));
        pending = null;
        w.terminate();
        if (worker === w) worker = null;
      };
      worker = w;
    }
    const target = worker;
    return new Promise((resolve, reject) => {
      pending = { id: ++seq, resolve, reject };
      const msg: BpmKeyRequest = { id: seq, bytes: bytes.buffer, sr: ANALYSIS_RATE };
      target.postMessage(msg, [bytes.buffer]);
    });
  }

  async function analyseRow(row: Row, my: number) {
    const stopped = () => my !== gen;
    let tmp = "";
    try {
      row.status = "reading";
      const probe = await runCapture("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", row.path]);
      if (probe.code !== 0) throw new Error(lastLines(probe.stderr) || "Can't read this file.");
      const j = JSON.parse(probe.stdout || "{}");
      const streams: any[] = j.streams ?? [];
      if (!streams.some((s) => s.codec_type === "audio")) throw new Error("This file has no audio track.");
      row.hasCover = streams.some((s) => s.disposition?.attached_pic);
      const win = analysisWindow(Number(j.format?.duration));
      row.start = win.start;
      if (stopped()) throw new Stopped();
      row.status = "decoding";
      tmp = await uniquePath(await tempDir(), `bpmkey-${Date.now().toString(36)}.pcm`);
      const procId = newProcId("bpm");
      procs.add(procId);
      const r = await runProcess("ffmpeg", [
        "-hide_banner", "-nostdin", "-v", "error", "-y", "-ss", win.start.toFixed(3), "-t", win.length.toFixed(3), "-i", row.path,
        "-map", "0:a:0", "-vn", "-ac", "1", "-ar", String(ANALYSIS_RATE), "-f", "s16le", tmp,
      ], { id: procId }).finally(() => procs.delete(procId));
      if (stopped() || r.cancelled) throw new Stopped();
      if (r.code !== 0) throw new Error(lastLines(r.stderr) || "Couldn't decode the audio.");
      const bytes = await readFile(tmp);
      if (bytes.length < ANALYSIS_RATE * 2 * 2) throw new Error("Too short to analyse (less than 2 seconds of audio).");
      if (stopped()) throw new Stopped();
      row.status = "analysing";
      row.result = await analyseInWorker(bytes);
      row.status = "done";
    } catch (e) {
      if (e instanceof Stopped || stopped()) row.status = "cancelled";
      else {
        row.status = "failed";
        row.error = e instanceof Error ? e.message : String(e);
      }
    } finally {
      if (tmp) await removeFile(tmp).catch(() => {});
    }
  }

  async function processQueue() {
    if (loopGen === gen) return; // already running for the current generation; it picks up new rows itself
    const my = (loopGen = gen);
    S.running = true;
    try {
      for (let row = S.rows.find((r) => r.status === "queued"); row && my === gen; row = S.rows.find((r) => r.status === "queued")) {
        await analyseRow(row, my);
      }
    } finally {
      if (loopGen === my) {
        loopGen = -1;
        S.running = false;
      }
    }
  }

  async function addPaths(paths: string[]) {
    try {
      const entries = (await expandPaths(paths)).filter((e) => AUDIO_EXT.includes(extOf(e.name)) && !S.rows.some((r) => r.path === e.path));
      if (!entries.length) {
        toast("No new audio files there.");
        return;
      }
      for (const e of entries) {
        S.rows.push({ path: e.path, name: e.name, size: e.size, ext: extOf(e.name), status: "queued", error: "", result: null, hasCover: false, start: 0 });
      }
      if (!S.rows.some((r) => r.path === S.selected)) S.selected = entries[0].path;
      void processQueue();
    } catch (e) {
      toast(String(e));
    }
  }

  async function cancelAll() {
    gen++;
    loopGen = -1;
    S.running = false;
    for (const r of S.rows) if (r.status === "queued") r.status = "cancelled";
    for (const id of procs) await cancelProcess(id).catch(() => {});
    if (pending) {
      pending.reject(new Stopped());
      pending = null;
      worker?.terminate();
      worker = null;
    }
  }

  function retry() {
    for (const r of S.rows) {
      if (r.status === "failed" || r.status === "cancelled") {
        r.status = "queued";
        r.error = "";
      }
    }
    void processQueue();
  }
</script>

<script lang="ts">
  import { hit } from "../../lib/keys.svelte";
  import { ask, open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import JobView from "../JobView.svelte";
  import {
    addTap, camelot, confidenceLabel, fmtBpm, fmtConfidence, KEY_NOTATIONS, keyIn, keyName, openKey, resultsToCsv, tapBpm, TAP_RESET_MS,
    MAX_SECONDS, type KeyNotation,
  } from "../../lib/bpmkey";
  import { jobs, startJob } from "../../lib/jobs.svelte";
  import { fmtTime } from "../../lib/media";
  import { saveSettings, settings, toolState } from "../../lib/state.svelte";
  import { bpmKeyTags, canWriteBpmKey, tagWriteArgs } from "../../lib/tagwrite";
  import { copyText, onDrop, saveAndShow } from "../../lib/toolkit";
  import type { InFile, ToolDef } from "../../lib/types";

  let { tool }: { tool: ToolDef } = $props();
  const st = toolState(tool);
  const job = $derived(st.jobId ? jobs.find((j) => j.id === st.jobId) : undefined);

  const STATUS: Record<Status, string> = {
    queued: "Waiting", reading: "Reading…", decoding: "Decoding…", analysing: "Analysing…", done: "Done", failed: "Failed", cancelled: "Cancelled",
  };

  $effect(() => onDrop((paths) => void addPaths(paths)));

  async function pickFiles() {
    const p = await open({ multiple: true, filters: [{ name: "Audio", extensions: AUDIO_EXT }] });
    if (p) await addPaths(Array.isArray(p) ? p : [p]);
  }
  async function pickFolder() {
    const p = await open({ directory: true, multiple: false });
    if (typeof p === "string") await addPaths([p]);
  }

  const sel = $derived(S.rows.find((r) => r.path === S.selected) ?? S.rows[0]);
  const finished = $derived(S.rows.filter((r) => r.status === "done" || r.status === "failed" || r.status === "cancelled").length);
  const doneRows = $derived(S.rows.filter((r) => r.status === "done" && r.result));
  const retryable = $derived(S.rows.some((r) => r.status === "failed" || r.status === "cancelled"));

  // ---- key notation for tags (remembered) ----
  const savedNotation = settings.toolOptions[tool.id]?.keyNotation;
  let notation = $state<KeyNotation>(KEY_NOTATIONS.some((n) => n.id === savedNotation) ? savedNotation : "musical");
  function setNotation(v: KeyNotation) {
    notation = v;
    settings.toolOptions[tool.id] = { ...(settings.toolOptions[tool.id] ?? {}), keyNotation: v };
    saveSettings();
  }

  function exportCsv() {
    const csv = resultsToCsv(S.rows.map((r) => ({
      name: r.name, path: r.path, status: r.status === "failed" ? `Failed: ${r.error}` : STATUS[r.status],
      tempo: r.result?.tempo ?? null, key: r.result?.key ?? null,
    })));
    void saveAndShow("bpm-key.csv", csv);
  }

  function clearAll() {
    void cancelAll();
    S.rows = [];
    S.selected = "";
  }

  function copySummary() {
    const a = sel?.result;
    if (!a) return;
    const parts = [a.tempo ? `${fmtBpm(a.tempo.bpm)} BPM` : "", a.key ? `${keyName(a.key)} (${camelot(a.key)})` : ""].filter(Boolean);
    void copyText(parts.join(", "));
  }

  // ---- write to tags: tagged copies in the output folder, like Tag Editor ----
  async function writeTags() {
    const usable = doneRows.filter((r) => r.result!.tempo || r.result!.key);
    const eligible = usable.filter((r) => canWriteBpmKey(r.ext));
    const skipped = usable.length - eligible.length;
    if (!eligible.length) {
      toast("None of these files can hold BPM/key tags (MP3, FLAC, OGG, Opus, M4A, WMA and MKA can).");
      return;
    }
    const noKey = eligible.filter((r) => bpmKeyTags(r.ext, 1, "C")!.skipped.length).length;
    const label = KEY_NOTATIONS.find((n) => n.id === notation)!.label;
    const lines = [
      `Write BPM and key tags into copies of ${eligible.length} file${eligible.length === 1 ? "" : "s"}?`,
      "",
      "The tagged copies are saved in your output folder. The original files are not changed.",
      `BPM is written as a whole number, the key as ${label}.`,
    ];
    if (noKey) lines.push(`${noKey} M4A file${noKey === 1 ? " gets" : "s get"} only the BPM (the key field can't be written there).`);
    if (skipped) lines.push(`${skipped} file${skipped === 1 ? "" : "s"} can't hold these tags and ${skipped === 1 ? "is" : "are"} skipped.`);
    if (!(await ask(lines.join("\n"), { title: "Write to tags", kind: "info", okLabel: "Write copies", cancelLabel: "Cancel" }))) return;
    const plan = new Map(eligible.map((r) => [r.path, {
      ext: r.ext, hasCover: r.hasCover, bpm: r.result!.tempo?.bpm ?? null, key: r.result!.key ? keyIn(r.result!.key, notation) : null,
    }]));
    const runner: ToolDef = {
      ...tool,
      kind: "file",
      batch: "each",
      async runEach(f: InFile, ctx) {
        const p = plan.get(f.path)!;
        const tags = bpmKeyTags(p.ext, p.bpm, p.key)!;
        const out = await ctx.out(f.name);
        const { args } = tagWriteArgs({ input: f.path, output: out, name: f.name, meta: tags.meta, hasCover: p.hasCover });
        if (tags.skipped.includes("key")) ctx.note(`${f.name}: ${p.ext.toUpperCase()} files can't take a key tag here; only the BPM was written.`);
        await ctx.ffmpeg(args);
        ctx.addOutput(out);
      },
    };
    st.jobId = startJob(runner, eligible.map((r) => ({ path: r.path, name: r.name, size: r.size })), {}).id;
  }

  // ---- tap tempo ----
  let taps = $state<number[]>([]);
  let tapIdle = $state(true);
  let tapTimer: ReturnType<typeof setTimeout> | undefined;
  const tapped = $derived(tapBpm(taps));
  function tap() {
    taps = addTap(taps, performance.now());
    tapIdle = false;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => (tapIdle = true), TAP_RESET_MS);
  }
  function tapKey(e: KeyboardEvent) {
    if (!hit(e, "bpm.tap") && !hit(e, "bpm.tapEnter") && !hit(e, "bpm.tapT")) return;
    e.preventDefault();
    if (!e.repeat) tap();
  }
  $effect(() => () => clearTimeout(tapTimer));
</script>

<ToolHeader />
{#if job}
  <JobView {job} onNew={() => (st.jobId = "")} />
{:else}
  <div class="pad ttool" id="bpm-root">
    <div class="bar">
      <div class="flex">
        <button class="primary" id="bpm-add" onclick={pickFiles}><Icon name="music" /> Add files</button>
        <button class="outline" id="bpm-add-folder" onclick={pickFolder}><Icon name="folder" /> Add folder</button>
        {#if S.running}<button class="outline" id="bpm-cancel" onclick={cancelAll}><Icon name="x" /> Cancel</button>{/if}
        {#if !S.running && retryable}<button class="outline" id="bpm-retry" onclick={retry}><Icon name="reset" /> Analyse again</button>{/if}
      </div>
      {#if S.rows.length}
        <div class="flex">
          <button class="outline" id="bpm-export" disabled={!finished} onclick={exportCsv}>Export CSV</button>
          <label class="inline-opts" title="How the key is written into tags">
            Key tag
            <select id="bpm-key-notation" value={notation} onchange={(e) => setNotation(e.currentTarget.value as KeyNotation)}>
              {#each KEY_NOTATIONS as n}<option value={n.id}>{n.label}</option>{/each}
            </select>
          </label>
          <button class="outline" id="bpm-write" disabled={S.running || !doneRows.length} onclick={writeTags}>Write to tags…</button>
          <button id="bpm-clear" onclick={clearAll}>Clear</button>
        </div>
      {/if}
    </div>

    {#if !S.rows.length}
      <button class="drop" id="bpm-drop" onclick={pickFiles}>
        <Icon name="metronome" size={28} />
        <strong>Drop audio files or a folder here, or click to choose</strong>
        <small>Finds the tempo and the musical key (with Camelot codes). Up to {MAX_SECONDS / 60} minutes per track are analysed, starting 10 % in. Nothing leaves your PC.</small>
      </button>
    {:else}
      {#if sel}
        <section class="panel" id="bpm-detail" data-path={sel.path} data-status={sel.status}>
          <div class="between head">
            <strong class="cut" title={sel.path}>{sel.name}</strong>
            {#if sel.result}
              <span class="flex">
                <small class="sub">Analysed {fmtTime(sel.start)}–{fmtTime(sel.start + sel.result.seconds)}</small>
                <button class="icon" aria-label="Copy result" id="bpm-copy" onclick={copySummary}><Icon name="copy" /></button>
              </span>
            {/if}
          </div>
          {#if sel.status === "done" && sel.result}
            {@const t = sel.result.tempo}
            {@const k = sel.result.key}
            <div class="stats">
              <div class="stat">
                <small>Tempo</small>
                <b id="bpm-value" data-bpm={t ? t.bpm.toFixed(2) : ""}>{t ? fmtBpm(t.bpm) : "—"}{#if t}<span class="unit"> BPM</span>{/if}</b>
                <small id="bpm-conf">{t ? `Confidence ${fmtConfidence(t.confidence)} (${confidenceLabel(t.confidence)})` : "No steady beat found"}</small>
              </div>
              <div class="stat">
                <small>Half / double time</small>
                <b id="bpm-alt">{t ? `${fmtBpm(t.half)} / ${fmtBpm(t.double)}` : "—"}</b>
                <small>If the beat feels slower or faster</small>
              </div>
              <div class="stat">
                <small>Key</small>
                <b id="bpm-key-name">{k ? keyName(k) : "—"}</b>
                <small id="bpm-key-conf">{k ? `Confidence ${fmtConfidence(k.confidence)} (${confidenceLabel(k.confidence)})` : "No clear key found"}</small>
              </div>
              <div class="stat">
                <small>Camelot · Open Key</small>
                <b><span id="bpm-camelot">{k ? camelot(k) : "—"}</span>{#if k}<span class="unit"> · {openKey(k)}</span>{/if}</b>
                <small>{k ? `Runner-up: ${keyName(k.runnerUp)} (${camelot(k.runnerUp)})` : " "}</small>
              </div>
            </div>
          {:else if sel.status === "failed"}
            <p class="err">✗ {sel.error}</p>
          {:else}
            <p class="sub">{STATUS[sel.status]}</p>
          {/if}
        </section>
      {/if}

      <div class="between">
        <small class="sub" id="bpm-progress">
          {S.running ? `Analysing ${Math.min(finished + 1, S.rows.length)} of ${S.rows.length}…` : `${S.rows.length} file${S.rows.length === 1 ? "" : "s"}, ${doneRows.length} analysed`}
        </small>
        {#if S.running}<progress max={S.rows.length} value={finished}></progress>{/if}
      </div>
      <div class="tablewrap">
        <table class="data" id="bpm-table">
          <thead>
            <tr><th>File</th><th>BPM</th><th>Key</th><th>Camelot</th><th>Confidence</th><th>Status</th></tr>
          </thead>
          <tbody>
            {#each S.rows as r (r.path)}
              {@const t = r.result?.tempo}
              {@const k = r.result?.key}
              <tr class:bad={r.status === "failed"} class:picked={r.path === sel?.path} data-path={r.path} data-status={r.status}>
                <td class="name"><button class="pick" title={r.path} onclick={() => (S.selected = r.path)}>{r.name}</button></td>
                <td data-col="bpm">{t ? fmtBpm(t.bpm) : ""}</td>
                <td data-col="key">{k ? keyName(k) : ""}</td>
                <td data-col="camelot">{k ? camelot(k) : ""}</td>
                <td data-col="confidence">
                  {#if t || k}
                    <span title="Tempo confidence" class:warn={t && t.confidence < 0.4}>{t ? fmtConfidence(t.confidence) : "–"}</span>
                    ·
                    <span title="Key confidence" class:warn={k && k.confidence < 0.4}>{k ? fmtConfidence(k.confidence) : "–"}</span>
                  {/if}
                </td>
                <td data-col="status" title={r.error || undefined}>{r.status === "failed" ? `Failed: ${r.error}` : STATUS[r.status]}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}

    <section class="panel tap" id="bpm-tap-panel">
      <button class="primary tapbtn" id="bpm-tap" onpointerdown={(e) => { if (e.button === 0) tap(); }} onkeydown={tapKey}>
        <Icon name="metronome" /> Tap
      </button>
      <div class="grow">
        <b id="bpm-tap-value" class:idle={tapIdle} data-bpm={tapped ? tapped.toFixed(2) : ""}>{tapped ? `${fmtBpm(tapped)} BPM` : "– BPM"}</b>
        <small class="sub">
          {taps.length ? `${taps.length} tap${taps.length === 1 ? "" : "s"}` : "Tap tempo: click, or press Space or T while the button is focused"}{tapIdle && taps.length ? " · next tap starts over" : ""}
        </small>
      </div>
    </section>
  </div>
{/if}

<style>
  .drop {
    gap: 8px;
  }
  .head {
    gap: var(--m);
    margin-bottom: var(--m);
  }
  .head > strong {
    min-width: 0;
  }
  .unit {
    font-size: var(--sm);
    font-weight: 400;
    color: var(--muted);
  }
  .tablewrap {
    flex: none;
    max-height: 46vh;
    overflow: auto;
    border: 1px solid var(--line);
    border-radius: var(--r);
  }
  td.name {
    word-break: break-word;
    min-width: 160px;
  }
  .pick {
    text-align: left;
    padding: 0;
    color: var(--ink);
  }
  .pick:hover {
    color: var(--heading);
    text-decoration: underline;
  }
  tr.picked td {
    background: var(--hover);
  }
  td[data-col="bpm"],
  td[data-col="camelot"],
  td[data-col="confidence"] {
    white-space: nowrap;
  }
  progress {
    width: 180px;
  }
  .tap {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--l);
  }
  .tapbtn {
    min-width: 120px;
    height: 44px;
    user-select: none;
  }
  .tap b {
    display: block;
    font-size: 22px;
    font-weight: 600;
    color: var(--heading);
  }
  .tap b.idle {
    color: var(--muted);
  }
</style>
