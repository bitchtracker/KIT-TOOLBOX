<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "./Icon.svelte";
  import ToolHeader from "./ToolHeader.svelte";
  import SettingsAi from "./SettingsAi.svelte";
  import SettingsEngines from "./SettingsEngines.svelte";
  import SettingsMcp from "./SettingsMcp.svelte";
  import { LICENSES } from "../lib/aimodels";
  import { getVersion } from "@tauri-apps/api/app";
  import { engines, defaultOutputRoot, openPath, reveal } from "../lib/backend";
  import { invoke } from "@tauri-apps/api/core";
  import { ACCENTS, applyAppearance, nav, saveSettings, settings, toast, ui } from "../lib/state.svelte";
  import { syncKeepAwake } from "../lib/jobs.svelte";
  import { encoderState, loadEncoders } from "../lib/encoder.svelte";

  let soffice = $state<string | null>(null);
  let appVersion = $state("");

  function clearRecents() {
    settings.recent = [];
    saveSettings();
    toast("Recent tools cleared");
  }

  async function loadVersions() {
    try {
      soffice = (await engines()).soffice;
    } catch {
      soffice = null;
    }
    appVersion = await getVersion().catch(() => "");
  }
  $effect(() => {
    loadVersions();
    if (!encoderState.info && !encoderState.loading) void loadEncoders(false);
  });

  async function changeFolder() {
    const dir = await open({ directory: true, defaultPath: settings.outputRoot });
    if (typeof dir === "string") {
      settings.outputRoot = dir;
      saveSettings();
    }
  }
  async function resetFolder() {
    settings.outputRoot = await defaultOutputRoot();
    saveSettings();
  }
  let dataInfo = $state<{ portable: boolean; dir: string } | null>(null);
  $effect(() => {
    void invoke<{ portable: boolean; dir: string }>("data_info").then((i) => (dataInfo = i)).catch(() => {});
  });
  function set<K extends keyof typeof settings>(k: K, v: (typeof settings)[K]) {
    settings[k] = v;
    saveSettings();
    applyAppearance();
  }
</script>

