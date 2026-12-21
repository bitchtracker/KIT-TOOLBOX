// Crypto Converter: typed wrappers for the Rust commands (src-tauri/src/crypto.rs) and the request loop with
// rate-limit backoff. Pure logic lives in src/lib/crypto.ts.
import { invoke } from "@tauri-apps/api/core";
import { backoffDelay, isRateLimit, retryAfterSeconds, type Coin, type CryptoProvider, type PricePoint, type Req } from "../../../../lib/crypto";

export interface CacheEntry {
  key: string;
  fetched_ms: number;
  body: string;
}

/** Debug-only backend override (ignored/refused in release builds). */
export interface CryptoTestHook {
  /** Replaces https://api.coingecko.com, e.g. "http://127.0.0.1:8124" (same paths). */
  base?: string;
  /** Cache folder instead of %APPDATA%\Kit\crypto. */
  dir?: string;
  timeout_ms?: number;
}

export const cryptoCached = (key: string) => invoke<CacheEntry | null>("crypto_cached", { key });
const cryptoRefresh = (id: string, key: string, path: string) => invoke<CacheEntry>("crypto_refresh", { id, key, path });
export const cryptoCancel = (id: string) => invoke<void>("crypto_cancel", { id });

/** Backend error → message for people ("offline: No internet connection." → "No internet connection."). */
export const errorText = (e: unknown) => String(e).replace(/^[a-z]+:\s*/i, "");
export const errorCode = (e: unknown) => /^([a-z]+):/i.exec(String(e))?.[1] ?? "error";

/** Backoff tuning; the tests shrink it. */
export const backoff = { baseMs: 2000, capMs: 30_000, retries: 3 };

export interface Loaded<T> {
  data: T;
  fetchedMs: number;
}

/** One cancellable run of requests: `cancel()` stops the running request and any wait between retries. */
export class Run {
  cancelled = false;
  private ids = new Set<string>();
  private wake: (() => void) | null = null;
  cancel() {
    this.cancelled = true;
    for (const id of this.ids) cryptoCancel(id).catch(() => {});
    this.wake?.();
  }
  /** Sleep that `cancel()` cuts short. */
  sleep(ms: number) {
    return new Promise<void>((res) => {
      const t = setTimeout(done, ms);
      this.wake = done;
      function done() {
        clearTimeout(t);
        res();
      }
    });
  }
  /**
   * Download `req`. A 429 is retried with exponential backoff (or the server's Retry-After) up to `backoff.retries`
   * times; `onWait(seconds)` tells the UI. Other errors, and a 429 that never clears, are thrown.
   */
  async fetch(req: Req, onWait?: (seconds: number) => void): Promise<CacheEntry> {
    for (let attempt = 0; ; attempt++) {
      const id = `cry-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      this.ids.add(id);
      try {
        return await cryptoRefresh(id, req.key, req.path);
      } catch (e) {
        if (this.cancelled) throw "cancelled: Cancelled.";
        if (!isRateLimit(e) || attempt >= backoff.retries) throw e;
        const ms = backoffDelay(attempt, retryAfterSeconds(e), backoff.baseMs, backoff.capMs);
        onWait?.(Math.ceil(ms / 1000));
        await this.sleep(ms);
        if (this.cancelled) throw "cancelled: Cancelled.";
      } finally {
        this.ids.delete(id);
      }
    }
  }
}

export async function loadCoins(p: CryptoProvider, req: Req): Promise<Loaded<Coin[]> | null> {
  const e = await cryptoCached(req.key);
  const coins = e ? p.parseMarkets(e.body) : [];
  return coins.length ? { data: coins, fetchedMs: e!.fetched_ms } : null;
}

export async function downloadCoins(p: CryptoProvider, req: Req, run: Run, onWait?: (s: number) => void): Promise<Loaded<Coin[]>> {
  const e = await run.fetch(req, onWait);
  const coins = p.parseMarkets(e.body);
  if (!coins.length) throw "bad: The price data contained no coins.";
  return { data: coins, fetchedMs: e.fetched_ms };
}

export async function loadChart(p: CryptoProvider, req: Req): Promise<Loaded<PricePoint[]> | null> {
  const e = await cryptoCached(req.key);
  const pts = e ? p.parseChart(e.body) : [];
  return pts.length >= 2 ? { data: pts, fetchedMs: e!.fetched_ms } : null;
}

export async function downloadChart(p: CryptoProvider, req: Req, run: Run, onWait?: (s: number) => void): Promise<Loaded<PricePoint[]>> {
  const e = await run.fetch(req, onWait);
  const pts = p.parseChart(e.body);
  if (pts.length < 2) throw "bad: The price history was empty.";
  return { data: pts, fetchedMs: e.fetched_ms };
}

/** Point the backend at a test server / temp cache (debug builds). */
export const cryptoTestHook = (hook: CryptoTestHook | null) => invoke<void>("crypto_test_hook", { hook });

if (import.meta.env.DEV) {
  (window as unknown as { __kitCrypto: unknown }).__kitCrypto = { testHook: cryptoTestHook, backoff };
}
