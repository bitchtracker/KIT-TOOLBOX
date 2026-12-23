<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../../Icon.svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import { AiError, TASK_ENGINES } from "../../../lib/ai";
  import { modelById, formatBytes } from "../../../lib/aimodels";
  import { models as installed, refreshModels } from "../../../lib/aimodels.svelte";
  import { PIPER_ENGINE_ID, piperVoices } from "../../../lib/aimodels/tts.models";
  import { baseName, readFile, readText, reveal, runCapture } from "../../../lib/backend";
  import { handOff } from "../../../lib/handoff";
  import { decodeSubtitleWithInfo, subtitleDecodeNotice } from "../../../lib/subtitles";
  import { saveSettings, settings, toast } from "../../../lib/state.svelte";
  import { onDrop } from "../../../lib/toolkit";
  import { MAX_SEMITONES, MAX_SPEEDUPS, TTS_BITRATES, TTS_FORMATS, countSpeakable, docxXmlToText, resultStem, speechCues, stripMarkdown, type SpeechCue, type TtsFormat } from "../../../lib/tts";
  import { preview, speakSrt, speakText, winVoices, type SynthResult, type Voice, type WinVoice } from "../../../lib/ttsrun";
  import { fmtTime } from "../../../lib/media";

  const ID = "text-to-speech";
  const MIME: Record<TtsFormat, string> = { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };
  const saved = (settings.toolOptions[ID] ?? {}) as Record<string, unknown>;
  const str = (k: string, d: string) => (typeof saved[k] === "string" ? (saved[k] as string) : d);
  const nums = (k: string, d: number) => (typeof saved[k] === "number" ? (saved[k] as number) : d);

  let text = $state("");
  let sourceName = $state("");
  let srt = $state<SpeechCue[] | null>(null);
  let timed = $state(true);
  let maxSpeedup = $state(nums("maxSpeedup", 1.5));
  let piperVoice = $state(str("piperVoice", piperVoices[0].id));
  let winVoice = $state(str("winVoice", ""));
  let speed = $state(nums("speed", 1));
  let pitch = $state(nums("pitch", 0));
  let format = $state<TtsFormat>(TTS_FORMATS.some((f) => f.value === saved.format) ? (saved.format as TtsFormat) : "mp3");
  let bitrate = $state(str("bitrate", "128k"));
  let win = $state<WinVoice[]>([]);
  let winError = $state("");

  let busy = $state<"" | "preview" | "run">("");
  let progress = $state(0);
  let status = $state("");
  let error = $state("");
  let result = $state<(SynthResult & { url: string }) | null>(null);
  let previewUrl = $state("");
  let previewNote = $state("");
  let ctl: AbortController | null = null;

  const engine = $derived(settings.ai.engines.tts);
  const speakTextNow = $derived(srt && !timed ? srt.map((c) => c.text).join("\n") : text);
  const chars = $derived(srt && timed ? srt.reduce((a, c) => a + c.text.length, 0) : countSpeakable(speakTextNow));
  const ready = $derived(srt && timed ? srt.length > 0 : /[\p{L}\p{N}]/u.test(speakTextNow));
  const voice = $derived<Voice | null>(
    engine === "windows" ? (winVoice ? { engine: "windows", id: winVoice } : null) : (() => { const v = piperVoices.find((x) => x.id === piperVoice); return v ? { engine: "piper", id: v.id, file: v.file } : null; })(),
  );
  const piperInstalled = $derived(!!installed.installed.some((m) => m.id === PIPER_ENGINE_ID));
  const langs = $derived([...new Set(piperVoices.map((v) => v.language))]);
  const curPiper = $derived(modelById(piperVoice));
  const lastEnd = $derived(srt?.length ? srt[srt.length - 1].end : 0);

  function persist() {
    settings.toolOptions[ID] = { piperVoice, winVoice, speed, pitch, format, bitrate, maxSpeedup };
    saveSettings();
  }
  function setEngine(e: "piper" | "windows") {
    settings.ai.engines.tts = e;
    saveSettings();
  }

  onMount(async () => {
    void refreshModels();
    try {
      win = await winVoices();
      if (!win.some((v) => v.id === winVoice)) {
        const lang = navigator.language.toLowerCase();
        winVoice = (win.find((v) => v.language.toLowerCase() === lang) ?? win.find((v) => v.language.toLowerCase().startsWith(lang.slice(0, 2))) ?? win[0])?.id ?? "";
      }
      if (!win.length) winError = "No Windows speech voices are installed (Settings → Time & language → Speech).";
    } catch (e) {
      winError = String(e);
    }
  });
  onDestroy(() => {
    ctl?.abort();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    if (result) URL.revokeObjectURL(result.url);
  });

  // ---------------------------------------------------------------- input

  async function loadPath(path: string) {
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    try {
      if (ext === "srt" || ext === "vtt") {
        const decoded = decodeSubtitleWithInfo(await readFile(path));
        const cues = speechCues(decoded.text);
        const notice = subtitleDecodeNotice(decoded);
        if (notice) toast(notice);
        if (!cues.length) throw new Error("No subtitle text found in this file.");
        srt = cues;
        timed = true;
        text = "";
      } else if (ext === "docx") {
        const r = await runCapture("7z", ["e", "-so", "-y", path, "word/document.xml"]);
        if (r.code !== 0 || !r.stdout) throw new Error("Could not read this Word file.");
        srt = null;
        text = docxXmlToText(r.stdout);
      } else if (ext === "txt" || ext === "md" || ext === "markdown") {
        srt = null;
        const t = await readText(path);
        text = ext === "txt" ? t : stripMarkdown(t);
      } else {
        toast("Text to Speech reads TXT, MD, DOCX and SRT files.");
        return;
      }
      sourceName = baseName(path);
      error = "";
    } catch (e) {
      toast(`Could not open ${baseName(path)}: ${e}`);
    }
  }
  async function pick() {
    const p = await open({ multiple: false, filters: [{ name: "Text, Word or subtitles", extensions: ["txt", "md", "docx", "srt", "vtt"] }] });
    if (typeof p === "string") await loadPath(p);
  }
  $effect(() => onDrop((paths) => { if (paths[0]) void loadPath(paths[0]); }));

  function clearInput() {
    text = "";
    srt = null;
    sourceName = "";
  }

  // ---------------------------------------------------------------- run

  const errText = (e: unknown) => (e instanceof AiError ? e.message : e instanceof Error ? e.message : String(e));

  function job(extra: { onProgress?: (f: number, s: string) => void } = {}) {
    ctl = new AbortController();
    return { voice: voice!, speed, pitch, signal: ctl.signal, onProgress: extra.onProgress ?? ((f: number, s: string) => { progress = f; status = s; }) };
  }

  async function doPreview() {
    if (!voice || busy) return;
    busy = "preview";
    error = "";
    progress = 0;
    status = "Preparing the preview…";
    try {
      const sample = srt ? srt.slice(0, 3).map((c) => c.text).join(" ") : text;
      const r = await preview({ ...job(), text: sample });
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(new Blob([r.bytes], { type: "audio/wav" }));
      previewNote = `${r.seconds.toFixed(1)} s`;
      status = "";
      queueMicrotask(() => void (document.querySelector("#tts-preview-audio") as HTMLAudioElement | null)?.play().catch(() => {}));
    } catch (e) {
      if (!(e instanceof AiError && e.code === "cancelled")) error = errText(e);
      status = "";
    } finally {
      busy = "";
      ctl = null;
    }
  }

  async function start() {
    if (!voice || busy || !ready) return;
    persist();
    busy = "run";
    error = "";
    progress = 0;
    status = "Starting…";
    if (result) URL.revokeObjectURL(result.url);
    result = null;
    const exp = { format, bitrate, stem: resultStem(sourceName) };
    try {
      const j = job();
      const r = srt && timed ? await speakSrt({ ...j, cues: srt, maxSpeedup }, exp) : await speakText({ ...j, text: speakTextNow }, exp);
      const bytes = await readFile(r.path);
      result = { ...r, url: URL.createObjectURL(new Blob([bytes], { type: MIME[format] })) };
      status = "";
    } catch (e) {
      status = "";
      if (e instanceof AiError && e.code === "cancelled") error = "Cancelled.";
      else error = errText(e);
    } finally {
      busy = "";
      ctl = null;
    }
  }
  const cancel = () => ctl?.abort();
