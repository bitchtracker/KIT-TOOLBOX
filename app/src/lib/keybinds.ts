// The one keybinding registry (Phase 5B). Every keyboard shortcut in Kit is declared here with its default combo;
// handlers ask `matchKey(e, id, overrides)` instead of checking keys themselves, and every tooltip that names a shortcut is
// built with `tip()`. Users store only their *changes* (`settings.keybinds`: id → combo), so changed defaults in later
// versions still reach everyone who never touched that shortcut. Pure logic (no Svelte, no DOM types beyond KeyboardEvent
// fields), unit-tested in scripts/unit/keybinds.test.ts. Components use the reactive wrappers in keys.svelte.ts.
//
// Combo format: "Ctrl+Shift+K": modifiers in the order Ctrl, Alt, Shift, Win, then one key name. Letters are the
// *labelled* key (KeyboardEvent.key), so Ctrl+Z is the key with Z printed on it on any layout, QWERTZ included. The same
// strings are what the Rust side registers for the global hotkey.

export type Domain = "global" | "app" | "modal" | "tool";

export interface KeybindDef {
  id: string;
  /** Page section: "Global" | "App" | "Tools & editors". */
  scope: "Global" | "App" | "Tools & editors";
  /** Sub-heading and conflict group (a binding only conflicts with the same group, or with app-wide ones). */
  group: string;
  domain: Domain;
  label: string;
  desc: string;
  default: string;
  editable: boolean;
  /** Why the row can't be changed (shown with a lock). */
  lockedReason?: string;
  /** Holding Shift on top of this combo is allowed and means "bigger step". */
  shiftBig?: boolean;
}

const G = {
  global: { scope: "Global", group: "Global (works in any program)", domain: "global" },
  app: { scope: "App", group: "App", domain: "app" },
  palette: { scope: "App", group: "Command palette", domain: "modal" },
  files: { scope: "Tools & editors", group: "File tools", domain: "tool" },
  markup: { scope: "Tools & editors", group: "Annotate, Screenshot & Redact Image", domain: "tool" },
  watermark: { scope: "Tools & editors", group: "Watermark Images preview", domain: "tool" },
  compare: { scope: "Tools & editors", group: "Before / after slider", domain: "tool" },
  pixel: { scope: "Tools & editors", group: "Dead Pixel Test (its own full-screen window)", domain: "modal" },
  spectro: { scope: "Tools & editors", group: "Spectrogram & Waveform", domain: "tool" },
  bpm: { scope: "Tools & editors", group: "BPM & Key Finder (tap tempo)", domain: "tool" },
  song: { scope: "Tools & editors", group: "Song Identifier waveform", domain: "tool" },
  sqlite: { scope: "Tools & editors", group: "SQLite Viewer", domain: "tool" },
  fixed: { scope: "Tools & editors", group: "Fixed shortcuts", domain: "tool" },
} as const;

const d = (
  g: keyof typeof G, id: string, label: string, desc: string, def: string, extra: Partial<KeybindDef> = {},
): KeybindDef => ({ ...G[g], id, label, desc, default: def, editable: true, ...extra });

