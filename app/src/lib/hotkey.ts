// Global hotkey bridge: registers/unregisters the shortcut in Rust and opens the palette on its event.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { settings, toast, ui } from "./state.svelte";

/** Register a shortcut, or pass null to turn the global hotkey off. Returns a user-facing error or "". */
export async function applyHotkey(enabled = settings.hotkeyEnabled, accel = settings.hotkey): Promise<string> {
  try {
    await invoke<void>("hotkey_set", { accel: enabled ? accel : null });
    return "";
  } catch (e) {
    return String(e instanceof Error ? e.message : e);
  }
}

export async function initHotkey() {
  const err = await applyHotkey();
  if (err) toast(`Global hotkey: ${err}`);
  await listen("kit-palette-open", () => {
    ui.palette = true;
  });
}
