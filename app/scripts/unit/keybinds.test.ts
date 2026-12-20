// Keybind registry: combo parsing/display, German layout events, conflicts, overrides, reset, search.
// Run: node scripts/unit/keybinds.test.ts
import {
  KEYBINDS, bindDef, changedIds, checkCombo, cleanOverrides, comboFromEvent, comboOf, conflictsFor, formatCombo, keyCaps,
  matchKey, matchStep, migrateHotkey, normalizeCombo, parseCombo, replaceBinding, searchBinds, tip, withBinding, clash,
  type KeyEventLike,
} from "../../src/lib/keybinds.ts";

let fails = 0, n = 0;
const check = (name: string, ok: boolean, info = "") => { n++; if (!ok) { fails++; console.log("FAIL", name, info); } };
const ev = (key: string, mods: Partial<KeyEventLike> & { altGr?: boolean } = {}): KeyEventLike => ({
  key, ctrlKey: !!mods.ctrlKey, shiftKey: !!mods.shiftKey, altKey: !!mods.altKey, metaKey: !!mods.metaKey,
  getModifierState: (k) => k === "AltGraph" && !!mods.altGr,
});

// ---- registry sanity
const ids = KEYBINDS.map((k) => k.id);
check("ids unique", new Set(ids).size === ids.length);
check("every default parses and is canonical", KEYBINDS.filter((k) => k.editable).every((k) => normalizeCombo(k.default) === k.default), KEYBINDS.filter((k) => k.editable && normalizeCombo(k.default) !== k.default).map((k) => k.id).join());
let clashes: string[] = [];
for (const a of KEYBINDS) for (const b of KEYBINDS) if (a.id < b.id && a.editable && b.editable && clash(a, b) && comboOf(a.id) === comboOf(b.id)) clashes.push(a.id + "/" + b.id);
check("no conflicts among the defaults", clashes.length === 0, clashes.join());
check("locked rows ignore overrides", comboOf("text.copy", { "text.copy": "Ctrl+Q" }) === "Ctrl+C");
check("unknown id throws", (() => { try { bindDef("nope"); return false; } catch { return true; } })());

// ---- combos and German (QWERTZ) events: letters follow the labelled key
check("Ctrl+Z on QWERTZ: the key printed Z", comboFromEvent(ev("z", { ctrlKey: true })) === "Ctrl+Z");
check("Ctrl+Y: the key printed Y", comboFromEvent(ev("y", { ctrlKey: true })) === "Ctrl+Y");
check("Shift letter", comboFromEvent(ev("Z", { ctrlKey: true, shiftKey: true })) === "Ctrl+Shift+Z");
check("AltGr+Q (@) is not Ctrl+Alt", comboFromEvent(ev("@", { ctrlKey: true, altKey: true, altGr: true })) === "@");
check("modifier only → null", comboFromEvent(ev("Control", { ctrlKey: true })) === null);
check("dead key → null", comboFromEvent(ev("Dead")) === null);
check("Space/arrows/Esc names", comboFromEvent(ev(" ")) === "Space" && comboFromEvent(ev("ArrowLeft")) === "Left" && comboFromEvent(ev("Escape")) === "Esc");
check("plus/minus/equal keys never contain the separator", comboFromEvent(ev("+")) === "Plus" && comboFromEvent(ev("-")) === "Minus" && comboFromEvent(ev("=")) === "Equal");
check("German minus/plus keys: '+' key on QWERTZ", comboFromEvent(ev("+")) === "Plus");
check("modifier order is canonical", comboFromEvent(ev("k", { shiftKey: true, ctrlKey: true, altKey: true, metaKey: true })) === "Ctrl+Alt+Shift+Win+K");
check("normalize aliases", normalizeCombo("shift + control + space") === "Ctrl+Shift+Space" && normalizeCombo("meta+l") === "Win+L" && normalizeCombo("ctrl+f5") === "Ctrl+F5");
check("parseCombo", JSON.stringify(parseCombo("Ctrl+Shift+K")) === JSON.stringify({ mods: ["Ctrl", "Shift"], key: "K" }));