export const KEYBINDS: KeybindDef[] = [
  d("global", "hotkey.palette", "Open Kit and the command palette", "Works from any program while Kit is running. Windows reports when another program already uses the combination.", "Ctrl+Shift+Space"),

  d("app", "app.palette", "Open the command palette", "Search every tool; works anywhere in the app.", "Ctrl+K"),
  d("app", "app.back", "Go back to Home", "Leaves a tool or Settings, or clears dropped files on Home. Ignored while typing in a multi-line box.", "Esc"),

  d("palette", "palette.close", "Close the palette", "Closes the command palette without opening anything.", "Esc"),
  d("palette", "palette.open", "Open the selected tool", "Opens the highlighted result.", "Enter"),
  d("palette", "palette.next", "Next result", "Moves the highlight down (wraps around).", "Down"),
  d("palette", "palette.prev", "Previous result", "Moves the highlight up (wraps around).", "Up"),
  d("palette", "palette.favorite", "Star / unstar the selected tool", "Adds or removes the highlighted tool from Favorites.", "Ctrl+D"),

  d("files", "tool.start", "Start the job", "Starts the current file tool, like the Start button.", "Ctrl+Enter"),

  d("markup", "markup.undo", "Undo", "Undoes the last change (also moves, edits, colour changes and deletions).", "Ctrl+Z"),
  d("markup", "markup.redo", "Redo", "Puts back what Undo took away.", "Ctrl+Y"),
  d("markup", "markup.delete", "Delete the selected shape", "Removes the selected arrow, box, text or highlight.", "Delete"),
  d("markup", "markup.deleteAlt", "Delete the selected shape (second key)", "Same as above, so Backspace works too.", "Backspace"),

  d("watermark", "watermark.left", "Nudge the watermark left", "Moves it by one step; hold Shift for ten.", "Left", { shiftBig: true }),
  d("watermark", "watermark.right", "Nudge the watermark right", "Moves it by one step; hold Shift for ten.", "Right", { shiftBig: true }),
  d("watermark", "watermark.up", "Nudge the watermark up", "Moves it by one step; hold Shift for ten.", "Up", { shiftBig: true }),
  d("watermark", "watermark.down", "Nudge the watermark down", "Moves it by one step; hold Shift for ten.", "Down", { shiftBig: true }),

  d("compare", "compare.left", "Move the slider left", "One percent per press; hold Shift for five (image and video before/after).", "Left", { shiftBig: true }),
  d("compare", "compare.right", "Move the slider right", "One percent per press; hold Shift for five (image and video before/after).", "Right", { shiftBig: true }),

  d("pixel", "pixel.next", "Next colour", "Shows the next solid colour.", "Right"),
  d("pixel", "pixel.nextSpace", "Next colour (second key)", "Same as above.", "Space"),
  d("pixel", "pixel.nextEnter", "Next colour (third key)", "Same as above.", "Enter"),
  d("pixel", "pixel.prev", "Previous colour", "Shows the previous colour.", "Left"),
  d("pixel", "pixel.prevBack", "Previous colour (second key)", "Same as above.", "Backspace"),
  d("pixel", "pixel.flash", "Flash on / off", "Switches the slow flashing that makes stuck pixels easier to see.", "F"),
  d("pixel", "pixel.close", "Close the test", "Closes the full-screen window.", "Esc"),

  d("spectro", "spectro.play", "Play / pause", "Plays from the cursor or the selection.", "Space"),
  d("spectro", "spectro.clear", "Clear the selection", "Removes the selected time range. Without a selection Esc goes back to Home as usual.", "Esc", { domain: "modal" }),
  d("spectro", "spectro.loop", "Loop on / off", "Repeats the selection.", "L"),
  d("spectro", "spectro.zoomIn", "Zoom in", "Zooms the time axis in.", "Plus"),
  d("spectro", "spectro.zoomInAlt", "Zoom in (second key)", "Same as above; the key next to Plus on most layouts.", "Equal"),
  d("spectro", "spectro.zoomOut", "Zoom out", "Zooms the time axis out.", "Minus"),
  d("spectro", "spectro.rewind", "Back to the start", "Moves the cursor to the beginning.", "Home"),

  d("bpm", "bpm.tap", "Tap the tempo", "Tap while the Tap button has focus.", "Space"),
  d("bpm", "bpm.tapEnter", "Tap the tempo (second key)", "Same as above.", "Enter"),
  d("bpm", "bpm.tapT", "Tap the tempo (third key)", "Same as above.", "T"),

  d("song", "song.left", "Move the section earlier", "Half a second per press; hold Shift for five seconds. Works while the section on the waveform has focus.", "Left", { shiftBig: true }),
  d("song", "song.right", "Move the section later", "Half a second per press; hold Shift for five seconds. Works while the section on the waveform has focus.", "Right", { shiftBig: true }),

  d("sqlite", "sqlite.run", "Run the query", "Runs the SQL in the query box.", "Ctrl+Enter"),

  d("fixed", "clean.unlock", "Clean Keyboard: hold to unlock", "Hold Esc for 2 seconds to unlock keyboard and mouse early.", "Hold Esc 2 s", { editable: false, lockedReason: "A safety exit must never change: it is the way out when the keyboard and mouse are locked." }),
  d("fixed", "text.copy", "Copy", "Text editing inside any text field.", "Ctrl+C", { editable: false, lockedReason: "Standard text editing in text fields." }),
  d("fixed", "text.cut", "Cut", "Text editing inside any text field.", "Ctrl+X", { editable: false, lockedReason: "Standard text editing in text fields." }),
  d("fixed", "text.paste", "Paste", "Text editing inside any text field. Also pastes screenshots in the image editors.", "Ctrl+V", { editable: false, lockedReason: "Standard text editing in text fields." }),
  d("fixed", "text.selectAll", "Select all", "Text editing inside any text field.", "Ctrl+A", { editable: false, lockedReason: "Standard text editing in text fields." }),
];

