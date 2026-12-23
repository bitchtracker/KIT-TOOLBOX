<script lang="ts">
  import { open } from "@tauri-apps/plugin-dialog";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { baseName, extOf, openWebUrl, readFile, stemOf } from "../../lib/backend";
  import { loadImagePath } from "../../lib/imaging";
  import { openTool, toast } from "../../lib/state.svelte";
  import { copyText, onDrop, saveAndShow } from "../../lib/toolkit";
  import * as X from "../../lib/exifview";

  // Basic exifr-based viewer: used by the metadata tool as a read-only fallback when ExifTool can't run.
  let { notice = "" }: { notice?: string } = $props();

  let path = $state("");
  let groups = $state.raw<X.MetaGroups>({});
  let preview = $state(""); // blob URL
  let dims = $state<{ width: number; height: number } | null>(null);
  let noPreview = $state(false);
  let loading = $state(false);
  let error = $state("");
  let query = $state("");
  let seq = 0;

  let exifrMod: X.ExifrLike | null = null;
  async function getExifr(): Promise<X.ExifrLike> {
    if (!exifrMod) {
      const m: any = await import("exifr"); // lazy: keeps exifr out of the main bundle
      exifrMod = (m.default ?? m) as X.ExifrLike;
    }
    return exifrMod;
  }

  function setPreview(url: string) {
    if (preview) URL.revokeObjectURL(preview);
    preview = url;
  }
  $effect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  });

  async function loadPath(p: string | undefined) {
    if (!p) return;
    if (!X.IMAGE_EXTS.includes(extOf(p))) {
      error = `${baseName(p)} is not a supported image (${X.IMAGE_EXTS.join(", ")}).`;
      return;
    }
    const my = ++seq;
    loading = true;
    error = "";
    query = "";
    try {
      const [exifr, bytes] = await Promise.all([getExifr(), readFile(p)]);
      let g: X.MetaGroups = {};
      try {
        g = await X.parseMetadata(exifr, bytes);
      } catch (e) {
        // Damaged / unusual files: still show the preview, explain the missing metadata
        error = `The metadata could not be read: ${e instanceof Error ? e.message : e}`;
      }
      if (my !== seq) return;
      path = p;
      groups = g;
      setPreview("");
      dims = null;
      noPreview = false;
      loadPreview(p, my);
    } catch (e) {
      if (my === seq) error = String(e instanceof Error ? e.message : e);
    } finally {
      if (my === seq) loading = false;
    }
  }

  async function loadPreview(p: string, my: number) {
    try {
      const img = await loadImagePath(p);
      if (my !== seq) return URL.revokeObjectURL(img.src);
      setPreview(img.src);
      dims = { width: img.naturalWidth, height: img.naturalHeight };
    } catch {
      if (my === seq) noPreview = true; // e.g. HEIC without a decoder
    }
  }

  async function browse() {
    const sel = await open({ multiple: false, filters: [{ name: "Images", extensions: X.IMAGE_EXTS }] });
    if (typeof sel === "string") loadPath(sel);
  }
  $effect(() => onDrop((p) => loadPath(p[0])));

  const summary = $derived(X.buildSummary(groups, dims));
  const gps = $derived(X.gpsInfo(groups));
  const findings = $derived(X.privacyFindings(groups));
  const names = $derived(X.orderedGroups(groups));
  const rowsByGroup = $derived(Object.fromEntries(names.map((g) => [g, X.filterRows(X.groupRows(groups, g), query)])));
  const shownSummary = $derived(query.trim() ? summary.filter((r) => `${r.label} ${r.key} ${r.value}`.toLowerCase().includes(query.trim().toLowerCase())) : summary);
  const total = $derived(names.reduce((n, g) => n + Object.keys(groups[g] ?? {}).length, 0));
  const matches = $derived(names.reduce((n, g) => n + (rowsByGroup[g]?.length ?? 0), 0));

  function openMap() {
    if (gps) openWebUrl(gps.url).catch((e) => toast(String(e)));
  }
  const fileName = $derived(path ? baseName(path) : "");
  const exportJson = () => saveAndShow(`${stemOf(fileName)} metadata.json`, X.metadataToJson(fileName, groups, summary));
  const exportText = () => copyText(X.metadataToText(fileName, groups, summary), "Metadata copied as text");
</script>

