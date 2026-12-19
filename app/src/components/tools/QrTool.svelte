<script lang="ts">
  import { open, save } from "@tauri-apps/plugin-dialog";
  import QRCode from "qrcode";
  import jsQR from "jsqr";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, readFile, writeFile, writeText, runCapture, tempDir, uniquePath, removeFile } from "../../lib/backend";
  import { toast } from "../../lib/state.svelte";

  let kind = $state<"text" | "wifi">("text");
  let text = $state("https://");
  let ssid = $state("");
  let pass = $state("");
  let sec = $state("WPA");
  let hidden = $state(false);
  let ec = $state<"L" | "M" | "Q" | "H">("M");
  let size = $state(512);
  let dark = $state(true);
  let svgStr = $state("");
  let readResult = $state("");
  let readName = $state("");

  const escWifi = (s: string) => s.replace(/([\\;,:"])/g, "\\$1");
  const payload = $derived(
    kind === "wifi" ? `WIFI:T:${sec === "none" ? "nopass" : sec};S:${escWifi(ssid)};${sec === "none" ? "" : `P:${escWifi(pass)};`}${hidden ? "H:true;" : ""};` : text,
  );

  $effect(() => {
    const p = payload;
    if (!p) { svgStr = ""; return; }
    QRCode.toString(p, { type: "svg", errorCorrectionLevel: ec, margin: 2, color: { dark: dark ? "#000000" : "#ffffff", light: dark ? "#ffffff" : "#000000" } })
      .then((s) => (svgStr = s))
      .catch(() => (svgStr = ""));
  });

  async function savePng() {
    const p = await save({ defaultPath: "qr-code.png", filters: [{ name: "PNG", extensions: ["png"] }] });
    if (!p) return;
    const url = await QRCode.toDataURL(payload, { errorCorrectionLevel: ec, margin: 2, width: Number(size) || 512, color: { dark: dark ? "#000000" : "#ffffff", light: dark ? "#ffffff" : "#000000" } });
    const bin = atob(url.split(",")[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await writeFile(p, bytes);
    toast("Saved");
  }
  async function saveSvg() {
    const p = await save({ defaultPath: "qr-code.svg", filters: [{ name: "SVG", extensions: ["svg"] }] });
    if (p) { await writeText(p, svgStr); toast("Saved"); }
  }

  async function readQr() {
    const p = await open({ filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif", "avif", "tif", "tiff"] }] });
    if (typeof p !== "string") return;
    readName = baseName(p);
    readResult = "Reading…";
    // Normalise through ffmpeg so HEIC/TIFF/rotated photos work, and keep the size sane.
    const tmp = await uniquePath(await tempDir(), "qr-read.png");
    try {
      const r = await runCapture("ffmpeg", ["-hide_banner", "-y", "-i", p, "-vf", "scale='min(2000,iw)':-1", "-frames:v", "1", "-update", "1", tmp]);
      if (r.code !== 0) { readResult = "Could not open this image."; return; }
      const bytes = await readFile(tmp);
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(bmp.width, bmp.height);
      const c = canvas.getContext("2d")!;
      c.drawImage(bmp, 0, 0);
      const data = c.getImageData(0, 0, bmp.width, bmp.height);
      const code = jsQR(data.data, data.width, data.height, { inversionAttempts: "attemptBoth" });
      readResult = code ? code.data : "No QR code found in this image.";
    } catch {
      readResult = "Could not read this image.";
    } finally {
      await removeFile(tmp).catch(() => {});
    }
  }
  async function copy(t: string) {
    await navigator.clipboard.writeText(t);
    toast("Copied to clipboard");
  }
</script>

<ToolHeader />
<div class="scroll pad">
  <div class="work">
    <section class="stack">
      <div class="seg kind">
        <button class:on={kind === "text"} onclick={() => (kind = "text")}>Link or text</button>
        <button class:on={kind === "wifi"} onclick={() => (kind = "wifi")}>Wi-Fi</button>
      </div>
      {#if kind === "text"}
        <textarea class="txt" bind:value={text} spellcheck="false" placeholder="https://example.com"></textarea>
      {:else}
        <label>Network name (SSID)<div class="field"><input bind:value={ssid} /></div></label>
        <label>Security
          <select bind:value={sec}><option value="WPA">WPA / WPA2 / WPA3</option><option value="WEP">WEP</option><option value="none">None (open)</option></select>
        </label>
        {#if sec !== "none"}<label>Password<div class="field"><input bind:value={pass} type="text" autocomplete="off" spellcheck="false" /></div></label>{/if}
        <div class="between">Hidden network <button role="switch" aria-label="Hidden network" aria-checked={hidden} class="switch" onclick={() => (hidden = !hidden)}></button></div>
      {/if}
      <div class="panel stack">
        <h2>Read a QR code</h2>
        <div class="flex"><button class="outline" onclick={readQr}><Icon name="Images" />Choose image…</button>{#if readName}<small class="cut">{readName}</small>{/if}</div>
        {#if readResult}
          <div class="between res"><span class="mono grow">{readResult}</span><button onclick={() => copy(readResult)}><Icon name="copy" />Copy</button></div>
        {/if}
      </div>
    </section>
    <section class="panel options">
      <div class="qr">{#if svgStr}{@html svgStr}{:else}<small>Enter something to encode</small>{/if}</div>
      <label>Error correction
        <select bind:value={ec}><option value="L">Low (7 %)</option><option value="M">Medium (15 %)</option><option value="Q">Quartile (25 %)</option><option value="H">High (30 %)</option></select>
      </label>
      <label>PNG size<div class="field small"><input type="number" min="64" max="4096" step="64" bind:value={size} /><small>px</small></div></label>
      <div class="between">Dark on light <button role="switch" aria-label="Dark on light" aria-checked={dark} class="switch" onclick={() => (dark = !dark)}></button></div>
      <div class="flex">
        <button class="primary grow" disabled={!svgStr} onclick={savePng}>Save PNG</button>
        <button class="outline" disabled={!svgStr} onclick={saveSvg}>SVG</button>
      </div>
    </section>
  </div>
</div>

<style>
  .kind { width: fit-content; }
  .kind button { padding: 0 var(--l); }
  .txt { min-height: 120px; }
  .qr { background: #fff; border-radius: var(--r); padding: var(--s); aspect-ratio: 1; display: grid; place-items: center; }
  .qr :global(svg) { width: 100%; height: 100%; }
  .qr small { color: #555; }
  .field.small { height: 36px; background: var(--base); }
  .mono { font-family: var(--mono); font-size: 13px; word-break: break-all; }
  .res { gap: var(--m); }
  label { display: grid; gap: var(--s); }
</style>