export const SCOPES = ["Global", "App", "Tools & editors"] as const;
const BY_ID = new Map(KEYBINDS.map((k) => [k.id, k]));
export const bindDef = (id: string): KeybindDef => {
  const k = BY_ID.get(id);
  if (!k) throw new Error(`Unknown keybind "${id}"`);
  return k;
};

export type Overrides = Record<string, string>;

// ---------------------------------------------------------------- combos

const MOD_ORDER = ["Ctrl", "Alt", "Shift", "Win"] as const;
const MOD_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "OS", "AltGraph", "Super", "Hyper"]);

/** KeyboardEvent.key → the name used in combos. */
const KEY_NAMES: Record<string, string> = {
  " ": "Space", Spacebar: "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Escape: "Esc",
  "+": "Plus", "-": "Minus", "=": "Equal", Enter: "Enter", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Tab: "Tab",
};

export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  getModifierState?: (k: string) => boolean;
}

export const isModifierKey = (key: string) => MOD_KEYS.has(key);

/** The modifiers currently held, in canonical order. AltGr (German layouts report Ctrl+Alt) counts as no modifier. */
export function modsOf(e: KeyEventLike): string[] {
  const altGr = !!e.getModifierState?.("AltGraph");
  const m: string[] = [];
  if (e.ctrlKey && !altGr) m.push("Ctrl");
  if (e.altKey && !altGr) m.push("Alt");
  if (e.shiftKey) m.push("Shift");
  if (e.metaKey) m.push("Win");
  return m;
}

/** The combo an event stands for, or null while only modifiers are held. */
export function comboFromEvent(e: KeyEventLike): string | null {
  if (isModifierKey(e.key) || !e.key || e.key === "Dead" || e.key === "Unidentified" || e.key === "Process") return null;
  const name = KEY_NAMES[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  return [...modsOf(e), name].join("+");
}

/** Combo normalised for comparison: canonical modifier order, canonical key case. */
export function normalizeCombo(c: string): string {
  const parts = c.split("+").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return "";
  const key = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1).map((m) => ({ control: "Ctrl", ctrl: "Ctrl", alt: "Alt", shift: "Shift", win: "Win", meta: "Win", super: "Win", cmd: "Win" }[m.toLowerCase()] ?? m)));
  const norm = key.length === 1 ? key.toUpperCase() : (Object.values(KEY_NAMES).find((n) => n.toLowerCase() === key.toLowerCase()) ?? (/^f\d{1,2}$/i.test(key) ? key.toUpperCase() : key));
  return [...MOD_ORDER.filter((m) => mods.has(m)), norm].join("+");
}

export function parseCombo(c: string): { mods: string[]; key: string } {
  const n = normalizeCombo(c).split("+");
  return { mods: n.slice(0, -1), key: n[n.length - 1] ?? "" };
}

const DE: Record<string, string> = {
  Ctrl: "Strg", Shift: "Umschalt", Alt: "Alt", Win: "Win", Esc: "Esc", Delete: "Entf", Backspace: "Rücktaste", Enter: "Eingabe",
  Space: "Leertaste", Up: "↑", Down: "↓", Left: "←", Right: "→", PageUp: "Bild ↑", PageDown: "Bild ↓", Insert: "Einfg", Home: "Pos1", End: "Ende",
  Plus: "+", Minus: "-", Equal: "=", Tab: "Tab",
};
const EN: Record<string, string> = { Up: "↑", Down: "↓", Left: "←", Right: "→", Plus: "+", Minus: "-", Equal: "=" };