<ToolHeader title="Settings" />
<div class="scroll pad">
  <div class="preferences stack">
    <section class="panel stack">
      <h2>Output</h2>
      <div class="between">
        <div class="grow">Save results to<br /><small class="cut block">{settings.outputRoot} › date</small></div>
        <div class="flex">
          <button class="outline" onclick={() => reveal(settings.outputRoot).catch((e) => toast(String(e)))}>Open</button>
          <button class="outline" onclick={changeFolder}>Change</button>
          <button onclick={resetFolder}>Reset</button>
        </div>
      </div>
      <small>Every job writes into a dated folder. Your original files are never changed.</small>
      <div class="between">
        Show the result in Explorer when a job finishes
        <button role="switch" aria-label="Open folder when done" aria-checked={settings.openWhenDone} class="switch" onclick={() => set("openWhenDone", !settings.openWhenDone)}></button>
      </div>
      <div class="between">
        Keep the PC awake while jobs run
        <button role="switch" aria-label="Keep awake" aria-checked={settings.keepAwake} class="switch" onclick={() => { set("keepAwake", !settings.keepAwake); syncKeepAwake(); }}></button>
      </div>
    </section>

    <section class="panel stack" id="settings-setup">
      <h2>First-run setup</h2>
      <div class="between">
        <div class="grow">The short intro with the internet explanation, engine updates, DeepL, AI models and providers.</div>
        <button class="outline" id="run-setup-again" onclick={() => (ui.setup = true)}>Run setup again</button>
      </div>
    </section>

    <section class="panel stack">
      <h2>Keyboard shortcuts</h2>
      <div class="between">
        <div class="grow">Every shortcut in Kit, including the global hotkey that opens the command palette from any program, can be changed on the Keybinds page.</div>
        <button class="outline" id="settings-keybinds-link" onclick={() => (nav.view = "keybinds")}>Keyboard shortcuts → Keybinds</button>
      </div>
    </section>

    <section class="panel stack">
      <h2>Video</h2>
      <div class="between">
        <label for="video-encoder">Encoder</label>
        <select id="video-encoder" value={settings.videoEncoder} onchange={(e) => { settings.videoEncoder = (e.currentTarget as HTMLSelectElement).value; saveSettings(); }}>
          <option value="auto">Auto</option>
          <option value="cpu">CPU only</option>
          {#each encoderState.info?.encoders ?? [] as enc}
            <option value={enc.id}>{enc.label}</option>
          {/each}
        </select>
      </div>
      <small>
        {#if encoderState.loading}
          Detecting GPU encoders…
        {:else if (encoderState.info?.encoders.length ?? 0) > 0}
          Detected: {encoderState.info!.encoders.map((e) => e.label).join(", ")}. Auto picks the best working GPU encoder, else CPU.
        {:else if encoderState.info}
          No GPU encoder found — CPU is used for every video.
        {:else}
          Encoder detection hasn't run yet.
        {/if}
        GPU encodes are faster but usually a bit larger at the same quality.
      </small>
      <div class="flex"><button class="outline" id="redetect-encoders" disabled={encoderState.loading} onclick={() => loadEncoders(true)}>{encoderState.loading ? "Detecting…" : "Re-detect"}</button></div>
      {#if encoderState.error}<small class="err">{encoderState.error}</small>{/if}
    </section>

    <section class="panel stack">
      <h2>Recent tools</h2>
      <div class="between">
        <span class="grow">{settings.recent.length} recent tool{settings.recent.length === 1 ? "" : "s"} remembered</span>
        <button class="outline" id="clear-recents" disabled={!settings.recent.length} onclick={clearRecents}>Clear recents</button>
      </div>
    </section>

    <section class="panel stack">
      <h2>Appearance</h2>
      <div class="between">
        Accent colour
        <div class="flex">
          {#each Object.entries(ACCENTS) as [name, hex]}
            <button class="swatch" class:picked={settings.accent === name} style="background:{hex}" aria-label={name} title={name} onclick={() => set("accent", name)}></button>
          {/each}
        </div>
      </div>
      <div class="between">
        Density
        <div class="seg">
          <button class:on={settings.density === "compact"} onclick={() => set("density", "compact")}>Compact</button>
          <button class:on={settings.density === "comfortable"} onclick={() => set("density", "comfortable")}>Comfortable</button>
        </div>
      </div>
    </section>

    <section class="panel stack" id="settings-data" data-portable={dataInfo?.portable ?? false}>
      <h2>Data {#if dataInfo?.portable}<small>Portable mode</small>{/if}</h2>
      <div class="between">
        <div class="grow">{dataInfo?.portable ? "Everything Kit saves is in this folder next to Kit:" : "Kit keeps its data (caches, backups, downloaded models, clipboard history) in:"}<br /><small class="cut block" id="data-dir">{dataInfo?.dir ?? "…"}</small></div>
        <button class="outline" id="open-data-folder" disabled={!dataInfo} onclick={() => dataInfo && openPath(dataInfo.dir).catch((e) => toast(String(e)))}>Open data folder</button>
      </div>
      {#if dataInfo?.portable}
        <small id="portable-note">Portable mode: settings, favourites, engine updates, downloaded models, clipboard history and temporary files stay in that folder, so you can move the whole Kit folder. Windows registry and Start menu are not touched. <b>API keys are the exception:</b> they live in Windows Credential Manager of this Windows user and do not travel with the folder; on another PC or user, enter them again.</small>
      {/if}
    </section>

    <section class="panel stack">
      <h2>About</h2>
      <div class="line"><span class="grow">Kit <small>version</small></span><small data-kit-version>{appVersion || "…"}</small></div>
    </section>

    <section class="panel stack" id="about-licenses">
      <h2>Licenses and data sources</h2>
      <small>Third-party code and data that some tools rely on, and the licence checks made before choosing them.</small>
      <div class="line" data-license="bpm-key"><span class="grow">BPM &amp; Key Finder <small>Kit's own tempo and key detection, written for Kit, with no third-party audio-analysis library (onset envelope + autocorrelation for tempo; pitch-class profile matched against the published Krumhansl–Kessler (1982) key profiles). aubio (GPL-3.0) and Essentia (AGPL-3.0) were checked and not used: their copyleft licences don't fit Kit's closed, free distribution.</small></span></div>
      <div class="line" data-license="currency"><span class="grow">Currency rates <small>Euro foreign exchange reference rates of the European Central Bank (free to reuse with the source named). Reference rates, not bank rates.</small></span></div>
      <div class="line" data-license="tzdata"><span class="grow">Time zones <small>IANA time zone database (public domain) as built into Microsoft Edge WebView2's ICU data; holidays are computed from built-in rules.</small></span></div>
    </section>

    <section class="panel stack" id="ai-licenses">
      <h2>AI models and libraries</h2>
      <small>Models and engines the AI tools download on first use. No model with a non-commercial licence is a default.</small>
      {#each LICENSES as l (l.id)}
        <div class="line" data-license={l.id}><span class="grow">{l.title} <small>{l.text}</small></span></div>
      {/each}
    </section>

    <SettingsMcp />
    <SettingsEngines />

    <section class="panel stack">
      <h2>Office conversions</h2>
      <div class="line"><span class="grow">LibreOffice <small>Office → PDF conversions</small></span><small class="cut">{soffice ?? "not found"}</small></div>
    </section>

    <SettingsAi />
  </div>
</div>

<style>
  .block {
    display: block;
  }
  select {
    height: var(--ctl);
    background: var(--base);
    color: var(--ink);
    border: 1px solid var(--edge);
    border-radius: 6px;
    padding: 0 8px;
    max-width: 55%;
  }
  .err {
    color: var(--rose);
  }
</style>
