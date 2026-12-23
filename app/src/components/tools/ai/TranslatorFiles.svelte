<script lang="ts">
  import { onDestroy } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../../Icon.svelte";
  import { AiError } from "../../../lib/ai";
  import { DOC_EXT, deeplErrorText, estimateDocChars, langName, type DocStatus } from "../../../lib/deepl";
  import { expandPaths, extOf, makeOutputDir, readFile, reveal, uniquePath, writeText } from "../../../lib/backend";
  import { fmtBytes } from "../../../lib/media";
  import { decodeSubtitleWithInfo, subtitleDecodeNotice } from "../../../lib/subtitles";
  import { applyPlan, assemble, plan, type Plan, type Skeleton } from "../../../lib/translate-core";
  import { skeletonFor, subFormat, tokenFor, withLang } from "../../../lib/subtitles-translate";
  import { skeletonText, textFormat, textToken } from "../../../lib/texttranslate";
  import { settings, toast } from "../../../lib/state.svelte";
  import { choice, client, fmtNum, langs, refreshUsage, requestOpts, usage } from "./translatorState.svelte";

  let { dropped }: { dropped: { paths: string[]; n: number } } = $props();

  const SUBS = ["srt", "vtt", "ass", "ssa"];
  const TEXTS = ["txt", "md", "markdown"];
  const DOCS = Object.keys(DOC_EXT);
  const ALL = [...SUBS, ...TEXTS, ...DOCS];
  /** above this many characters the job asks once more before sending */
  const BIG_JOB = 20_000;

  interface Item {
    id: number;
    path: string;
    name: string;
    size: number;
    kind: "subs" | "text" | "doc";
    chars: number;
    /** documents: estimated from the file size; DeepL bills at least 50,000 per document */
    estimated: boolean;
    status: "ready" | "running" | "done" | "error";
    msg: string;
    out: string;
    sk?: Skeleton;
    pl?: Plan;
    bom?: boolean;
    unit?: string;
  }
  let items = $state<Item[]>([]);
  let nextId = 1;
  let running = $state(false);
  let confirming = $state(false);
  let ac: AbortController | null = null;
  let progress = $state("");

  const KIND_TEXT = { subs: "Subtitles", text: "Text", doc: "Document" } as const;
  const todo = $derived(items.filter((i) => i.status !== "done"));
  const total = $derived(todo.reduce((a, i) => a + i.chars, 0));
  const remaining = $derived(usage.loaded ? usage.limit - usage.used : Infinity);
  const over = $derived(total > remaining);

  async function add(paths: string[]) {
    confirming = false;
    const entries = await expandPaths(paths);
    for (const f of entries) {
      if (items.some((i) => i.path === f.path)) continue;
      const ext = extOf(f.path);
      if (!ALL.includes(ext)) {
        toast(`${f.name}: Kit can't translate .${ext || "this"} files. Use SRT, VTT, ASS, TXT, MD, DOCX, PPTX, XLSX, PDF or HTML.`);
        continue;
      }
      const it: Item = { id: nextId++, path: f.path, name: f.name, size: f.size, kind: SUBS.includes(ext) ? "subs" : TEXTS.includes(ext) ? "text" : "doc", chars: 0, estimated: false, status: "ready", msg: "", out: "" };
      try {
        if (it.kind === "doc") {
          const e = estimateDocChars(ext, f.size);
          it.chars = e.billed;
          it.estimated = true;
          it.msg = e.chars < 50_000 ? "DeepL bills at least 50,000 characters per document." : "";
        } else {
          const bytes = await readFile(f.path);
          it.bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
          const decoded = decodeSubtitleWithInfo(bytes);
          const text = decoded.text;
          if (it.kind === "subs") {
            const fmt = subFormat(f.name, text);
            if (!fmt) throw new Error("not a subtitle file");
            it.sk = skeletonFor(fmt, text);
            it.pl = plan(it.sk.units, tokenFor(fmt));
            it.unit = fmt === "ass" ? "lines" : "cues";
          } else {
            const fmt = textFormat(f.name) ?? "txt";
            it.sk = skeletonText(fmt, text);
            it.pl = plan(it.sk.units, textToken(fmt));
            it.unit = "paragraphs";
          }
          it.chars = it.pl.chars;
          it.msg = subtitleDecodeNotice(decoded);
          if (!it.pl.unique.length) it.msg = "Nothing to translate in this file.";
        }
      } catch (e) {
        it.status = "error";
        it.msg = `Could not read this file: ${e instanceof Error ? e.message : e}`;
      }
      items.push(it);
    }
  }

  $effect(() => {
    const d = dropped;
    if (d.n > 0) void add(d.paths);
  });

  async function pick() {
    const p = await open({ multiple: true, filters: [{ name: "Subtitles, text, documents", extensions: ALL }] });
    if (Array.isArray(p)) await add(p);
    else if (typeof p === "string") await add([p]);
  }

  function status(it: Item, s: DocStatus | { status: "uploading" | "downloading" }) {
    const m: Record<string, string> = { uploading: "Uploading…", queued: "Waiting in DeepL's queue…", translating: "DeepL is translating…", done: "Translated", downloading: "Downloading…" };
    it.msg = m[s.status] ?? s.status;
    if ("secondsRemaining" in s && s.secondsRemaining !== undefined && s.status === "translating") it.msg += ` about ${s.secondsRemaining} s left`;
  }

  async function start() {
    if (running || !todo.length) return;
    if (total > BIG_JOB && !confirming) {
      confirming = true;
      return;
    }
    confirming = false;
    running = true;
    ac = new AbortController();
    const signal = ac.signal;
    const o = requestOpts();
    let dir = "";
    try {
      dir = await makeOutputDir(settings.outputRoot);
      for (const it of items) {
        if (it.status === "done" || it.status === "running") continue;
        if (it.status === "error" && !it.pl && it.kind !== "doc") continue;
        if (signal.aborted) break;
        it.status = "running";
        it.msg = "";
        progress = `${it.name}`;
        try {
          const outName = withLang(it.name, o.target);
          const dest = await uniquePath(dir, outName);
          const onRetry = (a: number, ms: number) => (it.msg = `DeepL is busy. Trying again in ${ms / 1000} s (attempt ${a + 1})…`);
          if (it.kind === "doc") {
            const r = await client().translateDocument(it.path, dest, { ...o, signal, onStatus: (s) => status(it, s), onRetry });
            it.msg = r.billed ? `${fmtNum(r.billed)} characters billed.` : "Translated.";
          } else {
            const pl = it.pl!;
            let answers: string[] = [];
            let detected = "";
            if (pl.unique.length) {
              const r = await client().translate(pl.unique, { ...o, tags: "xml", signal, onRetry, onProgress: (d, t) => (it.msg = `Translating… ${fmtNum(d)} of ${fmtNum(t)} texts`) });
              answers = r.texts;
              detected = r.detected.find(Boolean) ?? "";
            }
            const res = applyPlan(pl, answers);
            await writeText(dest, (it.bom ? "\uFEFF" : "") + assemble(it.sk!, res.units));
            it.msg = `${fmtNum(it.sk!.units.length)} ${it.unit}, ${fmtNum(pl.chars)} characters${detected ? `, from ${langName(detected, langs.source)}` : ""}${res.repaired ? `. ${res.repaired} tag${res.repaired === 1 ? "" : "s"} had to be put back by Kit; check those lines` : ""}.`;
          }
          it.out = dest;
          it.status = "done";
        } catch (e) {
          if (e instanceof AiError && e.code === "cancelled") {
            it.status = "ready";
            it.msg = "Cancelled.";
            break;
          }
          it.status = "error";
          it.msg = deeplErrorText(e);
          if (e instanceof AiError && (e.status === 456 || e.status === 403 || e.code === "unreachable" || e.code === "offline" || e.code === "nokey")) break; // the next file would fail the same way
        }
      }
    } catch (e) {
      toast(deeplErrorText(e));
    } finally {
      running = false;
      progress = "";
      ac = null;
      void refreshUsage();
    }
  }

  const cancel = () => ac?.abort();
  onDestroy(() => ac?.abort());
  const remove = (id: number) => {
    items = items.filter((i) => i.id !== id);
    confirming = false;
  };
