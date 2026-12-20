<script lang="ts">
  import { openUrl } from "../lib/backend";
  import NetworkBadge from "./NetworkBadge.svelte";
  import KeyField from "./KeyField.svelte";
  import {
    AiError, CLOUD_PROVIDERS, LOCAL_SERVERS, Provider, TASK_ENGINES, TASK_NAMES, aiNetState, cloudProvider, deeplUsage, findLocalServers, hostOf, isLocalUrl,
    keyName, normalizeBaseUrl, providerFor, type AiTask, type FoundServer,
  } from "../lib/ai";
  import { MODELS, formatBytes } from "../lib/aimodels";
  import { deleteModel, ensureModel, models, refreshModels } from "../lib/aimodels.svelte";
  import { applyServers, contextFor, forgetContext, keys, refreshKey } from "../lib/aiclient.svelte";
  import { tauriTransport } from "../lib/aitransport";
  import { encoderState } from "../lib/encoder.svelte";
  import { saveSettings, settings, toast } from "../lib/state.svelte";

  const ai = settings.ai;
  let found = $state<FoundServer[] | null>(null);
  let finding = $state(false);
  let urlDraft = $state(ai.llm.baseUrl);
  let llmModels = $state<string[]>([]);
  let llmError = $state("");
  let testing = $state(false);
  let testResult = $state("");
  let detectedCtx = $state<number | null>(null);
  let usage = $state("");

  const persist = () => {
    saveSettings();
    void applyServers();
  };
  const tasks = Object.keys(TASK_ENGINES) as AiTask[];
  const llmLocal = $derived(!ai.llm.baseUrl || isLocalUrl(ai.llm.baseUrl));
  const provider = $derived(cloudProvider(ai.cloud.provider));
  const gpus = $derived([...new Set((encoderState.info?.encoders ?? []).map((e) => e.vendor))]);

  $effect(() => {
    void refreshKey(keyName.llm);
    void refreshModels();
    if (ai.llm.baseUrl) void loadModels(true);
  });

  const message = (e: unknown) => (e instanceof AiError ? e.message : e instanceof Error ? e.message : String(e));

  async function find() {
    finding = true;
    llmError = "";
    try {
      found = await findLocalServers(tauriTransport);
    } finally {
      finding = false;
    }
  }
  function useServer(s: FoundServer) {
    ai.llm.baseUrl = s.baseUrl;
    urlDraft = s.baseUrl;
    llmModels = s.models;
    if (!s.models.includes(ai.llm.model)) ai.llm.model = s.models[0] ?? "";
    forgetContext();
    persist();
    void loadContext();
  }
  async function commitUrl() {
    const u = normalizeBaseUrl(urlDraft);
    urlDraft = u;
    if (u === ai.llm.baseUrl) return;
    ai.llm.baseUrl = u;
    forgetContext();
    persist();
    llmModels = [];
    detectedCtx = null;
    if (u) await loadModels(false);
  }
  async function loadModels(quiet: boolean) {
    if (!ai.llm.baseUrl) return;
    llmError = "";
    try {
      await applyServers();
      const { cfg } = providerFor("llm", ai, !!keys[keyName.llm]);
      llmModels = await new Provider(cfg, tauriTransport).listModels();
      if (llmModels.length && !llmModels.includes(ai.llm.model)) {
        ai.llm.model = llmModels[0];
        persist();
      }
      void loadContext();
    } catch (e) {
      if (!quiet) llmError = message(e);
    }
  }
  async function loadContext() {
    detectedCtx = null;
    if (!ai.llm.baseUrl || !ai.llm.model) return;
    forgetContext();
    const c = await contextFor("llm").catch(() => null);
    detectedCtx = c;
  }
  async function testLlm() {
    testing = true;
    testResult = "";
    llmError = "";
    try {
      await applyServers();
      const { cfg, model } = providerFor("llm", ai, !!keys[keyName.llm]);
      const r = await new Provider(cfg, tauriTransport).test(model);
      testResult = `Reply: “${r.text.trim().slice(0, 80)}” · ${r.tokensPerSec.toFixed(1)} tokens/s · ${(r.ms / 1000).toFixed(1)} s`;
    } catch (e) {
      llmError = message(e);
    } finally {
      testing = false;
    }
  }
  async function testCloud(): Promise<string> {
    const { cfg, model } = providerFor("cloud", ai, false);
    const r = await new Provider(cfg, tauriTransport).test(model);
    return `Key works. ${provider.name} replied “${r.text.trim().slice(0, 60)}” in ${(r.ms / 1000).toFixed(1)} s.`;
  }
  async function testDeepl(): Promise<string> {
    await applyServers();
    const u = await deeplUsage(tauriTransport, ai.deeplPlan);
    usage = `${u.used.toLocaleString("en-US")} of ${u.limit.toLocaleString("en-US")} characters used this billing period`;
    return `Key works (${ai.deeplPlan === "pro" ? "Pro" : "Free"} plan). ${usage}.`;
  }
  const engineNote = (t: AiTask) => {
    const n = aiNetState(t, ai, { network: t === "translate" ? "required" : "none", note: "" });
    return n;
  };
