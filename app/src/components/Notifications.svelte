<script lang="ts">
  import Icon from "./Icon.svelte";
  import { dismissNote, notes, patchNote, type Note } from "../lib/notify.svelte";
  import { STEPS, stepLabel } from "../lib/engineupdate";
  import { fmtBytes } from "../lib/media";
  import { ui } from "../lib/state.svelte";

  // More than three at once: one box with a list, so the stack never grows over the page.
  const grouped = $derived(notes.length > 3);

  const pct = (n: Note) => (n.total && n.total > 0 ? Math.min(100, Math.round(((n.done ?? 0) / n.total) * 100)) : null);
  const speed = (n: Note) => (n.speed ? `${fmtBytes(n.speed)}/s` : "");
</script>

<div id="notifications" class:setup={ui.setup} aria-live="polite" aria-atomic="false">
  {#each grouped ? [] : notes as n (n.id)}
    {@render card(n)}
  {/each}
  {#if grouped}
    <div class="note group" id="note-group" role="group" aria-label="Notifications">
      <div class="head"><b>{notes.length} notifications</b></div>
      {#each notes as n (n.id)}
        <div class="mini" data-note-id={n.id} data-kind={n.kind}>
          <span class="grow cut">{n.title}</span>
          {#if n.kind === "progress"}<small>{stepLabel[n.step ?? ""] ?? ""}{pct(n) != null && n.step === "downloading" ? ` ${pct(n)}%` : ""}</small>{/if}
          {#each n.actions.slice(0, 2) as a (a.label)}<button class:primary={a.primary} onclick={a.run}>{a.label}</button>{/each}
          <button class="icon" aria-label="Dismiss" title="Dismiss" onclick={() => dismissNote(n.id)}><Icon name="x" size={14} /></button>
        </div>
      {/each}
    </div>
  {/if}
  {#if ui.toast}<div id="toast" class="note" role="status">{ui.toast}</div>{/if}
</div>

{#snippet card(n: Note)}
  <div class="note" class:failed={n.kind === "failed"} class:done={n.kind === "done"} data-note-id={n.id} data-kind={n.kind} role={n.kind === "failed" ? "alert" : "status"}>
    <div class="head">
      <span class="ico">{#if n.kind === "failed"}<Icon name="alert" size={16} />{:else if n.kind === "done"}<Icon name="check" size={16} />{:else}<Icon name="Download" size={16} />{/if}</span>
      <b class="grow">{n.title}</b>
      {#if n.kind !== "progress"}<button class="icon x" aria-label="Dismiss" title="Dismiss" onclick={() => dismissNote(n.id)}><Icon name="x" size={14} /></button>{/if}
    </div>
    {#if n.text}<small class="txt">{n.text}</small>{/if}
    {#if n.kind === "progress"}
      <div class="stepline"><span>{stepLabel[n.step ?? ""] ?? n.step}{#if n.step === "downloading"}{pct(n) != null ? ` ${pct(n)}%` : ""}{n.total ? ` · ${fmtBytes(n.done ?? 0)} of ${fmtBytes(n.total)}` : n.done ? ` · ${fmtBytes(n.done)}` : ""}{speed(n) ? ` · ${speed(n)}` : ""}{/if}</span>{#if (n.stepCount ?? STEPS.length) > 1}<small>Step {Math.min(n.stepIndex ?? 1, STEPS.length)} of {n.stepCount ?? STEPS.length}</small>{/if}</div>
      {#if n.step === "downloading" && pct(n) != null}
        <progress max="100" value={pct(n)} aria-label="Download progress"></progress>
      {:else}
        <div class="steps" role="progressbar" aria-valuemin="0" aria-valuemax={n.stepCount ?? STEPS.length} aria-valuenow={n.stepIndex ?? 1} aria-label="Update steps">
          {#each STEPS as _, i}<span class:on={i < (n.stepIndex ?? 1)} class:now={i === (n.stepIndex ?? 1) - 1}></span>{/each}
        </div>
      {/if}
    {/if}
    {#if n.kind === "failed" && n.details}
      {#if n.showDetails}<pre class="details">{n.details}</pre>{/if}
    {/if}
    {#if n.actions.length || (n.kind === "failed" && n.details)}
      <div class="acts">
        {#each n.actions as a (a.label)}<button class:primary={a.primary} class="act" onclick={a.run}>{a.label}</button>{/each}
        {#if n.kind === "failed" && n.details}<button class="act" onclick={() => patchNote(n.id, { showDetails: !n.showDetails })}>{n.showDetails ? "Hide details" : "Details"}</button>{/if}
      </div>
    {/if}
  </div>
{/snippet}

<style>
  /* Bottom-right, above the footer bar of the file tools (Start button), clear of the Jobs panel at the top right. */
  #notifications {
    position: fixed;
    right: var(--l);
    bottom: 76px;
    z-index: 60;
    display: grid;
    gap: var(--s);
    width: min(380px, calc(100vw - 2 * var(--l)));
    pointer-events: none;
  }
  /* While the first-run setup is open its Back / Next buttons sit where this box usually is: go to the top-right corner. */
  #notifications.setup {
    top: 50px;
    bottom: auto;
  }
  .note {
    pointer-events: auto;
    display: grid;
    gap: 6px;
    padding: var(--m) var(--l);
    background: var(--active);
    border: 1px solid var(--edge);
    border-radius: var(--r);
    box-shadow: var(--shadow);
  }
  .note.failed {
    border-color: color-mix(in srgb, var(--rose) 50%, var(--edge));
  }
  .note.done {
    border-color: color-mix(in srgb, var(--accent) 45%, var(--edge));
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--s);
  }
  .head b {
    font-weight: 600;
    font-size: var(--sm);
    min-width: 0;
  }
  .ico {
    display: inline-flex;
    color: var(--accent);
  }
  .failed .ico {
    color: var(--rose);
  }
  .x {
    width: 24px;
    height: 24px;
    flex: none;
    color: var(--muted);
  }
  .txt {
    color: var(--muted);
  }
  .stepline {
    display: flex;
    justify-content: space-between;
    gap: var(--s);
    font-size: var(--sm);
    color: var(--muted);
  }
  progress {
    margin-top: 0;
  }
  .steps {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 4px;
  }
  .steps span {
    height: 5px;
    border-radius: 3px;
    background: var(--edge);
  }
  .steps span.on {
    background: var(--accent);
  }
  .steps span.now {
    animation: pulse 1.1s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.45;
    }
  }
  .details {
    margin: 0;
    max-height: 140px;
    overflow: auto;
    padding: var(--s);
    background: var(--base);
    border-radius: var(--r);
    font: 12px/1.5 var(--mono);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .acts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s);
    justify-content: flex-end;
  }
  .act {
    height: 28px;
    font-size: var(--sm);
    min-width: 0;
  }
  .act.primary {
    min-width: 0;
  }
  .group .head {
    padding-bottom: 2px;
  }
  .mini {
    display: flex;
    align-items: center;
    gap: var(--s);
    font-size: var(--sm);
  }
  .mini button {
    height: 26px;
    font-size: var(--sm);
    min-width: 0;
  }
  .mini .icon {
    width: 26px;
    padding: 0;
  }
  #toast {
    position: static;
    transform: none;
    inset: auto;
    padding: var(--m) var(--l);
    pointer-events: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .steps span.now {
      animation: none;
    }
  }
</style>
