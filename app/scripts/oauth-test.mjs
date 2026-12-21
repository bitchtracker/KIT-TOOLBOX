// Phase 6C: browser sign-in through the real app (CDP on 9333) against scripts/mock-oauth.mjs. Never touches openrouter.ai:
// debug hooks point the sign-in page and the key exchange at the mock and keep the browser closed; the script plays the
// browser itself and hits the app's real loopback listener (Rust). Credential Manager entries use the test prefix "selftest-".
// Run: node scripts/oauth-test.mjs   (dev app started with KIT_NO_SETUP=1)
import net from "node:net";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./cdp.mjs";
import { startOauth } from "./mock-oauth.mjs";

const SHOTS = join(import.meta.dirname, "..", "test", "shots", "phase6c");
mkdirSync(SHOTS, { recursive: true });
const mock = await startOauth();
const k = await connect();
const ev = k.evaluate;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : detail ? `  → ${detail}` : ""}`); };
const waitFor = async (expr, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ev(`!!(${expr})`).catch(() => false)) return true; await sleep(100); } return false; };
const q = (sel) => `document.querySelector(${J(sel)})`;
const click = (sel) => ev(`(${q(sel)}).click()`);
const text = (sel) => ev(`${q(sel)}?.innerText ?? ""`);
const H = "window.__kit.ai.oauth.oauthHooks";
const CRED = "selftest-cloud-openrouter";
const has = () => ev(`window.__kit.ai.client.refreshKey(${J(CRED)}).then(() => window.__kit.ai.client.keys[${J(CRED)}])`);
const marks = () => ev(`JSON.stringify(window.__kit.state.settings.ai.signedIn)`).then(JSON.parse);
const seen = async () => (await fetch(`${mock.url}/__seen`)).json();
const reachable = (port) => new Promise((res) => { const s = net.connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); res(true); }); s.once("error", () => res(false)); });
const start = async () => { await ev(`window.__authUrl = null; ${q("#signin-openrouter")}.click()`); return waitFor("window.__authUrl", 6000); };
const authParams = async () => new URL(await ev("window.__authUrl")).searchParams;

const savedAi = await ev(`JSON.stringify(window.__kit.state.settings.ai)`);
const savedNav = await ev(`window.__kit.state.nav.view`);

try {
  await ev(`(async () => {
    const h = window.__kit.ai.lib.testHooks; h.keyPrefix = "selftest-";
    const o = ${H}; o.authUrl = ${J(mock.url + "/auth")}; o.exchangeUrl = ${J(mock.url + "/api/v1/auth/keys")}; o.open = (u) => { window.__authUrl = u; };
    await window.__kit.ai.client.removeKey(${J(CRED)}).catch(() => {});
    window.__kit.state.settings.ai.signedIn = {};
    window.__kit.state.settings.ai.cloud.provider = "openrouter";
    window.__kit.state.nav.view = "settings";
    return 1;
  })()`);
  check("Settings → AI shows 'Sign in with browser' for OpenRouter", await waitFor(`${q("#signin-openrouter")} && /Sign in with browser/.test(${q("#signin-openrouter")}.innerText)`));
  check("a key can still be pasted instead", !!(await ev(`!!${q("#key-openrouter, #key-cloud-openrouter, [data-key] input[type=password]")}`)));
  await ev(`${q("#signin-openrouter")}.scrollIntoView()`);
  await k.screenshot(join(SHOTS, "1-openrouter-signed-out.png"));

  // ---------------------------------------------------------------- good flow
  check("click opens the sign-in page (hook) and shows 'Waiting for you in the browser'", (await start()) && /Waiting for you in the browser/.test(await text("#signin-state-openrouter")));
  await k.screenshot(join(SHOTS, "2-openrouter-waiting.png"));
  let p = await authParams();
  const cb = new URL(p.get("callback_url"));
  check("callback is http://127.0.0.1:<port>/callback", cb.hostname === "127.0.0.1" && cb.pathname === "/callback" && /^\d+$/.test(cb.port), cb.href);
  check("PKCE S256 challenge and a state are sent", p.get("code_challenge_method") === "S256" && p.get("code_challenge")?.length === 43 && (p.get("state")?.length ?? 0) >= 16);
  check("the listener really accepts connections", await reachable(Number(cb.port)));
  const { location } = await (await fetch(p.get("callback_url") ? `${mock.url}/auth?${new URL(await ev("window.__authUrl")).searchParams}` : "")).json();
  const page = await fetch(location);
  const html = await page.text();
  check("the browser tab gets 'You can close this tab and return to Kit'", page.status === 200 && /close this tab and return to Kit/.test(html), html.slice(0, 80));
  check("UI: 'Signed in to OpenRouter ✓'", await waitFor(`/Signed in to OpenRouter ✓/.test(${q("#signin-state-openrouter")}?.innerText ?? "")`));
  check("key is in Credential Manager", (await has()) === true);
  check("sign-in mark saved in settings (no token in it)", (await marks()).openrouter?.at > 0 && !/sk-or|key/i.test(J(await marks())));
  const all = await ev(`JSON.stringify(window.__kit.state.settings) + document.body.innerText + JSON.stringify(Object.entries(localStorage))`);
  check("the key never appears in settings, page text or storage", !/sk-or-mock/.test(all));
  const ex = (await seen()).filter((s) => s.path === "/api/v1/auth/keys");
  check("exactly one exchange, with the code verifier", ex.length === 1 && ex[0].body.code_verifier?.length === 43);
  check("the listener is closed after the callback", !(await reachable(Number(cb.port))));
  await k.screenshot(join(SHOTS, "3-openrouter-signed-in.png"));

  // ---------------------------------------------------------------- sign out
  await click("#signout-openrouter");
  check("Sign out deletes the key from Credential Manager", await waitFor(`${q("#signin-openrouter")}`) && (await has()) === false);
  check("Sign out clears the mark", Object.keys(await marks()).length === 0);

  // ---------------------------------------------------------------- wrong state
  await start();
  p = await authParams();
  const cb2 = new URL(p.get("callback_url"));
  const bad = await fetch(`${cb2.origin}/callback?code=forged&state=evil`);
  check("wrong state: the browser tab is told it failed (400)", bad.status === 400);
  check("wrong state: UI shows an error, no key stored", (await waitFor(`${q("#signin-error-openrouter")}`)) && /did not match/.test(await text("#signin-error-openrouter")) && (await has()) === false);
  check("wrong state: listener closed", !(await reachable(Number(cb2.port))));
  await k.screenshot(join(SHOTS, "4-openrouter-error.png"));

  // ---------------------------------------------------------------- denied
  await fetch(`${mock.url}/__set`, { method: "POST", body: J({ deny: true }) });
  await start();
  p = await authParams();
  const d = await (await fetch(`${mock.url}/auth?${p}`)).json();
  await fetch(d.location);
  check("denied: UI says it was not allowed, nothing stored", (await waitFor(`/not allowed/.test(${q("#signin-error-openrouter")}?.innerText ?? "")`)) && (await has()) === false);
  await fetch(`${mock.url}/__set`, { method: "POST", body: J({ deny: false }) });

  // ---------------------------------------------------------------- cancel
  await start();
  const cb3 = new URL((await authParams()).get("callback_url"));
  await click("#signin-cancel-openrouter");
  check("Cancel: back to the button, no error, listener closed", (await waitFor(`${q("#signin-openrouter")}`)) && !(await ev(`!!${q("#signin-error-openrouter")}`)) && !(await reachable(Number(cb3.port))));

  // ---------------------------------------------------------------- timeout
  await ev(`${H}.timeoutMs = 1200`);
  await start();
  check("timeout: UI says it took too long", await waitFor(`/not finished in time/.test(${q("#signin-error-openrouter")}?.innerText ?? "")`, 6000));
  await ev(`${H}.timeoutMs = undefined`);

  // ---------------------------------------------------------------- port in use
  const hog = net.createServer();
  await new Promise((r) => hog.listen(0, "127.0.0.1", r));
  const busy = hog.address().port;
  await ev(`${H}.port = ${busy}`);
  await ev(`window.__authUrl = null; ${q("#signin-openrouter")}.click()`);
  check("port in use: clear message, browser not opened", (await waitFor(`/already in use/.test(${q("#signin-error-openrouter")}?.innerText ?? "")`)) && (await ev("window.__authUrl")) === null);
  await ev(`${H}.port = undefined`);
  hog.close();

  // ---------------------------------------------------------------- reauth state
  await ev(`window.__kit.state.settings.ai.signedIn = {}`);
  await start();
  p = await authParams();
  const d2 = await (await fetch(`${mock.url}/auth?${p}`)).json();
  await fetch(d2.location);
  await waitFor(`${q("#signout-openrouter")}`);
  await ev(`window.__kit.state.settings.ai.signedIn.openrouter.reauth = true`);
  check("failed renewal: 'Sign in again' instead of silence", await waitFor(`/ended/.test(${q("#signin-state-openrouter")}?.innerText ?? "") && /Sign in again/.test(${q("#signin-openrouter")}?.innerText ?? "")`));
  check("a tool using the cloud engine gets the same message", await ev(`(() => { try { window.__kit.state.settings.ai.engines.summarize = "cloud"; window.__kit.ai.client.textProvider("cloud"); return false; } catch (e) { return /sign-in to OpenRouter ended/.test(e.message); } })()`));
  await k.screenshot(join(SHOTS, "5-openrouter-sign-in-again.png"));
  await click("#signout-openrouter");
  await waitFor(`!${q("#signout-openrouter")}`);

  // ---------------------------------------------------------------- providers without a browser sign-in
  for (const [id, host] of [["anthropic", "console.anthropic.com"], ["openai", "platform.openai.com"], ["xai", "console.x.ai"], ["google", "aistudio.google.com"]]) {
    await ev(`window.__kit.state.settings.ai.cloud.provider = ${J(id)}`);
    await waitFor(`${q(`[data-provider="${id}"]`)}`);
    check(`${id}: key page button + steps, no browser sign-in`, (await ev(`${q("#open-keypage-" + id)}?.dataset.href ?? ""`)).includes(host) && !(await ev(`!!${q("#signin-" + id)}`)) && (await ev(`!!${q("#keysteps-" + id)}`)));
  }
  await ev(`window.__kit.state.settings.ai.cloud.provider = "anthropic"`);
  await waitFor(`/Anthropic Console/.test(document.body.innerText)`);
  check("Anthropic: says an API key from the Anthropic Console is needed, billed separately, and subscriptions are not allowed", /Anthropic Console \(billed separately\)/.test(await ev("document.body.innerText")) && /does not allow signing in with a Claude/.test(await ev("document.body.innerText")));
  check("no Claude subscription sign-in control anywhere", !(await ev(`!!document.querySelector('[id^="signin-anthropic"]')`)));
  await ev(`${q("#open-keypage-anthropic")}.scrollIntoView()`);
  await k.screenshot(join(SHOTS, "6-anthropic-key-page.png"));
  await ev(`window.__kit.state.settings.ai.cloud.provider = "openai"`);
  await sleep(200);
  await k.screenshot(join(SHOTS, "7-openai-key-page.png"));
  check("DeepL: key page button", (await ev(`${q("#open-keypage-deepl")}?.dataset.href ?? ""`)).includes("deepl.com"));
} finally {
  await ev(`(async () => {
    const c = window.__kit.ai.client;
    for (const n of [${J(CRED)}]) await c.removeKey(n).catch(() => {});
    const o = ${H}; for (const x of Object.keys(o)) delete o[x];
    window.__kit.ai.lib.testHooks.keyPrefix = "";
    window.__kit.state.settings.ai = ${savedAi};
    window.__kit.state.nav.view = ${J(savedNav)};
    return 1;
  })()`).catch(() => {});
  await mock.close();
  k.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
