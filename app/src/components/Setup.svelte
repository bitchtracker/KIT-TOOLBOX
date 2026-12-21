<script lang="ts">
  // First-run setup (Phase 5D). Every choice is written through the same functions the Settings page uses
  // (setEngineMode, LlmSetup, KeyField, setCloudProvider, …), so a value set here is the value in Settings and the other way round.
  import { tick } from "svelte";
  import NetworkBadge from "./NetworkBadge.svelte";
  import KeyField from "./KeyField.svelte";
  import ProviderKey from "./ProviderKey.svelte";
  import Icon from "./Icon.svelte";
  import { CLOUD_PROVIDERS, hostOf, isLocalUrl, keyName, resolveCloud } from "../lib/ai";
  import { LlmSetup, setCloudProvider, setCustomModel, setCustomUrl, setDeeplPlan, testCloudKey, testDeeplKey } from "../lib/aisetup.svelte";
  import { keys, refreshKey } from "../lib/aiclient.svelte";
  import { MODELS, formatBytes } from "../lib/aimodels";
  import { bg, downloadInBackground, models, refreshModels } from "../lib/aimodels.svelte";
  import { openUrl } from "../lib/backend";
  import { UPDATE_MODES } from "../lib/engineupdate";
  import { checkAll, setEngineMode } from "../lib/engines.svelte";
  import { kbText } from "../lib/keys.svelte";
  import { KEY_LINKS, MODEL_CHOICES, SETUP_CLOUD, SETUP_VERSION, STEPS, licenseLine, networkGroups } from "../lib/setup";
  import { TOOLS } from "../lib/tools";
  import { nav, saveSettings, settings, toast, ui } from "../lib/state.svelte";

  const ai = settings.ai;
  let step = $state(0);
  const cur = $derived(STEPS[step].id);
  let root: HTMLElement;
  let heading: HTMLElement | undefined = $state();

  // ---- 1. internet: generated from the registry's `network` field
  const net = networkGroups(TOOLS);
  const fallbackNote = { required: "Needs the internet to work.", optional: "Works offline; some options use the internet." };

  // ---- 4. local LLM server and built-in models
  const llm = new LlmSetup();
  const choices = MODEL_CHOICES.map((c) => ({ ...c, defs: c.models.flatMap((id) => MODELS.filter((m) => m.id === id)) }));
  let picked = $state<Record<string, boolean>>({});
  let started = $state(false);
  const installed = (id: string) => models.installed.some((m) => m.id === id) || bg[id] === "done";
  const rowState = (defs: { id: string }[]) =>
    defs.every((d) => installed(d.id)) ? "installed"
    : defs.some((d) => bg[d.id] === "downloading" || bg[d.id] === "queued") ? "downloading"
    : defs.some((d) => bg[d.id] === "failed") ? "failed" : "todo";
  const remaining = (defs: { id: string; bytes: number }[]) => defs.filter((d) => !installed(d.id));
  const toDownload = $derived(choices.filter((c) => picked[c.id] && rowState(c.defs) === "todo"));
  const sizeOf = (defs: { id: string; bytes: number }[]) => formatBytes(remaining(defs).reduce((n, d) => n + d.bytes, 0));

  function downloadNow() {
    downloadInBackground(toDownload.flatMap((c) => c.defs.map((d) => d.id)));
    for (const c of toDownload) picked[c.id] = false;
    started = true;
  }

  // ---- 3 / 5. keys
  let usage = $state("");
  let tab = $state<string>(SETUP_CLOUD.includes(ai.cloud.provider as (typeof SETUP_CLOUD)[number]) ? ai.cloud.provider : SETUP_CLOUD[0]);
  const tabInfo = $derived(CLOUD_PROVIDERS.find((p) => p.id === tab)!);
  const llmLocal = $derived(!ai.llm.baseUrl || isLocalUrl(ai.llm.baseUrl));
  const cloudWithKey = $derived(SETUP_CLOUD.filter((id) => keys[keyName.cloud(id)]));

  $effect(() => {
    void refreshModels().catch(() => {});
    for (const n of [keyName.deepl, keyName.llm, ...SETUP_CLOUD.map((id) => keyName.cloud(id))]) void refreshKey(n);
    if (ai.llm.baseUrl) void llm.loadModels(true);
  });

  /** A key was saved: when no provider with a key is in use yet, use this one. */
  function cloudKeySaved(id: string) {
    if (ai.cloud.provider !== id && !keys[keyName.cloud(ai.cloud.provider)]) setCloudProvider(id);
  }
  async function testDeepl(): Promise<string> {
    const r = await testDeeplKey();
    usage = r.usage;
    return r.text;
  }
  const open = (url: string) => openUrl(url).catch((e) => toast(String(e)));

  // ---- navigation
  const last = STEPS.length - 1;
  async function go(to: number) {
    step = Math.max(0, Math.min(last, to));
    await tick();
    heading?.focus();
  }
  function finish() {
    settings.setupVersion = SETUP_VERSION;
    saveSettings();
    ui.setup = false;
    void checkAll(false); // the update checks that waited while the setup was open
  }
  function skipAll() {
    finish();
  }
  function openKeybinds() {
    finish();
    nav.view = "keybinds";
  }

  // Keep Tab inside the dialog.
  function onKey(e: KeyboardEvent) {
    if (e.key !== "Tab") return;
    const items = [...root.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], [tabindex]:not([tabindex='-1'])")].filter((el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const lastEl = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === heading)) (e.preventDefault(), lastEl.focus());
    else if (!e.shiftKey && document.activeElement === lastEl) (e.preventDefault(), first.focus());
  }

  $effect(() => {
    heading?.focus();
  });

  const summaryMode = $derived(UPDATE_MODES.find((m) => m.v === settings.engineUpdates.mode)?.label ?? "");
  const modelSummary = $derived(
    choices
      .filter((c) => rowState(c.defs) !== "todo")
      .map((c) => `${c.tool} (${rowState(c.defs) === "installed" ? "installed" : rowState(c.defs) === "failed" ? "failed" : "downloading"})`)
      .join(", "),
  );
