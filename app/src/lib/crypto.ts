// Crypto Converter pure logic: the price-provider interface (CoinGecko's keyless API is the one provider), coin
// units and decimals, conversion through USD, the expression calculator, search, chart geometry, cache age and
// rate-limit backoff. Erasable TS only, so `node scripts/unit/crypto.test.ts` runs it directly.
import { CalcError, NAMES, SYMBOLS, crossRate, currenciesOf, minorDigits, niceTicks, parseNumber, type RateDay } from "./currency.ts";

export { CalcError };

// ---------------------------------------------------------------- provider interface

export interface Coin {
  id: string;
  /** Upper-case ticker ("BTC"). */
  symbol: string;
  name: string;
  /** Market-cap rank, null when unknown. */
  rank: number | null;
  /** Price of one coin in USD. */
  usd: number;
  /** 24 h change in percent, null when not provided. */
  change24h: number | null;
}

export interface SearchHit {
  id: string;
  symbol: string;
  name: string;
  rank: number | null;
}

export interface PricePoint {
  /** Unix ms. */
  t: number;
  /** USD. */
  v: number;
}

export type ChartRange = "24h" | "7d" | "1y";
export const CHART_RANGES: ChartRange[] = ["24h", "7d", "1y"];

/** A backend request: an allow-listed API path with its query; `key` = cache file name ("" = not cached). */
export interface Req {
  path: string;
  key: string;
}

/**
 * A keyless price source. The backend (src-tauri/src/crypto.rs) only calls the allow-listed host and path prefix;
 * a provider builds its requests and parses the JSON. Prices are quoted in USD; other fiat currencies come from
 * the ECB rates of the Currency Converter. A second provider = one object here + its host in the Rust allow-list.
 */
export interface CryptoProvider {
  id: string;
  name: string;
  home: string;
  /** What the terms of use require next to the data. */
  attribution: { text: string; url: string };
  /** The top coins by market cap, or just `ids`. */
  markets(opts: { ids?: string[]; perPage?: number }): Req;
  parseMarkets(body: string): Coin[];
  search(query: string): Req;
  parseSearch(body: string): SearchHit[];
  chart(id: string, range: ChartRange): Req;
  parseChart(body: string): PricePoint[];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const json = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};
/** Cache file names allow lowercase letters, digits, "-" and "_". */
export const cacheKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 60);

export const COINGECKO: CryptoProvider = {
  id: "coingecko",
  name: "CoinGecko",
  home: "https://www.coingecko.com",
  attribution: { text: "Powered by CoinGecko API", url: "https://www.coingecko.com/en/api" },
  markets({ ids, perPage = 100 }) {
    const q = `vs_currency=usd&order=market_cap_desc&per_page=${ids ? Math.max(1, Math.min(250, ids.length)) : perPage}&page=1&sparkline=false&price_change_percentage=24h`;
    if (ids?.length) return { path: `/api/v3/coins/markets?${q}&ids=${ids.map(encodeURIComponent).join(",")}`, key: "cg-extra" };
    return { path: `/api/v3/coins/markets?${q}`, key: "cg-markets" };
  },
  parseMarkets(body) {
    const a = json(body);
    if (!Array.isArray(a)) return [];
    const out: Coin[] = [];
    for (const c of a as Record<string, unknown>[]) {
      const usd = num(c.current_price);
      if (typeof c.id !== "string" || typeof c.symbol !== "string" || typeof c.name !== "string" || usd == null || usd < 0) continue;
      out.push({
        id: c.id,
        symbol: c.symbol.toUpperCase(),
        name: c.name,
        rank: num(c.market_cap_rank),
        usd,
        change24h: num(c.price_change_percentage_24h_in_currency) ?? num(c.price_change_percentage_24h),
      });
    }
    return out;
  },
  search(query) {
    return { path: `/api/v3/search?query=${encodeURIComponent(query.trim())}`, key: "" };
  },
  parseSearch(body) {
    const o = json(body) as { coins?: Record<string, unknown>[] } | null;
    if (!o || !Array.isArray(o.coins)) return [];
    return o.coins
      .filter((c) => typeof c.id === "string" && typeof c.symbol === "string" && typeof c.name === "string")
      .map((c) => ({ id: c.id as string, symbol: (c.symbol as string).toUpperCase(), name: c.name as string, rank: num(c.market_cap_rank) }));
  },
  chart(id, range) {
    const days = range === "24h" ? 1 : range === "7d" ? 7 : 365;
    return { path: `/api/v3/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}`, key: cacheKey(`cg-chart-${id}-${range}`) };
  },
  parseChart(body) {
    const o = json(body) as { prices?: unknown[] } | null;
    if (!o || !Array.isArray(o.prices)) return [];
    const out: PricePoint[] = [];
    for (const p of o.prices) {
      if (Array.isArray(p) && num(p[0]) != null && num(p[1]) != null) out.push({ t: p[0] as number, v: p[1] as number });
    }
    return out;
  },
};

