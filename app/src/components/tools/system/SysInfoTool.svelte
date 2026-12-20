<script lang="ts">
  import { untrack } from "svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import { settings, saveSettings, toast } from "../../../lib/state.svelte";
  import { copyText, saveAndShow } from "../../../lib/toolkit";
  import { htmlToPdf, makeOutputDir, recycle, reveal, uniquePath, writeText } from "../../../lib/backend";
  import { sysinfoSection } from "../../../lib/system";
  import { SECTIONS, NEEDS_ADMIN, buildReport, buildSection, redactEntries, reportSupport, type Entry, type ExportFormat, type SectionId } from "../../../lib/sysinfo";

  const saved = (settings.toolOptions["system-info"] ?? {}) as { privacy?: boolean; runtimes?: boolean };
  let privacy = $state(saved.privacy ?? true);
  let runtimes = $state(saved.runtimes ?? false);

  const visible = (runtimes_: boolean) => SECTIONS.filter((s) => !s.optional || runtimes_);
  let entries = $state<Entry[]>(SECTIONS.map((s) => ({ id: s.id, title: s.title })));
  let loading = $state<Record<string, boolean>>({});
  /** whether the network section was read with IP addresses */
  let netIps = false;
  let run = 0;
  let busyExport = $state(false);

  $effect(() => {
    const opts = { privacy, runtimes };
    untrack(() => {
      settings.toolOptions["system-info"] = opts;
      saveSettings();
    });
  });

  function setEntry(e: Entry) {
    const i = entries.findIndex((x) => x.id === e.id);
    if (i >= 0) entries[i] = e;
  }

  async function loadOne(id: SectionId, ips: boolean, gen: number) {
    const def = SECTIONS.find((s) => s.id === id)!;
    loading[id] = true;
    try {
      const raw = await sysinfoSection(id, ips);
      if (gen !== run) return;
      setEntry({ id, title: def.title, section: buildSection(id, raw) });
      if (id === "network") netIps = ips;
    } catch (e) {
      if (gen !== run) return;
      setEntry({ id, title: def.title, error: String(e) });
    } finally {
      if (gen === run) loading[id] = false;
    }
  }

  /** Reload every shown section; they run independently and appear as each finishes. */
  function refresh() {
    const gen = ++run;
    const ips = !privacy;
    for (const s of SECTIONS) {
      if (s.optional && !runtimes) {
        setEntry({ id: s.id, title: s.title });
        loading[s.id] = false;
      } else {
        setEntry({ id: s.id, title: s.title });
        loadOne(s.id, ips, gen);
      }
    }
  }
  $effect(() => {
    untrack(refresh);
    return () => run++;
  });

  function setPrivacy() {
    privacy = !privacy;
    // IP addresses are only read while privacy is off
    if (!privacy && !netIps) loadOne("network", true, run);
  }
  function setRuntimes() {
    runtimes = !runtimes;
    if (runtimes) loadOne("runtimes", !privacy, run);
  }

  const shown = $derived(visible(runtimes).map((s) => entries.find((e) => e.id === s.id)!));
  const view = $derived(redactEntries(shown, privacy));
  const ready = $derived(view.filter((e) => e.section || e.error));
  const anyLoading = $derived(Object.values(loading).some(Boolean));
  const meta = () => ({ generated: new Date().toISOString().slice(0, 16).replace("T", " "), privacy });
  const stamp = () => new Date().toISOString().slice(0, 10);
  const errText = (e: string) => (e === NEEDS_ADMIN ? "Needs administrator rights" : e);

  async function exportAs(fmt: ExportFormat) {
    await saveAndShow(`System info ${stamp()}.${fmt}`, buildReport(fmt, ready, meta()));
  }
  async function exportPdf() {
    if (busyExport) return;
    busyExport = true;
    let tmp = "";
    try {
      const dir = await makeOutputDir(settings.outputRoot);
      tmp = await uniquePath(dir, `System info ${stamp()} (print).html`);
      await writeText(tmp, buildReport("html", ready, meta()));
      const out = await uniquePath(dir, `System info ${stamp()}.pdf`);
      await htmlToPdf(tmp, out, { paper: "a4", landscape: false, backgrounds: true, margin: 0.5, wait_ms: 500 });
      toast(`Saved ${out.split("\\").pop()}`);
      reveal(out).catch(() => {});
    } catch (e) {
      toast(String(e));
    } finally {
      if (tmp) recycle([tmp]).catch(() => {});
      busyExport = false;
    }
  }
