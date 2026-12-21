<script lang="ts">
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import { invoke } from "@tauri-apps/api/core";
  import Setup from "./components/Setup.svelte";
  import { needsSetup } from "./lib/setup";
  import TitleBar from "./components/TitleBar.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import Home from "./components/Home.svelte";
  import FileTool from "./components/FileTool.svelte";
  import Settings from "./components/Settings.svelte";
  import Keybinds from "./components/Keybinds.svelte";
  import Palette from "./components/Palette.svelte";
  import JobsDrawer from "./components/JobsDrawer.svelte";
  import ModelDialog from "./components/ModelDialog.svelte";
  import EngineDialog from "./components/EngineDialog.svelte";
  import McpPrompt from "./components/McpPrompt.svelte";
  import { initMcp } from "./lib/mcp/runtime.svelte";
  import Notifications from "./components/Notifications.svelte";
  import { expandPaths } from "./lib/backend";
  import { applyServers } from "./lib/aiclient.svelte";
  import { startRenewal } from "./lib/oauthrun.svelte";
  import { addFiles, nav, settings, ui } from "./lib/state.svelte";
  import { toolById } from "./lib/tools";
  import { installAutoTitles } from "./lib/tooltips";
  import { hit } from "./lib/keys.svelte";

  const tool = $derived(nav.view === "tool" ? toolById(nav.toolId) : undefined);

  $effect(() => {
    void applyServers();
    startRenewal();
    void initMcp();
  });

  $effect(() => installAutoTitles());

  // First start, or the first start after an update that has new questions. Test runs start Kit with KIT_NO_SETUP=1.
  $effect(() => {
    if (!needsSetup(settings.setupVersion)) return;
    void invoke<boolean>("setup_suppressed").then((off) => {
      if (!off && needsSetup(settings.setupVersion)) ui.setup = true;
    });
  });

  $effect(() => {
    const un = getCurrentWebview().onDragDropEvent(async (e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") ui.dragging = true;
      else if (p.type === "leave") ui.dragging = false;
      else if (p.type === "drop") {
        ui.dragging = false;
        if (ui.palette || ui.jobs || !p.paths.length) return;
        const cur = nav.view === "tool" ? toolById(nav.toolId) : undefined;
        if (cur?.kind === "custom" && cur.acceptsDrop) {
          window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: p.paths } }));
          return;
        }
        const entries = await expandPaths(p.paths);
        if (!entries.length) return;
        const t = nav.view === "tool" ? toolById(nav.toolId) : undefined;
        if (t?.kind === "file") {
          addFiles(t, entries);
        } else {
          ui.dropped = entries;
          nav.view = "home";
          nav.cat = "All";
          nav.query = "";
        }
      }
    });
    return () => {
      un.then((f) => f());
    };
  });

  function onKey(e: KeyboardEvent) {
    if (hit(e, "app.palette")) {
      e.preventDefault();
      ui.palette = true;
    } else if (hit(e, "app.back") && !ui.palette && !ui.jobs) {
      const el = document.activeElement as HTMLElement | null;
      if (el?.tagName === "TEXTAREA") return;
      if (nav.view !== "home") nav.view = "home";
      else if (ui.dropped.length) ui.dropped = [];
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<TitleBar />
<div id="app">
  <Sidebar />
  <main>
    {#if nav.view === "settings"}
      <Settings />
    {:else if nav.view === "keybinds"}
      <Keybinds />
    {:else if tool}
      {#key tool.id}
        {#if tool.kind === "file"}
          <FileTool {tool} />
        {:else if tool.component}
          <tool.component {tool} />
        {/if}
      {/key}
    {:else}
      <Home />
    {/if}
  </main>
</div>
{#if ui.palette}<Palette />{/if}
{#if ui.jobs}<JobsDrawer />{/if}
{#if ui.setup}<Setup />{/if}
<ModelDialog />
<EngineDialog />
<McpPrompt />
<Notifications />
{#if ui.dragging}
  <div id="drag">{tool?.kind === "file" || tool?.acceptsDrop ? `Drop to add to ${tool.name}` : "Drop files to find matching tools"}</div>
{/if}
