// Currency Converter: typed wrappers for the Rust commands (src-tauri/src/currency.rs) and the loaded-rate
// memo. Pure logic lives in src/lib/currency.ts.
import { invoke } from "@tauri-apps/api/core";
import { ECB, type FetchKind, type RateDay, type RateProvider } from "../../../../lib/currency";

export interface CacheEntry {
  kind: string;
  fetched_ms: number;
  body: string;
}

/** Debug-only backend override (ignored/refused in release builds). */
export interface CurrencyTestHook {
  /** Replaces https://www.ecb.europa.eu, e.g. "http://127.0.0.1:8123" (same paths). */
  base?: string;
  /** Cache folder instead of %APPDATA%\Kit\currency. */
  dir?: string;
  timeout_ms?: number;
}

export const currencyCached = (kind: string) => invoke<CacheEntry | null>("currency_cached", { kind });
export const currencyRefresh = (id: string, kind: string) => invoke<CacheEntry>("currency_refresh", { id, kind });
export const currencyCancel = (id: string) => invoke<void>("currency_cancel", { id });

export interface Loaded {
  days: RateDay[];
  fetchedMs: number;
}

/** The full history is several MB; keep it parsed while Kit runs (the small files are re-read each time). */
let fullMemo: Loaded | null = null;

function parsed(p: RateProvider, e: CacheEntry): Loaded | null {
  const days = p.parse(e.body);
  return days.length ? { days, fetchedMs: e.fetched_ms } : null;
}

/** Saved rates for a kind (no network), or null. */
export async function loadCached(kind: FetchKind, p: RateProvider = ECB): Promise<Loaded | null> {
  const file = p.files[kind];
  if (!file) return null;
  if (kind === "hist" && fullMemo) return fullMemo;
  const e = await currencyCached(file);
  const l = e ? parsed(p, e) : null;
  if (kind === "hist") fullMemo = l;
  return l;
}

/** Download, cache and parse a rate file. Errors are `code: message` strings from the backend. */
export async function download(kind: FetchKind, id: string, p: RateProvider = ECB): Promise<Loaded> {
  const file = p.files[kind];
  if (!file) throw `bad: ${p.short} has no such rate file.`;
  const l = parsed(p, await currencyRefresh(id, file));
  if (!l) throw `bad: The ${p.short} file contained no rates.`;
  if (kind === "hist") fullMemo = l;
  return l;
}

/** Point the backend at a test server / temp cache (debug builds) and forget memoised rates. */
export async function currencyTestHook(hook: CurrencyTestHook | null) {
  fullMemo = null;
  await invoke<void>("currency_test_hook", { hook });
}

/** Backend error → message for people ("offline: No internet connection." → "No internet connection."). */
export const errorText = (e: unknown) => String(e).replace(/^[a-z]+:\s*/i, "");
export const errorCode = (e: unknown) => /^([a-z]+):/i.exec(String(e))?.[1] ?? "error";

if (import.meta.env.DEV) {
  (window as unknown as { __kitCurrency: unknown }).__kitCurrency = { testHook: currencyTestHook };
}
