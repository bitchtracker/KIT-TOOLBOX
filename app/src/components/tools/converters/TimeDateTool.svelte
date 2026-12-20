<script lang="ts">
  import { onMount, untrack } from "svelte";
  import ToolHeader from "../../ToolHeader.svelte";
  import Icon from "../../Icon.svelte";
  import ConvertTab from "./timedate/ConvertTab.svelte";
  import ClockTab from "./timedate/ClockTab.svelte";
  import PlannerTab from "./timedate/PlannerTab.svelte";
  import CalcTab from "./timedate/CalcTab.svelte";
  import InfoTab from "./timedate/InfoTab.svelte";
  import { loadOpts, type Opts, type Tab } from "./timedate/opts";
  import { openTool, saveSettings, settings } from "../../../lib/state.svelte";
  import { localZone } from "../../../lib/timedate";

  const TOOL = "time-date";
  const local = localZone();
  let opts = $state<Opts>(loadOpts(settings.toolOptions[TOOL]));
  let now = $state(Date.now());

  $effect(() => {
    const snap = $state.snapshot(opts);
    // Untracked: saveSettings() reads all settings, which must not make this effect depend on its own write.
    untrack(() => {
      settings.toolOptions[TOOL] = snap;
      saveSettings();
    });
  });

  onMount(() => {
    const t = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(t);
  });

  const TABS: [Tab, string][] = [["convert", "Convert"], ["clock", "World clock"], ["planner", "Meeting planner"], ["calc", "Calculate"], ["info", "Info"]];
</script>

<ToolHeader />
<div class="pad ttool td">
  <div class="bar">
    <div class="seg" id="td-tabs" role="tablist">
      {#each TABS as [id, name] (id)}
        <button role="tab" id={`td-tab-${id}`} aria-selected={opts.tab === id} class:on={opts.tab === id} onclick={() => (opts.tab = id)}>{name}</button>
      {/each}
    </div>
    <div class="flex">
      <div class="seg" id="td-fmt" role="group" aria-label="Clock format">
        <button class:on={!opts.h12} aria-pressed={!opts.h12} onclick={() => (opts.h12 = false)}>24 h</button>
        <button class:on={opts.h12} aria-pressed={opts.h12} onclick={() => (opts.h12 = true)}>12 h</button>
      </div>
      <button class="outline" id="td-open-ts" onclick={() => openTool("timestamp")} title="Unix timestamps live in the Timestamp Converter"><Icon name="open" />Timestamp Converter</button>
    </div>
  </div>

  {#if opts.tab === "convert"}
    <ConvertTab bind:opts {now} {local} />
  {:else if opts.tab === "clock"}
    <ClockTab bind:opts {now} {local} />
  {:else if opts.tab === "planner"}
    <PlannerTab bind:opts {now} {local} />
  {:else if opts.tab === "calc"}
    <CalcTab bind:opts {now} {local} />
  {:else}
    <InfoTab bind:opts {now} {local} />
  {/if}
</div>

<style>
  .td #td-tabs {
    min-width: 420px;
  }
  .td .seg button {
    padding: 0 16px;
    white-space: nowrap;
  }
</style>