export const PROVIDER: CryptoProvider = COINGECKO;

// ---------------------------------------------------------------- cache age and backoff

/** Prices older than this are refreshed when the tool opens. */
export const REFRESH_MS = 5 * 60_000;
export const isOld = (fetchedMs: number | null | undefined, nowMs: number, maxAgeMs = REFRESH_MS) => fetchedMs == null || nowMs - fetchedMs > maxAgeMs;

/** "ratelimit: … (retry after 30 s)" from the backend → 30, else null. */
export function retryAfterSeconds(error: unknown): number | null {
  const m = /retry after (\d+) s/i.exec(String(error));
  return m ? Number(m[1]) : null;
}
export const isRateLimit = (error: unknown) => /^ratelimit:/i.test(String(error));

/** Wait before retry number `attempt` (0-based): the server's Retry-After if given, else exponential from `baseMs`; capped. */
export function backoffDelay(attempt: number, retryAfterS: number | null, baseMs = 2000, capMs = 30_000): number {
  const want = retryAfterS != null ? retryAfterS * 1000 : baseMs * 2 ** attempt;
  return Math.min(capMs, Math.max(0, want));
}

// ---------------------------------------------------------------- units and decimals

interface Smallest {
  /** Decimals of the coin's smallest unit (1 coin = 10^decimals of it). */
  decimals: number;
  /** Names of the smallest unit (first is shown). */
  names: string[];
}

/** Decimals a coin is usually divided into, and the name of its smallest unit. Unlisted coins show 8 decimals. */
export const DECIMALS: Record<string, Smallest> = {
  BTC: { decimals: 8, names: ["sat", "sats", "satoshi", "satoshis"] },
  ETH: { decimals: 18, names: ["wei"] },
  SOL: { decimals: 9, names: ["lamport", "lamports"] },
  XRP: { decimals: 6, names: ["drop", "drops"] },
  ADA: { decimals: 6, names: ["lovelace", "lovelaces"] },
  TRX: { decimals: 6, names: ["sun"] },
  XLM: { decimals: 7, names: ["stroop", "stroops"] },
  DOGE: { decimals: 8, names: ["koinu"] },
  LTC: { decimals: 8, names: ["litoshi", "litoshis"] },
  BCH: { decimals: 8, names: ["bchsat", "bchsats"] },
  USDT: { decimals: 6, names: [] },
  USDC: { decimals: 6, names: [] },
  BNB: { decimals: 18, names: [] },
  LINK: { decimals: 18, names: [] },
  UNI: { decimals: 18, names: [] },
  SHIB: { decimals: 18, names: [] },
  AVAX: { decimals: 9, names: ["navax"] },
  DOT: { decimals: 10, names: ["planck"] },
  ATOM: { decimals: 6, names: ["uatom"] },
  XMR: { decimals: 12, names: ["piconero", "piconeros"] },
  NEAR: { decimals: 24, names: ["yoctonear"] },
};
export const DEFAULT_DECIMALS = 8;
export const decimalsOf = (symbol: string) => DECIMALS[symbol.toUpperCase()]?.decimals ?? DEFAULT_DECIMALS;

