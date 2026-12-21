// Unit tests for the Crypto Converter maths (src/lib/crypto.ts). Run: node scripts/unit/crypto.test.ts
import assert from "node:assert/strict";
import {
  COINGECKO, backoffDelay, buildTimeChart, coinUnit, convertUnits, decimalsOf, evaluate, fiatCodes, formatUnit, isOld, isRateLimit, orderCoins,
  retryAfterSeconds, searchCoins, subUnits, unitOf, CalcError, type Coin, type Market,
} from "../../src/lib/crypto.ts";
import type { RateDay } from "../../src/lib/currency.ts";

const near = (a: number, b: number, rel = 1e-9) => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel + 1e-12, `${a} ≉ ${b}`);
const C = (id: string, symbol: string, name: string, rank: number, usd: number): Coin => ({ id, symbol, name, rank, usd, change24h: null });
const coins = [
  C("bitcoin", "BTC", "Bitcoin", 1, 100000),
  C("ethereum", "ETH", "Ethereum", 2, 4000),
  C("tether", "USDT", "Tether", 3, 1),
  C("solana", "SOL", "Solana", 7, 200),
  C("bitcoin-cash", "BCH", "Bitcoin Cash", 15, 500),
  C("dogecoin", "DOGE", "Dogecoin", 9, 0.25),
];
// 1 EUR = 1.25 USD = 150 JPY
const day: RateDay = { date: "2026-12-18", rates: { USD: 1.25, JPY: 150, GBP: 0.8 } };
const M: Market = { coins, day };
const MU: Market = { coins, day: null };
const one = (src: string, m = M) => { const r = evaluate(src, m); assert.equal(r.lines.length, 1, src); return r.lines[0]; };

{ // conversions through USD
  const btc = unitOf("coin:bitcoin", M)!, eur = unitOf("fiat:EUR", M)!, usd = unitOf("fiat:USD", M)!, eth = unitOf("coin:ethereum", M)!;
  near(convertUnits(0.25, btc, eur), 20000); // 0.25 × 100000 USD / 1.25
  near(convertUnits(100, eur, eth), 0.03125); // 100 EUR = 125 USD
  near(convertUnits(2, eth, btc), 0.08); // coin → coin
  near(convertUnits(1000, usd, usd), 1000);
  assert.equal(unitOf("fiat:CHF", M), null, "no rate for CHF");
  assert.equal(unitOf("fiat:EUR", MU), null, "without the ECB day only USD");
  assert.ok(unitOf("fiat:USD", MU));
  assert.equal(unitOf("coin:nope", M), null);
  assert.deepEqual(fiatCodes(day), ["EUR", "GBP", "JPY", "USD"]);
  assert.deepEqual(fiatCodes(null), ["USD"]);
}

{ // sub-units and decimals
  const btc = coins[0], eth = coins[1];
  const bu = subUnits(btc), eu = subUnits(eth);
  assert.deepEqual(bu.map((u) => u.label), ["mBTC", "µBTC", "sats"]);
  assert.deepEqual(eu.map((u) => u.label), ["gwei", "wei"]);
  near(convertUnits(1500, bu[2], coinUnit(btc)), 0.000015); // 1500 sats
  near(convertUnits(1, bu[0], coinUnit(btc)), 0.001); // 1 mBTC
  near(convertUnits(1, eu[0], coinUnit(eth)), 1e-9); // 1 gwei
  near(convertUnits(1e18, eu[1], coinUnit(eth)), 1); // 1e18 wei
  assert.equal(decimalsOf("btc"), 8);
  assert.equal(decimalsOf("ETH"), 18);
  assert.equal(decimalsOf("SOL"), 9);
  assert.equal(decimalsOf("UNKNOWNCOIN"), 8, "unlisted coins show 8 decimals");
  assert.equal(subUnits(coins[2]).length, 0, "USDT has decimals but no named sub-unit");
  assert.equal(unitOf("sub:bitcoin:sats", M)!.label, "sats");
}

