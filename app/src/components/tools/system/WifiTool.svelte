<script lang="ts">
  import QRCode from "qrcode";
  import ToolHeader from "../../ToolHeader.svelte";
  import { copyText } from "../../../lib/toolkit";
  import { toast } from "../../../lib/state.svelte";
  import { parseWifiProfile, wifiProfiles, wifiQrString, type ParsedWifi, type WifiProfile } from "../../../lib/system";

  interface Row extends ParsedWifi {
    name: string;
    interface: string;
    connected: boolean;
  }

  let rows = $state<Row[]>([]);
  let loading = $state(false);
  let error = $state("");
  let revealed = $state<Record<string, boolean>>({});
  let qrFor = $state<Row | null>(null);
  let qrSvg = $state("");

  async function load() {
    loading = true;
    error = "";
    try {
      const profiles: WifiProfile[] = await wifiProfiles();
      rows = profiles.map((p) => ({ name: p.name, interface: p.interface, connected: p.connected, ...parseWifiProfile(p.name, p.xml) }));
      rows.sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    load();
  });

  async function showQr(r: Row) {
    qrFor = r;
    try {
      qrSvg = await QRCode.toString(wifiQrString(r), { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } });
    } catch (e) {
      toast(String(e));
    }
  }
  function copyQrText() {
    if (qrFor) copyText(wifiQrString(qrFor), "Wi-Fi QR text copied");
  }
  function downloadQr() {
    if (!qrFor || !qrSvg) return;
    const blob = new Blob([qrSvg], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${qrFor.ssid.replace(/[^\w.-]+/g, "_")} Wi-Fi QR.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex">
      <button class="primary" onclick={load} disabled={loading}>{loading ? "Reading…" : "Refresh"}</button>
      <button class="outline" onclick={() => copyText(wifiQrString(rows.find((r) => r.connected) ?? rows[0] ?? { ssid: "", key: "", auth: "nopass", security: "", hidden: false }), "QR text copied")} disabled={!rows.length}>Copy QR text of the active network</button>
    </div>
    <small>{rows.length} saved network{rows.length === 1 ? "" : "s"}</small>
  </div>
  {#if error}<p class="err">{error}</p>{/if}
  <section class="panel stack">
    {#each rows as r (r.name + r.interface)}
      <div class="line" style="align-items: flex-start">
        <div class="grow" style="min-width: 0">
          <b>{r.ssid}</b>
          {#if r.connected}<span class="good"> · connected</span>{/if}
          <div class="sub">{r.security} · {r.interface}</div>
          <div class="flex" style="margin-top: 4px">
            {#if r.auth !== "nopass" && r.key}
              <span class="mono" data-wifi-key={r.name}>{revealed[r.name] ? r.key : "•".repeat(Math.min(16, Math.max(8, r.key.length)))}</span>
              <button class="outline" onclick={() => (revealed[r.name] = !revealed[r.name])}>{revealed[r.name] ? "Hide" : "Show"}</button>
              <button class="outline" onclick={() => copyText(r.key, "Password copied")}>Copy password</button>
            {:else}
              <small>No password saved (open network)</small>
            {/if}
          </div>
        </div>
        <button class="outline" data-wifi-qr={r.name} onclick={() => showQr(r)}>QR code</button>
      </div>
    {:else}
      {#if !loading && !error}<small>No saved Wi-Fi networks found.</small>{/if}
    {/each}
  </section>

  {#if qrFor && qrSvg}
    <section class="panel stack" id="wifi-qr-panel">
      <div class="between">
        <div>
          <b>{qrFor.ssid}</b>
          <div class="sub">Scan with a phone camera (Android 10+, iOS 11+) to join this network.</div>
        </div>
        <div class="flex">
          <button class="outline" onclick={downloadQr}>Save .svg</button>
          <button class="outline" onclick={copyQrText}>Copy QR text</button>
          <button class="outline" onclick={() => (qrFor = null)}>Close</button>
        </div>
      </div>
      <div class="qr" title="Wi-Fi QR code">
        {@html qrSvg}
      </div>
      <small class="warn">This code contains the Wi-Fi password in plain text. Only show it to people you'd give the password to.</small>
    </section>
  {/if}
  <small>Saved networks and their passwords come straight from Windows (WLAN profiles on this PC). Nothing is sent anywhere.</small>
</div>

<style>
  .qr :global(svg) {
    display: block;
    width: 240px;
    height: 240px;
    background: #fff;
    border-radius: var(--r);
  }
</style>