/** A unit one amount can be in. `usd` = USD value of ONE of this unit. */
export interface Unit {
  /** "fiat:EUR", "coin:bitcoin" or "sub:bitcoin:mBTC". */
  key: string;
  kind: "fiat" | "coin" | "sub";
  /** Shown next to the amount ("EUR", "BTC", "sats", "gwei"). */
  label: string;
  usd: number;
  /** Most fraction digits to show. */
  digits: number;
  /** Coin id for coin / sub units. */
  coin?: string;
}

/** Sub-units of a coin besides its smallest: [label, how many coins one is]. */
const EXTRA_SUBUNITS: Record<string, [string, number][]> = {
  BTC: [["mBTC", 1e-3], ["µBTC", 1e-6]],
  ETH: [["gwei", 1e-9]],
};

/** Sub-units of a coin with their prices: mBTC / µBTC / sats, gwei / wei, … */
export function subUnits(coin: Coin): Unit[] {
  const sym = coin.symbol.toUpperCase();
  const out: Unit[] = [];
  for (const [label, per] of EXTRA_SUBUNITS[sym] ?? []) {
    out.push({ key: `sub:${coin.id}:${label}`, kind: "sub", label, usd: coin.usd * per, digits: Math.max(0, decimalsOf(sym) + Math.round(Math.log10(per))), coin: coin.id });
  }
  const sm = DECIMALS[sym];
  if (sm?.names.length) {
    const label = sm.names.includes("sats") ? "sats" : sm.names[0];
    out.push({ key: `sub:${coin.id}:${label}`, kind: "sub", label, usd: coin.usd * 10 ** -sm.decimals, digits: 0, coin: coin.id });
  }
  return out;
}

export const coinUnit = (c: Coin): Unit => ({ key: `coin:${c.id}`, kind: "coin", label: c.symbol, usd: c.usd, digits: decimalsOf(c.symbol), coin: c.id });

export const fiatKey = (code: string) => `fiat:${code}`;

export interface Market {
  coins: Coin[];
  /** ECB day for fiat other than USD (null: only USD). */
  day: RateDay | null;
}

/** USD value of one unit of fiat `code`, or null when the rates don't have it. */
export function fiatUsd(code: string, day: RateDay | null): number | null {
  if (code === "USD") return 1;
  return day ? crossRate(day, code, "USD") : null;
}

export const fiatUnit = (code: string, day: RateDay | null): Unit | null => {
  const usd = fiatUsd(code, day);
  return usd == null ? null : { key: fiatKey(code), kind: "fiat", label: code, usd, digits: minorDigits(code) };
};

/** Fiat currencies available now (USD, plus the ECB ones when their rates are loaded). */
export const fiatCodes = (day: RateDay | null): string[] => [...new Set(["USD", ...currenciesOf(day)])].sort();

/** The unit a key names, or null (unknown coin, missing rate). */
export function unitOf(key: string, m: Market): Unit | null {
  const [kind, a, b] = key.split(":");
  if (kind === "fiat") return fiatUnit(a, m.day);
  const coin = m.coins.find((c) => c.id === a);
  if (!coin) return null;
  if (kind === "coin") return coinUnit(coin);
  return subUnits(coin).find((u) => u.label === b) ?? null;
}

export const toUsd = (amount: number, u: Unit) => amount * u.usd;
export const fromUsd = (usd: number, u: Unit) => usd / u.usd;
export function convertUnits(amount: number, from: Unit, to: Unit): number {
  return fromUsd(toUsd(amount, from), to);
}

