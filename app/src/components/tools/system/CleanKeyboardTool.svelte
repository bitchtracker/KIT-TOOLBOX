<script lang="ts">
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { fmtClock, keyboardLockStart, keyboardLockStop, keyboardLockStatus } from "../../../lib/system";

  let seconds = $state(15);
  let active = $state(false);
  let remainingMs = $state(0);
  let busy = $state(false);
  let error = $state("");

  $effect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const s = await keyboardLockStatus();
        if (stop) return;
        active = s.active;
        remainingMs = s.remaining_ms;
      } catch {}
    };
    tick();
    const t = setInterval(tick, 100);
    return () => {
      stop = true;
      clearInterval(t);
    };
  });

  async function start() {
    busy = true;
    error = "";
    const secs = Math.max(1, Math.round(Number(seconds) || 15));
    try {
      await keyboardLockStart(secs * 1000);
      active = true;
      toast(`${secs} s — hold Esc for 2 s to unlock`);
    } catch (e) {
      error = String(e);
    } finally {
      busy = false;
    }
  }
  async function stopNow() {
    try {
      await keyboardLockStop();
    } catch {}
  }
</script>

<ToolHeader />
<div class="pad ttool">
  {#if active}
    <section class="panel stack" style="text-align: center; padding: 32px">
      <small>Keyboard and mouse are locked</small>
      <b style="font-size: 54px; font-variant-numeric: tabular-nums" id="ck-countdown">{fmtClock(remainingMs / 1000)}</b>
      <small>Unlocks automatically when the time is up. Hold <b>Esc</b> for 2 seconds to unlock early.</small>
      <small class="warn">Emergency: Ctrl+Alt+Del opens the Windows lock screen, where the mouse works again.</small>
    </section>
  {:else}
    <section class="panel stack">
      <b>Lock the keyboard and mouse while you wipe them</b>
      <div class="flex">
        <div class="field" style="width: 140px">
          <input id="ck-seconds" type="number" min="1" max="3600" bind:value={seconds} aria-label="Seconds" />
          <small>seconds</small>
        </div>
        {#each [10, 20, 30, 60] as p}
          <button class:on={seconds === p} class="outline" onclick={() => (seconds = p)}>{p} s</button>
        {/each}
      </div>
      <div class="flex">
        <button class="primary" id="ck-start" disabled={busy} onclick={start}>Lock for {Math.max(1, Math.round(Number(seconds) || 15))} s</button>
        {#if busy}<button class="outline" onclick={stopNow}>Release</button>{/if}
      </div>
      {#if error}<p class="err">{error}</p>{/if}
      <small>Everything you press or click is ignored until the timer ends, so you can wipe the keys without triggering anything. Your PC stays safe: hold <b>Esc</b> for 2 seconds, or press Ctrl+Alt+Del, to get out at any time.</small>
    </section>
  {/if}
</div>