</script>

<div class="stack" id="tr-files">
  {#if !items.length}
    <button class="drop" id="tr-drop" onclick={pick}>
      <Icon name="up" />Drop subtitles, text or documents here, or click to browse
      <small>SRT, VTT, ASS keep every timing and style tag · TXT, MD keep line breaks and Markdown · DOCX, PPTX, XLSX, PDF, HTML keep their layout</small>
    </button>
  {:else}
    <div class="bar">
      <div class="flex"><button onclick={pick} disabled={running}><Icon name="up" />Add files</button><button onclick={() => { items = []; confirming = false; }} disabled={running}>Clear</button></div>
      <span class="flex">
        <span id="tr-total">{#if todo.length}<b>{fmtNum(total)}</b> characters to send{#if todo.some((i) => i.estimated)}&nbsp;(documents: estimated){/if}{:else}All done{/if}</span>
      </span>
    </div>
    <div class="tablewrap">
      <table class="data" id="tr-list">
        <thead><tr><th>File</th><th>Kind</th><th>Size</th><th>Characters</th><th>Status</th><th></th></tr></thead>
        <tbody>
          {#each items as it (it.id)}
            <tr class:bad={it.status === "error"} data-name={it.name} data-status={it.status}>
              <td class="mono">{it.name}</td>
              <td>{KIND_TEXT[it.kind]}</td>
              <td>{fmtBytes(it.size)}</td>
              <td>{it.estimated ? "about " : ""}{fmtNum(it.chars)}</td>
              <td class="msg">{#if it.status === "done"}<span class="good">Done.</span> {/if}{it.msg}{#if it.status === "running" && !it.msg}Working…{/if}</td>
              <td class="act">
                {#if it.status === "done"}<button class="outline" onclick={() => reveal(it.out)}><Icon name="folder" />Show</button>{/if}
                <button class="icon" aria-label="Remove" title="Remove" onclick={() => remove(it.id)} disabled={running && it.status === "running"}><Icon name="x" /></button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if over}<div class="warn" id="tr-over" role="alert">This is more than the {fmtNum(Math.max(0, remaining))} characters left in your plan this period. DeepL stops with a quota error when it runs out.</div>{/if}
    {#if confirming}
      <div class="flex confirm" id="tr-confirm-files"><Icon name="alert" /><span>This job sends about <b>{fmtNum(total)}</b> characters to DeepL and uses them from your plan. Send?</span></div>
    {/if}
    <div class="flex">
      {#if running}
        <button class="primary" id="tr-cancel" onclick={cancel}>Cancel</button><small>{progress}</small>
      {:else}
        <button class="primary" id="tr-start" disabled={!todo.length} onclick={start}>{confirming ? `Yes, send ${fmtNum(total)} characters` : `Translate ${todo.length} file${todo.length === 1 ? "" : "s"}`}</button>
        {#if confirming}<button onclick={() => (confirming = false)}>Not now</button>{/if}
      {/if}
      <small>Originals are never changed. Results go to your output folder, with the language in the name.</small>
    </div>
  {/if}
</div>

<style>
  .tablewrap { overflow: auto; max-height: 360px; border: 1px solid var(--line); border-radius: var(--r); }
  .msg { color: var(--muted); }
  .act { white-space: nowrap; text-align: right; }
  .confirm { flex-wrap: wrap; padding: var(--s) var(--m); border: 1px solid color-mix(in srgb, var(--sand) 40%, var(--line)); border-radius: var(--r); color: var(--sand); }
</style>