</script>

<ToolHeader />
<div class="pad ttool">
  <section class="panel stack">
    <div class="line between" style="flex-wrap: wrap; gap: var(--m)">
      <div class="line" style="flex-wrap: wrap; gap: var(--m)">
        <label class="flex"><button role="switch" class="switch" id="si-privacy" aria-label="Hide private details" aria-checked={privacy} onclick={setPrivacy}></button> Hide private details</label>
        <label class="flex"><button role="switch" class="switch" id="si-runtimes" aria-label="Include runtimes" aria-checked={runtimes} onclick={setRuntimes}></button> Include .NET &amp; VC++ runtimes</label>
      </div>
      <button class="primary" id="si-refresh" onclick={refresh} disabled={anyLoading}>{anyLoading ? "Reading…" : "Refresh"}</button>
    </div>
    <small>{privacy ? "Serial numbers, computer name, user name, MAC and IP addresses are hidden here and in every export (IP addresses aren't even read)." : "Private details are shown and will be included in exports. Turn the switch on before sharing a report."}</small>
    <div class="line" style="flex-wrap: wrap; gap: var(--m)">
      <button class="primary" id="si-copy" disabled={!ready.length} onclick={() => copyText(reportSupport(ready, meta()), "Copied for your support ticket")}>Copy for support ticket</button>
      <button class="outline" id="si-txt" disabled={!ready.length} onclick={() => exportAs("txt")}>Save TXT</button>
      <button class="outline" id="si-md" disabled={!ready.length} onclick={() => exportAs("md")}>Save Markdown</button>
      <button class="outline" id="si-json" disabled={!ready.length} onclick={() => exportAs("json")}>Save JSON</button>
      <button class="outline" id="si-html" disabled={!ready.length} onclick={() => exportAs("html")}>Save HTML</button>
      <button class="outline" id="si-pdf" disabled={!ready.length || busyExport} onclick={exportPdf}>{busyExport ? "Rendering…" : "Save PDF"}</button>
    </div>
    {#if anyLoading}<small>Sections appear as they finish; slower ones (TPM, drive health) can take a few seconds.</small>{/if}
  </section>

  {#each view as e (e.id)}
    <section class="panel stack si-sec" data-section={e.id}>
      <div class="line between">
        <h3 style="margin: 0">{e.title}</h3>
        {#if loading[e.id]}<small class="si-load">Reading…</small>{/if}
      </div>
      {#if e.section}
        {#if e.section.summary}<p class="si-sum">{e.section.summary}</p>{/if}
        {#if e.section.fields.length}
          <table class="si">
            <tbody>
              {#each e.section.fields as f, i (f.label + "#" + i)}
                <tr><th>{f.label}</th><td class="mono">{f.value}</td></tr>
              {/each}
            </tbody>
          </table>
        {/if}
        {#each e.section.groups as g, gi (g.title + "#" + gi)}
          <div class="stack">
            <b>{g.title}</b>
            <table class="si">
              <tbody>
                {#each g.fields as f, i (f.label + "#" + i)}
                  <tr><th>{f.label}</th><td class="mono">{f.value}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/each}
        {#each e.section.notes as n, i (i)}<small>{n}</small>{/each}
      {:else if e.error}
        <p class="err" data-error={e.id}>{errText(e.error)}</p>
      {:else if loading[e.id]}
        <small>Reading…</small>
      {:else}
        <small>Not loaded.</small>
      {/if}
    </section>
  {/each}
  <small>Everything is read locally from Windows; nothing is sent anywhere. Save PDF renders the HTML report with the built-in web view.</small>
</div>

<style>
  .si { border-collapse: collapse; width: 100%; font-size: 0.92em; }
  .si th { text-align: left; font-weight: 500; color: var(--dim, inherit); opacity: 0.8; padding: 3px 12px 3px 0; width: 220px; vertical-align: top; white-space: nowrap; }
  .si td { padding: 3px 0; word-break: break-word; }
  .si-sum { margin: 0; font-weight: 600; }
  /* Green buttons: black text, also while disabled (dimmed via the background instead of opacity, which grayed the label). */
  .ttool :global(button.primary) { color: #000; }
  .ttool :global(button.primary:hover:not(:disabled)) { color: #000; }
  .ttool :global(button.primary:disabled) { opacity: 1; color: #000; background: color-mix(in srgb, var(--accent) 55%, var(--panel)); }
</style>