</script>

<ToolHeader />
<div class="scroll pad" id="tts-root">
  <div class="stack tts">
    <section class="panel stack">
      <div class="flex between">
        <h2>Text</h2>
        <div class="flex">
          <button id="tts-open" onclick={pick} disabled={!!busy}><Icon name="file" />Open TXT, MD, DOCX or SRT</button>
          <button disabled={!!busy || (!text && !srt)} onclick={clearInput}>Clear</button>
        </div>
      </div>
      {#if srt}
        <div class="srt" id="tts-srt">
          <div class="flex between">
            <span><strong>{sourceName}</strong> · {srt.length} cues, last ends at {fmtTime(lastEnd)}</span>
            <label class="inline"><input type="checkbox" class="switch" id="tts-timed" bind:checked={timed} />Time the speech to the subtitles</label>
          </div>
          {#if timed}
            <label class="inline small">Speed a cue up by at most
              <select id="tts-maxspeed" bind:value={maxSpeedup} onchange={persist}>{#each MAX_SPEEDUPS as m}<option value={m}>{m}×</option>{/each}</select>
              <span class="muted">to fit its time slot; longer cues are reported</span></label>
          {:else}
            <span class="muted">The subtitle text is read as plain text, without the timing.</span>
          {/if}
          <div class="cues mono">{#each srt.slice(0, 60) as c}<div><span class="muted">{fmtTime(c.start)}</span> {c.text}</div>{/each}{#if srt.length > 60}<div class="muted">… {srt.length - 60} more</div>{/if}</div>
        </div>
      {:else}
        <textarea id="tts-text" bind:value={text} placeholder="Type or paste text, or open a file…" spellcheck="false" style="min-height: 150px" disabled={!!busy}></textarea>
      {/if}
      <small class="muted">{chars.toLocaleString()} characters{sourceName && !srt ? ` · ${sourceName}` : ""}</small>
    </section>

    <section class="panel stack">
      <div class="flex between">
        <h2>Voice</h2>
        <div class="seg" role="radiogroup" aria-label="Engine">
          {#each TASK_ENGINES.tts as e}
            <button id={`tts-engine-${e.id}`} role="radio" aria-checked={engine === e.id} class:on={engine === e.id} disabled={!!busy} onclick={() => setEngine(e.id === "windows" ? "windows" : "piper")}>{e.label}</button>
          {/each}
        </div>
      </div>
      <div class="grid2">
        {#if engine === "windows"}
          <label><span>Voice</span>
            <select id="tts-voice" bind:value={winVoice} onchange={persist} disabled={!!busy || !win.length}>
              {#each win as v}<option value={v.id}>{v.name} · {v.language}</option>{/each}
            </select>
          </label>
        {:else}
          <label><span>Voice</span>
            <select id="tts-voice" bind:value={piperVoice} onchange={persist} disabled={!!busy}>
              {#each langs as l}
                <optgroup label={l}>
                  {#each piperVoices.filter((v) => v.language === l) as v}
                    {@const m = modelById(v.id)}
                    <option value={v.id}>{v.name}{installed.installed.some((i) => i.id === v.id) ? " · installed" : ` · ${formatBytes(m?.bytes ?? 0)} download`}</option>
                  {/each}
                </optgroup>
              {/each}
            </select>
          </label>
        {/if}
        <label><span>Speed <b>{speed.toFixed(2)}×</b></span>
          <input id="tts-speed" type="range" min="0.5" max="2" step="0.05" bind:value={speed} onchange={persist} disabled={!!busy} /></label>
        <label><span>Pitch <b>{pitch > 0 ? "+" : ""}{pitch} semitones</b></span>
          <input id="tts-pitch" type="range" min={-MAX_SEMITONES} max={MAX_SEMITONES} step="1" bind:value={pitch} onchange={persist} disabled={!!busy} /></label>
        <div class="flex end">
          <button id="tts-preview" onclick={doPreview} disabled={!!busy || !voice || !ready}><Icon name="play" />Preview</button>
          {#if previewUrl}<audio id="tts-preview-audio" src={previewUrl} controls></audio><small class="muted">{previewNote}</small>{/if}
        </div>
      </div>
      {#if engine === "windows"}
        <small class="muted" id="tts-voice-note">{winError || "Windows built-in voices work offline and need no download. Add more in Settings → Time & language → Speech."}</small>
      {:else}
        <small class="muted" id="tts-voice-note">Licence: {curPiper?.license ?? ""} {piperInstalled ? "" : `The Piper engine (${formatBytes(modelById(PIPER_ENGINE_ID)?.bytes ?? 0)}) and the voice download once, on first use.`}</small>
      {/if}
    </section>

    <section class="panel stack">
      <div class="flex between">
        <h2>Save as</h2>
        <div class="flex">
          <div class="seg" role="radiogroup" aria-label="Format">
            {#each TTS_FORMATS as f}
              <button id={`tts-fmt-${f.value}`} role="radio" aria-checked={format === f.value} class:on={format === f.value} disabled={!!busy} onclick={() => { format = f.value; persist(); }}>{f.label}</button>
            {/each}
          </div>
          {#if format !== "wav"}
            <select id="tts-bitrate" bind:value={bitrate} onchange={persist} disabled={!!busy} aria-label="Bitrate">{#each TTS_BITRATES as b}<option value={b}>{b.replace("k", " kbps")}</option>{/each}</select>
          {/if}
        </div>
      </div>
      <div class="flex">
        {#if busy === "run"}
          <button id="tts-cancel" onclick={cancel}>Cancel</button>
        {:else}
          <button id="tts-start" class="primary" onclick={start} disabled={!!busy || !voice || !ready}><Icon name="volume" />Speak and save</button>
        {/if}
        {#if busy}<progress id="tts-progress" class="grow" max="1" value={progress}></progress>{/if}
        <small class="muted" id="tts-status" aria-live="polite">{status}</small>
        {#if busy === "preview"}<button id="tts-cancel" onclick={cancel}>Cancel</button>{/if}
      </div>
      {#if error}<div class="err" id="tts-error" role="alert">{error}</div>{/if}
      {#if result}
        <div class="result stack" id="tts-result" data-path={result.path} data-seconds={result.seconds}>
          <div class="flex between">
            <span><Icon name="check" /> <strong>{baseName(result.path)}</strong> · {fmtTime(result.seconds)}</span>
            <div class="flex">
              <button id="tts-reveal" onclick={() => reveal(result!.path)}><Icon name="folderopen" />Show in folder</button>
              <button id="tts-voiceover" onclick={() => handOff("replace-audio", [], { audio: result!.path })}><Icon name="music" />Use as voice-over</button>
            </div>
          </div>
          <audio id="tts-result-audio" src={result.url} controls></audio>
          {#if result.warnings.length}
            <div class="warn" id="tts-warnings"><strong>{result.warnings.length} cue{result.warnings.length > 1 ? "s" : ""} did not fit:</strong>
              <ul>{#each result.warnings.slice(0, 12) as w}<li>{w}</li>{/each}{#if result.warnings.length > 12}<li>… {result.warnings.length - 12} more</li>{/if}</ul></div>
          {/if}
        </div>
      {/if}
      <small class="muted">Pitch is applied after speaking with ffmpeg (changes the voice, not the length). Your text never leaves this computer with either engine.</small>
    </section>
  </div>
</div>

<style>
  .tts { max-width: 860px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: var(--m); align-items: end; }
  .grid2 label { display: flex; flex-direction: column; gap: var(--xs); font-size: 13px; color: var(--muted); }
  .grid2 label b { color: var(--ink); font-weight: 500; margin-left: 6px; }
  .grid2 select { width: 100%; }
  .end { align-items: center; }
  .inline { display: inline-flex; gap: var(--s); align-items: center; }
  .small { font-size: 13px; flex-wrap: wrap; }
  .srt select { width: auto; }
  .cues { max-height: 150px; overflow: auto; border: 1px solid var(--line); border-radius: var(--r); padding: var(--s); background: var(--base); font-size: 12.5px; }
  .srt { display: flex; flex-direction: column; gap: var(--s); }
  .result { border-top: 1px solid var(--line); padding-top: var(--m); }
  .result audio, .end audio { height: 34px; max-width: 100%; }
  .warn ul { margin: 4px 0 0 18px; padding: 0; font-size: 13px; }
</style>