{ // formatting
  const btc = unitOf("coin:bitcoin", M)!, eth = unitOf("coin:ethereum", M)!, eur = unitOf("fiat:EUR", M)!, sats = unitOf("sub:bitcoin:sats", M)!, jpy = unitOf("fiat:JPY", M)!;
  assert.equal(formatUnit(0.00001234, btc, "en-US"), "0.00001234");
  assert.equal(formatUnit(0.123456789123, btc, "en-US"), "0.12345679", "BTC stops at 8 decimals");
  assert.equal(formatUnit(1e-9, eth, "en-US"), "0.000000001", "ETH shows gwei-sized amounts");
  assert.equal(formatUnit(1234.5, eur, "en-US"), "1,234.50");
  assert.equal(formatUnit(1234.5, jpy, "en-US"), "1,235");
  assert.equal(formatUnit(1500, sats, "en-US"), "1,500");
  assert.equal(formatUnit(12.5, btc, "en-US"), "12.5");
  assert.equal(formatUnit(NaN, btc), "—");
}

{ // calculator
  near(one("0.25 BTC in EUR").value, 20000);
  assert.equal(one("0.25 BTC in EUR").unit.label, "EUR");
  near(one("100 EUR to ETH").value, 0.03125);
  near(one("1500 sats + 2 USD in EUR").value, (1500e-8 * 100000 + 2) / 1.25); // 0.015*... = 1.5 + 2 USD
  near(one("1500 sats + 2 USD in EUR").value, 2.8);
  near(one("1 BTC = ETH").value, 25);
  near(one("2 × (0.1 BTC + 3 ETH) in USD").value, 2 * (10000 + 12000));
  near(one("1 bitcoin in dollars").value, 100000);
  near(one("$5 + €10 in USD").value, 5 + 12.5);
  near(one("1 bitcoin cash in USD").value, 500); // two-word names
  near(one("0,5 BTC in USD").value, 50000); // a lone comma before 1 digit is a decimal comma
  near(one("1.5 gwei in wei").value, 1.5e9);
  near(one("100000 lamports in SOL").value, 0.0001);
  near(one("10 BTC / 4 in ETH").value, 62.5);
  near(one("-1 BTC in USD").value, -100000);
  const multi = evaluate("0.5 BTC in EUR, ETH and sats", M);
  assert.deepEqual(multi.lines.map((l) => l.unit.label), ["EUR", "ETH", "sats"]);
  near(multi.lines[1].value, 12.5);
  near(multi.lines[2].value, 50_000_000); // 0.5 BTC in sats
  assert.equal(one("2 BTC").unit.label, "BTC", "no target: the first unit used");
  near(one("2 BTC + 1 ETH").value, 2.04);
  assert.equal(evaluate("2 × 3.5", M).plain, 7);
  near(evaluate("1 BTC / 1 ETH", M).plain!, 25, 1e-12);
  // errors
  for (const [src, re] of [
    ["", /Type an amount/], ["1 FOO in EUR", /Unknown unit "FOO"/], ["1 BTC in", /Which unit/], ["1 BTC + 2", /unit/], ["1 BTC × 2 ETH", /multiply/],
    ["1 CHF in BTC", /CHF/], ["(1 BTC", /Missing "\)"/], ["1 BTC )", /Unmatched/], ["2 in EUR", /unit/], ["1 BTC / 0", /Division by zero/], ["1 BTC in EUR in USD", /Unexpected/],
  ] as [string, RegExp][]) {
    assert.throws(() => evaluate(src, M), (e) => e instanceof CalcError && re.test(e.message), `${src} → ${re}`);
  }
  assert.throws(() => evaluate("1 EUR in BTC", MU), /Unknown unit "EUR"[^]*ECB/, "without ECB rates EUR is unknown and the message says why");
  near(one("1 USD in BTC", MU).value, 1e-5);
}

{ // search and ordering
  assert.equal(searchCoins(coins, "btc")[0].id, "bitcoin", "exact ticker first");
  assert.deepEqual(searchCoins(coins, "bitcoin").map((c) => c.id), ["bitcoin", "bitcoin-cash"]);
  assert.deepEqual(searchCoins(coins, "coin").map((c) => c.id), ["bitcoin", "dogecoin", "bitcoin-cash"], "substring matches by rank");
  assert.equal(searchCoins(coins, "zzz").length, 0);
  assert.equal(searchCoins(coins, "").length, coins.length);
  assert.equal(searchCoins(coins, "SOL")[0].id, "solana");
  const o = orderCoins(coins, ["dogecoin", "ghost", "ethereum"]);
  assert.deepEqual(o.favs.map((c) => c.id), ["dogecoin", "ethereum"], "favourites in starred order; unknown ids dropped");
  assert.deepEqual(o.rest.map((c) => c.id), ["bitcoin", "tether", "solana", "bitcoin-cash"]);
}