</script>

<div id="setup-overlay">
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div id="setup" role="dialog" aria-modal="true" aria-labelledby="setup-title" tabindex="-1" bind:this={root} onkeydown={onKey} data-setup-step={cur}>
    <header>
      <ol class="dots" aria-label="Setup progress">
        {#each STEPS as s, i (s.id)}
          <li class:done={i < step} class:now={i === step} aria-current={i === step ? "step" : undefined}><span>{i + 1}</span><em>{s.title}</em></li>
        {/each}
      </ol>
    </header>

    <div class="body">
      <h2 id="setup-title" tabindex="-1" bind:this={heading}>
        {#if cur === "welcome"}Welcome to Kit
        {:else if cur === "engines"}Keep the engines up to date
        {:else if cur === "deepl"}Translator (DeepL)
        {:else if cur === "ai"}AI on this PC
        {:else if cur === "cloud"}Cloud AI providers <small>optional</small>
        {:else}You're all set{/if}
      </h2>

      {#if cur === "welcome"}
        <p><b>Kit works offline.</b> Your files are processed on this PC and nothing is uploaded. A few tools use the internet, <b>only when you start them</b>:</p>
        <div class="cols" id="setup-network">
          <section data-net="required">
            <h3><NetworkBadge network="required" /> <small>{net.required.length} tools</small></h3>
            <ul>{#each net.required as t (t.id)}<li><b>{t.name}</b> <small>{t.note || fallbackNote.required}</small></li>{/each}</ul>
          </section>
          <section data-net="optional">
            <h3><NetworkBadge network="optional" /> <small>{net.optional.length} tools</small></h3>
            <ul>{#each net.optional as t (t.id)}<li><b>{t.name}</b> <small>{t.note || fallbackNote.optional}</small></li>{/each}</ul>
          </section>
        </div>
        <small>You will see these labels on tool cards and tool pages. “Uses Internet” tools cannot work without a connection; “Internet optional” tools work offline and go online only for an option you choose.</small>

      {:else if cur === "engines"}
        <p>Kit uses free programs (FFmpeg, yt-dlp, qpdf, 7-Zip, ExifTool) to do the work. Newer versions can be fetched from their official release pages. yt-dlp is not part of the installer: Kit downloads it the first time a link tool needs it.</p>
        <div class="modes" role="radiogroup" aria-label="Engine updates">
          {#each UPDATE_MODES as m (m.v)}
            <label class="mode" class:on={settings.engineUpdates.mode === m.v}>
              <input type="radio" name="setup-engine-mode" value={m.v} checked={settings.engineUpdates.mode === m.v} onchange={() => setEngineMode(m.v)} />
              <span><b>{m.label}</b>{#if m.v === "notify"} <small>(recommended)</small>{/if}<small class="block">{m.help}</small></span>
            </label>
          {/each}
        </div>
        <small>The copies installed with Kit are never changed and stay as the fallback. Settings → Engine updates shows every engine and can roll back.</small>

      {:else if cur === "deepl"}
        <p>The <b>Translator</b> sends your text to DeepL with your own API key. Without a key every other tool still works.</p>
        <div class="between">
          Plan
          <div class="seg" role="group" aria-label="DeepL plan">
            <button class:on={ai.deeplPlan === "free"} onclick={() => setDeeplPlan("free")}>Free</button>
            <button class:on={ai.deeplPlan === "pro"} onclick={() => setDeeplPlan("pro")}>Pro</button>
          </div>
        </div>
        <ProviderKey compact scope="setup-" provider="deepl" name={keyName.deepl} label="DeepL API key" title="DeepL" onTest={testDeepl} />
        {#if usage}<small id="setup-deepl-usage">{usage}</small>{/if}
        <div class="flex">
          <button class="outline" id="setup-deepl-link" data-href={KEY_LINKS.deepl} onclick={() => open(KEY_LINKS.deepl)}><Icon name="globe" size={14} />Get a free DeepL API key</button>
          <NetworkBadge network="required" note="Opens deepl.com in your browser. Testing the key contacts DeepL." />
        </div>
        <small>The DeepL API Free plan has a <b>monthly character limit</b> (500,000 characters at the time of writing). Free keys end in “:fx”.</small>

      {:else if cur === "ai"}
        <div class="cols">
          <section id="setup-llm" class="stack">
            <h3>Local LLM server <small>Summarize, Ask a Document</small></h3>
            <div class="flex">
              <button class="outline" id="setup-find" disabled={llm.finding} onclick={() => llm.find()}>{llm.finding ? "Looking…" : "Find local servers"}</button>
              <small>Checks this PC's usual ports once.</small>
            </div>
            {#if llm.found}
              {#if llm.found.length}
                {#each llm.found as s (s.baseUrl)}
                  <div class="line" data-found={s.name}><span class="grow">{s.name} <small>{s.models.length} model{s.models.length === 1 ? "" : "s"}</small></span><button class="outline" onclick={() => llm.use(s)}>Use</button></div>
                {/each}
              {:else}
                <small id="setup-no-server">No server answered. To use one, start KoboldCpp, Ollama or LM Studio, then press “Find local servers” again. You can also skip this and set it up later in Settings → AI.</small>
              {/if}
            {/if}
            <div class="field"><input id="setup-llm-url" aria-label="Server address" placeholder="Server address, e.g. http://127.0.0.1:5001/v1" bind:value={llm.urlDraft} onchange={() => llm.commitUrl()} onkeydown={(e) => e.key === "Enter" && llm.commitUrl()} /></div>
            <div class="flex">
              <select id="setup-llm-model" aria-label="Model" value={ai.llm.model} onchange={(e) => llm.setModel(e.currentTarget.value)}>
                {#if ai.llm.model && !llm.models.includes(ai.llm.model)}<option value={ai.llm.model}>{ai.llm.model}</option>{/if}
                {#each llm.models as m (m)}<option value={m}>{m}</option>{/each}
                {#if !ai.llm.model && !llm.models.length}<option value="">(connect to a server first)</option>{/if}
              </select>
              <button class="outline" id="setup-llm-test" disabled={!ai.llm.baseUrl || !ai.llm.model || llm.testing} onclick={() => llm.test()}>{llm.testing ? "Testing…" : "Test connection"}</button>
            </div>
            {#if llm.testResult}<small class="ok" id="setup-llm-result">{llm.testResult}</small>{/if}
            {#if llm.error}<small class="err" id="setup-llm-error">{llm.error}</small>{/if}
            {#if ai.llm.baseUrl && !llmLocal}<small>This address is not on this PC: text you summarize is sent to {hostOf(ai.llm.baseUrl)}.</small>{/if}
          </section>

          <section id="setup-models" class="stack">
            <h3>Built-in models <small>downloaded once, run on this PC</small></h3>
            {#each choices as c (c.id)}
              {@const st = rowState(c.defs)}
              <label class="model" data-choice={c.id} data-state={st}>
                <input type="checkbox" id="setup-model-{c.id}" disabled={st !== "todo"} checked={st !== "todo" || !!picked[c.id]} onchange={(e) => (picked[c.id] = e.currentTarget.checked)} />
                <span class="grow">
                  <b>{c.tool}</b>
                  <small class="block">{c.defs.map((d) => d.name.replace(/^Piper voice: /, "")).join(" + ")}</small>
                </span>
                <span class="meta">
                  {#if st === "installed"}<b class="ok">Installed</b>{:else if st === "downloading"}<b>Downloading…</b>{:else if st === "failed"}<b class="err">Failed</b>{:else}<b>{sizeOf(c.defs)}</b>{/if}
                  <small>{licenseLine(c.defs.map((d) => d.license))}</small>
                </span>
              </label>
            {/each}
            <div class="flex">
              <button class="primary" id="setup-download" disabled={!toDownload.length} onclick={downloadNow}>Download now{toDownload.length ? ` (${toDownload.length})` : ""}</button>
              <small>{started ? "Downloading in the background. Progress is shown in the box in the corner; you can carry on." : "Unticked models download the first time a tool needs them."}</small>
            </div>
          </section>
        </div>

      {:else if cur === "cloud"}
        <p>Only needed if you want Summarize, Ask a Document or Transcribe to use an online AI service. Kit signs you in through your browser where the provider allows it (OpenRouter). For every other provider it only uses an <b>API key</b>: Kit never signs in with a ChatGPT, Claude or Grok account.</p>
        <div class="callout" role="note"><Icon name="info" size={14} /><span><b>A ChatGPT Plus, Claude Pro or SuperGrok subscription is not an API key.</b> API use is billed separately by the provider.</span></div>
        <div class="seg" role="tablist" aria-label="Provider">
          {#each SETUP_CLOUD as id (id)}
            {@const p = CLOUD_PROVIDERS.find((x) => x.id === id)!}
            <button role="tab" id="setup-tab-{id}" aria-selected={tab === id} class:on={tab === id} onclick={() => (tab = id)}>{p.name.replace(" (Gemini)", "").replace(" (Grok)", "").replace(" (Claude)", "").replace(" (OpenAI-compatible)", "")}{#if keys[keyName.cloud(id)]} <span class="dot" title="Key stored"></span>{/if}</button>
          {/each}
        </div>
        <div class="stack" id="setup-cloud-panel" data-provider={tab}>
          {#if tab === "custom"}
            <div class="between">
              <label for="setup-custom-url" class="grow">Address <small>OpenAI-compatible, ends in /v1</small></label>
              <div class="field grow"><input id="setup-custom-url" placeholder="https://api.example.com/v1" value={ai.cloud.customUrl} onchange={(e) => setCustomUrl(e.currentTarget.value)} /></div>
            </div>
            <div class="between">
              <label for="setup-custom-model" class="grow">Model</label>
              <div class="field grow"><input id="setup-custom-model" placeholder="model name" value={ai.cloud.customModel} onchange={(e) => setCustomModel(e.currentTarget.value)} /></div>
            </div>
          {/if}
          {#key tab}
            <ProviderKey compact scope="setup-" provider={tab} name={keyName.cloud(tab)} label="{tabInfo.name} API key" title={tabInfo.name} onTest={() => testCloudKey(tab)} onSaved={() => cloudKeySaved(tab)} />
          {/key}
          <div class="flex">
            {#if KEY_LINKS[tab]}
              <button class="outline" id="setup-key-link" data-href={KEY_LINKS[tab]} onclick={() => open(KEY_LINKS[tab])}><Icon name="globe" size={14} />Get an API key</button>
            {:else}
              <small>Get the key from your provider's website.</small>
            {/if}
            <label class="use"><input type="radio" name="setup-cloud-use" id="setup-use-{tab}" checked={ai.cloud.provider === tab} onchange={() => setCloudProvider(tab)} />Use {tabInfo.name.replace(/ \(.*\)/, "")} for the tools</label>
          </div>
        </div>
        <small>Keys are kept in Windows Credential Manager. Only the last 4 characters are ever shown again. Using a provider sends that tool's text to it, and the tool's badge changes to “Uses Internet”.</small>

      {:else}
        <ul class="summary" id="setup-summary">
          <li><b>Engine updates:</b> {summaryMode}</li>
          <li><b>Translator (DeepL):</b> {keys[keyName.deepl] ? `key saved, ${ai.deeplPlan === "pro" ? "Pro" : "Free"} plan` : "no key yet"}</li>
          <li><b>Local LLM server:</b> {ai.llm.baseUrl ? `${hostOf(ai.llm.baseUrl)}${ai.llm.model ? ` · ${ai.llm.model}` : ""}` : "none set up"}</li>
          <li><b>Built-in models:</b> {modelSummary || "download on first use"}</li>
          <li><b>Cloud AI:</b> {cloudWithKey.length ? `${cloudWithKey.map((id) => resolveCloud(ai, id).name.replace(/ \(.*\)/, "")).join(", ")} (using ${resolveCloud(ai).name.replace(/ \(.*\)/, "")})` : "no keys saved"}</li>
        </ul>
        <p>You can change all of this in <b>Settings</b> whenever you like.</p>
        <div class="tips">
          <div class="tip"><Icon name="search" size={16} /><span><b>Command palette</b><small class="block">Press <kbd>{kbText("app.palette")}</kbd> in Kit, or <kbd>{kbText("hotkey.palette")}</kbd> from any program, to find a tool.</small></span></div>
          <div class="tip"><Icon name="Settings" size={16} /><span><b>Keybinds</b><small class="block">Every shortcut can be changed on the Keybinds page.</small></span><button class="outline" id="setup-open-keybinds" onclick={openKeybinds}>Open Keybinds</button></div>
        </div>
      {/if}
    </div>

    <footer>
      <button class="quiet" id="setup-skip-all" onclick={skipAll}>Skip setup</button>
      <span class="grow"></span>
      <button class="outline" id="setup-back" disabled={step === 0} onclick={() => go(step - 1)}>Back</button>
      {#if step < last}
        {#if step > 0}<button class="outline" id="setup-skip" onclick={() => go(step + 1)}>Skip</button>{/if}
        <button class="primary" id="setup-next" onclick={() => go(step + 1)}>Next</button>
      {:else}
        <button class="primary" id="setup-finish" onclick={finish}>Finish</button>
      {/if}
    </footer>
  </div>
</div>

<style>
  #setup-overlay {
    position: fixed;
    inset: 42px 0 0 0;
    z-index: 50;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--scrim);
    padding: var(--l);
  }
  #setup {
    display: flex;
    flex-direction: column;
    width: min(860px, 100%);
    max-height: calc(100vh - 42px - 2 * var(--l));
    background: var(--panel);
    border: 1px solid var(--edge);
    border-radius: var(--lg);
    box-shadow: var(--shadow);
    color: var(--ink);
  }
  header {
    padding: var(--m) var(--l) var(--s);
    border-bottom: 1px solid var(--line);
  }
  .dots {
    display: flex;
    gap: var(--s);
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .dots li {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 1 1 0;
    min-width: 108px;
    color: var(--quiet);
    font-size: var(--body);
    line-height: 1.2;
    padding-bottom: 8px;
    border-bottom: 2px solid var(--line);
  }
  .dots li span {
    display: inline-grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 1px solid var(--edge);
    font-size: var(--sm);
    font-weight: 600;
    flex: none;
  }
  .dots li em {
    font-style: normal;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .dots li.done {
    color: var(--muted);
    border-bottom-color: color-mix(in srgb, var(--accent) 50%, var(--line));
  }
  .dots li.done span {
    background: color-mix(in srgb, var(--accent) 30%, transparent);
    border-color: var(--accent);
  }
  .dots li.now {
    color: var(--ink);
    border-bottom-color: var(--accent);
  }
  .dots li.now span {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--bar);
  }
  .body {
    display: grid;
    gap: var(--m);
    align-content: start;
    padding: var(--l);
    overflow: auto;
    min-height: 0;
    flex: 1;
  }
  .body > :global(*) {
    min-width: 0;
  }
  h2 {
    margin: 0;
    font-size: 20px;
    outline: none;
  }
  h2 small,
  h3 small {
    font-weight: 400;
  }
  h3 {
    margin: 0;
    font-size: var(--body);
    display: flex;
    align-items: center;
    gap: var(--s);
  }
  p {
    margin: 0;
  }
  .cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--l);
    align-items: start;
  }
  .cols section {
    display: grid;
    gap: var(--s);
    min-width: 0;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 3px;
  }
  .cols ul li {
    font-size: var(--sm);
    line-height: 1.3;
  }
  .cols ul li small {
    color: var(--muted);
  }
  .block {
    display: block;
  }
  .modes {
    display: grid;
    gap: var(--s);
  }
  .mode,
  .model {
    display: flex;
    align-items: flex-start;
    gap: var(--m);
    padding: var(--s) var(--m);
    border: 1px solid var(--line);
    border-radius: var(--r);
    background: var(--base);
    cursor: pointer;
  }
  .mode.on {
    border-color: var(--accent);
    background: var(--active);
  }
  .mode input,
  .model input {
    margin-top: 3px;
  }
  .model {
    align-items: center;
    padding: 6px var(--m);
  }
  .model .meta {
    display: grid;
    justify-items: end;
    text-align: right;
    font-size: var(--sm);
  }
  .model .meta small {
    font-size: var(--micro);
    color: var(--muted);
  }
  .callout {
    display: flex;
    gap: var(--s);
    align-items: flex-start;
    padding: var(--s) var(--m);
    border: 1px solid color-mix(in srgb, var(--sand) 45%, var(--edge));
    background: color-mix(in srgb, var(--sand) 10%, transparent);
    border-radius: var(--r);
    font-size: var(--sm);
  }
  .dot {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--mint);
    margin-left: 4px;
  }
  .use {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
    font-size: var(--sm);
  }
  .summary {
    gap: 6px;
    padding: var(--m);
    border: 1px solid var(--line);
    border-radius: var(--r);
    background: var(--base);
  }
  .tips {
    display: grid;
    gap: var(--s);
  }
  .tip {
    display: flex;
    align-items: center;
    gap: var(--m);
    padding: var(--s) var(--m);
    border: 1px solid var(--line);
    border-radius: var(--r);
  }
  .tip > span {
    flex: 1;
  }
  kbd {
    font-family: var(--mono);
    font-size: var(--micro);
    padding: 1px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--base);
  }
  footer {
    display: flex;
    align-items: center;
    gap: var(--s);
    padding: var(--m) var(--l);
    border-top: 1px solid var(--line);
  }
  .quiet {
    background: transparent;
    color: var(--muted);
  }
  select {
    height: var(--ctl);
    background: var(--base);
    color: var(--ink);
    border: 1px solid var(--edge);
    border-radius: 6px;
    padding: 0 8px;
    min-width: 0;
    flex: 1;
  }
  .ok {
    color: var(--mint);
  }
  .err {
    color: var(--rose);
  }
</style>