// ---------------------------------------------------------------- formatting

/** Amount in a unit: fiat in its minor units (4 significant digits below 1), coins up to their own decimals. */
export function formatUnit(v: number, u: Unit, locale?: string): string {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (u.kind === "fiat") {
    const opts: Intl.NumberFormatOptions = abs > 0 && abs < 1 ? { maximumSignificantDigits: 4 } : { minimumFractionDigits: u.digits, maximumFractionDigits: u.digits };
    return new Intl.NumberFormat(locale, opts).format(v);
  }
  if (u.kind === "sub" && u.digits === 0) return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v);
  // coins: at most 12 significant digits (a double holds ~15) and never more fraction digits than the coin has
  const frac = Math.min(u.digits, abs >= 1 ? Math.max(0, 12 - Math.floor(Math.log10(abs)) - 1) : 20);
  return new Intl.NumberFormat(locale, { maximumFractionDigits: frac, minimumFractionDigits: 0 }).format(v);
}

/** Price of one coin in a fiat unit ("$97,000.12"), with more digits for cheap coins. */
export function formatPrice(usd: number, fiat: Unit, locale?: string): string {
  const v = usd / fiat.usd;
  const abs = Math.abs(v);
  const opts: Intl.NumberFormatOptions = abs < 1 ? { maximumSignificantDigits: 4 } : abs < 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return new Intl.NumberFormat(locale, opts).format(v);
}

// ---------------------------------------------------------------- search

