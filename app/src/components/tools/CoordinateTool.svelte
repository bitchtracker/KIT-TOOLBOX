<script lang="ts">
  import L from "leaflet";
  import "leaflet/dist/leaflet.css";
  import Icon from "../Icon.svelte";
  import ToolHeader from "../ToolHeader.svelte";
  import { copyText } from "../../lib/toolkit";
  import { toast } from "../../lib/state.svelte";

  const STORE = "kit.coords.v1";
  let mapEl: HTMLDivElement;
  let map: L.Map | null = null;
  let marker: L.CircleMarker | null = null;
  let pt = $state<{ lat: number; lon: number } | null>(null);
  let address = $state("");
  let query = $state("");
  let results = $state<{ display_name: string; lat: string; lon: string }[]>([]);
  let manual = $state("");
  let lastReq = 0;

  function savedView() {
    try {
      const v = JSON.parse(localStorage.getItem(STORE) ?? "null");
      if (v && Number.isFinite(v.lat) && Number.isFinite(v.lon) && Number.isFinite(v.z)) return v as { lat: number; lon: number; z: number };
    } catch {}
    return { lat: 51.1657, lon: 10.4515, z: 6 };
  }

  $effect(() => {
    const saved = savedView();
    map = L.map(mapEl, { zoomControl: true, attributionControl: true }).setView([saved.lat, saved.lon], saved.z);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
    map.on("click", (e: L.LeafletMouseEvent) => set(e.latlng.lat, e.latlng.lng, false));
    map.on("moveend", () => { const c = map!.getCenter(); localStorage.setItem(STORE, JSON.stringify({ lat: c.lat, lon: c.lng, z: map!.getZoom() })); });
    setTimeout(() => map?.invalidateSize(), 50);
    return () => { map?.remove(); map = null; };
  });

  async function nominatim(path: string) {
    // public OSM geocoder: max 1 request per second
    const wait = 1100 - (Date.now() - lastReq);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastReq = Date.now();
    const r = await fetch(`https://nominatim.openstreetmap.org/${path}&format=json&accept-language=${navigator.language}`);
    if (!r.ok) throw new Error(`Search failed (${r.status})`);
    return r.json();
  }
  async function set(lat: number, lon: number, fly = true) {
    lat = Math.max(-90, Math.min(90, lat));
    lon = ((((lon + 180) % 360) + 360) % 360) - 180;
    pt = { lat, lon };
    if (!marker) marker = L.circleMarker([lat, lon], { radius: 8, color: "#fff", weight: 2, fillColor: "#3fb68b", fillOpacity: 1 }).addTo(map!);
    else marker.setLatLng([lat, lon]);
    if (fly) map?.setView([lat, lon], Math.max(map.getZoom(), 15));
    address = "…";
    try {
      const r = await nominatim(`reverse?lat=${lat}&lon=${lon}&zoom=18`);
      address = r.display_name ?? "";
    } catch {
      address = "";
    }
  }
  async function search() {
    if (!query.trim()) return;
    try {
      results = await nominatim(`search?q=${encodeURIComponent(query)}&limit=6`);
      if (!results.length) toast("Nothing found");
      else if (results.length === 1) pick(results[0]);
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e));
    }
  }
  function pick(r: { lat: string; lon: string }) {
    results = [];
    set(Number(r.lat), Number(r.lon));
  }
  /** Parse "52.52, 13.405", "52°31'12\"N 13°24'18\"E" or similar. */
  function parseCoords(t: string): [number, number] | null {
    const dms = [...t.matchAll(/(-?\d+(?:[.,]\d+)?)\s*°\s*(?:(\d+(?:[.,]\d+)?)\s*['′]\s*)?(?:(\d+(?:[.,]\d+)?)\s*["″]\s*)?([NSEWOnsewo])?/g)];
    if (dms.length === 2) {
      const v = dms.map((m) => {
        const n = (Number(m[1].replace(",", ".")) || 0) + (Number(m[2]?.replace(",", ".")) || 0) / 60 + (Number(m[3]?.replace(",", ".")) || 0) / 3600;
        return /[SWsw]/.test(m[4] ?? "") ? -n : n;
      });
      return [v[0], v[1]];
    }
    const m = t.match(/(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  }
  function goManual() {
    const c = parseCoords(manual);
    if (!c || Math.abs(c[0]) > 90 || Math.abs(c[1]) > 180) return toast("Couldn't read those coordinates.");
    set(c[0], c[1]);
  }
  const dms = (v: number, pos: string, neg: string) => {
    const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60), s = ((a - d) * 60 - m) * 60;
    return `${d}°${String(m).padStart(2, "0")}′${s.toFixed(1).padStart(4, "0")}″${v >= 0 ? pos : neg}`;
  };
  const formats = $derived(
    pt
      ? [
          ["Decimal", `${pt.lat.toFixed(6)}, ${pt.lon.toFixed(6)}`],
          ["DMS", `${dms(pt.lat, "N", "S")} ${dms(pt.lon, "E", "W")}`],
          ["geo: URI", `geo:${pt.lat.toFixed(6)},${pt.lon.toFixed(6)}`],
          ["OpenStreetMap", `https://www.openstreetmap.org/?mlat=${pt.lat.toFixed(6)}&mlon=${pt.lon.toFixed(6)}#map=17/${pt.lat.toFixed(6)}/${pt.lon.toFixed(6)}`],
          ["Google Maps", `https://www.google.com/maps?q=${pt.lat.toFixed(6)},${pt.lon.toFixed(6)}`],
        ]
      : [],
  );
</script>

<ToolHeader />
<div class="pad ttool">
  <div class="bar">
    <div class="flex grow">
      <div class="field grow" style="max-width: 420px"><input bind:value={query} placeholder="Search a place or address" onkeydown={(e) => e.key === "Enter" && search()} /></div>
      <button onclick={search}><Icon name="search" />Search</button>
    </div>
    <div class="flex">
      <div class="field" style="width: 240px"><input id="geo-manual" bind:value={manual} placeholder="52.5200, 13.4050 or 52°31′N 13°24′E" onkeydown={(e) => e.key === "Enter" && goManual()} /></div>
      <button onclick={goManual}>Go</button>
    </div>
  </div>
  {#if results.length > 1}
    <div class="panel">{#each results as r}<button class="res" onclick={() => pick(r)}>{r.display_name}</button>{/each}</div>
  {/if}
  <div class="cols">
    <div class="map" bind:this={mapEl}></div>
    <aside class="panel side">
      {#if pt}
        {#each formats as [k, v]}
          <div class="row"><small>{k}</small><div class="flex"><span class="mono cut grow" data-geo={k}>{v}</span><button class="icon" aria-label={`Copy ${k}`} onclick={() => copyText(v, `${k} copied`)}><Icon name="copy" /></button></div></div>
        {/each}
        {#if address}<div class="row"><small>Address</small><span>{address}</span></div>{/if}
      {:else}
        <small>Click on the map to get the coordinates of any point. Map data and search come from OpenStreetMap (needs internet).</small>
      {/if}
    </aside>
  </div>
</div>

<style>
  .cols { display: flex; gap: var(--l); flex: 1; min-height: 380px; }
  .map { flex: 1; border-radius: var(--r); overflow: hidden; border: 1px solid var(--edge); min-height: 380px; }
  .side { width: 320px; flex: none; gap: var(--m); align-self: flex-start; overflow: hidden; }
  .row, .row .flex { min-width: 0; }
  .row { display: grid; gap: 2px; }
  .res { display: block; width: 100%; text-align: left; height: auto; padding: 6px 8px; white-space: normal; }
  :global(.leaflet-container) { font: inherit; background: #ddd; }
</style>
