// Mock CoinGecko (+ the ECB daily rates) for the Crypto Converter tests. Serves /api/v3/coins/markets (100 coins, or the
// requested ids), /api/v3/search, /api/v3/coins/{id}/market_chart and /stats/eurofxref/eurofxref-daily.xml.
// Behaviour is switched with POST /_cfg; every request is logged (GET /_log).
import http from "node:http";

export const COINS = [
  ["bitcoin", "btc", "Bitcoin", 100000], ["ethereum", "eth", "Ethereum", 4000], ["tether", "usdt", "Tether", 1], ["ripple", "xrp", "XRP", 2.5],
  ["binancecoin", "bnb", "BNB", 700], ["solana", "sol", "Solana", 200], ["usd-coin", "usdc", "USDC", 1], ["dogecoin", "doge", "Dogecoin", 0.25],
  ["cardano", "ada", "Cardano", 1], ["tron", "trx", "TRON", 0.3], ["bitcoin-cash", "bch", "Bitcoin Cash", 500], ["litecoin", "ltc", "Litecoin", 100],
].map(([id, symbol, name, usd], i) => ({ id, symbol, name, usd, rank: i + 1 }));
for (let i = COINS.length; i < 100; i++) COINS.push({ id: `coin-${i + 1}`, symbol: `c${i + 1}`, name: `Test Coin ${i + 1}`, usd: 1 + i / 10, rank: i + 1 });
/** Not in the top 100: found only through search. */
export const OUTSIDE = [{ id: "pepe", symbol: "pepe", name: "Pepe", usd: 0.00002, rank: 250 }, { id: "pepe-two", symbol: "pepe2", name: "Pepe Two", usd: 0.5, rank: 900 }];

const row = (c) => ({ id: c.id, symbol: c.symbol, name: c.name, current_price: c.usd, market_cap_rank: c.rank, price_change_percentage_24h_in_currency: ((c.rank * 7) % 11) - 5 });

export async function startCryptoMock(port = 8124) {
  const cfg = { markets: "ok", fail429: 0, retryAfter: null, chart: "ok", search: "ok", ecb: "ok", price: 1 };
  const log = [];
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (code, body, headers = {}) => { res.writeHead(code, { "content-type": "application/json", ...headers }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
    if (url.pathname === "/_cfg") {
      let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { Object.assign(cfg, JSON.parse(b || "{}")); send(200, cfg); });
      return;
    }
    if (url.pathname === "/_log") return send(200, log);
    log.push(req.url);
    if (url.pathname.startsWith("/api/v3/")) {
      if (cfg.markets === "down") return void req.socket.destroy();
      if (cfg.fail429 > 0) { cfg.fail429--; return send(429, { status: { error_code: 429 } }, cfg.retryAfter != null ? { "retry-after": String(cfg.retryAfter) } : {}); }
      if (cfg.markets === "429") return send(429, { status: { error_code: 429 } }, cfg.retryAfter != null ? { "retry-after": String(cfg.retryAfter) } : {});
      if (cfg.markets === "500") return send(500, { error: "boom" });
      if (cfg.markets === "garbage") return send(200, "<html>nope</html>");
    }
    if (url.pathname === "/api/v3/coins/markets") {
      const ids = url.searchParams.get("ids");
      const all = [...COINS, ...OUTSIDE];
      const list = ids ? all.filter((c) => ids.split(",").includes(c.id)) : COINS.slice(0, Number(url.searchParams.get("per_page") ?? 100));
      return send(200, list.map((c) => row({ ...c, usd: c.usd * cfg.price })));
    }
    if (url.pathname === "/api/v3/search") {
      if (cfg.search === "empty") return send(200, { coins: [] });
      const q = (url.searchParams.get("query") ?? "").toLowerCase();
      const hits = [...COINS, ...OUTSIDE].filter((c) => c.id.includes(q) || c.name.toLowerCase().includes(q) || c.symbol.includes(q)).slice(0, 8);
      return send(200, { coins: hits.length ? hits.map((c) => ({ id: c.id, name: c.name, symbol: c.symbol.toUpperCase(), market_cap_rank: c.rank })) : [{ id: "nothing-here" }] });
    }
    const m = /^\/api\/v3\/coins\/([^/]+)\/market_chart$/.exec(url.pathname);
    if (m) {
      const days = Number(url.searchParams.get("days"));
      const coin = [...COINS, ...OUTSIDE].find((c) => c.id === m[1]);
      if (!coin) return send(404, { error: "not found" });
      const n = days === 1 ? 288 : days === 7 ? 168 : 366, step = (days * 86_400_000) / n, end = Date.now();
      const prices = Array.from({ length: n }, (_, i) => [Math.round(end - (n - 1 - i) * step), coin.usd * (1 + 0.1 * Math.sin(i / 12) + i / (n * 5))]);
      return send(200, { prices });
    }
    if (url.pathname === "/stats/eurofxref/eurofxref-daily.xml") {
      if (cfg.ecb === "down") return void req.socket.destroy();
      res.writeHead(200, { "content-type": "text/xml" });
      return void res.end(`<?xml version="1.0"?><gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref"><Cube><Cube time="2026-12-18"><Cube currency="USD" rate="1.25"/><Cube currency="JPY" rate="150"/><Cube currency="GBP" rate="0.8"/><Cube currency="CHF" rate="0.95"/></Cube></Cube></gesmes:Envelope>`);
    }
    send(404, { error: "no such mock path " + url.pathname });
  });
  await new Promise((r) => srv.listen(port, "127.0.0.1", r));
  return { port, url: `http://127.0.0.1:${port}`, cfg, log, close: () => new Promise((r) => (srv.closeAllConnections?.(), srv.close(r))) };
}
