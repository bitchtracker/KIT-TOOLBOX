<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "./Icon.svelte";
  import NetworkBadge from "./NetworkBadge.svelte";
  import ToolHeader from "./ToolHeader.svelte";
  import SettingsAi from "./SettingsAi.svelte";
  import { LICENSES } from "../lib/aimodels";
  import { getVersion } from "@tauri-apps/api/app";
  import { engines, runCapture, defaultOutputRoot, reveal } from "../lib/backend";
  import { ACCENTS, applyAppearance, saveSettings, settings, toast } from "../lib/state.svelte";
  import { syncKeepAwake } from "../lib/jobs.svelte";
  import { applyHotkey } from "../lib/hotkey";
  import { encoderState, loadEncoders } from "../lib/encoder.svelte";

  let versions = $state<Record<string, string>>({});
  let soffice = $state<string | null>(null);
  let updating = $state(false);
  let appVersion = $state("");
  let hotkeyDraft = $state(settings.hotkey);
  let hotkeyError = $state("");
  let hotkeyBusy = $state(false);

  const MOD_KEYS = ["Control", "Shift", "Alt", "Meta", "Super", "Win"];
  const KEY_NAMES: Record<string, string> = {
    " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Escape: "Esc",
    Backspace: "Backspace", Delete: "Delete", Insert: "Insert", Home: "Home", End: "End", PageUp: "PageUp",
    PageDown: "PageDown", Tab: "Tab", Enter: "Enter",
  };
  function captureHotkey(e: KeyboardEvent) {
    e.preventDefault();
    if (MOD_KEYS.includes(e.key)) return;
    const mods: string[] = [];
    if (e.ctrlKey) mods.push("Ctrl");
    if (e.shiftKey) mods.push("Shift");
    if (e.altKey) mods.push("Alt");
    if (e.metaKey) mods.push("Win");
    if (!mods.length) return;
    const key = KEY_NAMES[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
    hotkeyDraft = [...mods, key].join("+");
    hotkeyError = "";
  }
  async function saveHotkey() {
    hotkeyBusy = true;
    const err = await applyHotkey(settings.hotkeyEnabled, hotkeyDraft);
    hotkeyBusy = false;
    hotkeyError = err;
    if (!err) {
      settings.hotkey = hotkeyDraft;
      saveSettings();
      toast("Global hotkey saved");
    }
  }
  async function toggleHotkey() {
    const next = !settings.hotkeyEnabled;
    const err = await applyHotkey(next, next ? settings.hotkey : hotkeyDraft);
    if (err) {
      hotkeyError = err;
      toast(err);
      return;
    }
    settings.hotkeyEnabled = next;
    saveSettings();
    hotkeyError = "";
  }
  async function resetHotkey() {
    hotkeyDraft = "Ctrl+Shift+Space";
    hotkeyError = "";
    if (settings.hotkeyEnabled) await saveHotkey();
  }
  function clearRecents() {
    settings.recent = [];
    saveSettings();
    toast("Recent tools cleared");
  }

  async function loadVersions() {
    const first = (s: string) => s.split(/\r?\n/)[0]?.trim() ?? "";
    const [ff, q, y] = await Promise.all([
      runCapture("ffmpeg", ["-hide_banner", "-version"]).catch(() => null),
      runCapture("qpdf", ["--version"]).catch(() => null),
      runCapture("yt-dlp", ["--version"]).catch(() => null),
    ]);
    versions = {
      ffmpeg: ff ? (/ffmpeg version (\S+)/.exec(ff.stdout)?.[1] ?? first(ff.stdout)) : "missing",
      qpdf: q ? (/version (\S+)/.exec(q.stdout)?.[1] ?? first(q.stdout)) : "missing",
      "yt-dlp": y ? first(y.stdout) : "missing",
    };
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

  async function updateYtdlp() {
    updating = true;
    try {
      const r = await runCapture("yt-dlp", ["-U"]);
      const msg = (r.stdout + r.stderr).split(/\r?\n/).filter(Boolean).pop() ?? "";
      toast(msg || (r.code === 0 ? "yt-dlp is up to date" : "Update failed"));
      await loadVersions();
    } finally {
      updating = false;
    }
  }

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

    <section class="panel stack">
      <h2>Global hotkey</h2>
      <div class="between">
        Open Kit and the command palette from any program
        <button role="switch" aria-label="Global hotkey" aria-checked={settings.hotkeyEnabled} class="switch" onclick={toggleHotkey}></button>
      </div>
      <div class="between">
        <div class="field grow"><input id="hotkey-input" readonly value={hotkeyDraft} aria-label="Global hotkey" placeholder="Click and press a shortcut" onkeydown={captureHotkey} /></div>
        <div class="flex">
          <button class="outline" onclick={resetHotkey}>Default</button>
          <button id="hotkey-apply" disabled={!settings.hotkeyEnabled || hotkeyBusy} onclick={saveHotkey}>Apply</button>
        </div>
      </div>
      {#if hotkeyError}<p class="err" id="hotkey-error">{hotkeyError}</p>{/if}
      <small>Click the box and press the shortcut to record it (default Ctrl+Shift+Space). Windows reports when another program already uses it.</small>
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

    <section class="panel stack">
      <h2>Engines</h2>
      <small>Free, open-source programs that do the actual work. They're bundled with the app.</small>
      <div class="line"><span class="grow">FFmpeg <small>video, audio and images</small></span><small>{versions.ffmpeg ?? "…"}</small></div>
      <div class="line"><span class="grow">qpdf <small>PDF structure and encryption</small></span><small>{versions.qpdf ?? "…"}</small></div>
      <div class="line">
        <span class="grow">yt-dlp <small>video downloads, needs regular updates</small></span><small>{versions["yt-dlp"] ?? "…"}</small>
        <button class="outline" disabled={updating} onclick={updateYtdlp}>{updating ? "Updating…" : "Update"}</button>
        <NetworkBadge network="required" note="Downloads the latest yt-dlp from GitHub" />
      </div>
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
