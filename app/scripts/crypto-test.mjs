// Phase 6A 1.3: Crypto Converter against `tauri dev` (CDP on 9333) with a local mock of CoinGecko + the ECB rates
// (scripts/mock-crypto.mjs on 8124). Nothing here goes online. Usage: node scripts/crypto-test.mjs
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, restoreSettings, useTestSettings } from "./cdp.mjs";
import { startCryptoMock } from "./mock-crypto.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "test", "out", "crypto");
const SHOTS = join(ROOT, "test", "shots", "phase6a");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "cache"), { recursive: true });
mkdirSync(join(OUT, "ecb"), { recursive: true });
mkdirSync(SHOTS, { recursive: true });

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`); };

const mock = await startCryptoMock();
const k = await connect();
const ev = k.evaluate;
const prev = await useTestSettings(k, OUT);
const savedStore = await ev(`localStorage.getItem("kit.settings.v1")`);
const savedOpts = await ev(`JSON.stringify(window.__kit.state.settings.toolOptions)`);
const waitFor = async (expr, ms = 15000) => { const t = Date.now(); for (;;) { try { const v = await ev(expr); if (v) return v; } catch {} if (Date.now() - t > ms) return false; await sleep(100); } };
const text = (sel) => ev(`document.querySelector(${J(sel)})?.innerText ?? ""`);
const attr = (sel, a) => ev(`document.querySelector(${J(sel)})?.getAttribute(${J(a)})`);
const click = (sel) => ev(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error(${J("missing " + sel)}); e.scrollIntoView({ block: "center" }); e.click(); return 1; })()`);
const setInput = (sel, v) => ev(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error(${J("missing " + sel)}); e.value = ${J(String(v))}; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
const rows = (prefix) => ev(`document.querySelectorAll('#cry-targets tr[data-unit^="${prefix}"]').length`);
const digits = (s) => Number(String(s).replace(/[^0-9]/g, ""));
const reqs = async () => (await fetch(mock.url + "/_log")).json();
const cfg = (o) => fetch(mock.url + "/_cfg", { method: "POST", body: J(o) });
const openTool = async () => {
  await ev(`(() => { window.__kit.state.nav.view = "home"; return 1; })()`);
  await sleep(150);
  await ev(`(() => { window.__kit.state.openTool("crypto-converter"); return 1; })()`);
  await sleep(300);
};
const settled = () => waitFor(`["ok", "stale", "empty"].includes(document.querySelector("#cry-status")?.dataset.state)`, 20000);
const cacheMeta = (key, ms) => { const p = join(OUT, "cache", key + ".meta"); const m = JSON.parse(readFileSync(p, "utf8")); m.fetched_ms = ms; writeFileSync(p, J(m)); };
const fresh = async () => { // forget the user's saved choices for the tool
  await ev(`(() => { delete window.__kit.state.settings.toolOptions["crypto-converter"]; return 1; })()`);
};

try {
  await ev(`window.__kitCrypto.testHook({ base: ${J(mock.url)}, dir: ${J(join(OUT, "cache"))}, timeout_ms: 4000 })`);
  await ev(`window.__kitCurrency.testHook({ base: ${J(mock.url)}, dir: ${J(join(OUT, "ecb"))}, timeout_ms: 4000 })`);
  await ev(`(() => { window.__kitCrypto.backoff.baseMs = 60; window.__kitCrypto.backoff.capMs = 1500; return 1; })()`);

  // ---------------------------------------------------------------- registry
  const tool = await ev(`(() => { const t = window.__kit.toolById("crypto-converter"); return { cat: t.cat, net: t.network, note: t.networkNote, al: t.aliases }; })()`);
  check("Registered in Converters, network optional, with a note", tool.cat === "Converters" && tool.net === "optional" && /CoinGecko/.test(tool.note), J(tool));
  check("Aliases: bitcoin, btc, eth, crypto, coin", ["bitcoin", "btc", "eth", "crypto", "coin"].every((a) => tool.al.includes(a)), J(tool.al));
  const top = await ev(`(async () => { const { fuzzy } = await import("/src/lib/search.ts"); const T = window.__kit.TOOLS; return Object.fromEntries(["bitcoin", "btc", "eth", "crypto", "coin", "ethereum price"].map((q) => [q, T.map((t) => ({ id: t.id, s: fuzzy(q, t) })).sort((a, b) => b.s - a.s)[0].id])); })()`);
  check("Searching bitcoin / btc / eth / crypto / coin finds it first", ["bitcoin", "btc", "eth", "crypto", "coin"].every((q) => top[q] === "crypto-converter"), J(top));

  // ---------------------------------------------------------------- first open: download, list, attribution
  await fresh();
  await openTool();
  check("First open downloads the prices", await settled() && (await attr("#cry-status", "data-state")) === "ok", await text("#cry-status"));
  check("Status says \"Prices from\" with a date and time", /Prices from/.test(await text("#cry-status")) && /\d/.test(await text("#cry-status")), await text("#cry-status"));
  check("Top 100 coins are listed", (await rows("coin:")) === 99 || (await rows("coin:")) === 100, String(await rows("coin:"))); // the From coin (BTC) is not a target row
  check("Market request: USD, by market cap, 100 per page", (await reqs()).some((u) => /^\/api\/v3\/coins\/markets\?vs_currency=usd&order=market_cap_desc&per_page=100/.test(u)), J(await reqs()));
  check("Attribution shown (Powered by CoinGecko API) and a not-trading-advice note", /Powered by CoinGecko API/.test(await text("#cry-attribution")) && /not trading advice/i.test(await text("#cry-source")), await text("#cry-source"));
  check("ECB rates were loaded for the other currencies (EUR available)", await ev(`!!document.querySelector('#cry-to option[value="fiat:EUR"]')`));
  await k.screenshot(join(SHOTS, "crypto-convert.png"));

  // ---------------------------------------------------------------- converting
  await setInput("#cry-amount", "0.25");
  await ev(`(() => { const s = document.querySelector("#cry-to"); s.value = "fiat:EUR"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  check("0.25 BTC → EUR = 20,000 (100,000 USD per BTC, 1.25 USD per EUR)", await waitFor(`Number(document.querySelector("#cry-result")?.dataset.value) === 20000`), await attr("#cry-result", "data-value"));
  check("Units panel: 0.25 BTC = 25,000,000 sats", await waitFor(`document.querySelector('#cry-units li[data-unit="sats"]')`) && digits(await text('#cry-units li[data-unit="sats"]')) === 25000000, await text("#cry-units"));
  check("Units panel lists BTC, mBTC, µBTC and sats", (await ev(`[...document.querySelectorAll("#cry-units li")].map((l) => l.dataset.unit).join()`)) === "BTC,mBTC,µBTC,sats", await text("#cry-units"));
  check("Units panel mentions the coin's 8 decimals", /8 decimals/.test(await text("#cry-units")));
  await click("#cry-swap");
  check("Swap: EUR → BTC (0.25 EUR = 0.000002 BTC)", await waitFor(`document.querySelector("#cry-result")?.dataset.unit === "BTC" && Math.abs(Number(document.querySelector("#cry-result").dataset.value) - 0.000003125) < 1e-12`), await attr("#cry-result", "data-value"));
  // several targets at once: the table
  const eur = await attr('#cry-targets tr[data-unit="coin:ethereum"] .amt', "data-value");
  check("Table shows every target at once (0.25 EUR in ETH = 0.000078125)", Math.abs(Number(eur) - 0.000078125) < 1e-12 && (await rows("fiat:")) >= 3, `${eur} / ${await rows("fiat:")} fiat rows`);
  await ev(`(() => { const s = document.querySelector("#cry-from"); s.value = "coin:ethereum"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  await setInput("#cry-amount", "50000");
  await ev(`(() => { const s = document.querySelector("#cry-from"); s.value = "sub:ethereum:gwei"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  check("gwei is offered once ETH is chosen; 50000 gwei = 0.00005 ETH", await waitFor(`Math.abs(Number(document.querySelector('#cry-targets tr[data-unit="coin:ethereum"] .amt')?.dataset.value) - 0.00005) < 1e-15`), await attr('#cry-targets tr[data-unit="coin:ethereum"] .amt', "data-value"));
  await ev(`(() => { const s = document.querySelector("#cry-from"); s.value = "coin:bitcoin"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  await setInput("#cry-amount", "abc");
  check("An unreadable amount is reported", await waitFor(`!!document.querySelector("#cry-amount-error")`));
  await setInput("#cry-amount", "1");

  // ---------------------------------------------------------------- favourites on top, search
  await click('#cry-targets button[data-fav="coin:solana"]');
  check("Starring a coin moves it into the Favourites section", await waitFor(`(() => {
    const trs = [...document.querySelectorAll("#cry-targets tr")];
    const at = (u) => trs.findIndex((x) => x.dataset.unit === u);
    const cur = trs.findIndex((x) => x.classList.contains("sep") && /currencies/i.test(x.innerText));
    return at("coin:solana") > 0 && at("coin:solana") < cur && at("coin:ripple") > cur;
  })()`));
  await setInput("#cry-filter", "dogecoin");
  check("Search by name finds the coin (and only matching rows)", await waitFor(`document.querySelectorAll('#cry-targets tr[data-unit^="coin:"]').length === 1 && document.querySelector('#cry-targets tr[data-unit="coin:dogecoin"]')`), String(await rows("coin:")));
  await setInput("#cry-filter", "XRP");
  check("Search by ticker", await waitFor(`document.querySelector('#cry-targets tr[data-unit="coin:ripple"]') && document.querySelectorAll('#cry-targets tr[data-unit^="coin:"]').length === 1`));
  await setInput("#cry-filter", "pepe");
  check("A coin outside the top 100 isn't listed locally", (await rows("coin:")) === 0);
  await click("#cry-search-online");
  check("Online search adds it to the list", await waitFor(`document.querySelector('#cry-targets tr[data-unit="coin:pepe"]')`), await text("#cry-search-note"));
  check("…using search then markets?ids=", (await reqs()).some((u) => u.startsWith("/api/v3/search?query=pepe")) && (await reqs()).some((u) => /markets\?.*&ids=.*pepe/.test(u)), J(await reqs()));
  await click('#cry-targets button[data-fav="coin:pepe"]');
  await setInput("#cry-filter", "zzzzq");
  await click("#cry-search-online");
  check("A search without hits says so", await waitFor(`/No coin on CoinGecko matches/.test(document.querySelector("#cry-search-note")?.innerText ?? "")`), await text("#cry-search-note"));
  await setInput("#cry-filter", "");

  // ---------------------------------------------------------------- calculator
  await click("#cry-tab-calc");
  const calc = async (expr) => { await setInput("#cry-expr", expr); await sleep(120); return ev(`(() => { const r = document.querySelector("#cry-calc-result"); return r ? { v: Number(r.dataset.value), n: Number(r.dataset.lines ?? 1), units: [...r.querySelectorAll("[data-unit]")].map((x) => x.dataset.unit) } : { err: document.querySelector("#cry-calc-error")?.innerText ?? "none" }; })()`); };
  let r = await calc("0.25 BTC in EUR");
  check("0.25 BTC in EUR = 20,000", r.v === 20000, J(r));
  r = await calc("100 EUR to ETH");
  check("100 EUR to ETH = 0.03125", Math.abs(r.v - 0.03125) < 1e-12, J(r));
  r = await calc("1500 sats + 2 USD in EUR");
  check("1500 sats + 2 USD in EUR = 2.8", Math.abs(r.v - 2.8) < 1e-9, J(r));
  r = await calc("1 ETH in BTC, USD, EUR");
  check("Several targets: BTC, USD, EUR lines", r.n === 3 && r.units.join() === "BTC,USD,EUR" && Math.abs(r.v - 0.04) < 1e-12, J(r));
  r = await calc("2 × (0.1 BTC + 3 ETH) in USD");
  check("Parentheses and multiplication", r.v === 44000, J(r));
  r = await calc("1 bitcoin cash in USD");
  check("Coin names with two words", r.v === 500, J(r));
  r = await calc("1 FOO in EUR");
  check("An unknown unit gives a clear error", /Unknown unit "FOO"/.test(r.err ?? ""), J(r));
  await click('[data-example="1500 sats + 2 USD in EUR"]');
  check("Example buttons fill the expression", (await ev(`document.querySelector("#cry-expr").value`)) === "1500 sats + 2 USD in EUR");
  await k.screenshot(join(SHOTS, "crypto-calculator.png"));

  // ---------------------------------------------------------------- chart
  await click("#cry-tab-chart");
  check("Chart loads (7 d default)", await waitFor(`document.querySelector("#cry-c-stats")?.dataset.range === "7d" && Number(document.querySelector("#cry-c-stats").dataset.points) > 100`), await text("#cry-chart-area"));
  check("Chart request: market_chart for bitcoin, 7 days, USD", (await reqs()).some((u) => u === "/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=7"), J((await reqs()).filter((u) => /market_chart/.test(u))));
  await click('[data-range="24h"]');
  const waitReq = async (end) => { for (let i = 0; i < 60; i++) { if ((await reqs()).some((u) => u.endsWith(end))) return true; await sleep(100); } return false; };
  check("24 h range → days=1", await waitReq("market_chart?vs_currency=usd&days=1") && await waitFor(`document.querySelector("#cry-c-stats")?.dataset.range === "24h" && document.querySelector("#cry-c-stats").dataset.points === "288"`));
  await click('[data-range="1y"]');
  check("1 y range → days=365", await waitReq("market_chart?vs_currency=usd&days=365") && await waitFor(`document.querySelector("#cry-c-stats")?.dataset.range === "1y" && document.querySelector("#cry-c-stats").dataset.points === "366"`));
  await ev(`(() => { const s = document.querySelector("#cry-c-fiat"); s.value = "USD"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  await sleep(300);
  const usdPrice = digits((await text("#cry-c-stats .stat b")).replace(/[.,]\d{1,2}$/, ""));
  await ev(`(() => { const s = document.querySelector("#cry-c-fiat"); s.value = "EUR"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  await waitFor(`document.querySelector("#cry-c-stats")`);
  await sleep(300);
  const eurPrice = digits((await text("#cry-c-stats .stat b")).replace(/[.,]\d{1,2}$/, ""));
  check("Chart shows the price in the chosen currency (EUR = USD / 1.25)", Math.abs(usdPrice / eurPrice - 1.25) < 0.01, `${usdPrice} / ${eurPrice}`);
  check("Chart draws a line with axis labels", (await ev(`document.querySelectorAll("#cry-chart .line").length === 1 && document.querySelectorAll("#cry-chart .xlab").length === 5 && document.querySelectorAll("#cry-chart .ylab").length >= 3`)));
  await k.screenshot(join(SHOTS, "crypto-chart.png"));
  const nBefore = (await reqs()).filter((u) => /market_chart/.test(u)).length;
  await click('[data-range="7d"]');
  await sleep(500);
  check("A range that was loaded a moment ago comes from the saved copy (no new request)", (await reqs()).filter((u) => /market_chart/.test(u)).length === nBefore);

  // ---------------------------------------------------------------- reopening: fresh cache = no request; old cache = refresh
  await click("#cry-tab-convert");
  const marketsCount = async () => (await reqs()).filter((u) => /coins\/markets/.test(u) && !/ids=/.test(u)).length;
  const m0 = await marketsCount();
  await openTool();
  await settled();
  await sleep(400);
  check("Reopening within 5 minutes uses the saved prices (no new request)", (await marketsCount()) === m0, `${m0} → ${await marketsCount()}`);
  cacheMeta("cg-markets", Date.now() - 10 * 60_000);
  await openTool();
  check("Reopening after 5 minutes refreshes them", await waitFor(`document.querySelector("#cry-status")?.dataset.state === "ok"`) && (await marketsCount()) === m0 + 1, `${m0} → ${await marketsCount()}`);
  check("A coin outside the top 100 stays listed after reopening (saved copy + starred)", await waitFor(`document.querySelector('#cry-targets tr[data-unit="coin:pepe"]')`));

  // ---------------------------------------------------------------- offline / server down: the saved prices stay, labelled
  await cfg({ markets: "down" });
  cacheMeta("cg-markets", Date.now() - 20 * 60_000);
  const savedMs = JSON.parse(readFileSync(join(OUT, "cache", "cg-markets.meta"), "utf8")).fetched_ms;
  await openTool();
  check("Server down: error banner, but the saved prices are shown", await waitFor(`document.querySelector("#cry-error") && document.querySelectorAll('#cry-targets tr[data-unit^="coin:"]').length > 50`, 25000), await text("#cry-status"));
  check("…labelled with the date and time of the saved prices", (await attr("#cry-status", "data-state")) === "stale" && Number(await attr("#cry-status", "data-fetched")) === savedMs && /Prices from/.test(await text("#cry-status")) && /saved prices from/i.test(await text("#cry-error")), `${await text("#cry-status")} | ${await text("#cry-error")}`);
  await k.screenshot(join(SHOTS, "crypto-offline.png"));
  check("Conversions still work from the saved prices", await waitFor(`Number(document.querySelector("#cry-result")?.dataset.value) > 0`));
  await click("#cry-tab-chart");
  await click('[data-range="7d"]');
  check("Saved chart still shows while the server is down", await waitFor(`document.querySelector("#cry-c-stats")?.dataset.range === "7d"`));
  rmSync(join(OUT, "cache", "cg-chart-ethereum-1y.json"), { force: true });
  await ev(`(() => { const s = document.querySelector("#cry-c-coin"); s.value = "ethereum"; s.dispatchEvent(new Event("change", { bubbles: true })); return 1; })()`);
  await click('[data-range="1y"]');
  check("A chart that was never saved reports the error and offers Try again", await waitFor(`document.querySelector("#cry-c-error") && document.querySelector("#cry-c-retry")`, 20000), await text("#cry-c-loading"));

  // ---------------------------------------------------------------- rate limits (429): backoff then success; give-up keeps the saved prices
  await cfg({ markets: "ok", fail429: 2, retryAfter: null });
  await click("#cry-tab-convert");
  const before = (await reqs()).length;
  await click("#cry-refresh");
  check("Two 429s are retried with backoff and then succeed", await waitFor(`document.querySelector("#cry-status")?.dataset.state === "ok" && !document.querySelector("#cry-error")`, 20000) && (await reqs()).slice(before).filter((u) => /coins\/markets/.test(u) && !/ids=/.test(u)).length === 3, J((await reqs()).slice(before)));
  await cfg({ markets: "ok", fail429: 1, retryAfter: 1 });
  await click("#cry-refresh");
  check("While waiting, the status says when it tries again (Retry-After: 1)", await waitFor(`/Trying again in \\d+ s/.test(document.querySelector("#cry-status")?.innerText ?? "")`, 5000), await text("#cry-status"));
  check("…and then it succeeds", await waitFor(`document.querySelector("#cry-status")?.dataset.state === "ok" && !document.querySelector("#cry-error")`, 15000));
  await cfg({ markets: "429", fail429: 0, retryAfter: null });
  const b2 = (await reqs()).length;
  await click("#cry-refresh");
  check("A 429 that never clears: gives up after 4 tries, keeps the saved prices, says why", await waitFor(`document.querySelector("#cry-error")?.dataset.code === "ratelimit"`, 20000) && (await reqs()).slice(b2).filter((u) => /coins\/markets/.test(u) && !/ids=/.test(u)).length === 4 && (await rows("coin:")) > 50, `${await text("#cry-error")} | ${(await reqs()).slice(b2).length}`);
  await cfg({ markets: "500" });
  await click("#cry-refresh");
  check("A server error keeps the saved prices too", await waitFor(`document.querySelector("#cry-error")?.dataset.code === "http" && /status 500/.test(document.querySelector("#cry-error").innerText)`, 15000), await text("#cry-error"));
  await cfg({ markets: "garbage" });
  await click("#cry-refresh");
  check("A reply that isn't price data is rejected and doesn't overwrite the cache", await waitFor(`document.querySelector("#cry-error")?.dataset.code === "bad"`, 15000) && (await rows("coin:")) > 50, await text("#cry-error"));
  await cfg({ markets: "ok" });

  // ---------------------------------------------------------------- never saved + offline: the empty state
  await ev(`(async () => { await window.__kitCrypto.testHook({ base: ${J(mock.url)}, dir: ${J(join(OUT, "empty"))}, timeout_ms: 4000 }); return 1; })()`);
  await cfg({ markets: "down" });
  await openTool();
  check("No saved prices and no server: a clear empty state", await waitFor(`document.querySelector("#cry-empty")`, 20000) && /couldn't be downloaded|offline/i.test(await text("#cry-empty")), await text("#cry-empty"));
  await k.screenshot(join(SHOTS, "crypto-empty.png"));
} catch (e) {
  fails++;
  console.log("FAIL  test crashed:", e?.stack ?? e);
} finally {
  await ev(`(async () => { await window.__kitCrypto.testHook(null); await window.__kitCurrency.testHook(null); return 1; })()`).catch(() => {});
  await ev(`(() => { window.__kit.state.nav.view = "home"; return 1; })()`).catch(() => {});
  await ev(`(() => { const put = (k, v) => (v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v)); put("kit.settings.v1", ${J(savedStore)}); Object.keys(window.__kit.state.settings.toolOptions).forEach((x) => delete window.__kit.state.settings.toolOptions[x]); Object.assign(window.__kit.state.settings.toolOptions, JSON.parse(${J(savedOpts)})); return 1; })()`).catch(() => {});
  await restoreSettings(k, prev).catch(() => {});
  k.close();
  await mock.close();
}
console.log(fails ? `\n${fails} FAILED` : "\nALL PASS");
process.exit(fails ? 1 : 0);
