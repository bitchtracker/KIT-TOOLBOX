<script lang="ts">
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, listCaptureDevices, openPath, reveal } from "../../lib/backend";
  import { elapsed, rec, startAudioRecording, startScreenRecording, stopRecording } from "../../lib/recorder.svelte";
  import { listScreens, type Screen } from "../../lib/screens";
  import { nav, toast } from "../../lib/state.svelte";

  const isScreen = nav.toolId === "record-screen";
  let screens = $state<Screen[]>([]);
  let screen = $state(0);
  let mics = $state<string[]>([]);
  let mic = $state(isScreen ? "" : "");
  let fps = $state(30);
  let cursor = $state(true);
  let countdown = $state(3);
  let hideKit = $state(true);
  let format = $state<"mp3" | "m4a" | "wav" | "flac">("mp3");
  let now = $state(Date.now());
  let loaded = $state(false);

  $effect(() => {
    listScreens().then((s) => (screens = s));
    listCaptureDevices().then((d) => { mics = d; if (!isScreen && d.length) mic = d[0]; loaded = true; }).catch(() => (loaded = true));
    const t = setInterval(() => (now = Date.now()), 250);
    return () => clearInterval(t);
  });
  const mine = $derived(rec.kind === (isScreen ? "screen" : "audio"));
  const busy = $derived(rec.status !== "idle");
  // meter: -60 LUFS → 0%, -10 → 100%
  const meter = $derived(Math.max(0, Math.min(100, ((rec.level + 60) / 50) * 100)));

  function start() {
    const fail = (e: unknown) => {
      // a failure during the countdown or startup must not leave the recorder stuck in "countdown"
      if (rec.status !== "idle") {
        rec.status = "idle";
        rec.kind = "";
        rec.error = String(e);
      }
      toast(String(e));
    };
    if (isScreen) startScreenRecording({ area: screens[screen]?.area ?? { x: 0, y: 0, w: 0, h: 0 }, fps, cursor, mic, countdown, hideKit }).catch(fail);
    else if (!mic) toast("No microphone found.");
    else startAudioRecording({ mic, format }).catch(fail);
  }
</script>

<ToolHeader />
<div class="pad ttool">
  {#if busy && !mine}
    <p class="warn">A {rec.kind === "screen" ? "screen" : "sound"} recording is running. Stop it first (red button at the top).</p>
  {:else if busy}
    <div class="panel recbox">
      {#if rec.status === "countdown"}
        <div class="big">{rec.countdown}</div><small>Recording starts…</small>
        <button onclick={stopRecording}>Cancel</button>
      {:else if rec.status === "recording"}
        <div class="flex"><span class="dot"></span><span class="big" id="rec-time">{elapsed(now)}</span></div>
        {#if !isScreen}<div class="meter"><div style={`width:${meter}%`} class:hot={rec.level > -12}></div></div>{/if}
        {#if isScreen && rec.encoder}<small id="rec-encoder">Encoding with {rec.encoder}</small>{/if}
        <button id="rec-stop" class="primary" onclick={stopRecording}>Stop and save</button>
        {#if isScreen && hideKit}<small>Kit was minimized. Click it in the taskbar to come back and stop.</small>{/if}
      {:else}
        <small>Saving…</small>
      {/if}
    </div>
  {:else}
    <div class="panel opts">
      {#if isScreen}
        {#if screens.length > 1}<label class="row"><small>Screen</small><select bind:value={screen}>{#each screens as s, i}<option value={i}>{s.label}</option>{/each}</select></label>{/if}
        <div class="row"><small>Frame rate</small><div class="seg">{#each [15, 30, 60] as f}<button class:on={fps === f} onclick={() => (fps = f)}>{f} fps</button>{/each}</div></div>
        <label class="row"><small>Microphone</small><select bind:value={mic}><option value="">No sound</option>{#each mics as m}<option>{m}</option>{/each}</select></label>
        <div class="row"><small>Countdown</small><div class="seg">{#each [0, 3, 5] as c}<button class:on={countdown === c} onclick={() => (countdown = c)}>{c ? `${c} s` : "None"}</button>{/each}</div></div>
        <label class="inline-opts"><input type="checkbox" bind:checked={cursor} /> Show mouse pointer</label>
        <label class="inline-opts"><input type="checkbox" bind:checked={hideKit} /> Minimize Kit while recording</label>
        <small>System sound (what you hear) can only be recorded if Windows offers a "Stereo Mix" device in the list.</small>
      {:else}
        <label class="row"><small>Microphone</small><select id="rec-mic" bind:value={mic}>{#each mics as m}<option>{m}</option>{/each}</select></label>
        <div class="row"><small>Format</small><div class="seg">{#each ["mp3", "m4a", "wav", "flac"] as f}<button class:on={format === f} onclick={() => (format = f as typeof format)}>{f.toUpperCase()}</button>{/each}</div></div>
        {#if loaded && !mics.length}<p class="warn">No microphone found. Check that one is connected and allowed in Windows Settings › Privacy › Microphone (desktop apps).</p>{/if}
      {/if}
      <button id="rec-start" class="primary" disabled={!isScreen && !mic} onclick={start}><span class="dot"></span>Start recording</button>
    </div>
    {#if rec.lastOutput && (isScreen ? /\.mp4$/.test(rec.lastOutput) : !/\.mp4$/.test(rec.lastOutput))}
      <div class="panel">
        <div class="line"><Icon name="check" /><span class="grow cut" id="rec-last">{baseName(rec.lastOutput)}</span>
          <button onclick={() => openPath(rec.lastOutput).catch((e) => toast(String(e)))}><Icon name="play" />Play</button>
          <button onclick={() => reveal(rec.lastOutput).catch((e) => toast(String(e)))}><Icon name="folder" />Show</button></div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .opts { max-width: 560px; gap: var(--m); }
  .row { display: grid; grid-template-columns: 110px 1fr; align-items: center; gap: var(--m); }
  select { height: 34px; background: var(--base); color: var(--ink); border: 1px solid var(--edge); border-radius: 6px; padding: 0 8px; min-width: 0; }
  .recbox { max-width: 560px; align-items: center; text-align: center; gap: var(--m); padding: var(--xl); }
  .big { font-size: 44px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--heading); }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--rose); display: inline-block; margin-right: 6px; }
  .recbox .dot { width: 14px; height: 14px; animation: blink 1.2s infinite; }
  @keyframes blink { 50% { opacity: 0.25; } }
  .meter { width: 100%; height: 10px; background: var(--line); border-radius: 5px; overflow: hidden; }
  .meter div { height: 100%; background: var(--accent); transition: width 0.1s; }
  .meter div.hot { background: var(--rose); }
</style>