/** Coins matching a name / ticker / id: exact ticker first, then prefixes, then substrings; favourites before the rest; by rank. */
export function searchCoins(coins: Coin[], query: string, favorites: string[] = []): Coin[] {
  const q = query.trim().toLowerCase();
  const score = (c: Coin) => {
    if (!q) return 3;
    const sym = c.symbol.toLowerCase(), name = c.name.toLowerCase(), id = c.id.toLowerCase();
    if (sym === q || id === q) return 0;
    if (sym.startsWith(q) || name.startsWith(q) || id.startsWith(q)) return 1;
    if (name.includes(q) || id.includes(q) || sym.includes(q)) return 2;
    return -1;
  };
  return coins
    .map((c) => ({ c, s: score(c) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || Number(favorites.includes(b.c.id)) - Number(favorites.includes(a.c.id)) || (a.c.rank ?? 1e9) - (b.c.rank ?? 1e9) || a.c.name.localeCompare(b.c.name))
    .map((x) => x.c);
}

/** Coins to show in a list: favourites on top (in the order they were starred), then the rest by rank. */
export function orderCoins(coins: Coin[], favorites: string[]): { favs: Coin[]; rest: Coin[] } {
  const byId = new Map(coins.map((c) => [c.id, c]));
  const favs = favorites.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const rest = coins.filter((c) => !favorites.includes(c.id)).sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  return { favs, rest };
}

// ---------------------------------------------------------------- expression calculator

/** Words the calculator knows for the units of a market (lower-case). First entry wins; fiat codes and sub-units before coins. */
export function unitIndex(m: Market): Map<string, Unit> {
  const idx = new Map<string, Unit>();
  const add = (w: string, u: Unit | null) => {
    const k = w.toLowerCase().replace(/\s+/g, " ");
    if (u && k && !idx.has(k)) idx.set(k, u);
  };
  for (const code of fiatCodes(m.day)) add(code, fiatUnit(code, m.day));
  for (const [w, code] of Object.entries(NAMES)) add(w, fiatUnit(code, m.day));
  const ranked = [...m.coins].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  for (const c of ranked) {
    for (const u of subUnits(c)) {
      add(u.label, u);
      if (u.label === "sats" || DECIMALS[c.symbol]?.names.includes(u.label)) for (const n of DECIMALS[c.symbol]?.names ?? []) add(n, u);
    }
  }
  for (const c of ranked) add(c.symbol, coinUnit(c));
  for (const c of ranked) {
    add(c.id, coinUnit(c));
    add(c.name, coinUnit(c));
  }
  return idx;
}

type Tok =
  | { t: "num"; v: number; s: string }
  | { t: "op"; o: "+" | "-" | "*" | "/" | "(" | ")" | ","; s: string }
  | { t: "in"; s: string }
  | { t: "word"; w: string; s: string };

const OPS: Record<string, "+" | "-" | "*" | "/" | "(" | ")" | ","> = {
  "+": "+", "-": "-", "−": "-", "–": "-", "*": "*", "×": "*", "·": "*", "/": "/", "÷": "/", "(": "(", ")": ")", ",": ",",
};

/** Currency symbols in front of an amount: "$5", "€10", "₿0.5". */
const PREFIX: [string, string][] = [...SYMBOLS.filter(([s]) => !/^[A-Za-z]/.test(s) || s.length > 1), ["₿", "BTC"], ["Ξ", "ETH"]];

function tokenize(src: string, decimalComma: boolean): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (src.startsWith("->", i) || src.startsWith("=>", i)) { out.push({ t: "in", s: src.slice(i, i + 2) }); i += 2; continue; }
    if (ch === "→" || ch === "=") { out.push({ t: "in", s: ch }); i++; continue; }
    const sym = PREFIX.find(([s]) => src.startsWith(s, i));
    if (sym) { out.push({ t: "word", w: sym[1], s: sym[0] }); i += sym[0].length; continue; }
    if (/[0-9]/.test(ch) || (/[.]/.test(ch) && /[0-9]/.test(src[i + 1] ?? ""))) {
      let j = i;
      // a "," followed by a digit belongs to the number ("1,5" / "1,234.5"); ", " and ",EUR" separate targets
      while (j < src.length && (/[0-9]/.test(src[j]) || (/[.,'’]/.test(src[j]) && /[0-9]/.test(src[j + 1] ?? "")))) j++;
      const s = src.slice(i, j);
      const v = parseNumber(s, decimalComma);
      if (v == null) throw new CalcError(`Can't read the number "${s}".`);
      out.push({ t: "num", v, s });
      i = j;
      continue;
    }
    if (OPS[ch]) { out.push({ t: "op", o: OPS[ch], s: ch }); i++; continue; }
    const w = /^[\p{L}µ][\p{L}\p{N}µ_.-]*/u.exec(src.slice(i));
    if (w) {
      const word = w[0].replace(/[.-]+$/, "");
      const lw = word.toLowerCase();
      if (lw === "x") out.push({ t: "op", o: "*", s: word });
      else if (["in", "to", "as", "into"].includes(lw)) out.push({ t: "in", s: word });
      else if (lw === "and" || lw === "&") out.push({ t: "op", o: ",", s: word });
      else out.push({ t: "word", w: word, s: word });
      i += word.length;
      continue;
    }
    if (ch === "&") { out.push({ t: "op", o: ",", s: ch }); i++; continue; }
    throw new CalcError(`Unexpected "${ch}".`);
  }
  return out;
}

export interface CalcLine {
  unit: Unit;
  value: number;
}

export interface CalcResult {
  /** The converted amount in every target unit (a single line without "in …": the first unit used). */
  lines: CalcLine[];
  /** USD value of the whole expression (before converting to the targets). */
  usd: number | null;
  /** Plain-number result (no money in the expression). */
  plain: number | null;
}

interface Val {
  /** USD value for amounts of money; null for plain numbers */
  usd: number | null;
  n: number;
}

/**
 * Evaluate "0.25 BTC in EUR", "100 EUR to ETH", "1500 sats + 2 USD in EUR", "2 × (0.1 BTC + 3 ETH) in USD, EUR".
 * Amounts of any unit are summed through USD; `+ - × / ( )` work as usual (×, / need a plain number on one side;
 * money / money is a ratio). Targets after in / to / as / = / → (several separated by "," or "and"); without a
 * target the result is in the first unit used.
 */
export function evaluate(src: string, m: Market, opts: { decimalComma?: boolean } = {}): CalcResult {
  const toks = tokenize(src, opts.decimalComma ?? false);
  if (!toks.length) throw new CalcError("Type an amount, e.g. 0.25 BTC in EUR.");
  const idx = unitIndex(m);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (o: string) => { const t = toks[p]; return t?.t === "op" && t.o === o; };
  /** Consume the operator just checked with `isOp`. */
  const takeOp = () => { const t = toks[p++]; return t.t === "op" ? t.o : ""; };
  const describe = (t: Tok | undefined) => (t ? `"${t.s}"` : "the end");
  let firstUnit: Unit | null = null;

  /** Read a unit name at the cursor: the longest run of up to 3 words that names one ("bitcoin cash"). */
  function unitAt(): Unit | null {
    const t = peek();
    if (t?.t !== "word") return null;
    for (let n = 3; n >= 1; n--) {
      const ws = toks.slice(p, p + n).flatMap((x) => (x.t === "word" ? [x.w] : []));
      if (ws.length < n) continue;
      const u = idx.get(ws.join(" ").toLowerCase());
      if (u) { p += n; return u; }
    }
    return null;
  }
  function unknown(): CalcError {
    const t = peek();
    const w = t?.t === "word" ? t.w : t?.s ?? "";
    if (/^[A-Za-z]{3,5}$/.test(w)) return new CalcError(`Unknown unit "${w.toUpperCase()}". It isn't a fiat currency or in the loaded coins${m.day ? "" : " (fiat currencies other than USD need the ECB rates)"}.`);
    return new CalcError(`Didn't understand "${w}".`);
  }

  function primary(): Val {
    const t = peek();
    if (!t) throw new CalcError("The expression ends too early.");
    if (t.t === "word") {
      // prefix unit: "$5", "€10", "BTC 0.5"
      const u = unitAt();
      if (!u) throw unknown();
      const v = primary();
      if (v.usd != null) throw new CalcError(`Two units for one amount (${u.label}).`);
      firstUnit ??= u;
      return { usd: toUsd(v.n, u), n: v.n };
    }
    let v: Val;
    if (t.t === "num") {
      p++;
      v = { usd: null, n: t.v };
    } else if (t.t === "op" && t.o === "(") {
      p++;
      v = expr();
      if (!isOp(")")) throw new CalcError(`Missing ")" before ${describe(peek())}.`);
      p++;
    } else throw new CalcError(`Expected a number before ${describe(t)}.`);
    const n = peek();
    if (n?.t === "word" && t.t === "num") {
      const u = unitAt();
      if (!u) throw unknown();
      firstUnit ??= u;
      v = { usd: toUsd(v.n, u), n: v.n };
    }
    return v;
  }

  function unary(): Val {
    if (isOp("-")) { p++; const v = unary(); return { usd: v.usd == null ? null : -v.usd, n: -v.n }; }
    if (isOp("+")) { p++; return unary(); }
    return primary();
  }

  function term(): Val {
    let a = unary();
    while (isOp("*") || isOp("/")) {
      const o = takeOp();
      const b = unary();
      if (o === "*") {
        if (a.usd != null && b.usd != null) throw new CalcError("Can't multiply two amounts.");
        a = a.usd != null ? { usd: a.usd * b.n, n: a.n * b.n } : b.usd != null ? { usd: b.usd * a.n, n: a.n * b.n } : { usd: null, n: a.n * b.n };
      } else {
        if (b.n === 0 || b.usd === 0) throw new CalcError("Division by zero.");
        if (a.usd != null && b.usd != null) a = { usd: null, n: a.usd / b.usd };
        else if (b.usd != null) throw new CalcError("Can't divide a number by an amount.");
        else a = { usd: a.usd == null ? null : a.usd / b.n, n: a.n / b.n };
      }
    }
    return a;
  }

  function expr(): Val {
    let a = term();
    while (isOp("+") || isOp("-")) {
      const sign = takeOp() === "+" ? 1 : -1;
      const b = term();
      if ((a.usd == null) !== (b.usd == null)) throw new CalcError("Can't add an amount and a plain number; give both a unit.");
      a = a.usd != null && b.usd != null ? { usd: a.usd + sign * b.usd, n: 0 } : { usd: null, n: a.n + sign * b.n };
    }
    return a;
  }

  const v = expr();
  const targets: Unit[] = [];
  if (peek()?.t === "in") {
    p++;
    for (;;) {
      const u = unitAt();
      if (!u) {
        if (!peek()) throw new CalcError(`Which unit? Add one after "${toks[p - 1].s}", e.g. "in EUR".`);
        throw unknown();
      }
      targets.push(u);
      if (isOp(",")) { p++; continue; }
      break;
    }
  }
  if (p < toks.length) {
    const t = toks[p];
    if (t.t === "op" && t.o === ")") throw new CalcError(`Unmatched ")".`);
    if (t.t === "word") throw unknown();
    throw new CalcError(`Unexpected ${describe(t)}.`);
  }
  if (v.usd == null) {
    if (targets.length) throw new CalcError("Give the amount a unit, e.g. 0.5 BTC.");
    if (!Number.isFinite(v.n)) throw new CalcError("The result is too large.");
    return { lines: [], usd: null, plain: v.n };
  }
  if (!Number.isFinite(v.usd)) throw new CalcError("The result is too large.");
  const to = targets.length ? targets : firstUnit ? [firstUnit] : [];
  return { lines: to.map((unit) => ({ unit, value: fromUsd(v.usd as number, unit) })), usd: v.usd, plain: null };
}

// ---------------------------------------------------------------- chart

export interface ChartBox {
  w: number;
  h: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface TimeChart {
  line: string;
  area: string;
  yTicks: { v: number; y: number }[];
  xTicks: { t: number; x: number }[];
  xs: number[];
  ys: number[];
}

/** SVG geometry for a price series (times in ms): line + area paths, y ticks and ~`xCount` time ticks. */
export function buildTimeChart(points: PricePoint[], box: ChartBox, xCount = 5): TimeChart | null {
  if (points.length < 2) return null;
  let lo = Infinity, hi = -Infinity;
  for (const p of points) { lo = Math.min(lo, p.v); hi = Math.max(hi, p.v); }
  const ticks = niceTicks(lo, hi, 5);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const iw = box.w - box.left - box.right, ih = box.h - box.top - box.bottom;
  const X = (t: number) => box.left + ((t - t0) / (t1 - t0 || 1)) * iw;
  const Y = (v: number) => box.top + (1 - (v - y0) / (y1 - y0 || 1)) * ih;
  const xs = points.map((p) => X(p.t));
  const ys = points.map((p) => Y(p.v));
  const f = (n: number) => n.toFixed(1);
  const line = xs.map((x, i) => `${i ? "L" : "M"}${f(x)},${f(ys[i])}`).join("");
  const base = box.top + ih;
  const area = `${line}L${f(xs[xs.length - 1])},${f(base)}L${f(xs[0])},${f(base)}Z`;
  const xTicks = Array.from({ length: xCount }, (_, k) => {
    const t = t0 + ((t1 - t0) * k) / (xCount - 1);
    return { t, x: X(t) };
  });
  return { line, area, yTicks: ticks.map((v) => ({ v, y: Y(v) })), xTicks, xs, ys };
}

/** Convert a USD series to another fiat unit (the price of one coin). */
export const seriesIn = (points: PricePoint[], fiat: Unit): PricePoint[] => points.map((p) => ({ t: p.t, v: p.v / fiat.usd }));
