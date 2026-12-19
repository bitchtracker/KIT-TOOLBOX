<script lang="ts">
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { fmtClock, keepAwakeSet, keepAwakeStatus, type KeepStatus } from "../../../lib/system";

  let status = $state<KeepStatus>({ active: false, forever: false, remaining_secs: null, display: false, presentation: false });
  let minutes = $state(30);
  let display = $state(true);
  let busy = $state(false);
  let error = $state("");

  $effect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const s = await keepAwakeStatus();
        if (!stop) status = s;
      } catch {}
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  });

  async function start() {
    busy = true;
    error = "";
    try {
      const m = Math.max(1, Math.round(Number(minutes) || 30));
      status = await keepAwakeSet(true, m, display);
      toast(`Keeping the PC awake for ${m} min`);
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
    }
  }
  async function startForever() {
    busy = true;
    error = "";
    try {
      status = await keepAwakeSet(true, null, display);
      toast("Keeping the PC awake until you switch it off");
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
    }
  }
  async function stop() {
    busy = true;
    try {
      status = await keepAwakeSet(false, null, display);
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
    }
  }
  const presets = [15, 30, 60, 120];
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <div class="between">
      <div>
        <b class:good={status.active}>{status.active ? "Keeping the PC awake" : "Not keeping the PC awake"}</b>
        <div class="sub">
          {#if status.presentation}
            Presentation Mode is on (keeps the PC awake too).
          {:else if status.active && status.forever}
            Stays on until you switch it off{status.display ? ", screen stays on" : ""}.
          {:else if status.active && status.remaining_secs != null}
            {fmtClock(status.remaining_secs)} left{status.display ? ", screen stays on" : ""}.
          {:else}
            Windows will sleep and turn the screen off as usual.
          {/if}
        </div>
      </div>
      {#if status.active}
        <button class="primary" disabled={busy} onclick={stop}>Stop</button>
      {/if}
    </div>
    <div class="between">
      Keep the screen on too
      <button role="switch" aria-label="Keep the screen on too" aria-checked={display} class="switch" onclick={() => (display = !display)} disabled={status.active}></button>
    </div>
  </section>

  <section class="panel stack">
    <b>For how long?</b>
    <div class="flex">
      {#each presets as p}
        <button class:on={minutes === p} class="outline" onclick={() => (minutes = p)}>{p < 60 ? `${p} min` : `${p / 60} h`}</button>
      {/each}
      <div class="field" style="width: 110px"><input id="ka-minutes" type="number" min="1" max="1440" bind:value={minutes} aria-label="Minutes" /> <small>min</small></div>
    </div>
    <div class="flex">
      <button class="primary" id="ka-start" disabled={busy} onclick={start}>Start</button>
      <button class="outline" id="ka-forever" disabled={busy} onclick={startForever}>Until I switch it off</button>
    </div>
    {#if error}<p class="err">{error}</p>{/if}
    <small>While it's on, Windows won't put the PC to sleep or turn the screen off. Your normal power settings come back the moment you stop it.</small>
  </section>
</div>