</script>

<section class="panel stack" id="settings-ai">
  <h2>AI</h2>
  <small>Kit runs no language models itself. Text tools talk to a server you already run (or your own cloud account); small task models (speech, voices, images) are downloaded the first time a tool needs them.</small>

  <h3>Local LLM server <small>for Summarize and Ask a Document</small></h3>
  <div class="flex">
    <button class="outline" id="find-servers" disabled={finding} onclick={find}>{finding ? "Looking…" : "Find local servers"}</button>
    <small>Checks this PC's usual ports (KoboldCpp, Ollama, LM Studio, llama.cpp, Jan) once, now.</small>
  </div>
  {#if found}
    {#if found.length}
      {#each found as s (s.baseUrl)}
        <div class="line" data-found={s.name}>
          <span class="grow">{s.name} <small>{s.baseUrl} · {s.models.length} model{s.models.length === 1 ? "" : "s"}</small></span>
          <button class="outline" onclick={() => useServer(s)}>Use</button>
        </div>
      {/each}
    {:else}
      <div class="stack" id="no-server">
        <p>No server answered on this PC. Start one, then press “Find local servers” again:</p>
        {#each LOCAL_SERVERS.slice(0, 3) as s (s.name)}
          <div class="line"><span class="grow"><b>{s.name}</b> <small>{s.how}</small></span><button class="outline" onclick={() => openUrl(s.start).catch((e) => toast(String(e)))}>Open site</button></div>
        {/each}
        <small>Any server with an OpenAI-compatible API works; enter its address below.</small>
      </div>
    {/if}
  {/if}
  <div class="between">
    <label for="llm-url" class="grow">Server address</label>
    <div class="field grow"><input id="llm-url" placeholder="http://127.0.0.1:5001/v1" bind:value={urlDraft} onchange={commitUrl} onkeydown={(e) => e.key === "Enter" && commitUrl()} /></div>
  </div>
  <div class="between">
    <label for="llm-model" class="grow">Model</label>
    <select id="llm-model" value={ai.llm.model} onchange={(e) => { ai.llm.model = e.currentTarget.value; persist(); void loadContext(); }}>
      {#if ai.llm.model && !llmModels.includes(ai.llm.model)}<option value={ai.llm.model}>{ai.llm.model}</option>{/if}
      {#each llmModels as m (m)}<option value={m}>{m}</option>{/each}
      {#if !ai.llm.model && !llmModels.length}<option value="">(connect to a server first)</option>{/if}
    </select>
    <button class="outline" disabled={!ai.llm.baseUrl} onclick={() => loadModels(false)}>Refresh</button>
  </div>
  <div class="between">
    <label for="llm-ctx" class="grow">Context length <small>{ai.llm.ctx > 0 ? "set by you" : detectedCtx ? `${detectedCtx.toLocaleString("en-US")} tokens from the server` : "the server did not say; 4,096 is assumed"}</small></label>
    <div class="field"><input id="llm-ctx" type="number" min="0" step="512" placeholder="auto" value={ai.llm.ctx || ""} onchange={(e) => { ai.llm.ctx = Math.max(0, Math.round(Number(e.currentTarget.value) || 0)); persist(); }} /></div>
  </div>
  <KeyField name={keyName.llm} label="Server API key (optional)" />
  <div class="flex">
    <button class="outline" id="test-llm" disabled={!ai.llm.baseUrl || !ai.llm.model || testing} onclick={testLlm}>{testing ? "Testing…" : "Test connection"}</button>
    {#if ai.llm.baseUrl && !llmLocal}<NetworkBadge network="required" note={`Your text is sent to ${hostOf(ai.llm.baseUrl)}.`} />{/if}
  </div>
  {#if testResult}<small class="ok" id="llm-test-result">{testResult}</small>{/if}
  {#if llmError}<small class="err" id="llm-error">{llmError}</small>{/if}
  {#if ai.llm.baseUrl && !llmLocal}<small id="llm-remote">This address is not on this PC. Text you summarize or ask about is sent to {hostOf(ai.llm.baseUrl)}.</small>{/if}

  <h3>Cloud provider <small>optional, your own account</small></h3>
  <div class="between">
    <label for="cloud-provider" class="grow">Provider</label>
    <select id="cloud-provider" value={ai.cloud.provider} onchange={(e) => { ai.cloud.provider = e.currentTarget.value; ai.cloud.model = ""; persist(); }}>
      {#each CLOUD_PROVIDERS as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
    </select>
  </div>
  <div class="between">
    <label for="cloud-model" class="grow">Model</label>
    <div class="field grow"><input id="cloud-model" placeholder={provider.model} value={ai.cloud.model} onchange={(e) => { ai.cloud.model = e.currentTarget.value.trim(); persist(); }} /></div>
  </div>
  {#key ai.cloud.provider}
    <KeyField name={keyName.cloud(ai.cloud.provider)} label="{provider.name} API key" onTest={testCloud} />
  {/key}
  <small>Get a key at {provider.keyHelp}. Choosing the cloud engine for a tool sends that tool's text to {provider.name}, and the tool's badge changes to “Uses Internet”.</small>

  <h3>DeepL <small>for the Translator</small></h3>
  <div class="between">
    Plan
    <div class="seg">
      <button class:on={ai.deeplPlan === "free"} onclick={() => { ai.deeplPlan = "free"; persist(); }}>Free</button>
      <button class:on={ai.deeplPlan === "pro"} onclick={() => { ai.deeplPlan = "pro"; persist(); }}>Pro</button>
    </div>
  </div>
  <KeyField name={keyName.deepl} label="DeepL API key" onTest={testDeepl} />
  {#if usage}<small id="deepl-usage">{usage}</small>{/if}

  <h3>Engine per tool</h3>
  {#each tasks as t (t)}
    {@const opts = TASK_ENGINES[t]}
    {@const net = engineNote(t)}
    <div class="between" data-task={t}>
      <label for="engine-{t}" class="grow">{TASK_NAMES[t]}</label>
      {#if net.network !== "none"}<NetworkBadge network={net.network} note={net.note} />{/if}
      {#if opts.length > 1}
        <select id="engine-{t}" value={ai.engines[t]} onchange={(e) => { ai.engines[t] = e.currentTarget.value as typeof ai.engines[AiTask]; persist(); }}>
          {#each opts as o (o.id)}<option value={o.id}>{o.label}</option>{/each}
        </select>
      {:else}
        <small>{opts[0].label}</small>
      {/if}
    </div>
  {/each}
  <small>Blur Faces, Remove Background and Make PDF Searchable always run on this PC. Cloud transcription works with OpenAI and Groq keys only (other providers have no speech-to-text endpoint).</small>

  <h3>Built-in models</h3>
  <div class="between">
    <label for="ai-gpu" class="grow">GPU acceleration</label>
    <select id="ai-gpu" value={ai.gpu} onchange={(e) => { ai.gpu = e.currentTarget.value as "auto" | "cpu"; persist(); }}>
      <option value="auto">Auto (GPU where the model runtime supports it)</option>
      <option value="cpu">CPU only</option>
    </select>
  </div>
  <small>{gpus.length ? `Graphics hardware found: ${gpus.join(", ")}.` : "No GPU encoder detected, so the CPU is used."} Models without GPU support, or a failing GPU, fall back to the CPU automatically.</small>
  <div class="stack" id="model-manager">
    {#each MODELS as m (m.id)}
      {@const have = models.installed.find((x) => x.id === m.id)}
      <div class="line" data-model={m.id}>
        <span class="grow">{m.name} <small>{have ? `installed, ${formatBytes(have.bytes)} on disk` : `${formatBytes(m.bytes)} download`} · {TASK_NAMES[m.task]}</small></span>
        {#if have}
          <button class="outline" onclick={() => deleteModel(m.id).catch((e) => toast(String(e)))}>Delete</button>
        {:else}
          <button class="outline" onclick={() => ensureModel(m.id)}>Download</button>
        {/if}
      </div>
    {/each}
    <small>Stored in {models.root || "%APPDATA%\\Kit\\models"}. {models.installed.length} installed, {formatBytes(models.installed.reduce((n, m) => n + m.bytes, 0))} of disk space.</small>
  </div>
</section>

<style>
  h3 {
    margin: var(--s) 0 0;
    font-size: var(--md, 14px);
  }
  select {
    height: var(--ctl);
    background: var(--base);
    color: var(--ink);
    border: 1px solid var(--edge);
    border-radius: 6px;
    padding: 0 8px;
    max-width: 60%;
  }
  .ok {
    color: var(--mint);
  }
  .err {
    color: var(--rose);
  }
</style>
