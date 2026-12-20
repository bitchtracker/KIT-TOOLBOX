<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../../Icon.svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import AiStatus from "./AiStatus.svelte";
  import { parseBackendError, type AiError } from "../../../lib/ai";
  import { contextFor, textProvider } from "../../../lib/aiclient.svelte";
  import { baseName } from "../../../lib/backend";
  import { DOC_EXT } from "../../../lib/doctext";
  import { loadDocument } from "../../../lib/doctextload";
  import { Index, buildPassages, guessEmbedModel, isNotFound, planAsk, searchQuery, splitCitations, type Turn } from "../../../lib/retrieval";
  import { parseSession, serializeSession, session, type LoadedDoc, type Msg } from "../../../lib/asksession";
  import { settings, toast } from "../../../lib/state.svelte";
  import { onDrop } from "../../../lib/toolkit";

  const KEY = "kit.askdoc.v1";
  const SESSION_KEY = "kit.askdoc.session.v1";
  const prefs = (() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<{ retrieval: "auto" | "keywords"; embedModel: string; keep: boolean }>;
    } catch {
      return {};
    }
  })();

  let docs = $state.raw<LoadedDoc[]>(session.docs);
  let chat = $state<Msg[]>(session.chat);
  let retrieval = $state<"auto" | "keywords">(prefs.retrieval ?? "auto");
  let embedModel = $state(prefs.embedModel ?? "");
  let keep = $state(!!prefs.keep);
  let models = $state<string[]>([]);
  let input = $state("");
  let busy = $state(false);
  let status = $state("");
  let error = $state<AiError | null>(null);
  let indexNote = $state(session.index?.note ?? "");
  let view = $state<{ msg: number; n: number } | null>(null);
  let ac: AbortController | null = null;
  let logEl: HTMLElement | undefined = $state();
  let mark: HTMLElement | undefined = $state();

  const engine = $derived(settings.ai.engines.ask === "cloud" ? "cloud" : "llm");
  const totalSections = $derived(docs.reduce((n, d) => n + d.doc.sections.length, 0));

  $effect(() => {
    localStorage.setItem(KEY, JSON.stringify({ retrieval, embedModel, keep }));
  });
  /** keep the in-memory session, and the saved copy when asked */
  $effect(() => {
    session.docs = docs;
    session.chat = chat;
    if (keep) localStorage.setItem(SESSION_KEY, serializeSession(docs.map((d) => d.path), chat));
    else localStorage.removeItem(SESSION_KEY);
  });

  /** the embedding model in use: the user's pick, else a model that looks like one, else the chat model */
  const embedding = () => {
    if (engine === "cloud") return embedModel || ({ openai: "text-embedding-3-small", mistral: "mistral-embed" } as Record<string, string>)[settings.ai.cloud.provider] || "";
    return embedModel || guessEmbedModel(models, settings.ai.llm.model);
  };

  async function addPaths(paths: string[], index = true) {
    const fresh = paths.filter((p) => DOC_EXT.includes(p.split(".").pop()?.toLowerCase() ?? "") && !docs.some((d) => d.path === p));
    if (!fresh.length) {
      if (paths.length) toast("Ask a Document reads PDF, DOCX, TXT, MD, SRT and VTT files.");
      return;
    }
    const next = [...docs];
    for (const p of fresh) {
      status = `Reading ${baseName(p)}…`;
      try {
        next.push({ path: p, doc: await loadDocument(p, (i, n) => (status = `Reading ${baseName(p)}: page ${i} of ${n}…`)) });
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
    }
    status = "";
    docs = next;
    session.index = null;
    if (!index || !next.length) return;
    try {
      await buildIndex();
    } catch (e) {
      error = parseBackendError(e);
    }
  }
  async function pick() {
    const p = await open({ multiple: true, filters: [{ name: "Documents", extensions: DOC_EXT }] });
    if (Array.isArray(p)) await addPaths(p);
    else if (typeof p === "string") await addPaths([p]);
  }
  $effect(() => onDrop((paths) => void addPaths(paths)));

  function removeDoc(i: number) {
    docs = docs.filter((_, j) => j !== i);
    session.index = null;
    indexNote = "";
    view = null;
  }

  /** (Re)build the index when documents or retrieval settings changed. Contacts the server only for embeddings, only on user action. */
  async function buildIndex(): Promise<Index> {
    const key = JSON.stringify([docs.map((d) => d.path), retrieval, retrieval === "auto" ? embedding() : "", engine, engine === "llm" ? settings.ai.llm.baseUrl : settings.ai.cloud.provider]);
    if (session.index && session.indexKey === key) return session.index;
    let tp: ReturnType<typeof textProvider> | undefined;
    if (retrieval === "auto") {
      try {
        tp = textProvider(engine);
      } catch {
        tp = undefined; // keyword search needs no server; the question will report the missing setup
      }
    }
    const passages = buildPassages(docs.map((d) => d.doc));
    ac = new AbortController();
    status = retrieval === "auto" && tp ? "Checking the server for embeddings…" : "Indexing…";
    try {
      const idx = await Index.build(passages, {
        provider: tp?.provider,
        embedModel: embedding(),
        prefer: retrieval,
        cache: session.embed,
        signal: ac.signal,
        onProgress: (d, t) => (status = `Embedding passages ${d} of ${t}…`),
      });
      session.index = idx;
      session.indexKey = key;
      indexNote = `${passages.length} passages. ${idx.note}`;
      return idx;
    } finally {
      status = "";
      ac = null;
    }
  }

  async function ask() {
    const q = input.trim();
    if (!q || busy) return;
    if (!docs.length) {
      toast("Add a document first.");
      return;
    }
    error = null;
    let tp;
    try {
      tp = textProvider(engine);
    } catch (e) {
      error = parseBackendError(e);
      return;
    }
    busy = true;
    ac = new AbortController();
    const history: Turn[] = chat.filter((m) => m.a && !m.stopped).map((m) => ({ question: m.q, answer: m.a }));
    const msg: Msg = { id: (chat.at(-1)?.id ?? 0) + 1, q, a: "", used: [], notFound: false };
    chat.push(msg);
    const m = chat[chat.length - 1];
    input = "";
    await scroll();
    try {
      status = "Searching the documents…";
      const idx = await buildIndex();
      ac = new AbortController();
      const ranked = await idx.search(searchQuery(q, history), 12, ac.signal);
      const ctx = await contextFor(engine);
      const plan = planAsk(q, ranked, history, ctx);
      m.used = plan.used;
      m.mode = idx.mode;
      status = "";
      const r = await tp.provider.chat(plan.messages, { model: tp.model, temperature: 0.1, maxTokens: plan.answerTokens, signal: ac.signal, onToken: (p) => { m.a += p; void scroll(); } });
      m.a = r.text.trim();
      m.notFound = isNotFound(m.a);
    } catch (e) {
      const err = parseBackendError(e);
      if (err.code === "cancelled") m.stopped = true;
      else error = err;
      if (!m.a) {
        chat.pop();
        if (err.code !== "cancelled") input = q;
      }
    } finally {
      busy = false;
      status = "";
      ac = null;
      await scroll();
    }
  }
  const stop = () => ac?.abort();
  onDestroy(stop);

  async function scroll() {
    await tick();
    logEl?.scrollTo({ top: logEl.scrollHeight });
  }

  async function openCite(msg: number, n: number) {
    view = { msg, n };
    await tick();
    mark?.scrollIntoView({ block: "center" });
    document.querySelector("#ask-passage")?.scrollIntoView({ block: "nearest" });
  }
  const shown = $derived.by(() => {
    if (!view) return null;
    const m = chat.find((x) => x.id === view!.msg);
    const p = m?.used[view.n - 1];
    if (!p) return null;
    const sec = docs.find((d) => d.doc.name === p.docName)?.doc.sections[p.section];
    const ok = sec && sec.text.slice(p.start, p.end) === p.text;
    return { p, n: view.n, loaded: !!ok, before: ok ? sec.text.slice(0, p.start) : "", hit: p.text, after: ok ? sec.text.slice(p.end) : "" };
  });

  async function refreshModels() {
    error = null;
    try {
      const tp = textProvider("llm");
      models = await tp.provider.listModels();
      if (embedModel && !models.includes(embedModel)) embedModel = "";
    } catch (e) {
      error = parseBackendError(e);
    }
  }

  onMount(() => {
    if (!docs.length && !chat.length) {
      const saved = parseSession(localStorage.getItem(SESSION_KEY));
      if (saved.paths.length || saved.chat.length) {
        chat = saved.chat;
        void addPaths(saved.paths, false);
      }
    }
    // opening the tool with a configured server: one check, so an unreachable server is explained right away
    if (engine === "llm") {
      if (settings.ai.llm.baseUrl) void refreshModels();
      else {
        try {
          textProvider("llm");
        } catch (e) {
          error = parseBackendError(e);
        }
      }
    }
  });
</script>

<ToolHeader />
<div class="pad ttool" id="askdoc">
  <AiStatus task="ask" {error} onrecheck={refreshModels} />
  <div class="cols">
    <div class="chatcol">
      <div class="log" bind:this={logEl} id="ask-log">
        {#if !chat.length}
          <p class="empty">{docs.length ? "Ask a question about your documents." : "Add one or more documents, then ask questions about them. Answers show where in the document they come from."}</p>
        {/if}
        {#each chat as m (m.id)}
          <div class="q" data-q>{m.q}</div>
          <div class="a" class:nf={m.notFound} data-a data-notfound={m.notFound}>
            {#if m.notFound}{m.a}{:else}{#each splitCitations(m.a, m.used.length) as seg}{#if "cite" in seg}<button class="cite" data-cite={seg.cite} title="{m.used[seg.cite - 1].docName}, {m.used[seg.cite - 1].label}" onclick={() => openCite(m.id, seg.cite)}>{seg.cite}</button>{:else}{seg.text}{/if}{/each}{/if}
            {#if busy && m === chat[chat.length - 1] && !m.a}<small class="dim">{status || "Thinking…"}</small>{/if}
            {#if m.stopped}<small class="warn"> (stopped)</small>{/if}
          </div>
          {#if m.used.length && !m.notFound && m.a}
            <div class="srcs">{#each m.used as p, i (i)}{#if splitCitations(m.a, m.used.length).some((s) => "cite" in s && s.cite === i + 1)}<button class="outline" onclick={() => openCite(m.id, i + 1)}>[{i + 1}] {p.docName}, {p.label}</button>{/if}{/each}</div>
          {/if}
        {/each}
      </div>
      <div class="ask flex">
        <textarea id="ask-input" bind:value={input} rows="2" disabled={busy} placeholder={docs.length ? "Ask something about the documents…" : "Add a document first"} onkeydown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(); } }}></textarea>
        {#if busy}<button id="ask-stop" class="primary" onclick={stop}>Stop</button>
        {:else}<button id="ask-go" class="primary" disabled={!input.trim() || !docs.length || !!status} onclick={ask}><Icon name="sparkle" />Ask</button>{/if}
      </div>
      {#if status && !busy}<small data-status>{status}</small>{/if}
    </div>
    <div class="side">
      {#if shown}
        <section class="panel stack" id="ask-passage" data-passage={shown.n}>
          <div class="flex between"><h2>[{shown.n}] {shown.p.docName}, {shown.p.label}</h2><button class="icon" aria-label="Close" onclick={() => (view = null)}><Icon name="x" /></button></div>
          <div class="pre ptext">{shown.before}<mark class="hit" bind:this={mark}>{shown.hit}</mark>{shown.after}</div>
          {#if !shown.loaded}<small>The document is no longer loaded; only the passage is shown.</small>{/if}
        </section>
      {/if}
      <section class="panel stack">
        <div class="flex between"><h2>Documents</h2><button onclick={pick} disabled={busy}><Icon name="file" />Add</button></div>
        {#each docs as d, i (d.path)}
          <div class="doc flex between" data-doc={d.doc.name}>
            <span><span class="mono">{d.doc.name}</span><br /><small>{d.doc.kind === "pdf" ? `${d.doc.sections.length} pages` : `${d.doc.sections.length} section${d.doc.sections.length === 1 ? "" : "s"}`}</small></span>
            <button class="icon" aria-label="Remove {d.doc.name}" disabled={busy} onclick={() => removeDoc(i)}><Icon name="x" /></button>
          </div>
        {:else}
          <small>No documents yet. Drop PDF, DOCX, TXT or MD files here.</small>
        {/each}
        {#if docs.length}<small data-sections>{totalSections} sections in total</small>{/if}
      </section>
      <section class="panel stack">
        <h2>Search</h2>
        <div class="seg" id="ask-retrieval">
          <button class:on={retrieval === "auto"} onclick={() => (retrieval = "auto")} title="Use the server's embeddings when it has them, else keywords">Embeddings if available</button>
          <button class:on={retrieval === "keywords"} onclick={() => (retrieval = "keywords")} title="Built-in keyword search, no model">Keywords only</button>
        </div>
        {#if retrieval === "auto"}
          <label class="opt"><small>Embedding model</small>
            {#if engine === "llm" && models.length}
              <select id="ask-embed" bind:value={embedModel}><option value="">Automatic ({embedding() || "chat model"})</option>{#each models as m (m)}<option value={m}>{m}</option>{/each}</select>
            {:else}
              <input id="ask-embed" class="ctl-input" style="width: 100%" type="text" bind:value={embedModel} placeholder={embedding() || "chat model"} />
            {/if}
          </label>
        {/if}
        {#if indexNote}<small data-index-note>{indexNote}</small>{/if}
        <label class="flex keep"><button role="switch" aria-label="Keep this session" aria-checked={keep} class="switch" id="ask-keep" onclick={() => (keep = !keep)}></button><small>Keep documents and chat for next time</small></label>
        <div class="flex"><button disabled={!chat.length || busy} onclick={() => (chat = [])}>Clear chat</button></div>
      </section>
    </div>
  </div>
</div>

<style>
  .cols { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: var(--m); flex: 1; min-height: 0; }
  .chatcol { display: flex; flex-direction: column; gap: var(--s); min-height: 0; }
  .log { flex: 1; min-height: 240px; overflow: auto; display: flex; flex-direction: column; gap: var(--s); background: var(--rail); border-radius: var(--r); padding: var(--m); }
  .empty { color: var(--muted); margin: auto; text-align: center; max-width: 380px; }
  .q { align-self: flex-end; background: var(--active); border-radius: var(--lg); padding: 8px 12px; max-width: 80%; white-space: pre-wrap; }
  .a { align-self: flex-start; background: var(--panel); border: 1px solid var(--edge); border-radius: var(--lg); padding: 8px 12px; max-width: 90%; white-space: pre-wrap; line-height: 1.55; }
  .a.nf { color: var(--sand); border-color: color-mix(in srgb, var(--sand) 40%, var(--edge)); }
  .cite { display: inline-block; min-width: 18px; height: 18px; padding: 0 5px; margin: 0 1px; font-size: 11px; line-height: 16px; border-radius: 9px; color: var(--base); background: var(--accent); border: 0; vertical-align: 1px; cursor: pointer; }
  .srcs { display: flex; flex-wrap: wrap; gap: 6px; }
  .srcs button { font-size: 12px; height: 26px; padding: 0 8px; }
  .ask textarea { flex: 1; resize: none; }
  .ask { align-items: stretch; }
  .side { display: flex; flex-direction: column; gap: var(--m); min-height: 0; overflow: auto; }
  .side > section { flex: none; }
  .doc { gap: var(--s); }
  .keep { gap: var(--s); }
  .opt { display: grid; gap: 4px; }
  .opt input, .opt select { width: 100%; }
  .ptext { max-height: 260px; font-size: 12.5px; }
  .dim { color: var(--muted); }
</style>
