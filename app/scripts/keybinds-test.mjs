// Phase 5B: Keybinds page, through the real app with real key events (CDP Input.dispatchKeyEvent).
// Records a new binding, uses it, resets it, checks conflicts / blocked combos / the global hotkey / "Standard Settings",
// and a German (QWERTZ) layout: letters follow the labelled key, not the physical one. Restores the user's settings.
// Needs `tauri dev` with --remote-debugging-port=9333.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
mkdirSync(join(import.meta.dirname, "..", "test", "shots", "phase5b"), { recursive: true });

const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

// ---- real key events. mods: Alt=1 Ctrl=2 Meta=4 Shift=8. `code` is the physical key (QWERTZ: Y sits where Z is on QWERTY).
const MOD_BITS = { Alt: 1, Ctrl: 2, Win: 4, Shift: 8 };
const MOD_KEYS = { Ctrl: ["Control", "ControlLeft", 17], Alt: ["Alt", "AltLeft", 18], Shift: ["Shift", "ShiftLeft", 16], Win: ["Meta", "MetaLeft", 91] };
async function press(key, { mods = [], code = "", vk = 0, hold = 0 } = {}) {
  let bits = 0;
  for (const m of mods) {
    bits |= MOD_BITS[m];
    const [kk, cc, v] = MOD_KEYS[m];
    await k.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: kk, code: cc, windowsVirtualKeyCode: v, modifiers: bits });
  }
  const text = key.length === 1 && !mods.includes("Ctrl") && !mods.includes("Alt") ? key : undefined;
  await k.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code: code || `Key${key.toUpperCase()}`, windowsVirtualKeyCode: vk || key.toUpperCase().charCodeAt(0), modifiers: bits, text });
  if (hold) await sleep(hold);
  await k.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: code || `Key${key.toUpperCase()}`, windowsVirtualKeyCode: vk || key.toUpperCase().charCodeAt(0), modifiers: bits });
  for (const m of [...mods].reverse()) {
    bits &= ~MOD_BITS[m];
    const [kk, cc, v] = MOD_KEYS[m];
    await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: kk, code: cc, windowsVirtualKeyCode: v, modifiers: bits });
  }
  await sleep(120);
}
const q = (sel) => ev(`document.querySelector(${J(sel)})?.textContent?.trim() ?? ""`);
const exists = (sel) => ev(`!!document.querySelector(${J(sel)})`);
const click = (sel) => ev(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.click(); return true; })()`);
const row = (id) => `[data-kb="${id}"]`;
const binds = () => ev(`JSON.stringify(window.__kit.state.settings.keybinds)`).then(JSON.parse);
const combo = (id) => ev(`document.querySelector('[data-kb="${id}"] .caps')?.dataset.combo ?? ""`);
const view = () => ev(`window.__kit.state.nav.view`);
const paletteOpen = () => ev(`window.__kit.state.ui.palette`);
async function goKeybinds() {
  await ev(`(() => { const s = window.__kit.state; s.ui.palette = false; s.nav.view = "home"; return true; })()`);
  await sleep(150);
  await click("#nav-keybinds");
  await sleep(250);
}
async function edit(id) {
  await click(`${row(id)} .kb-edit`);
  await sleep(120);
}

// ---- snapshot (restored at the end)
const snap = await ev(`JSON.stringify({ keybinds: window.__kit.state.settings.keybinds, hotkeyEnabled: window.__kit.state.settings.hotkeyEnabled, raw: localStorage.getItem("kit.settings.v1") })`).then(JSON.parse);
await ev(`(() => { window.__errs = []; if (!window.__errHooked2) { window.__errHooked2 = true; const ce = console.error.bind(console); console.error = (...a) => { window.__errs.push(a.map(String).join(" ")); ce(...a); }; window.addEventListener("error", (e) => window.__errs.push(String(e.message))); } window.__kit.state.settings.keybinds = {}; return true; })()`);

try {
  // ---- page + sidebar
  await goKeybinds();
  check("Keybinds button sits directly above Settings and opens the page", await ev(`(() => { const b = [...document.querySelectorAll("aside .bottom button")]; return b.length === 2 && b[0].textContent.trim() === "Keybinds" && b[1].textContent.trim() === "Settings"; })()`) && (await view()) === "keybinds" && (await q("h1")) === "Keybinds");
  const ids = await ev(`JSON.stringify([...document.querySelectorAll("[data-kb]")].map((e) => e.dataset.kb))`).then(JSON.parse);
  check("every registry action has a row", ids.length >= 44 && ["hotkey.palette", "app.palette", "markup.undo", "watermark.left", "pixel.flash", "spectro.play", "clean.unlock", "text.copy"].every((i) => ids.includes(i)), `${ids.length} rows`);
  check("global, app and tool sections are shown", await ev(`["Global","App","Tools & editors"].every((s) => document.querySelector('section[data-scope="' + s + '"]'))`));
  check("locked rows show a lock and no Edit button", (await exists(`${row("clean.unlock")} .lockicon`)) && !(await exists(`${row("clean.unlock")} .kb-edit`)) && !(await exists(`${row("text.copy")} .kb-edit`)));
  check("Standard Settings is disabled while nothing is changed", await ev(`document.querySelector("#kb-reset-all").disabled`));
  check("Settings keeps a link to Keybinds", await (async () => { await ev(`window.__kit.state.nav.view = "settings"`); await sleep(250); const ok = await exists("#settings-keybinds-link") && !(await exists("#hotkey-input")); await click("#settings-keybinds-link"); await sleep(200); return ok && (await view()) === "keybinds"; })());

  // ---- search
  await ev(`(() => { const i = document.querySelector("#kb-search"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "ctrl+z"); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await sleep(150);
  check("search by key finds Undo", await exists(row("markup.undo")) && !(await exists(row("pixel.flash"))));
  await ev(`(() => { const i = document.querySelector("#kb-search"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, "nudge"); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await sleep(150);
  check("search by name finds the nudge actions", (await ev(`document.querySelectorAll("[data-kb]").length`)) === 4);
  await ev(`(() => { const i = document.querySelector("#kb-search"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ""); i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  await sleep(100);

  // ---- record a new binding, use it, reset it
  await edit("app.palette");
  check("Edit shows the recording prompt", (await q("#kb-recording")).includes("Press the new shortcut"));
  await press("Escape", { code: "Escape", vk: 27 });
  check("Esc cancels the recording", !(await exists("#kb-recording")) && Object.keys(await binds()).length === 0 && (await view()) === "keybinds");
  await edit("app.palette");
  await k.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await k.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: 10 });
  await sleep(80);
  const live1 = await q("#kb-recording");
  await k.send("Input.dispatchKeyEvent", { type: "keyDown", key: "p", code: "KeyP", windowsVirtualKeyCode: 80, modifiers: 10, text: "P" });
  await sleep(80);
  const live2 = await q("#kb-recording");
  check("the combination is shown live while keys are held", /Ctrl\+Shift/.test(live1.replace(/Strg/, "Ctrl").replace(/Umschalt/, "Shift")) && /P/.test(live2), `${live1} → ${live2}`);
  check("nothing is saved before the keys are released", Object.keys(await binds()).length === 0);
  await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: "p", code: "KeyP", windowsVirtualKeyCode: 80, modifiers: 10 });
  await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifiers: 2 });
  await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 0 });
  await sleep(250);
  check("saved on release, stored as an override only", JSON.stringify(await binds()) === '{"app.palette":"Ctrl+Shift+P"}' && (await combo("app.palette")) === "Ctrl+Shift+P", JSON.stringify(await binds()));
  check("the row is marked changed and has a Reset button", (await exists(`${row("app.palette")}.changed`)) && (await exists(`${row("app.palette")} .kb-reset`)));
  check("persisted in settings storage", await ev(`JSON.parse(localStorage.getItem("kit.settings.v1")).keybinds["app.palette"] === "Ctrl+Shift+P" && !("hotkey" in JSON.parse(localStorage.getItem("kit.settings.v1")))`));
  await ev(`window.__kit.state.nav.view = "home"`);
  await sleep(200);
  await press("k", { mods: ["Ctrl"] });
  check("the old shortcut no longer opens the palette (no restart)", !(await paletteOpen()));
  await press("p", { mods: ["Ctrl", "Shift"] });
  check("the new shortcut opens it at once", await paletteOpen());
  await press("Escape", { code: "Escape", vk: 27 });
  check("Esc closes the palette", !(await paletteOpen()));
  check("tooltips and hints show the current binding", /shift|umschalt/i.test(await q('button[title="Command palette"] kbd')) && /P$/.test(await q('button[title="Command palette"] kbd')) && await ev(`(() => { window.__kit.state.openTool("compress-video"); return true; })()`) && (await sleep(300), await ev(`document.querySelector('button[aria-label="Back"]').title`)) === "Back (Esc)");
  await goKeybinds();
  await click(`${row("app.palette")} .kb-reset`);
  await sleep(250);
  check("per-row Reset restores the default and removes the override", JSON.stringify(await binds()) === "{}" && (await combo("app.palette")) === "Ctrl+K" && !(await exists(`${row("app.palette")} .kb-reset`)));
  await ev(`window.__kit.state.nav.view = "home"`);
  await sleep(200);
  await press("k", { mods: ["Ctrl"] });
  check("Ctrl+K works again", await paletteOpen());
  await press("Escape", { code: "Escape", vk: 27 });

  // ---- German (QWERTZ): the key labelled Z is physically where QWERTY has Y (code KeyY)
  await goKeybinds();
  await edit("app.palette");
  await press("z", { mods: ["Ctrl", "Shift"], code: "KeyY", vk: 90 });
  check("Ctrl+Shift + the key labelled Z records Ctrl+Shift+Z (not the physical position)", (await combo("app.palette")) === "Ctrl+Shift+Z", await combo("app.palette"));
  await ev(`window.__kit.state.nav.view = "home"`);
  await sleep(200);
  await press("y", { mods: ["Ctrl", "Shift"], code: "KeyZ", vk: 89 });
  check("the key labelled Y (physical Z) does not trigger it", !(await paletteOpen()));
  await press("z", { mods: ["Ctrl", "Shift"], code: "KeyY", vk: 90 });
  check("the key labelled Z triggers it", await paletteOpen());
  await press("Escape", { code: "Escape", vk: 27 });
  await goKeybinds();
  await click(`${row("app.palette")} .kb-reset`);
  await sleep(200);

  // ---- editor tooltips are built from the registry and follow edits at once
  await ev(`(() => { window.__kit.state.openTool("redact-image"); return true; })()`);
  await sleep(500);
  await ev(`window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths: [${J(join(import.meta.dirname, "..", "test", "fixtures", "text.png"))}] } }))`);
  await sleep(1500);
  const undoTitle = () => ev(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Undo")?.title ?? ""`);
  check("Undo's tooltip shows its shortcut", /Strg\+Z|Ctrl\+Z/.test(await undoTitle()), await undoTitle());
  await ev(`(() => { window.__kit.state.settings.keybinds = { "markup.undo": "Alt+U" }; return true; })()`);
  await sleep(200);
  check("…and follows a changed binding without a restart", /Alt\+U/.test(await undoTitle()), await undoTitle());
  await ev(`(() => { window.__kit.state.settings.keybinds = {}; return true; })()`);

  // ---- conflicts
  await goKeybinds();
  await edit("markup.redo");
  await press("z", { mods: ["Ctrl"], code: "KeyY", vk: 90 });
  check("a combo used in the same group asks before replacing", (await exists("#kb-pending")) && (await q("#kb-pending")).includes("Undo") && (await binds())["markup.redo"] === undefined);
  await click("#kb-pending-no");
  await sleep(100);
  check("Cancel keeps everything as it was", !(await exists("#kb-pending")) && (await combo("markup.redo")) === "Ctrl+Y" && (await combo("markup.undo")) === "Ctrl+Z");
  await edit("markup.redo");
  await press("z", { mods: ["Ctrl"], code: "KeyY", vk: 90 });
  await click("#kb-pending-yes");
  await sleep(250);
  const binds_ = await binds();
  check("Replace gives the combo to the new action and unbinds the old one", (await combo("markup.redo")) === "Ctrl+Z" && (await q(`${row("markup.undo")} .keys`)) === "Not set" && (() => { const b = binds_; return b["markup.redo"] === "Ctrl+Z" && b["markup.undo"] === "" && Object.keys(b).length === 2; })(), JSON.stringify(binds_));
  await edit("app.palette");
  await press("z", { mods: ["Ctrl"], code: "KeyY", vk: 90 });
  check("an app-wide shortcut that would shadow an editor one asks too", (await exists("#kb-pending")) && (await q("#kb-pending")).includes("Redo"));
  await click("#kb-pending-no");
  await edit("watermark.left");
  await press("ArrowRight", { code: "ArrowRight", vk: 39 });
  check("conflict check names the action", (await q("#kb-pending")).includes("Nudge the watermark right"));
  await click("#kb-pending-no");

  // ---- Standard Settings
  check("Standard Settings is enabled now", !(await ev(`document.querySelector("#kb-reset-all").disabled`)));
  await click("#kb-reset-all");
  await sleep(120);
  check("it asks first and names the number of changes", (await q("#kb-confirm")).includes("Reset all 2 changed keybinds to the standard settings?"));
  await click("#kb-confirm-no");
  check("Cancel keeps the changes", Object.keys(await binds()).length === 2 && !(await exists("#kb-confirm")));
  await click("#kb-reset-all");
  await click("#kb-confirm-yes");
  await sleep(500);
  check("Reset restores every default and stores nothing", JSON.stringify(await binds()) === "{}" && (await combo("markup.undo")) === "Ctrl+Z" && (await combo("markup.redo")) === "Ctrl+Y" && (await ev(`document.querySelector("#kb-reset-all").disabled`)));
  check("a confirmation toast appears", (await ev(`window.__kit.state.ui.toast`)).includes("reset to the standard settings"));

  // ---- blocked and warned combos
  await edit("app.palette");
  await press("Delete", { mods: ["Ctrl", "Alt"], code: "Delete", vk: 46 });
  check("Ctrl+Alt+Del can't be chosen", (await q('[data-note="err"]')).includes("reserved by Windows") && JSON.stringify(await binds()) === "{}");
  await edit("app.palette");
  await press("l", { mods: ["Win"], code: "KeyL", vk: 76 });
  check("Win+L can't be chosen", (await q('[data-note="err"]')).includes("Win+L"));
  await edit("app.palette");
  await press("F4", { mods: ["Alt"], code: "F4", vk: 115 });
  check("Alt+F4 warns but can be used", (await q("#kb-pending")).includes("Alt+F4 closes"));
  await click("#kb-pending-yes");
  await sleep(200);
  check("…and is saved after confirming", (await combo("app.palette")) === "Alt+F4");
  await click(`${row("app.palette")} .kb-reset`);
  await sleep(200);

  // ---- global hotkey (real RegisterHotKey through Rust)
  check("the global hotkey row has its on/off switch", await ev(`document.querySelector("#kb-global-switch").getAttribute("aria-checked")`) === "true");
  await edit("hotkey.palette");
  await press("K", { mods: ["Ctrl", "Alt", "Shift"], code: "KeyK", vk: 75 });
  await sleep(500);
  check("a free global combo is registered and saved", (await combo("hotkey.palette")) === "Ctrl+Alt+Shift+K" && (await binds())["hotkey.palette"] === "Ctrl+Alt+Shift+K", JSON.stringify(await binds()));
  await edit("hotkey.palette");
  await press("a", { code: "KeyA", vk: 65 });
  check("a global combo needs a modifier", (await q('[data-note="err"]')).includes("modifier") && (await combo("hotkey.palette")) === "Ctrl+Alt+Shift+K");
  // a combination another program (Windows itself) owns: registration fails, the old binding stays
  await edit("hotkey.palette");
  await press("e", { mods: ["Win"], code: "KeyE", vk: 69 });
  await click("#kb-pending-yes");
  await sleep(600);
  const kept = await combo("hotkey.palette");
  check("if Windows refuses the combo the error is shown and the old binding is kept", kept === "Ctrl+Alt+Shift+K" ? (await q('[data-note="err"]')).length > 5 : kept === "Win+E", `${kept} | ${await q('[data-note="err"]')}`);
  await click(`${row("hotkey.palette")} .kb-reset`);
  await sleep(600);
  check("Reset puts the default global hotkey back and re-registers it", (await combo("hotkey.palette")) === "Ctrl+Shift+Space" && JSON.stringify(await binds()) === "{}");
  // switching the global hotkey off and on
  await click("#kb-global-switch");
  await sleep(400);
  const off = await ev(`window.__kit.state.settings.hotkeyEnabled`);
  await click("#kb-global-switch");
  await sleep(400);
  check("the switch turns the global hotkey off and on", off === false && (await ev(`window.__kit.state.settings.hotkeyEnabled`)) === true);

  // ---- locked rows are not changed by settings either
  await ev(`(() => { window.__kit.state.settings.keybinds = { "text.copy": "Ctrl+Q", "clean.unlock": "Q" }; return true; })()`);
  await sleep(150);
  check("locked rows ignore stored overrides", (await q(`${row("text.copy")} .keys`)).includes("C") && !(await q(`${row("text.copy")} .keys`)).includes("Q"));
  await ev(`(() => { window.__kit.state.settings.keybinds = {}; return true; })()`);

  const errs = await ev(`window.__errs.slice()`);
  check("no console errors", errs.length === 0, J(errs).slice(0, 200));
  await k.screenshot(join(import.meta.dirname, "..", "test", "shots", "phase5b", "keybinds-page.png"));
} finally {
  // restore the user's settings exactly, including the global hotkey registration
  await ev(`(async () => { const s = window.__kit.state.settings; s.keybinds = ${J(snap.keybinds)}; s.hotkeyEnabled = ${J(snap.hotkeyEnabled)}; localStorage.setItem("kit.settings.v1", ${J(snap.raw)}); window.__kit.state.nav.view = "home"; window.__kit.state.ui.palette = false; return true; })()`);
  const accel = snap.hotkeyEnabled ? (snap.keybinds["hotkey.palette"] ?? "Ctrl+Shift+Space") : null;
  await ev(`window.__TAURI_INTERNALS__.invoke("hotkey_set", { accel: ${J(accel)} }).then(() => true, (e) => String(e))`);
  console.log(`${pass} passed, ${fail} failed`);
  k.close();
  process.exit(fail ? 1 : 0);
}
