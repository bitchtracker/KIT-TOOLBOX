<script lang="ts">
  import { openUrl } from "../lib/backend";
  import NetworkBadge from "./NetworkBadge.svelte";
  import KeyField from "./KeyField.svelte";
  import ProviderKey from "./ProviderKey.svelte";
  import { CLOUD_PROVIDERS, LOCAL_SERVERS, TASK_ENGINES, TASK_NAMES, aiNetState, hostOf, isLocalUrl, keyName, resolveCloud, type AiTask } from "../lib/ai";
  import { LlmSetup, setCloudModel, setCloudProvider, setCustomModel, setCustomUrl, setDeeplPlan, testCloudKey, testDeeplKey } from "../lib/aisetup.svelte";
  import { MODELS, formatBytes } from "../lib/aimodels";
  import { deleteModel, ensureModel, models, refreshModels } from "../lib/aimodels.svelte";
  import { refreshKey } from "../lib/aiclient.svelte";
  import { encoderState } from "../lib/encoder.svelte";
  import { saveSettings, settings, toast } from "../lib/state.svelte";

  const ai = settings.ai;
  const llm = new LlmSetup();
  let usage = $state("");

  const persist = llm.persist;
  // the first-run setup opens over this page and can change the address: follow the stored value
  $effect(() => {
    llm.urlDraft = ai.llm.baseUrl;
  });
  const tasks = Object.keys(TASK_ENGINES) as AiTask[];
  const llmLocal = $derived(!ai.llm.baseUrl || isLocalUrl(ai.llm.baseUrl));
  const provider = $derived(resolveCloud(ai));
  const gpus = $derived([...new Set((encoderState.info?.encoders ?? []).map((e) => e.vendor))]);

  $effect(() => {
    void refreshKey(keyName.llm);
    void refreshModels();
    if (ai.llm.baseUrl) void llm.loadModels(true);
  });

  const testCloud = () => testCloudKey();
  async function testDeepl(): Promise<string> {
    const r = await testDeeplKey();
    usage = r.usage;
    return r.text;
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
    <button class="outline" id="find-servers" disabled={llm.finding} onclick={() => llm.find()}>{llm.finding ? "Looking…" : "Find local servers"}</button>
    <small>Checks this PC's usual ports (KoboldCpp, Ollama, LM Studio, llama.cpp, Jan) once, now.</small>
  </div>
  {#if llm.found}
    {#if llm.found.length}
      {#each llm.found as s (s.baseUrl)}
        <div class="line" data-found={s.name}>
          <span class="grow">{s.name} <small>{s.baseUrl} · {s.models.length} model{s.models.length === 1 ? "" : "s"}</small></span>
          <button class="outline" onclick={() => llm.use(s)}>Use</button>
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
    <div class="field grow"><input id="llm-url" placeholder="http://127.0.0.1:5001/v1" bind:value={llm.urlDraft} onchange={() => llm.commitUrl()} onkeydown={(e) => e.key === "Enter" && llm.commitUrl()} /></div>
  </div>
  <div class="between">
    <label for="llm-model" class="grow">Model</label>
    <select id="llm-model" value={ai.llm.model} onchange={(e) => llm.setModel(e.currentTarget.value)}>
      {#if ai.llm.model && !llm.models.includes(ai.llm.model)}<option value={ai.llm.model}>{ai.llm.model}</option>{/if}
      {#each llm.models as m (m)}<option value={m}>{m}</option>{/each}
      {#if !ai.llm.model && !llm.models.length}<option value="">(connect to a server first)</option>{/if}
    </select>
    <button class="outline" disabled={!ai.llm.baseUrl} onclick={() => llm.loadModels(false)}>Refresh</button>
  </div>
  <div class="between">
    <label for="llm-ctx" class="grow">Context length <small>{ai.llm.ctx > 0 ? "set by you" : llm.detectedCtx ? `${llm.detectedCtx.toLocaleString("en-US")} tokens from the server` : "the server did not say; 4,096 is assumed"}</small></label>
    <div class="field"><input id="llm-ctx" type="number" min="0" step="512" placeholder="auto" value={ai.llm.ctx || ""} onchange={(e) => { ai.llm.ctx = Math.max(0, Math.round(Number(e.currentTarget.value) || 0)); persist(); }} /></div>
  </div>
  <KeyField name={keyName.llm} label="Server API key (optional)" />
  <div class="flex">
    <button class="outline" id="test-llm" disabled={!ai.llm.baseUrl || !ai.llm.model || llm.testing} onclick={() => llm.test()}>{llm.testing ? "Testing…" : "Test connection"}</button>
    {#if ai.llm.baseUrl && !llmLocal}<NetworkBadge network="required" note={`Your text is sent to ${hostOf(ai.llm.baseUrl)}.`} />{/if}
  </div>
  {#if llm.testResult}<small class="ok" id="llm-test-result">{llm.testResult}</small>{/if}
  {#if llm.error}<small class="err" id="llm-error">{llm.error}</small>{/if}
  {#if ai.llm.baseUrl && !llmLocal}<small id="llm-remote">This address is not on this PC. Text you summarize or ask about is sent to {hostOf(ai.llm.baseUrl)}.</small>{/if}

  <h3>Cloud provider <small>optional, your own account</small></h3>
  <div class="between">
    <label for="cloud-provider" class="grow">Provider</label>
    <select id="cloud-provider" value={ai.cloud.provider} onchange={(e) => setCloudProvider(e.currentTarget.value)}>
      {#each CLOUD_PROVIDERS as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
    </select>
  </div>
  {#if ai.cloud.provider === "custom"}
    <div class="between">
      <label for="cloud-url" class="grow">Address</label>
      <div class="field grow"><input id="cloud-url" placeholder="https://api.example.com/v1" value={ai.cloud.customUrl} onchange={(e) => setCustomUrl(e.currentTarget.value)} /></div>
    </div>
  {/if}
  <div class="between">
    <label for="cloud-model" class="grow">Model</label>
    <div class="field grow">
      {#if ai.cloud.provider === "custom"}
        <input id="cloud-model" placeholder="model name" value={ai.cloud.customModel} onchange={(e) => setCustomModel(e.currentTarget.value)} />
      {:else}
        <input id="cloud-model" placeholder={provider.model} value={ai.cloud.model} onchange={(e) => setCloudModel(e.currentTarget.value)} />
      {/if}
    </div>
  </div>
  {#key ai.cloud.provider}
    <ProviderKey provider={ai.cloud.provider} name={keyName.cloud(ai.cloud.provider)} label="{provider.name} API key" title={provider.name} onTest={testCloud} />
  {/key}
  <small>Choosing the cloud engine for a tool sends that tool's text to {provider.name}, and the tool's badge changes to “Uses Internet”.</small>

  <h3>DeepL <small>for the Translator</small></h3>
  <div class="between">
    Plan
    <div class="seg">
      <button class:on={ai.deeplPlan === "free"} onclick={() => setDeeplPlan("free")}>Free</button>
      <button class:on={ai.deeplPlan === "pro"} onclick={() => setDeeplPlan("pro")}>Pro</button>
    </div>
  </div>
  <ProviderKey provider="deepl" name={keyName.deepl} label="DeepL API key" title="DeepL" onTest={testDeepl} />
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
  <small>Auto Blur, Remove Background and Make PDF Searchable always run on this PC. Cloud transcription works with OpenAI and Groq keys only (other providers have no speech-to-text endpoint).</small>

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
