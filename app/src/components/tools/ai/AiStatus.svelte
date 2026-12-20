<script lang="ts">
  import Icon from "../../Icon.svelte";
  import { LOCAL_SERVERS, hostOf, resolveCloud, type AiError, type AiTask } from "../../../lib/ai";
  import { openUrl } from "../../../lib/backend";
  import { nav, settings, toolNet } from "../../../lib/state.svelte";

  let { task, error = null, onrecheck }: { task: AiTask; error?: AiError | null; onrecheck?: () => void } = $props();

  const engine = $derived(settings.ai.engines[task] === "cloud" ? "cloud" : "llm");
  const net = $derived(toolNet({ network: "optional", aiTask: task }));
  const where = $derived(
    engine === "cloud"
      ? `${resolveCloud(settings.ai).name} · ${(settings.ai.cloud.provider !== "custom" && settings.ai.cloud.model) || resolveCloud(settings.ai).model || "no model chosen"}`
      : settings.ai.llm.baseUrl
        ? `${hostOf(settings.ai.llm.baseUrl)} · ${settings.ai.llm.model || "no model chosen"}`
        : "no LLM server set up yet",
  );
  const help = $derived(!!error && engine === "llm" && (error.code === "noserver" || error.code === "unreachable" || !settings.ai.llm.baseUrl));
</script>

<div class="aistat" data-engine={engine}>
  <div class="flex between">
    <span class="flex"><Icon name="sparkle" /><b>{engine === "cloud" ? "Cloud" : "Local LLM server"}</b><span class="mono">{where}</span></span>
    <button class="outline" onclick={() => (nav.view = "settings")}><Icon name="Settings" />Settings → AI</button>
  </div>
  {#if net.network !== "none"}<small class="warn" data-sent>{net.note}</small>{/if}
  {#if error}
    <div class="err" role="alert" data-ai-error={error.code}>{error.message}</div>
    {#if help}
      <div class="how">
        <small>No server is running or it can't be reached. Start one, then press “Check again”:</small>
        <ul>
          {#each LOCAL_SERVERS.slice(0, 3) as s (s.name)}
            <li><button class="link" onclick={() => openUrl(s.start)}>{s.name}</button> <small>{s.how}</small></li>
          {/each}
        </ul>
        <div class="flex"><button onclick={onrecheck}>Check again</button><button class="outline" onclick={() => (nav.view = "settings")}>Find local servers…</button></div>
      </div>
    {/if}
  {/if}
</div>

<style>
  .aistat { display: grid; gap: var(--s); background: var(--panel); border: 1px solid var(--edge); border-radius: var(--r); padding: var(--m); }
  .aistat .flex { flex-wrap: wrap; gap: var(--s); }
  .how { display: grid; gap: var(--s); }
  .how ul { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
  .link { background: none; border: 0; padding: 0; color: var(--sky); text-decoration: underline; cursor: pointer; font: inherit; }
</style>
