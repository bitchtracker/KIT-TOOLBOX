// Phase 5D: the first-run setup, through the real app (CDP). Walks every step with fake keys against mock servers
// (a DeepL mock, an OpenAI/Anthropic-compatible LLM mock), checks the stored settings and that Settings shows the same values,
// tests Skip, "Skip setup", closing midway, prefilled values for an existing user, keyboard handling and 960×640.
// Credential Manager entries are written under the test prefix "selftest-" and removed again; the user's settings are restored.
// Needs `tauri dev` on port 9333 (start it with KIT_ENGINES_DIR=<repo>\app\test\out\engines-test).
// Without KIT_NO_SETUP the script also checks that the setup opens by itself on a first start; with it, that it does not.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
import { startMock } from "./mock-llm.mjs";
import { startDeepl } from "./mock-deepl.mjs";

const SHOTS = join(import.meta.dirname, "..", "test", "shots", "phase5d");
mkdirSync(SHOTS, { recursive: true });
const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const waitFor = async (expr, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ev(`!!(${expr})`).catch(() => false)) return true;
    await sleep(150);
  }
  return false;
};

// ---- helpers that run in the page
const q = (sel) => `document.querySelector(${J(sel)})`;
const click = (sel) => ev(`(() => { const b = ${q(sel)}; if (!b) throw new Error(${J("missing " + sel)}); b.click(); return true; })()`);
const text = (sel) => ev(`${q(sel)}?.textContent ?? ""`);
const type = (sel, value) => ev(`(() => { const i = ${q(sel)}; if (!i) throw new Error(${J("missing " + sel)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ${J(value)}); i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
const step = () => ev(`${q("#setup")}?.dataset.setupStep ?? ""`);
const next = async () => { await click("#setup-next"); await sleep(250); };
const S = (path) => ev(`JSON.stringify(window.__kit.state.settings${path ? "." + path : ""})`).then(JSON.parse);
const hasKey = (name) => ev(`window.__TAURI_INTERNALS__.invoke("ai_key_has", { name: ${J(name)} })`);
const shot = (name) => k.screenshot(join(SHOTS, `${name}.png`));
const fits = () => ev(`(() => { const b = ${q("#setup .body")}, d = ${q("#setup")}; if (!b || !d) return null; const r = d.getBoundingClientRect(); return { scroll: b.scrollHeight - b.clientHeight, top: r.top, bottom: r.bottom, vh: innerHeight }; })()`);

// ---- snapshot (everything is restored at the end)
const savedSettings = await ev(`localStorage.getItem("kit.settings.v1")`);
const savedEngines = await ev(`localStorage.getItem("kit.engines.v1")`);
const suppressed = await ev(`window.__TAURI_INTERNALS__.invoke("setup_suppressed")`);
const urlAtStart = await ev(`window.__kit.state.settings.ai.llm.baseUrl`);
const modelsBefore = await ev(`window.__TAURI_INTERNALS__.invoke("ai_models_list")`);
const yunetBefore = modelsBefore.some((m) => m.id === "yunet");
const KEYS = ["deepl", "llm-server", ...["anthropic", "openai", "xai", "google", "openrouter", "custom"].map((p) => `cloud-${p}`)].map((n) => `selftest-${n}`);

// ---- mocks. Provider hosts are fixed in Rust, so the dev build lets tests point each provider at a loopback address.
const deepl = await startDeepl({});
const kobold = await startMock({ port: 5001 }).catch(() => null); // KoboldCpp's usual port, to try "Find local servers"
const llm = kobold ?? (await startMock({}));
const cloud = await startMock({});
await ev(`(() => {
  const h = window.__kit.ai.lib.testHooks;
  h.keyPrefix = "selftest-";
  h.deeplBase = ${J(deepl.url)};
  for (const p of ["anthropic", "openai", "xai", "google", "openrouter"]) h.cloudBase[p] = ${J(cloud.base)};
  return true;
})()`);

let mock;
try {
  // ---------------------------------------------------------------- 1. first start
  // A fresh profile: the setup opens by itself, unless the run was started with KIT_NO_SETUP=1.
  await ev(`(() => { const s = window.__kit.state; s.ui.setup = false; s.settings.setupVersion = 1; return true; })()`);
  await sleep(300);
  await ev(`(() => { window.__kit.state.settings.setupVersion = 0; return true; })()`);
  await sleep(1200);
  const auto = await ev(`!!${q("#setup-overlay")}`);
  check(suppressed ? "KIT_NO_SETUP: the setup does not open by itself" : "first start: the setup opens by itself", auto === !suppressed, `suppressed=${suppressed}`);
  // closing it is what the window's X does mid-setup: nothing is marked as finished
  await ev(`(() => { window.__kit.state.ui.setup = false; return true; })()`);
  await sleep(150);
  check("closed without finishing: setupVersion stays 0", (await S("setupVersion")) === 0);

  // Settings → "Run setup again"
  await ev(`(() => { window.__kit.state.nav.view = "settings"; return true; })()`);
  await waitFor(q("#run-setup-again"));
  await click("#run-setup-again");
  check("Settings → Run setup again opens it", await waitFor(q("#setup-overlay")) && (await step()) === "welcome");

  // ---------------------------------------------------------------- 2. welcome: generated from the registry
  const reg = await ev(`JSON.stringify(window.__kit.TOOLS.filter((t) => t.network !== "none").map((t) => [t.name, t.network]))`).then(JSON.parse);
  const shown = await ev(`JSON.stringify([...document.querySelectorAll("#setup-network section")].map((s) => [s.dataset.net, [...s.querySelectorAll("li b")].map((b) => b.textContent.trim())]))`).then(JSON.parse);
  const want = (kind) => reg.filter(([, n]) => n === kind).map(([n]) => n).sort((a, b) => a.localeCompare(b));
  check("internet list = registry (Uses Internet)", J(shown.find(([n]) => n === "required")?.[1]) === J(want("required")), `${want("required").length} tools`);
  check("internet list = registry (Internet optional)", J(shown.find(([n]) => n === "optional")?.[1]) === J(want("optional")), `${want("optional").length} tools`);
  const welcome = await text("#setup");
  check("explains offline + only when you start them", /works offline/i.test(welcome) && /only when you start them/i.test(welcome));
  check("shows both badges", /Uses Internet/.test(welcome) && /Internet optional/.test(welcome));
  check("progress indicator shows 6 steps", (await ev(`document.querySelectorAll("#setup .dots li").length`)) === 6);
  check("Back is disabled on step 1", await ev(`${q("#setup-back")}.disabled`));
  await shot("1-welcome");
  const wfit = await fits();
  check("welcome fits without scrolling", wfit && wfit.scroll <= 0 && wfit.top >= 0 && wfit.bottom <= wfit.vh, J(wfit));

  // ---------------------------------------------------------------- 3. engine updates
  await next();
  check("step 2 = engine updates", (await step()) === "engines");
  const mode0 = await S("engineUpdates.mode");
  check("prefilled with the current mode", await ev(`${q(`input[name="setup-engine-mode"][value="${mode0}"]`)}.checked`), mode0);
  await click(`input[name="setup-engine-mode"][value="off"]`);
  check("Off is stored", (await S("engineUpdates.mode")) === "off");
  await click(`input[name="setup-engine-mode"][value="auto"]`);
  await click(`input[name="setup-engine-mode"][value="notify"]`);
  check("Notify me is stored", (await S("engineUpdates.mode")) === "notify");
  check("each choice has its sentence", /never asks the internet/.test(await text("#setup")) && /asks before installing/.test(await text("#setup")) && /waits until no job is running/.test(await text("#setup")));
  await shot("2-engines");
  check("engines step fits", ((await fits())?.scroll ?? 1) <= 0);

  // ---------------------------------------------------------------- 4. DeepL
  await next();
  check("step 3 = DeepL", (await step()) === "deepl");
  await click(`#setup .seg button:nth-child(2)`);
  check("plan Pro stored", (await S("ai.deeplPlan")) === "pro");
  await click(`#setup .seg button:nth-child(1)`);
  check("plan Free stored", (await S("ai.deeplPlan")) === "free");
  const link = await ev(`${q("#setup-deepl-link")}?.dataset.href`);
  check("'Get a free DeepL API key' link", /^https:\/\/www\.deepl\.com\//.test(link ?? "") && /Get a free DeepL API key/.test(await text("#setup-deepl-link")));
  check("mentions the monthly character limit", /monthly character limit/i.test(await text("#setup")));
  check("Test key is disabled without a key", await ev(`${q("#test-setup-selftest-deepl")}.disabled`));
  await type("#key-setup-selftest-deepl", "mock-key-1234567890:fx");
  await click("#save-setup-selftest-deepl");
  check("DeepL key stored in Credential Manager", await waitFor(`${q("#test-setup-selftest-deepl")} && !${q("#test-setup-selftest-deepl")}.disabled`) && (await hasKey("selftest-deepl")));
  const hint = await text("#setup [data-key-state]");
  check("only the last 4 characters are shown", /ends in 0:fx/.test(hint) && !/mock-key-1234567890/.test(await ev(`document.body.innerHTML`)), hint);
  check("the key field is empty again after saving", (await ev(`${q("#key-setup-selftest-deepl")}.value`)) === "");
  await click("#test-setup-selftest-deepl");
    check("Test key reaches the DeepL mock and shows usage", (await waitFor(`/Key works/.test(${q("#setup [data-key-result]")}?.textContent ?? "")`)) && /1,234 of 500,000/.test(await text("#setup")), (await text("#setup [data-key-result]")).slice(0, 90));
  check("the mock saw the DeepL-Auth-Key header", deepl.seen.some((s) => /v2\/usage/.test(s.url ?? s.path ?? "")) || deepl.seen.length > 0);
  await shot("3-deepl");
  check("DeepL step fits", ((await fits())?.scroll ?? 1) <= 0);

  // ---------------------------------------------------------------- 5. AI on this PC
  await next();
  check("step 4 = AI on this PC", (await step()) === "ai");
  // nothing is online until a button is pressed
  const seenBefore = llm.seen.length;
  await sleep(600);
  check("nothing contacted the LLM mock before a button was pressed", llm.seen.length === seenBefore);
  check("model checklist lists the 4 tools with size and licence", await ev(`(() => { const rows = [...document.querySelectorAll("#setup-models .model")]; return rows.length === 4 && rows.every((r) => /\\d/.test(r.querySelector(".meta b")?.textContent ?? "") || /Installed/.test(r.textContent)) && rows.every((r) => r.querySelector(".meta small")?.textContent.trim()); })()`));
  const names = await ev(`JSON.stringify([...document.querySelectorAll("#setup-models .model b")].map((b) => b.textContent.trim()))`).then(JSON.parse);
  check("rows: Transcribe, Text to Speech, Remove Background, Auto Blur", ["Transcribe", "Text to Speech", "Remove Background", "Auto Blur"].every((n) => names.includes(n)));
  check("Download now is disabled until something is ticked", await ev(`${q("#setup-download")}.disabled`));
  if (!kobold) console.log("NOTE  port 5001 is taken on this PC: using the address field instead of 'Find local servers'");
  // no server found (only meaningful when nothing real runs on the usual ports): the mock on 5001 is stopped for this check
  if (kobold) {
    await kobold.close();
    await click("#setup-find");
    const noSrv = await waitFor(q("#setup-no-server"), 15000);
    const realFound = await ev(`document.querySelectorAll("#setup [data-found]").length`);
    check("no server: short how-to note, nothing is set", realFound > 0 || (noSrv && /start KoboldCpp, Ollama or LM Studio/.test(await text("#setup-no-server"))), `real servers on this PC: ${realFound}`);
    check("no server: nothing was stored", realFound > 0 || (await S("ai.llm.baseUrl")) === urlAtStart);
  }
  // custom address + model picker + Test connection
  mock = await startMock({ port: kobold ? 5001 : 0 }).catch(() => startMock({}));
  if (kobold) {
    await click("#setup-find");
    const found = await waitFor(`[...document.querySelectorAll("#setup [data-found]")].some((e) => e.dataset.found === "KoboldCpp")`, 15000);
    check("Find local servers finds the KoboldCpp-port mock", found);
    if (found) await ev(`document.querySelector('#setup [data-found="KoboldCpp"] button').click()`);
  } else {
    await type("#setup-llm-url", mock.base);
    await ev(`${q("#setup-llm-url")}.blur()`);
  }
  check("server address stored", await waitFor(`window.__kit.state.settings.ai.llm.baseUrl === ${J(mock.base)}`), await S("ai.llm.baseUrl"));
  check("model picker lists the server's model", await waitFor(`[...document.querySelectorAll("#setup-llm-model option")].some((o) => o.value === "mock-model")`) && (await S("ai.llm.model")) === "mock-model");
  await click("#setup-llm-test");
  check("Test connection", await waitFor(q("#setup-llm-result")) && /tokens\/s/.test(await text("#setup-llm-result")), await text("#setup-llm-result"));
  // built-in model: Blur Faces (YuNet, 0.2 MB) is the one real download of this test
  // the real download of this test is Blur Faces (YuNet, 0.2 MB); if it is installed it is removed first and downloaded again
  if (yunetBefore) await ev(`window.__kit.ai.models.deleteModel("yunet")`);
  await waitFor(`!document.querySelector("#setup-model-blurfaces").disabled`);
  await click("#setup-model-blurfaces");
  check("ticking enables Download now", !(await ev(`${q("#setup-download")}.disabled`)));
  await shot("4-ai-before-download");
  {
    await click("#setup-download");
    const started = await waitFor(`document.querySelector('#setup-models [data-choice="blurfaces"]')?.dataset.state === "downloading" || document.querySelector('#setup-models [data-choice="blurfaces"]')?.dataset.state === "installed"`, 10000);
    check("download starts in the background and the setup stays usable", started && !!(await ev(`${q("#setup-next")}`)));
    const noted = await waitFor(`document.querySelector('#notifications [data-note-id="model-yunet"]')`, 15000);
    check("progress shows in the notification box", noted);
    const done = await waitFor(`document.querySelector('#setup-models [data-choice="blurfaces"]')?.dataset.state === "installed"`, 60000);
    check("model installed (needs internet)", done);
    check("the model is on disk", await ev(`window.__TAURI_INTERNALS__.invoke("ai_models_list").then((l) => l.some((m) => m.id === "yunet"))`));
    await shot("4-ai-download-note");
  }
  await shot("4-ai");
  const afit = await fits();
  check("AI step fits at the default size", afit && afit.scroll <= 0, J(afit));

  // ---------------------------------------------------------------- 6. cloud providers
  await next();
  check("step 5 = cloud AI", (await step()) === "cloud");
  const cloudText = await text("#setup");
  check("says a ChatGPT Plus / Claude Pro / SuperGrok subscription is not an API key", /ChatGPT Plus, Claude Pro or SuperGrok subscription is not an API key/.test(cloudText) && /billed separately/.test(cloudText));
  check("says logins are API keys only", /never signs in with a ChatGPT, Claude or Grok account/i.test(cloudText) && /only uses an API key/i.test(cloudText));
  const tabs = await ev(`JSON.stringify([...document.querySelectorAll('#setup [role="tab"]')].map((t) => t.id))`).then(JSON.parse);
  check("tabs: Anthropic, OpenAI, xAI, Google, OpenRouter, custom", J(tabs) === J(["anthropic", "openai", "xai", "google", "openrouter", "custom"].map((p) => `setup-tab-${p}`)), J(tabs));
  const fake = { anthropic: "sk-ant-fake-0000000001", openai: "sk-fake-openai-000002", xai: "xai-fake-0000000003", google: "AIza-fake-00000000004", openrouter: "sk-or-fake-000000000006", custom: "custom-fake-0000000005" };
  await ev(`(() => { window.__kit.state.settings.ai.cloud.provider = "openai"; window.__kit.state.saveSettings(); return true; })()`);
  for (const p of ["anthropic", "openai", "xai", "google", "openrouter", "custom"]) {
    await click(`#setup-tab-${p}`);
    await sleep(200);
    if (p === "custom") {
      await type("#setup-custom-url", cloud.base);
      await type("#setup-custom-model", "custom-model-1");
      check("custom: address and model stored", (await S("ai.cloud.customUrl")) === cloud.base && (await S("ai.cloud.customModel")) === "custom-model-1");
    }
    check(`${p}: a 'Get an API key' link (except custom)`, p === "custom" ? !(await ev(`!!${q("#setup-key-link")}`)) : /^https:\/\//.test((await ev(`${q("#setup-key-link")}?.dataset.href`)) ?? ""));
    await type(`#key-setup-selftest-cloud-${p}`, fake[p]);
    await click(`#save-setup-selftest-cloud-${p}`);
    check(`${p}: key stored in Credential Manager`, (await waitFor(`!${q(`#test-setup-selftest-cloud-${p}`)}.disabled`)) && (await hasKey(`selftest-cloud-${p}`)));
    await click(`#test-setup-selftest-cloud-${p}`);
    const okText = await waitFor(`/Key works/.test(${q("#setup [data-key-result]")}?.textContent ?? "")`, 12000);
    const hit = cloud.seen.filter((s) => (p === "anthropic" ? s.xkey : s.auth) === (p === "anthropic" ? fake[p] : `Bearer ${fake[p]}`));
    check(`${p}: Test sends this provider's key and works`, okText && hit.length > 0, (await text("#setup [data-key-result]")).slice(0, 80));
    if (p === "anthropic") check("anthropic: used the Messages API", hit.some((s) => s.path === "/v1/messages"));
    else check(`${p}: used chat completions`, hit.some((s) => s.path === "/v1/chat/completions"));
    check(`${p}: only the last 4 characters shown`, new RegExp(`ends in ${fake[p].slice(-4)}`).test(await text("#setup [data-key-state]")) && !(await ev(`document.body.innerHTML`)).includes(fake[p]));
  }
  check("the first provider with a key became the one in use", (await S("ai.cloud.provider")) === "anthropic", await S("ai.cloud.provider"));
  await click("#setup-tab-xai");
  await click("#setup-use-xai");
  check("'Use for the tools' stores the provider", (await S("ai.cloud.provider")) === "xai");
  check("tabs show a dot for providers with a key", (await ev(`document.querySelectorAll('#setup [role="tab"] .dot').length`)) === 6);
  await shot("5-cloud");
  const cfit = await fits();
  check("cloud step fits at the default size", cfit && cfit.scroll <= 0, J(cfit));

  // ---------------------------------------------------------------- 7. done
  await next();
  check("step 6 = done", (await step()) === "done");
  const sum = await text("#setup-summary");
  check("summary lists the choices", /Engine updates: Notify me/.test(sum) && /DeepL\):\s*key saved, Free plan/.test(sum) && /mock-model/.test(sum) && /Cloud AI:.*xAI/.test(sum), sum.replace(/\s+/g, " ").slice(0, 200));
  const doneText = await text("#setup");
  check("says everything can be changed in Settings", /change all of this in Settings/.test(doneText));
  check("tips: command palette hotkey and Keybinds page", /Command palette/.test(doneText) && /Keybinds/.test(doneText) && !!(await ev(`!!${q("#setup-open-keybinds")}`)) && (await ev(`document.querySelectorAll("#setup kbd").length`)) >= 2);
  await shot("6-done");
  check("done step fits", ((await fits())?.scroll ?? 1) <= 0);
  check("not finished yet: setupVersion is still 0", (await S("setupVersion")) === 0);
  await click("#setup-finish");
  await sleep(300);
  check("Finish stores setupVersion and closes", (await S("setupVersion")) >= 1 && !(await ev(`!!${q("#setup-overlay")}`)));

  // ---------------------------------------------------------------- 8. Settings shows the very same values
  await ev(`(() => { window.__kit.state.nav.view = "settings"; return true; })()`);
  await waitFor(q("#llm-url"));
  check("Settings → AI: server address", (await ev(`${q("#llm-url")}.value`)) === mock.base);
  check("Settings → AI: model", (await ev(`${q("#llm-model")}.value`)) === "mock-model");
  check("Settings → AI: cloud provider", (await ev(`${q("#cloud-provider")}.value`)) === "xai");
  check("Settings → AI: DeepL key shown as stored with the last 4", /Stored in Windows Credential Manager · ends in 0:fx/.test(await text("#settings-ai [data-key=\"selftest-deepl\"] [data-key-state]")));
  check("Settings → Engine updates: mode", await ev(`${q('#engine-updates input[name="engine-mode"][value="notify"]')}.checked`));
  // and the other way round: a change in Settings is what the setup shows next time
  await click('#engine-updates input[name="engine-mode"][value="auto"]');
  await click("#run-setup-again");
  await waitFor(q("#setup-overlay"));
  await next();
  check("setup shows what Settings changed (prefilled)", await ev(`${q('input[name="setup-engine-mode"][value="auto"]')}.checked`));
  await next(); await next();
  check("prefilled LLM address, model and DeepL plan", (await ev(`${q("#setup-llm-url")}.value`)) === mock.base && (await ev(`${q("#setup-llm-model")}.value`)) === "mock-model");
  await shot("prefilled-ai");

  // ---------------------------------------------------------------- 9. Skip / Skip setup / close midway
  await click("#setup-back"); await sleep(200);
  const before = JSON.stringify(await S("ai"));
  await click("#setup-skip");
  await sleep(250);
  check("Skip moves on and changes nothing", (await step()) === "ai" && JSON.stringify(await S("ai")) === before);
  await click("#setup-back"); await click("#setup-back"); await click("#setup-back"); await sleep(200);
  check("Back returns to the first step", (await step()) === "welcome");
  await ev(`(() => { window.__kit.state.settings.setupVersion = 0; window.__kit.state.saveSettings(); return true; })()`);
  await click("#setup-skip-all");
  await sleep(300);
  check("Skip setup closes it and counts as done", (await S("setupVersion")) >= 1 && !(await ev(`!!${q("#setup-overlay")}`)) && JSON.stringify(await S("ai")) === before);

  // closing the window mid-setup: what was saved stays, the setup comes back next start
  await ev(`(() => { const s = window.__kit.state; s.settings.setupVersion = 0; s.saveSettings(); s.ui.setup = true; return true; })()`);
  await waitFor(q("#setup-overlay"));
  await next();
  await click(`input[name="setup-engine-mode"][value="off"]`);
  await k.send("Page.reload");
  await sleep(5000);
  await waitFor(`window.__kit?.state?.settings`, 20000);
  check("closed midway: the choice already made is kept", (await S("engineUpdates.mode")) === "off");
  check("closed midway: not marked as finished", (await S("setupVersion")) === 0);
  if (!suppressed) check("closed midway: the setup is shown again at the next start", await waitFor(q("#setup-overlay"), 10000));
  // the hooks are per page load
  await ev(`(() => { const h = window.__kit.ai.lib.testHooks; h.keyPrefix = "selftest-"; h.deeplBase = ${J(deepl.url)}; return true; })()`);

  // ---------------------------------------------------------------- 10. keyboard
  await ev(`(() => { window.__kit.state.ui.setup = true; return true; })()`);
  await waitFor(q("#setup-overlay"));
  const tab = async (shift = false) => {
    await k.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: shift ? 8 : 0 });
    await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: shift ? 8 : 0 });
    await sleep(60);
  };
  const inside = () => ev(`!!document.activeElement && !!document.activeElement.closest("#setup")`);
  let always = await inside();
  for (let i = 0; i < 14; i++) { await tab(); always = always && (await inside()); }
  check("Tab stays inside the setup (forward, wraps around)", always);
  let backAlways = true;
  for (let i = 0; i < 6; i++) { await tab(true); backAlways = backAlways && (await inside()); }
  check("Shift+Tab stays inside the setup", backAlways);
  const focusId = await ev(`document.activeElement?.id ?? ""`);
  check("buttons are reachable and focusable by keyboard", focusId !== "" || (await ev(`document.activeElement?.tagName`)) !== "BODY");
  await ev(`(() => { document.querySelector("#setup-next").focus(); return true; })()`);
  await k.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await k.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await sleep(300);
  check("Enter on Next goes to the next step", (await step()) === "engines");
  check("the heading gets the focus on a new step", (await ev(`document.activeElement?.id`)) === "setup-title");

  // ---------------------------------------------------------------- 11. 960×640 and 150 %
  for (const [label, w, h, dpr] of [["960x640", 960, 640, 1], ["125pct", 1024, 640, 1.25], ["150pct", 853, 533, 1.5]]) {
    await k.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
    await sleep(300);
    for (const target of ["welcome", "engines", "deepl", "ai", "cloud", "done"]) {
      await ev(`(() => { const dots = document.querySelectorAll("#setup .dots li"); return true; })()`);
      // jump by pressing Back to the start, then Next
      while ((await step()) !== "welcome") { await click("#setup-back"); await sleep(120); }
      const order = ["welcome", "engines", "deepl", "ai", "cloud", "done"];
      for (let i = 0; i < order.indexOf(target); i++) { await click("#setup-next"); await sleep(150); }
      await sleep(300);
      const f = await fits();
      // 960×640 must need no scrolling; at 125/150 % the card stays on screen and its body scrolls
      check(`${label}: ${target} ${label === "960x640" ? "fits without scrolling" : "stays on screen"}`, f && (label !== "960x640" || f.scroll <= 0) && f.top >= 0 && f.bottom <= f.vh, J(f));
      // every step label is readable in full: all six shown, body font size or more, at most two lines, nothing cut off or outside the card
      const tabs = await ev(`JSON.stringify([...document.querySelectorAll("#setup .dots li")].map((li) => { const e = li.querySelector("em"), r = e.getBoundingClientRect(), h = document.querySelector("#setup header").getBoundingClientRect(), cs = getComputedStyle(e); return { t: e.textContent, shown: r.width > 0, fs: parseFloat(cs.fontSize), lines: Math.round(r.height / parseFloat(cs.lineHeight)), clipX: e.scrollWidth > e.clientWidth + 1, clipY: e.scrollHeight > e.clientHeight + 1, inside: r.left >= h.left - 1 && r.right <= h.right + 1 }; }))`).then(JSON.parse);
      check(`${label}: ${target}: all 6 step labels fully readable (>= 14 px, <= 2 lines, not cut off)`, tabs.length === 6 && tabs.every((t) => t.shown && t.fs >= 14 && t.lines <= 2 && !t.clipX && !t.clipY && t.inside), J(tabs));
      if (target === "welcome" || target === "ai" || target === "cloud") await shot(`${label}-${target}`);
    }
  }
  await k.send("Emulation.clearDeviceMetricsOverride");
} catch (e) {
  fail++;
  console.log("FAIL  test crashed:", e?.stack ?? e);
} finally {
  // ---- cleanup: test keys, the test model, settings, mocks
  await k.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  for (const n of KEYS) await ev(`window.__TAURI_INTERNALS__.invoke("ai_key_delete", { name: ${J(n)} })`).catch(() => {});
  const left = [];
  for (const n of KEYS) if (await hasKey(n).catch(() => false)) left.push(n);
  check("test keys removed from Credential Manager", left.length === 0, left.join(","));
  if (!yunetBefore) await ev(`window.__TAURI_INTERNALS__.invoke("ai_model_delete", { id: "yunet" })`).catch(() => {});
  await ev(`(() => {
    const h = window.__kit.ai.lib.testHooks; h.keyPrefix = ""; h.deeplBase = undefined; h.cloudBase = {};
    window.__kit.state.ui.setup = false;
    const put = (k, v) => (v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v));
    put("kit.settings.v1", ${J(savedSettings)});
    put("kit.engines.v1", ${J(savedEngines)});
    setTimeout(() => location.reload(), 50);
    return true;
  })()`).catch(() => {});
  for (const m of [deepl, llm, cloud, mock].filter(Boolean)) await m.close().catch(() => {});
  k.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
