// Reactive access to the keybinding registry (keybinds.ts): reads the user's overrides from settings, so a changed
// shortcut works in every handler and every tooltip immediately, without a restart.
import { comboOf, matchKey, matchStep, tip, formatCombo, keyCaps } from "./keybinds";
import { settings } from "./state.svelte";

const lang = () => (typeof navigator === "undefined" ? "en" : navigator.language);

/** Does this key event trigger the action? */
export const hit = (e: KeyboardEvent, id: string) => matchKey(e, id, settings.keybinds);
/** For "nudge" actions: "step", "big" (Shift held) or null. */
export const hitStep = (e: KeyboardEvent, id: string) => matchStep(e, id, settings.keybinds);
/** The action's current combo ("" when unbound). */
export const combo = (id: string) => comboOf(id, settings.keybinds);
/** "Undo (Ctrl+Z)": label plus the current shortcut in the user's keyboard language. */
export const kbTip = (label: string, id: string) => tip(label, id, settings.keybinds, lang());
/** The combo as text, e.g. "Strg+Z" on a German system. */
export const kbText = (id: string) => formatCombo(comboOf(id, settings.keybinds), lang());
export const kbCaps = (id: string) => keyCaps(comboOf(id, settings.keybinds), lang());