/** Key caps for display, the way the user's keyboard labels them ("de" → Strg, Entf, Leertaste…). */
export function keyCaps(combo: string, lang = "en"): string[] {
  const map = lang.toLowerCase().startsWith("de") ? DE : EN;
  return normalizeCombo(combo).split("+").map((p) => map[p] ?? p);
}
export const formatCombo = (combo: string, lang = "en") => keyCaps(combo, lang).join("+");

// ---------------------------------------------------------------- lookup and matching

export const comboOf = (id: string, overrides: Overrides = {}): string => {
  const def = bindDef(id);
  if (!def.editable) return def.default;
  if (overrides[id] === "") return ""; // deliberately unbound (its combo was given to another action)
  return normalizeCombo(overrides[id] ?? def.default) || def.default;
};

/** True when the event is exactly this action's combo. */
export function matchKey(e: KeyEventLike, id: string, overrides: Overrides = {}): boolean {
  const c = comboOf(id, overrides);
  return !!c && comboFromEvent(e) === c;
}

/** Like matchKey, but for actions where Shift means "bigger step": returns null (no match), "step" or "big". */
export function matchStep(e: KeyEventLike, id: string, overrides: Overrides = {}): "step" | "big" | null {
  const c = comboOf(id, overrides);
  const got = comboFromEvent(e);
  if (!c || !got) return null;
  if (got === c) return "step";
  if (got && !parseCombo(c).mods.includes("Shift") && got === normalizeCombo("Shift+" + c)) return "big";
  return null;
}

/** "Undo (Ctrl+Z)" for tooltips and titles: always the current binding. */
export function tip(label: string, id: string, overrides: Overrides = {}, lang = "en"): string {
  const c = comboOf(id, overrides);
  return c ? `${label} (${formatCombo(c, lang)})` : label;
}

// ---------------------------------------------------------------- validation

/** Combos Windows keeps for itself: can't be chosen at all. */
const BLOCKED = new Set(["Ctrl+Alt+Delete", "Win+L", "Ctrl+Shift+Esc", "Ctrl+Alt+Win+Delete", "Win+Ctrl+Alt+Delete"].map(normalizeCombo));
/** Combos Windows or common programs use: allowed after a warning. */
const WARN_EXACT: Record<string, string> = {
  "Alt+F4": "Alt+F4 closes the active window in Windows.",
  "Alt+Tab": "Alt+Tab switches windows in Windows.",
  "Ctrl+C": "Ctrl+C copies text; text fields would stop copying.",
  "Ctrl+V": "Ctrl+V pastes text; text fields would stop pasting.",
  "Ctrl+X": "Ctrl+X cuts text; text fields would stop cutting.",
  "Ctrl+A": "Ctrl+A selects all text in text fields.",
  "Ctrl+W": "Ctrl+W closes tabs and windows in most programs.",
  "F5": "F5 reloads the page in the web view that shows Kit's interface.",
  "Ctrl+R": "Ctrl+R reloads the page in the web view that shows Kit's interface.",
  "Alt+Space": "Alt+Space opens the window menu in Windows.",
};

export interface ComboCheck {
  blocked?: string;
  warning?: string;
}

export function checkCombo(combo: string, id: string): ComboCheck {
  const c = normalizeCombo(combo);
  const { mods, key } = parseCombo(c);
  if (!key) return { blocked: "That key can't be used." };
  if (BLOCKED.has(c)) return { blocked: `${formatCombo(c)} is reserved by Windows and can't be chosen.` };
  if (key === "Delete" && mods.includes("Ctrl") && mods.includes("Alt")) return { blocked: "Ctrl+Alt+Delete is reserved by Windows and can't be chosen." };
  if (mods.includes("Win") && key === "L") return { blocked: "Win+L locks Windows and can't be chosen." };
  if (id === "hotkey.palette") {
    if (!mods.length) return { blocked: "A global shortcut needs at least one modifier (Ctrl, Alt, Shift or Win)." };
    if (!/^([A-Z0-9]|F([1-9]|1[0-2])|Space|Enter|Tab|Esc|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right)$/.test(key)) {
      return { blocked: "Global shortcuts support letters, digits, F1–F12 and the named keys (Space, Enter, arrows…)." };
    }
  }
  if (WARN_EXACT[c]) return { warning: WARN_EXACT[c] };
  if (mods.includes("Win")) return { warning: "Windows uses many Win+key combinations; Kit may not receive this one." };
  return {};
}