// ---- display
check("English caps", formatCombo("Ctrl+Z") === "Ctrl+Z" && formatCombo("Left") === "←");
check("German caps", formatCombo("Ctrl+Delete", "de-DE") === "Strg+Entf" && formatCombo("Shift+Space", "de") === "Umschalt+Leertaste", formatCombo("Ctrl+Delete", "de-DE"));
check("keyCaps split", keyCaps("Ctrl+Alt+Plus").length === 3 && keyCaps("Ctrl+Alt+Plus")[2] === "+");
check("tip follows the binding", tip("Undo", "markup.undo") === "Undo (Ctrl+Z)" && tip("Undo", "markup.undo", { "markup.undo": "Alt+U" }) === "Undo (Alt+U)");
check("tip when unbound has no parentheses", tip("Undo", "markup.undo", { "markup.undo": "" }) === "Undo");

// ---- matching
check("matchKey default", matchKey(ev("z", { ctrlKey: true }), "markup.undo"));
check("matchKey wrong modifier", !matchKey(ev("z"), "markup.undo") && !matchKey(ev("z", { ctrlKey: true, shiftKey: true }), "markup.undo"));
check("matchKey uses the override at once", matchKey(ev("u", { altKey: true }), "markup.undo", { "markup.undo": "Alt+U" }) && !matchKey(ev("z", { ctrlKey: true }), "markup.undo", { "markup.undo": "Alt+U" }));
check("unbound never matches", !matchKey(ev("Escape"), "palette.close", { "palette.close": "" }));
check("matchStep plain/shift", matchStep(ev("ArrowLeft"), "watermark.left") === "step" && matchStep(ev("ArrowLeft", { shiftKey: true }), "watermark.left") === "big" && matchStep(ev("ArrowRight"), "watermark.left") === null);
check("matchStep with a custom key", matchStep(ev("a", { shiftKey: true }), "watermark.left", { "watermark.left": "A" }) === "big");
check("Ctrl+Enter", matchKey(ev("Enter", { ctrlKey: true }), "tool.start") && !matchKey(ev("Enter"), "tool.start"));

// ---- conflicts
check("same group conflicts", conflictsFor("markup.undo", "Ctrl+Y").map((k) => k.id).join() === "markup.redo");
check("different tool groups do not conflict", conflictsFor("watermark.left", "Right").map((k) => k.id).join() === "watermark.right");
check("app-wide shadows an editor shortcut", conflictsFor("app.palette", "Ctrl+Z").map((k) => k.id).join() === "markup.undo");
check("editor shortcut would be shadowed by app-wide", conflictsFor("markup.undo", "Ctrl+K").map((k) => k.id).join() === "app.palette");
check("global shadows everything", conflictsFor("hotkey.palette", "Ctrl+K").map((k) => k.id).includes("app.palette"));
check("palette Esc and app Esc are separate (modal)", conflictsFor("palette.close", "Esc").length === 0 && conflictsFor("app.back", "Esc").map((k) => k.id).join() === "");
check("free combo has no conflict", conflictsFor("markup.undo", "Ctrl+Alt+Q").length === 0);
check("conflict uses current overrides", conflictsFor("markup.undo", "Alt+U", { "markup.redo": "Alt+U" }).map((k) => k.id).join() === "markup.redo");

// ---- blocked and warned
check("Ctrl+Alt+Del blocked", !!checkCombo("Ctrl+Alt+Delete", "markup.undo").blocked && !!checkCombo("alt+ctrl+del".replace("del", "Delete"), "markup.undo").blocked);
check("Win+L blocked", !!checkCombo("Win+L", "app.palette").blocked);
check("Ctrl+Shift+Esc blocked", !!checkCombo("Ctrl+Shift+Esc", "app.palette").blocked);
check("Alt+F4 / Alt+Tab warn but allowed", !!checkCombo("Alt+F4", "app.palette").warning && !checkCombo("Alt+F4", "app.palette").blocked && !!checkCombo("Alt+Tab", "app.palette").warning);
check("any Win combo warns", !!checkCombo("Win+Q", "app.palette").warning);
check("text-editing combos warn", !!checkCombo("Ctrl+C", "markup.undo").warning);
check("plain combo is clean", JSON.stringify(checkCombo("Ctrl+Alt+Q", "markup.undo")) === "{}");
check("global needs a modifier", !!checkCombo("K", "hotkey.palette").blocked && !checkCombo("Ctrl+K", "hotkey.palette").blocked);
check("global rejects punctuation keys", !!checkCombo("Ctrl+Plus", "hotkey.palette").blocked && !checkCombo("Ctrl+F12", "hotkey.palette").blocked);