<ToolHeader />
<div class="pad ttool" id="exif-root">
  {#if notice}<p class="notice" id="exif-fallback">{notice}</p>{/if}
  {#if path}
    <div class="bar">
      <div class="flex">
        <button onclick={browse}><Icon name="open" />Open…</button>
        <span class="cut mono" title={path} id="exif-file">{fileName}</span>
      </div>
      <div class="flex">
        <input class="search" type="search" placeholder="Filter tags…" bind:value={query} id="exif-filter" aria-label="Filter tags" />
        <button disabled={!total} onclick={exportText} id="exif-copy"><Icon name="copy" />Copy as text</button>
        <button class="primary" disabled={!total} onclick={exportJson} id="exif-json">Save .json</button>
      </div>
    </div>
    {#if error}<p class="err" id="exif-error">✗ {error}</p>{/if}
    {#if findings.length}
      <div class="privacy" id="exif-privacy">
        <Icon name="shield" />
        <span class="grow">{X.privacyMessage(findings)} Remove it before sharing the photo publicly.</span>
        <button onclick={() => openTool("remove-metadata")} id="exif-remove">Bulk remove metadata…</button>
      </div>
    {/if}
    <div class="exif-top">
      <div class="preview">
        {#if preview}
          <img src={preview} alt="Preview of {fileName}" />
        {:else if noPreview}
          <small>No preview for this format</small>
        {:else}
          <small>Loading preview…</small>
        {/if}
      </div>
      <div class="panel summary">
        <h2>Summary</h2>
        {#if shownSummary.length}
          <table class="data" id="exif-summary">
            <tbody>
              {#each shownSummary as r (r.key)}
                <tr><th scope="row">{r.label}</th><td data-key={r.key}>{r.value}</td></tr>
              {/each}
            </tbody>
          </table>
        {:else}
          <small>{total ? "No summary fields match the filter." : "This image has no camera metadata."}</small>
        {/if}
      </div>
    </div>
    {#if gps}
      <div class="panel" id="exif-gps">
        <div class="between"><h2>Location (GPS)</h2><button onclick={openMap} id="exif-map"><Icon name="globe" />Open in OpenStreetMap</button></div>
        <table class="data">
          <tbody>
            <tr><th scope="row">Latitude</th><td data-key="Latitude" class="mono">{gps.lat} <small>({gps.latText})</small></td></tr>
            <tr><th scope="row">Longitude</th><td data-key="Longitude" class="mono">{gps.lon} <small>({gps.lonText})</small></td></tr>
            {#if gps.alt !== null}<tr><th scope="row">Altitude</th><td data-key="Altitude" class="mono">{X.roundNum(gps.alt, 1)} m</td></tr>{/if}
          </tbody>
        </table>
      </div>
    {/if}
    {#if total}
      <small id="exif-count">{query.trim() ? `${matches} of ${total} tags match` : `${total} tags in ${names.length} groups`}</small>
      {#each names as g (g)}
        {#if rowsByGroup[g]?.length}
          <details class="panel raw" open={query.trim() ? true : undefined} data-group={g}>
            <summary><b>{X.GROUP_LABELS[g] ?? g}</b> <small>{rowsByGroup[g].length}</small></summary>
            <table class="data">
              <tbody>
                {#each rowsByGroup[g] as r (r.key)}
                  <tr><th scope="row" class="mono">{r.key}</th><td class="mono" data-tag={`${g}.${r.key}`}>{r.value}</td></tr>
                {/each}
              </tbody>
            </table>
          </details>
        {/if}
      {/each}
    {:else if !loading}
      <small>No EXIF, GPS, IPTC, XMP or ICC metadata found in this file.</small>
    {/if}
  {:else}
    <button class="drop" onclick={browse} id="exif-drop"><Icon name="up" />Drop an image here or Open…<small>Camera, lens, date, GPS location and all EXIF / IPTC / XMP / ICC tags. JPG, PNG, WebP, TIFF, HEIC, AVIF.</small></button>
    {#if loading}<small>Reading metadata…</small>{/if}
    {#if error}<p class="err" id="exif-error">✗ {error}</p>{/if}
  {/if}
</div>

<style>
  .exif-top { display: grid; grid-template-columns: minmax(160px, 260px) minmax(0, 1fr); gap: var(--m); align-items: start; }
  .preview { background: var(--rail); border: 1px solid var(--line); border-radius: var(--lg); min-height: 160px; display: flex; align-items: center; justify-content: center; padding: var(--s); overflow: hidden; }
  .preview img { max-width: 100%; max-height: 300px; object-fit: contain; border-radius: var(--r); }
  .preview small { color: var(--muted); }
  .summary h2, #exif-gps h2 { margin: 0 0 var(--s); }
  th[scope="row"] { width: 190px; color: var(--muted); font-weight: 500; text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; position: static; background: none; word-break: break-all; }
  .raw { padding: var(--m) var(--l); }
  .raw summary { display: flex; gap: var(--s); align-items: baseline; }
  .raw summary b { color: var(--heading); font-weight: 500; }
  .raw table { margin-top: var(--s); }
  .privacy { display: flex; gap: var(--m); align-items: center; padding: var(--s) var(--m); border: 1px solid color-mix(in srgb, var(--sand) 45%, transparent); background: color-mix(in srgb, var(--sand) 10%, transparent); border-radius: var(--r); color: var(--sand); }
  .search { width: 200px; height: 34px; padding: 0 var(--m); border: 1px solid var(--edge); border-radius: var(--r); background: var(--rail); }
  .search:focus-visible { outline: none; border-color: var(--accent); }
  .notice { color: var(--sand); font-size: var(--sm); }
  @media (max-width: 760px) { .exif-top { grid-template-columns: 1fr; } }
</style>