const appWide = (k: KeybindDef) => k.domain === "global" || k.domain === "app";

/** Whether two actions can be active at the same time, so one combo can't serve both. */
export function clash(a: KeybindDef, b: KeybindDef): boolean {
  if (a.id === b.id) return false;
  if (a.group === b.group) return true;
  if (a.domain === "modal" || b.domain === "modal") return appWide(a) && appWide(b);
  return appWide(a) || appWide(b);
}

/** Actions that already use `combo` and would conflict with giving it to `id`. Locked rows count too. */
export function conflictsFor(id: string, combo: string, overrides: Overrides = {}): KeybindDef[] {
  const me = bindDef(id);
  const c = normalizeCombo(combo);
  return c ? KEYBINDS.filter((k) => clash(me, k) && k.editable && comboOf(k.id, overrides) === c) : [];
}

/** Combos used by locked rows (text editing) conflict with nothing editable, but are warned about in checkCombo. */

// ---------------------------------------------------------------- overrides

/** Apply a user change; a combo equal to the default removes the override. Returns the new overrides. */
export function withBinding(overrides: Overrides, id: string, combo: string): Overrides {
  const def = bindDef(id);
  const next = { ...overrides };
  const c = normalizeCombo(combo);
  if (!def.editable || c === normalizeCombo(def.default)) delete next[id];
  else next[id] = c;
  return next;
}

/** Give `combo` to `id` and unbind every conflicting action by putting it back to its default if free, else leave it "None". */
export function replaceBinding(overrides: Overrides, id: string, combo: string): Overrides {
  let next = { ...overrides };
  for (const k of conflictsFor(id, combo, overrides)) next = { ...next, [k.id]: "" };
  return withBinding(next, id, combo);
}

/** Drop unknown ids, locked rows and values equal to the default (old or hand-edited settings). "" = deliberately unbound. */
export function cleanOverrides(o: unknown): Overrides {
  const out: Overrides = {};
  if (!o || typeof o !== "object") return out;
  for (const [id, v] of Object.entries(o as Record<string, unknown>)) {
    const def = BY_ID.get(id);
    if (!def || !def.editable || typeof v !== "string") continue;
    if (v === "") { out[id] = ""; continue; }
    const c = normalizeCombo(v);
    if (c && c !== normalizeCombo(def.default)) out[id] = c;
  }
  return out;
}

export const changedIds = (o: Overrides) => Object.keys(cleanOverrides(o));
export const isChanged = (id: string, o: Overrides) => id in cleanOverrides(o);

/** Settings saved before 5B kept the global hotkey in `hotkey`: move a non-default value into the overrides. */
export function migrateHotkey(saved: { hotkey?: string; keybinds?: unknown }): Overrides {
  const o = cleanOverrides(saved.keybinds);
  if (saved.hotkey && !("hotkey.palette" in o)) return withBinding(o, "hotkey.palette", saved.hotkey);
  return o;
}

/** Rows matching a search text: by action name, group, description or by key ("ctrl+z", "strg z"). */
export function searchBinds(q: string, overrides: Overrides = {}, lang = "en"): KeybindDef[] {
  const t = q.trim().toLowerCase();
  if (!t) return KEYBINDS;
  const norm = t.replace(/[\s]+/g, "+").replace(/\++/g, "+");
  return KEYBINDS.filter((k) => {
    const combo = comboOf(k.id, overrides);
    const shown = formatCombo(combo, lang).toLowerCase();
    return (
      k.label.toLowerCase().includes(t) || k.group.toLowerCase().includes(t) || k.desc.toLowerCase().includes(t) ||
      combo.toLowerCase().includes(norm) || shown.includes(norm) || shown.replace(/\+/g, " ").includes(t)
    );
  });
}
