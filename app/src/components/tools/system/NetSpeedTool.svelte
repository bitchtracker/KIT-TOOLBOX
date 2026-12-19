<script lang="ts">
  import ToolHeader from "../../ToolHeader.svelte";
  import { toast } from "../../../lib/state.svelte";
  import { fmtMbps, netspeedCancel, netspeedDownload, netspeedPing, netspeedUpload, type PingResult, type TransferResult } from "../../../lib/system";

  let running = $state(false);
  let step = $state("");
  let ping = $state<PingResult | null>(null);
  let down = $state<TransferResult | null>(null);
  let up = $state<TransferResult | null>(null);
  let error = $state("");
  let downMb = $state(10);
  let runId = "";

  async function run() {
    running = true;
    error = "";
    ping = null;
    down = null;
    up = null;
    runId = "ns-" + Date.now().toString(36);
    try {
      step = "Measuring ping…";
      ping = await netspeedPing(runId);
      step = `Downloading ${downMb} MB…`;
      down = await netspeedDownload(runId, downMb * 1024 * 1024);
      step = "Uploading 1 MB…";
      up = await netspeedUpload(runId, 1024 * 1024);
      step = "";
      toast("Speed test finished");
    } catch (e) {
      error = String(e).replace(/^[a-z]+:\s*/i, "");
      toast("Speed test failed");
    } finally {
      running = false;
    }
  }
  async function cancel() {
    if (runId) await netspeedCancel(runId).catch(() => {});
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <div class="between">
      <div>
        <b>Network Speed Test</b>
        <span class="online-badge">ONLINE</span>
        <div class="sub" style="white-space: normal; overflow-wrap: anywhere">Measures your internet connection with Cloudflare's speed test servers (speed.cloudflare.com). This is the one System tool that goes online: data is sent to and received from Cloudflare, and your IP address is visible to them, as with any website.</div>
      </div>
    </div>
    <div class="flex">
      <label class="inline-opts">Download size
        <select bind:value={downMb} disabled={running}>
          <option value={5}>5 MB</option>
          <option value={10}>10 MB</option>
          <option value={25}>25 MB</option>
          <option value={50}>50 MB</option>
        </select>
      </label>
      {#if running}
        <button class="outline" onclick={cancel}>Cancel</button>
      {:else}
        <button class="primary" id="ns-run" onclick={run}>Start speed test</button>
      {/if}
    </div>
    {#if running && step}<small>{step}</small>{/if}
    {#if error}<p class="err">{error}</p>{/if}
  </section>

  {#if ping || down || up}
    <section class="panel stack">
      <div class="stats">
        <div class="stat">
          <b data-stat="ping">{ping ? `${ping.avg_ms.toFixed(0)} ms` : "—"}</b>
          <small>Ping (avg){ping ? ` · min ${ping.min_ms.toFixed(0)} ms · jitter ${ping.jitter_ms.toFixed(1)} ms` : ""}</small>
        </div>
        <div class="stat">
          <b data-stat="download">{down ? fmtMbps(down.mbps) : "—"}</b>
          <small>Download{down ? ` · ${(down.bytes / 1048576).toFixed(1)} MB in ${(down.ms / 1000).toFixed(2)} s` : ""}</small>
        </div>
        <div class="stat">
          <b data-stat="upload">{up ? fmtMbps(up.mbps) : "—"}</b>
          <small>Upload{up ? ` · ${(up.bytes / 1048576).toFixed(1)} MB in ${(up.ms / 1000).toFixed(2)} s` : ""}</small>
        </div>
      </div>
      {#if ping}
        <small>Ping samples: {ping.samples_ms.map((x) => x.toFixed(0)).join(", ")} ms</small>
      {/if}
    </section>
  {/if}
</div>

<style>
  .online-badge {
    margin-left: 8px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.06em;
    padding: 2px 6px;
    border-radius: 4px;
    background: color-mix(in srgb, var(--sand) 28%, transparent);
    color: var(--sand);
    vertical-align: 1px;
  }
</style>
