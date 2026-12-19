<script lang="ts">
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { presentationSet, presentationStatus, type PresentationStatus } from "../../../lib/system";

  let st = $state<PresentationStatus>({ on: false, icons_hidden: false, notifications_muted: false, keep_awake: false });
  let busy = $state(false);
  let error = $state("");

  async function refresh() {
    try {
      st = await presentationStatus();
    } catch {}
  }
  $effect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const s = await presentationStatus();
        if (!stop) st = s;
      } catch {}
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  });

  async function toggle(on: boolean) {
    busy = true;
    error = "";
    try {
      st = await presentationSet(on);
      toast(on ? "Presentation Mode is on" : "Presentation Mode is off — everything restored");
    } catch (e) {
      error = String(e);
      await refresh();
    } finally {
      busy = false;
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <div class="between">
      <div>
        <b class:good={st.on}>{st.on ? "Presentation Mode is on" : "Presentation Mode is off"}</b>
        <div class="sub">For talks, demos and screen sharing.</div>
      </div>
      {#if st.on}
        <button class="primary" id="pres-off" disabled={busy} onclick={() => toggle(false)}>Turn off</button>
      {:else}
        <button class="primary" id="pres-on" disabled={busy} onclick={() => toggle(true)}>Turn on</button>
      {/if}
    </div>
    {#if error}<p class="err">{error}</p>{/if}
  </section>

  <section class="panel stack">
    <b>While it's on</b>
    <div class="line"><span class="grow">PC and screen stay awake</span><small class={st.on ? "good" : ""}>{st.keep_awake ? "on" : "—"}</small></div>
    <div class="line"><span class="grow">Desktop icons are hidden</span><small class={st.icons_hidden ? "good" : ""}>{st.icons_hidden ? "hidden" : "—"}</small></div>
    <div class="line"><span class="grow">Notifications are muted (Do not disturb)</span><small class={st.notifications_muted ? "good" : ""}>{st.notifications_muted ? "muted" : "—"}</small></div>
    <small>Your original settings are saved before anything changes and put back the moment you turn it off — also when Kit is closed or crashes while it's on. If Kit isn't running any more and the desktop still looks wrong, turn Presentation Mode back on and off once.</small>
  </section>
</div>
