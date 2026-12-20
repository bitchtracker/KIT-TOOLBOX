<script lang="ts">
  import Icon from "./Icon.svelte";
  import ToolHeader from "./ToolHeader.svelte";
  import {
    KEYBINDS, SCOPES, bindDef, changedIds, checkCombo, cleanOverrides, comboFromEvent, comboOf, conflictsFor, isModifierKey, keyCaps,
    modsOf, normalizeCombo, replaceBinding, searchBinds, withBinding, type KeybindDef,
  } from "../lib/keybinds";
  import { applyHotkey } from "../lib/hotkey";
  import { saveSettings, settings, toast } from "../lib/state.svelte";

  const lang = typeof navigator === "undefined" ? "en" : navigator.language;
  let query = $state("");
  const rows = $derived(searchBinds(query, settings.keybinds, lang));
  const changed = $derived(changedIds(settings.keybinds));
  const sections = $derived(
    SCOPES.map((scope) => {
      const inScope = rows.filter((r) => r.scope === scope);
      const groups = [...new Set(inScope.map((r) => r.group))].map((g) => ({ group: g, items: inScope.filter((r) => r.group === g) }));
      return { scope, groups };
    }).filter((s) => s.groups.length),
  );

  // ---- recording
  let rec = $state<{ id: string; live: string } | null>(null);
  /** A combo waiting for the user's decision (conflict or warning), or a refusal to show. */
  let pending = $state<{ id: string; combo: string; conflicts: KeybindDef[]; warning?: string } | null>(null);
  let notes = $state<Record<string, { kind: "err" | "ok"; text: string }>>({});
  let busy = $state(false);
  let confirmAll = $state(false);

  function note(id: string, kind: "err" | "ok", text: string) {
    notes = { ...notes, [id]: { kind, text } };
    if (kind === "ok") setTimeout(() => { if (notes[id]?.text === text) clearNote(id); }, 4000);
  }
  function clearNote(id: string) {
    const { [id]: _, ...rest } = notes;
    notes = rest;
  }

  function startRec(id: string) {
    pending = null;
    clearNote(id);
    rec = { id, live: "" };
  }
  function cancelRec() {
    rec = null;
  }

  // Only "recording or not" is tracked: changing the live text must not restart the listeners (it would forget the pressed key).
  const recording = $derived(rec !== null);
  $effect(() => {
    if (!recording) return;
    let candidate = "";
    const down = (e: KeyboardEvent) => {
      // While recording nothing else may react to the keys (Ctrl+K, Esc, …).
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      const mods = modsOf(e);
      if (e.key === "Escape" && !mods.length) { rec = null; return; }
      const c = comboFromEvent(e);
      if (c) { candidate = c; rec = { ...rec!, live: c }; }
      else rec = { ...rec!, live: [...mods, "…"].join("+") };
    };
    const up = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (candidate && !isModifierKey(e.key)) {
        const id = rec!.id;
        const c = candidate;
        rec = null;
        void propose(id, c);
      } else if (!candidate && isModifierKey(e.key)) {
        rec = { ...rec!, live: modsOf(e).length ? [...modsOf(e), "…"].join("+") : "" };
      }
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
    };
  });

  /** Check a new combo for `id`; apply it, or ask first when something conflicts or Windows warns. */
  async function propose(id: string, combo: string) {
    const c = normalizeCombo(combo);
    const check = checkCombo(c, id);
    if (check.blocked) {
      pending = null;
      note(id, "err", check.blocked);
      return;
    }
    if (c === comboOf(id, settings.keybinds)) { clearNote(id); return; }
    const conflicts = conflictsFor(id, c, settings.keybinds);
    if (conflicts.length || check.warning) {
      pending = { id, combo: c, conflicts, warning: check.warning };
      clearNote(id);
      return;
    }
    await apply(id, c, false);
  }

  async function apply(id: string, combo: string, replace: boolean) {
    busy = true;
    pending = null;
    try {
      if (id === "hotkey.palette") {
        // Windows must accept the global combo first; on failure keep the old binding.
        const err = await applyHotkey(settings.hotkeyEnabled, combo);
        if (err) { note(id, "err", err); return; }
      }
      settings.keybinds = replace ? replaceBinding(settings.keybinds, id, combo) : withBinding(settings.keybinds, id, combo);
      saveSettings();
      note(id, "ok", "Saved. Works now.");
    } finally {
      busy = false;
    }
  }

  const reset = (id: string) => propose(id, bindDef(id).default);

  async function resetAll() {
    confirmAll = false;
    const n = changed.length;
    settings.keybinds = {};
    saveSettings();
    notes = {};
    pending = null;
    const err = await applyHotkey(settings.hotkeyEnabled, bindDef("hotkey.palette").default);
    toast(err ? `Keybinds reset (${n}), but the global hotkey: ${err}` : `${n} keybind${n === 1 ? "" : "s"} reset to the standard settings`);
  }

  async function toggleGlobal() {
    const next = !settings.hotkeyEnabled;
    const err = await applyHotkey(next, comboOf("hotkey.palette", settings.keybinds));
    if (err) { note("hotkey.palette", "err", err); return; }
    settings.hotkeyEnabled = next;
    saveSettings();
    clearNote("hotkey.palette");
  }

  const isChangedRow = (id: string) => id in cleanOverrides(settings.keybinds);
  const caps = (id: string) => keyCaps(comboOf(id, settings.keybinds), lang);
  const label = (c: string) => keyCaps(c, lang).join("+");