// ---- overrides
check("withBinding stores only changes", JSON.stringify(withBinding({}, "markup.undo", "Alt+U")) === '{"markup.undo":"Alt+U"}');
check("binding back to the default removes the override", JSON.stringify(withBinding({ "markup.undo": "Alt+U" }, "markup.undo", "ctrl+z")) === "{}");
check("locked rows can't be overridden", JSON.stringify(withBinding({}, "text.copy", "Ctrl+Q")) === "{}");
const rep = replaceBinding({}, "markup.undo", "Ctrl+Y");
check("replace unbinds the other action", rep["markup.undo"] === undefined && rep["markup.redo"] === "" && comboOf("markup.redo", rep) === "" && comboOf("markup.undo", rep) === "Ctrl+Z" || (rep["markup.redo"] === "" && comboOf("markup.undo", rep) === "Ctrl+Y"), JSON.stringify(rep));
check("replace result: undo has the combo, redo is unbound", comboOf("markup.undo", rep) === "Ctrl+Y" && comboOf("markup.redo", rep) === "");
check("reset one: remove its override", (() => { const o = { ...rep }; delete o["markup.redo"]; return comboOf("markup.redo", o) === "Ctrl+Y"; })());
check("cleanOverrides drops unknown ids, locked rows and defaults", JSON.stringify(cleanOverrides({ nope: "Ctrl+Q", "text.copy": "Ctrl+Q", "markup.undo": "Ctrl+Z", "markup.redo": "alt+r", "app.back": 5 })) === '{"markup.redo":"Alt+R"}');
check("cleanOverrides survives junk", JSON.stringify(cleanOverrides(null)) === "{}" && JSON.stringify(cleanOverrides("x")) === "{}");
check("changedIds counts the changes", changedIds({ "markup.redo": "Alt+R", "markup.undo": "Ctrl+Z" }).length === 1);
check("old hotkey setting migrates (non-default only)", JSON.stringify(migrateHotkey({ hotkey: "Ctrl+Alt+K" })) === '{"hotkey.palette":"Ctrl+Alt+K"}' && JSON.stringify(migrateHotkey({ hotkey: "Ctrl+Shift+Space" })) === "{}");
check("existing override wins over the old setting", migrateHotkey({ hotkey: "Ctrl+Alt+K", keybinds: { "hotkey.palette": "Ctrl+Alt+J" } })["hotkey.palette"] === "Ctrl+Alt+J");

// ---- search
check("search by name", searchBinds("undo").some((k) => k.id === "markup.undo"));
check("search by key", searchBinds("ctrl+z").map((k) => k.id).includes("markup.undo") && searchBinds("ctrl+z").every((k) => !k.id.startsWith("pixel")));
check("search by key with spaces", searchBinds("ctrl z").map((k) => k.id).includes("markup.undo"));
check("search by German key caps", searchBinds("strg z", {}, "de").map((k) => k.id).includes("markup.undo") && searchBinds("entf", {}, "de").map((k) => k.id).includes("markup.delete"));
check("search follows overrides", searchBinds("alt+u", { "markup.undo": "Alt+U" }).map((k) => k.id).join() === "markup.undo");
check("empty search lists all", searchBinds("  ").length === KEYBINDS.length);

console.log(fails ? `${fails} of ${n} failed` : `keybinds tests passed (${n})`);
process.exit(fails ? 1 : 0);
