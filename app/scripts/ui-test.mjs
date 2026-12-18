// UI test: drives the real interface (clicks, typing, keyboard) and takes screenshots.
// Usage: node scripts/ui-test.mjs <screenshot dir>
import { join, resolve } from "node:path";
import { mkdirSync } from "node:fs";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SHOTS = process.argv[2] ?? join(ROOT, "test", "shots");
mkdirSync(SHOTS, { recursive: true });
const kit = await connect();
const ev = kit.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const key = (k, extra = {}) => ev(`window.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true, ...${JSON.stringify(extra)} })), true`);
const clickText = (sel, text) => ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)}) && e.offsetParent); if (!el) return false; el.click(); return true; })()`);
const typeInto = (sel, text) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const set = Object.getOwnPropertyDescriptor(el.constructor.prototype, "value").set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ""`);

const OUT = join(ROOT, "test", "out");
const prevRoot = await useTestSettings(kit, OUT);

// --- home + search
await ev(`(() => { const k = window.__kit.state; k.nav.view = "home"; k.nav.cat = "All"; k.nav.query = ""; k.ui.dropped = []; return true; })()`);
await sleep(200);
check("home lists all tools", (await text("h1")) === "All tools" && Number(await text(".heading small")) === (await ev("window.__kit.TOOLS.length")));
await typeInto('input[aria-label="Search tools"]', "pdf");
await sleep(150);
const n = Number(await text(".heading small"));
// expected = tools whose name/desc/keywords mention "pdf" (same rule as the app's search), minus nothing
const expectPdf = await ev(`window.__kit.TOOLS.filter((t) => \`${"${t.name} ${t.desc} ${t.keywords ?? ''} ${t.cat}"}\`.toLowerCase().includes("pdf")).length`);
check("search filters", (await text("h1")) === "Search results" && n >= expectPdf - 2 && n <= expectPdf + 2 && n < (await ev(`window.__kit.TOOLS.length`)), `${n} results for "pdf" (about ${expectPdf} expected)`);
await kit.screenshot(join(SHOTS, "01-search.png"));
await typeInto('input[aria-label="Search tools"]', "");

// --- category + favorite
await clickText("aside button", "Audio");
await sleep(100);
const audioCount = await ev(`window.__kit.TOOLS.filter((t) => t.cat === "Audio").length`);
check("category filter", (await text("h1")) === "Audio" && Number(await text(".heading small")) === audioCount, `${await text(".heading small")} shown, ${audioCount} Audio tools`);
await ev(`document.querySelector(".tool .star").click(), true`);
await sleep(100);
await clickText("aside button", "Favorites");
await sleep(100);
check("favorite appears in Favorites", Number(await text(".heading small")) === 1);
await ev(`document.querySelector(".tool .star").click(), true`); // unstar again

// --- command palette
await key("k", { ctrlKey: true });
await sleep(200);
check("Ctrl+K opens palette", await ev(`!!document.querySelector("dialog[open] #results")`));
await typeInto("dialog[open] input", "jsn");
await sleep(150);
check("palette fuzzy search", (await ev(`document.querySelector("#results .selected")?.textContent ?? ""`)).includes("JSON Formatter"));
await kit.screenshot(join(SHOTS, "02-palette.png"));
await ev(`document.querySelector("dialog[open] input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })), true`);
await sleep(250);
check("Enter opens the tool", (await text("h1")) === "JSON Formatter");

// --- JSON tool
await typeInto("textarea", '{"b":1,"a":[1,2,{"c":true}]}');
await clickText("button", "Format");
await sleep(100);
const out = await ev(`document.querySelectorAll("textarea")[1].value`);
check("JSON format", out.includes('\n  "a": [') && out.includes('"c": true'));
await typeInto("textarea", '{"a": 1,, }');
await clickText("button", "Validate");
await sleep(100);
const err = await text(".err");
check("JSON error shows line/column", /line 1, column \d+/.test(err), err.trim());
await kit.screenshot(join(SHOTS, "03-json.png"));