{ // provider parsing
  const markets = JSON.stringify([
    { id: "bitcoin", symbol: "btc", name: "Bitcoin", current_price: 97000.5, market_cap_rank: 1, price_change_percentage_24h_in_currency: 1.5 },
    { id: "bad", symbol: "x", name: "Bad", current_price: null },
    { id: "eth", symbol: "eth", name: "Ethereum", current_price: 3500, market_cap_rank: 2, price_change_percentage_24h: -2 },
  ]);
  const parsed = COINGECKO.parseMarkets(markets);
  assert.deepEqual(parsed.map((c) => [c.id, c.symbol, c.usd, c.rank, c.change24h]), [["bitcoin", "BTC", 97000.5, 1, 1.5], ["eth", "ETH", 3500, 2, -2]]);
  assert.deepEqual(COINGECKO.parseMarkets("nope"), []);
  assert.deepEqual(COINGECKO.parseMarkets("{}"), []);
  assert.deepEqual(COINGECKO.parseSearch(JSON.stringify({ coins: [{ id: "pepe", symbol: "pepe", name: "Pepe", market_cap_rank: 120 }, { id: 5 }] })), [{ id: "pepe", symbol: "PEPE", name: "Pepe", rank: 120 }]);
  assert.deepEqual(COINGECKO.parseChart(JSON.stringify({ prices: [[1000, 1.5], [2000, 2], ["x", 1], [3000]] })), [{ t: 1000, v: 1.5 }, { t: 2000, v: 2 }]);
  assert.deepEqual(COINGECKO.parseChart("{}"), []);
  const mk = COINGECKO.markets({});
  assert.equal(mk.key, "cg-markets");
  assert.match(mk.path, /^\/api\/v3\/coins\/markets\?vs_currency=usd&order=market_cap_desc&per_page=100&page=1/);
  assert.match(COINGECKO.markets({ ids: ["a-b", "c"] }).path, /per_page=2&.*&ids=a-b,c$/);
  assert.equal(COINGECKO.chart("bitcoin", "7d").path, "/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=7");
  assert.equal(COINGECKO.chart("bitcoin", "24h").path.endsWith("days=1"), true);
  assert.equal(COINGECKO.chart("bitcoin", "1y").path.endsWith("days=365"), true);
  assert.equal(COINGECKO.chart("Weird Id", "1y").key, "cg-chart-weird-id-1y");
  assert.equal(COINGECKO.search("a b&c").path, "/api/v3/search?query=a%20b%26c");
  assert.equal(COINGECKO.search("x").key, "", "search answers are not cached");
}

{ // cache age and backoff
  const now = 10_000_000;
  assert.equal(isOld(null, now), true);
  assert.equal(isOld(now - 4 * 60_000, now), false);
  assert.equal(isOld(now - 6 * 60_000, now), true);
  assert.equal(isRateLimit("ratelimit: CoinGecko is limiting requests right now."), true);
  assert.equal(isRateLimit("network: x"), false);
  assert.equal(retryAfterSeconds("ratelimit: … (retry after 30 s)."), 30);
  assert.equal(retryAfterSeconds("ratelimit: nope"), null);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((a) => backoffDelay(a, null)), [2000, 4000, 8000, 16000, 30000, 30000], "exponential, capped at 30 s");
  assert.equal(backoffDelay(0, 7), 7000, "the server's Retry-After wins");
  assert.equal(backoffDelay(0, 600), 30000, "but never waits longer than the cap");
  assert.equal(backoffDelay(3, null, 10), 80);
}

{ // chart geometry
  const box = { w: 400, h: 200, left: 50, right: 10, top: 10, bottom: 20 };
  assert.equal(buildTimeChart([{ t: 0, v: 1 }], box), null);
  const pts = Array.from({ length: 10 }, (_, i) => ({ t: i * 3600_000, v: 100 + i * 10 }));
  const ch = buildTimeChart(pts, box)!;
  assert.equal(ch.xs.length, 10);
  near(ch.xs[0], 50);
  near(ch.xs[9], 390);
  assert.ok(ch.ys[9] < ch.ys[0], "higher price = higher on screen (smaller y)");
  assert.equal(ch.xTicks.length, 5);
  assert.ok(ch.line.startsWith("M50.0,"));
  const flat = buildTimeChart([{ t: 0, v: 5 }, { t: 10, v: 5 }], box)!;
  assert.ok(flat.ys.every(Number.isFinite), "a flat series does not divide by zero");
}

console.log("crypto tests passed");
