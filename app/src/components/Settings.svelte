<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "./Icon.svelte";
  import ToolHeader from "./ToolHeader.svelte";
  import { getVersion } from "@tauri-apps/api/app";
  import { engines, runCapture, defaultOutputRoot, reveal } from "../lib/backend";
  import { ACCENTS, applyAppearance, saveSettings, settings, toast } from "../lib/state.svelte";
  import { syncKeepAwake } from "../lib/jobs.svelte";

  let versions = $state<Record<string, string>>({});
  let soffice = $state<string | null>(null);
  let updating = $state(false);
  let appVersion = $state("");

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

    <section class="panel stack">
      <h2>Engines</h2>
      <small>Free, open-source programs that do the actual work. They're bundled with the app.</small>
      <div class="line"><span class="grow">FFmpeg <small>video, audio and images</small></span><small>{versions.ffmpeg ?? "…"}</small></div>
      <div class="line"><span class="grow">qpdf <small>PDF structure and encryption</small></span><small>{versions.qpdf ?? "…"}</small></div>
      <div class="line">
        <span class="grow">yt-dlp <small>video downloads, needs regular updates</small></span><small>{versions["yt-dlp"] ?? "…"}</small>
        <button class="outline" disabled={updating} onclick={updateYtdlp}>{updating ? "Updating…" : "Update"}</button>
      </div>
      <div class="line"><span class="grow">LibreOffice <small>Office → PDF conversions</small></span><small class="cut">{soffice ?? "not found"}</small></div>
    </section>

    <fieldset class="panel stack" disabled>
      <h2>AI tools <small>&ensp;coming later</small></h2>
      <small>Transcription, background removal, face blur and searchable PDFs will be optional add-ons that run on your PC. Nothing is downloaded until you turn one on.</small>
    </fieldset>
  </div>
</div>

<style>
  .block {
    display: block;
  }
  fieldset {
    border: 1px solid var(--line);
    margin: 0;
  }
</style>