// --- a file tool through the UI: Compress Video
await key("Escape");
await sleep(150);
check("Esc goes back home", (await ev(`window.__kit.state.nav.view`)) === "home");
await ev(`(async () => { const k = window.__kit; const t = k.toolById("compress-video");
  k.state.openTool("compress-video"); await new Promise(r => setTimeout(r, 100));
  k.state.addFiles(t, await k.backend.expandPaths([${JSON.stringify(join(ROOT, "test", "fixtures", "video1.mp4"))}, ${JSON.stringify(join(ROOT, "test", "fixtures", "video2.mp4"))}, ${JSON.stringify(join(ROOT, "test", "fixtures", "doc.pdf"))}])); return true; })()`);
await sleep(600);
check("wrong file type rejected with toast", (await text("#toast")).includes("skipped"), await text("#toast"));
check("file list shows 2 videos with durations", (await ev(`document.querySelectorAll(".work .line").length`)) === 2 && (await ev(`[...document.querySelectorAll(".work .line small")].some(s => s.textContent === "0:05")`)));
await clickText(".seg button", "High");
await kit.screenshot(join(SHOTS, "04-compress-files.png"));
await ev(`document.querySelector("#start").click(), true`);
await sleep(120);
check("job view shows progress", await ev(`!!document.querySelector("main progress")`));
await kit.screenshot(join(SHOTS, "05-compress-running.png"));
for (let i = 0; i < 100 && (await ev(`window.__kit.jobs.at(-1).status`)) === "running"; i++) await sleep(200);
await sleep(200);
const heading = await text("main h2");
check("job finishes", heading.startsWith("Finished"), heading);
check("results listed with Open buttons", (await ev(`[...document.querySelectorAll("main .line button")].filter(b => b.textContent === "Open").length`)) === 2);
await kit.screenshot(join(SHOTS, "06-compress-done.png"));

// --- jobs drawer
await ev(`document.querySelector("header button[title=Jobs]").click(), true`);
await sleep(200);
check("jobs drawer lists the job", (await ev(`document.querySelector("dialog.drawer")?.textContent ?? ""`)).includes("Compress Video"));
await kit.screenshot(join(SHOTS, "07-jobs.png"));
await key("Escape");
await ev(`document.querySelector("dialog.drawer")?.close(), true`);
await sleep(150);

// --- options remembered
await clickText("button", "New job");
await sleep(150);
check("options remembered after new job", await ev(`[...document.querySelectorAll(".seg button.on")].some(b => b.textContent === "High")`));

// --- settings + accent colour
await clickText("aside button", "Settings");
await sleep(400);
await ev(`document.querySelector('button.swatch[aria-label=sky]').click(), true`);
await sleep(100);
check("accent colour applies", (await ev(`getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()`)) === "#9cc8df");
await sleep(1500); // engine versions
check("engine versions shown", /\d/.test(await ev(`document.querySelectorAll(".preferences .line small")[1]?.textContent ?? ""`)));
await kit.screenshot(join(SHOTS, "08-settings.png"));
await ev(`document.querySelector('button.swatch[aria-label=mint]').click(), true`);

// --- drop-to-suggest (simulated: same state the drop handler sets)
await ev(`(async () => { const k = window.__kit; k.state.ui.dropped = await k.backend.expandPaths([${JSON.stringify(join(ROOT, "test", "fixtures", "doc.pdf"))}]); k.state.nav.view = "home"; k.state.nav.cat = "All"; return true; })()`);
await sleep(200);
const sugg = Number(await text(".heading small"));
check("dropped PDF suggests PDF tools only", (await text("h1")) === "Suggested tools" && sugg >= 11 && sugg <= 14, `${sugg} tools`);
await kit.screenshot(join(SHOTS, "09-drop-suggest.png"));
await ev(`window.__kit.state.ui.dropped = [], true`);

// --- narrow window layout (960x640)
await kit.send("Emulation.setDeviceMetricsOverride", { width: 960, height: 640, deviceScaleFactor: 1, mobile: false });
await ev(`(() => { const k = window.__kit; k.state.openTool("watermark-pdf"); return true; })()`);
await sleep(300);
check("no horizontal overflow at 960x640", await ev(`document.documentElement.scrollWidth <= 960 && document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth + 1`));
await kit.screenshot(join(SHOTS, "10-narrow-watermark.png"));
await kit.send("Emulation.clearDeviceMetricsOverride");

await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
await restoreSettings(kit, prevRoot);
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
kit.close();
process.exit(failed ? 1 : 0);