</script>

<ToolHeader title="Keybinds" />
<div class="scroll pad">
  <div class="preferences stack kb">
    <div class="between top-row">
      <div class="field grow">
        <Icon name="search" />
        <input id="kb-search" aria-label="Find a shortcut" placeholder="Find an action or a key, e.g. “undo” or “ctrl+z”" bind:value={query} spellcheck="false" autocomplete="off" />
      </div>
      <button class="outline" id="kb-reset-all" disabled={!changed.length} onclick={() => (confirmAll = true)}>Standard Settings</button>
    </div>
    {#if confirmAll}
      <div class="panel confirm" id="kb-confirm" role="alertdialog" aria-label="Reset all keybinds">
        <span class="grow">Reset all {changed.length} changed keybind{changed.length === 1 ? "" : "s"} to the standard settings?</span>
        <button class="primary" id="kb-confirm-yes" onclick={resetAll}>Reset</button>
        <button id="kb-confirm-no" onclick={() => (confirmAll = false)}>Cancel</button>
      </div>
    {/if}
    <small>Click <b>Edit</b>, then press the new shortcut; it is saved when you let go of the keys. Letters follow the key as labelled on your keyboard. {changed.length ? `${changed.length} changed.` : "Everything is at the standard settings."}</small>

    {#each sections as s (s.scope)}
      <section class="panel stack" data-scope={s.scope}>
        <h2>{s.scope}</h2>
        {#each s.groups as g (g.group)}
          {#if s.scope === "Tools & editors" || g.group === "Command palette"}<div class="cap grp">{g.group}</div>{/if}
          {#each g.items as r (r.id)}
            {@const isRec = rec?.id === r.id}
            <div class="row" class:changed={isChangedRow(r.id)} class:locked={!r.editable} data-kb={r.id}>
              <div class="what">
                <b>{r.label}{#if isChangedRow(r.id)}<span class="mark" title="Different from the standard shortcut">changed</span>{/if}</b>
                <small class="sub wrap">{r.desc}</small>
                {#if !r.editable}<small class="sub wrap lock"><Icon name="lock" size={12} />{r.lockedReason}</small>{/if}
              </div>
              <div class="keys">
                {#if isRec}
                  <span class="recording" id="kb-recording">{rec?.live ? label(rec.live) : "Press the new shortcut… (Esc to cancel)"}</span>
                {:else if r.id === "hotkey.palette" && !settings.hotkeyEnabled}
                  <span class="off">Off</span>
                {:else if !comboOf(r.id, settings.keybinds)}
                  <span class="off">Not set</span>
                {:else if r.id === "clean.unlock"}
                  <span class="caps"><kbd>Hold Esc</kbd><kbd>2 s</kbd></span>
                {:else}
                  <span class="caps" data-combo={comboOf(r.id, settings.keybinds)}>{#each caps(r.id) as k, i (i)}<kbd>{k}</kbd>{/each}</span>
                {/if}
              </div>
              <div class="acts">
                {#if r.id === "hotkey.palette"}
                  <button role="switch" aria-label="Global hotkey" aria-checked={settings.hotkeyEnabled} class="switch" id="kb-global-switch" onclick={toggleGlobal}></button>
                {/if}
                {#if r.editable}
                  {#if isRec}
                    <button class="outline kb-cancel" onclick={cancelRec}>Cancel</button>
                  {:else}
                    <button class="outline kb-edit" disabled={busy} onclick={() => startRec(r.id)}>Edit</button>
                  {/if}
                  {#if isChangedRow(r.id) && !isRec}<button class="kb-reset" title="Back to {label(bindDef(r.id).default)}" onclick={() => reset(r.id)}>Reset</button>{/if}
                {:else}
                  <span class="lockicon" title={r.lockedReason}><Icon name="lock" size={15} /></span>
                {/if}
              </div>
              {#if pending?.id === r.id}
                <div class="notice" role="alert" id="kb-pending">
                  <span class="grow">
                    {#if pending.conflicts.length}
                      <b>{label(pending.combo)}</b> is already used by {pending.conflicts.map((c) => `“${c.label}” (${c.group})`).join(", ")}.
                      Replace it? That action will have no shortcut.
                    {:else}
                      {pending.warning}
                    {/if}
                    {#if pending.conflicts.length && pending.warning}<br />{pending.warning}{/if}
                  </span>
                  <button class="primary" id="kb-pending-yes" onclick={() => pending && apply(pending.id, pending.combo, pending.conflicts.length > 0)}>{pending.conflicts.length ? "Replace" : "Use anyway"}</button>
                  <button id="kb-pending-no" onclick={() => (pending = null)}>Cancel</button>
                </div>
              {:else if notes[r.id]}
                <div class="notice" class:bad={notes[r.id].kind === "err"} class:ok={notes[r.id].kind === "ok"} role="status" data-note={notes[r.id].kind}>{notes[r.id].text}</div>
              {/if}
            </div>
          {/each}
        {/each}
      </section>
    {:else}
      <p class="pad">No shortcut matches “{query}”.</p>
    {/each}
  </div>
</div>

<style>
  .kb h2 {
    margin-bottom: 0;
  }
  .grp {
    margin: var(--m) 0 0;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    column-gap: var(--l);
    align-items: center;
    padding: var(--s) 0;
    border-bottom: 1px solid var(--line);
  }
  .row:last-child {
    border-bottom: 0;
  }
  .what {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .what b {
    font-weight: 500;
  }
  .mark {
    margin-left: var(--s);
    padding: 1px 6px;
    border-radius: var(--pill);
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
    font-size: var(--micro);
    font-weight: 600;
  }
  .lock {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--quiet);
  }
  .keys {
    min-width: 150px;
    display: flex;
    justify-content: flex-end;
  }
  .caps {
    display: inline-flex;
    gap: 4px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .caps kbd {
    min-width: 26px;
    text-align: center;
    padding: 3px 7px;
    color: var(--ink);
    background: var(--base);
    border-bottom-width: 2px;
  }
  .recording {
    color: var(--accent);
    font-size: var(--sm);
    padding: 4px 10px;
    border: 1px dashed var(--accent);
    border-radius: var(--r);
    text-align: right;
  }
  .off {
    color: var(--quiet);
    font-size: var(--sm);
  }
  .acts {
    display: flex;
    align-items: center;
    gap: var(--s);
    min-width: 128px;
    justify-content: flex-end;
  }
  .lockicon {
    display: inline-flex;
    color: var(--quiet);
    padding-right: var(--s);
  }
  .notice {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: var(--s);
    margin-top: var(--s);
    padding: var(--s) var(--m);
    border-radius: var(--r);
    background: color-mix(in srgb, var(--sand) 12%, var(--base));
    border: 1px solid color-mix(in srgb, var(--sand) 35%, var(--line));
    color: var(--sand);
    font-size: var(--sm);
  }
  .notice.bad {
    background: color-mix(in srgb, var(--rose) 12%, var(--base));
    border-color: color-mix(in srgb, var(--rose) 40%, var(--line));
    color: var(--rose);
  }
  .notice.ok {
    background: color-mix(in srgb, var(--accent) 10%, var(--base));
    border-color: color-mix(in srgb, var(--accent) 35%, var(--line));
    color: var(--accent);
  }
  .top-row .field {
    max-width: 520px;
  }
  .confirm {
    display: flex;
    align-items: center;
    gap: var(--s);
  }
  .row.locked .what b {
    color: var(--muted);
  }
</style>
