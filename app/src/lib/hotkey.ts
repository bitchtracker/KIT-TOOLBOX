// Global hotkey bridge: registers/unregisters the shortcut in Rust and opens the palette on its event.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settings, toast, ui } from "./state.svelte";
import { comboOf } from "./keybinds";

/** Register a shortcut, or pass null to turn the global hotkey off. Returns a user-facing error or "". */
export async function applyHotkey(enabled = settings.hotkeyEnabled, accel = comboOf("hotkey.palette", settings.keybinds)): Promise<string> {
  try {
    await invoke<void>("hotkey_set", { accel: enabled ? accel : null });
    return "";
  } catch (e) {
    return String(e instanceof Error ? e.message : e);
  }
}

export async function initHotkey() {
  // A previous Kit instance (restart, update) may still hold the shortcut for a moment: retry before complaining.
  let err = await applyHotkey();
  for (let i = 0; err && i < 3; i++) {
    await new Promise<void>((r) => setTimeout(r, 700));
    err = await applyHotkey();
  }
  if (err) toast(`Global hotkey: ${err} Pick another one on the Keybinds page or turn it off.`);
  await listen("kit-palette-open", () => {
    ui.palette = true;
  });
}
