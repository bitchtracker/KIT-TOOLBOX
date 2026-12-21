//! Crypto Converter backend: fetches public price data (CoinGecko's keyless API) and keeps the last copy of
//! each answer under `%APPDATA%\Kit\crypto\` so the tool shows saved prices offline. The UI (src/lib/crypto.ts)
//! builds the request path and parses the JSON; this module only fetches, checks and caches it.
//!
//! HTTP goes through Windows' own `HttpClient` (shared with the currency module). Only HTTPS requests to the
//! allow-listed host and the `/api/v3/` path prefix are made; the cache is only replaced by a valid JSON
//! reply, a 429 comes back as `ratelimit: …` (with the server's Retry-After when it sent one). A debug-only
//! test hook can point everything at a local server and a temp cache folder.

use crate::currency::{atomic_write, http_get, Reply};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio::sync::Notify;

const USER_AGENT: &str = "Kit/0.17 (Windows; Crypto Converter)";
const HOST: &str = "api.coingecko.com";
const PATH_PREFIX: &str = "/api/v3/";
const WHO: &str = "The CoinGecko server";
const TIMEOUT_MS: u64 = 20_000;
const MAX_BYTES: usize = 8 << 20;

#[derive(Deserialize, Default, Clone)]
pub struct TestHook {
    /// Replaces `https://api.coingecko.com`, e.g. `http://127.0.0.1:8124` (same paths).
    base: Option<String>,
    /// Cache folder instead of `%APPDATA%\Kit\crypto`.
    dir: Option<String>,
    timeout_ms: Option<u64>,
}

static HOOK: LazyLock<Mutex<TestHook>> = LazyLock::new(|| Mutex::new(TestHook::default()));
static CANCELS: LazyLock<Mutex<HashMap<String, Arc<Notify>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn hook() -> TestHook {
    if cfg!(debug_assertions) { HOOK.lock().unwrap().clone() } else { TestHook::default() }
}

/// Set (or clear with `null`) the debug-only test hook. Release builds refuse.
#[tauri::command]
pub fn crypto_test_hook(hook: Option<TestHook>) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("Test hooks are only available in debug builds.".into());
    }
    *HOOK.lock().unwrap() = hook.unwrap_or_default();
    Ok(())
}

fn cache_dir(test: &TestHook) -> PathBuf {
    let d = match &test.dir {
        Some(d) => PathBuf::from(d),
        None => crate::system::kit_data().join("crypto"),
    };
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Cache keys become file names: lowercase letters, digits, `-` and `_` only.
fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 80 && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
}

/// A request path may only be an API path with plain query characters (no `..`, no second host, no fragment).
fn valid_path(path: &str) -> bool {
    path.starts_with(PATH_PREFIX)
        && !path.contains("..")
        && path.bytes().all(|b| b.is_ascii_alphanumeric() || b"/_.,-?=&%".contains(&b))
}

fn url_for(path: &str, test: &TestHook) -> String {
    match &test.base {
        Some(b) => format!("{}{path}", b.trim_end_matches('/')),
        None => format!("https://{HOST}{path}"),
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct CacheMeta {
    key: String,
    fetched_ms: u64,
    bytes: usize,
}

#[derive(Serialize)]
pub struct CacheEntry {
    key: String,
    fetched_ms: u64,
    body: String,
}

fn save_cache(dir: &Path, key: &str, body: &str, fetched_ms: u64) -> Result<(), String> {
    atomic_write(&dir.join(format!("{key}.json")), body.as_bytes())?;
    let meta = CacheMeta { key: key.to_string(), fetched_ms, bytes: body.len() };
    atomic_write(&dir.join(format!("{key}.meta")), serde_json::to_string(&meta).unwrap_or_default().as_bytes())
}

fn load_cache(dir: &Path, key: &str) -> Option<CacheEntry> {
    let meta: CacheMeta = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{key}.meta"))).ok()?).ok()?;
    let body = std::fs::read_to_string(dir.join(format!("{key}.json"))).ok()?;
    if meta.key != key || meta.bytes != body.len() {
        return None;
    }
    Some(CacheEntry { key: meta.key, fetched_ms: meta.fetched_ms, body })
}

/// Saved copy of an answer with its download time, or `null`. Never goes online.
#[tauri::command]
pub async fn crypto_cached(key: String) -> Result<Option<CacheEntry>, String> {
    if !valid_key(&key) {
        return Err("bad: Invalid cache key.".into());
    }
    let dir = cache_dir(&hook());
    tokio::task::spawn_blocking(move || load_cache(&dir, &key)).await.map_err(|e| format!("cache: {e}"))
}

/// Check a reply before it may be used (and cached): 200, not huge, a non-empty JSON array or object.
fn validate(r: &Reply) -> Result<(), String> {
    if r.status == 429 {
        return Err(match r.retry_after {
            Some(s) => format!("ratelimit: CoinGecko is limiting requests right now (retry after {s} s)."),
            None => "ratelimit: CoinGecko is limiting requests right now.".into(),
        });
    }
    if r.status != 200 {
        return Err(format!("http: The CoinGecko server answered with status {}.", r.status));
    }
    if r.body.len() > MAX_BYTES {
        return Err("bad: The price data is unexpectedly large.".into());
    }
    match serde_json::from_str::<serde_json::Value>(&r.body) {
        Ok(serde_json::Value::Array(a)) if !a.is_empty() => Ok(()),
        Ok(serde_json::Value::Object(o)) if !o.is_empty() => Ok(()),
        _ => Err("bad: The CoinGecko server sent something that isn't price data.".into()),
    }
}

/// GET `path` (an `/api/v3/…` path with query) and return the JSON. A non-empty `key` also saves it to the cache
/// (only a valid reply replaces the old copy). Errors are `code: message`.
#[tauri::command]
pub async fn crypto_refresh(id: String, key: String, path: String) -> Result<CacheEntry, String> {
    if !key.is_empty() && !valid_key(&key) {
        return Err("bad: Invalid cache key.".into());
    }
    if !valid_path(&path) {
        return Err("bad: Price request not allowed.".into());
    }
    let test = hook();
    let url = url_for(&path, &test);
    let timeout = Duration::from_millis(test.timeout_ms.unwrap_or(TIMEOUT_MS));
    let cancel = Arc::new(Notify::new());
    CANCELS.lock().unwrap().insert(id.clone(), cancel.clone());
    let r = http_get(cancel, &url, timeout, "application/json", WHO, USER_AGENT).await;
    CANCELS.lock().unwrap().remove(&id);
    let reply = r?;
    validate(&reply)?;
    let fetched_ms = crate::system::now_ms();
    let dir = cache_dir(&test);
    tokio::task::spawn_blocking(move || {
        if !key.is_empty() {
            save_cache(&dir, &key, &reply.body, fetched_ms)?;
        }
        Ok(CacheEntry { key, fetched_ms, body: reply.body })
    })
    .await
    .map_err(|e| format!("cache: {e}"))?
}

/// Cancel a running request started with this id.
#[tauri::command]
pub fn crypto_cancel(id: String) {
    if let Some(n) = CANCELS.lock().unwrap().get(&id) {
        n.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(status: u16, body: &str, retry_after: Option<u64>) -> Reply {
        Reply { status, body: body.into(), retry_after }
    }

    #[test]
    fn paths_and_keys() {
        assert!(valid_path("/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1"));
        assert!(valid_path("/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=365"));
        assert!(!valid_path("/api/v2/coins"));
        assert!(!valid_path("/api/v3/../x"));
        assert!(!valid_path("//evil.com/api/v3/x"));
        assert!(!valid_path("/api/v3/x#frag"));
        assert!(!valid_path("/api/v3/x y"));
        assert!(valid_key("cg-markets") && valid_key("chart_bitcoin-7d"));
        assert!(!valid_key("") && !valid_key("../x") && !valid_key("A") && !valid_key("a.b"));
    }

    #[test]
    fn url_uses_test_base_and_keeps_path() {
        let t = TestHook { base: Some("http://127.0.0.1:8124/".into()), ..Default::default() };
        assert_eq!(url_for("/api/v3/ping", &t), "http://127.0.0.1:8124/api/v3/ping");
        assert_eq!(url_for("/api/v3/ping", &TestHook::default()), "https://api.coingecko.com/api/v3/ping");
    }

    #[test]
    fn validation() {
        assert!(validate(&reply(200, "[{\"id\":\"bitcoin\"}]", None)).is_ok());
        assert!(validate(&reply(200, "{\"prices\":[[1,2]]}", None)).is_ok());
        assert!(validate(&reply(200, "[]", None)).is_err());
        assert!(validate(&reply(200, "<html>", None)).unwrap_err().starts_with("bad:"));
        assert!(validate(&reply(500, "[1]", None)).unwrap_err().starts_with("http:"));
        assert_eq!(validate(&reply(429, "{}", Some(30))).unwrap_err(), "ratelimit: CoinGecko is limiting requests right now (retry after 30 s).");
        assert!(validate(&reply(429, "{}", None)).unwrap_err().starts_with("ratelimit:"));
    }

    #[test]
    fn cache_round_trip_and_torn_body() {
        let dir = std::env::temp_dir().join(format!("kit-crypto-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(load_cache(&dir, "cg-markets").is_none());
        save_cache(&dir, "cg-markets", "[{\"id\":\"bitcoin\"}]", 1234).unwrap();
        let e = load_cache(&dir, "cg-markets").unwrap();
        assert_eq!((e.key.as_str(), e.fetched_ms, e.body.as_str()), ("cg-markets", 1234, "[{\"id\":\"bitcoin\"}]"));
        std::fs::write(dir.join("cg-markets.json"), "[{\"id\":\"bitcoin\"},{\"id\":\"x\"}]").unwrap();
        assert!(load_cache(&dir, "cg-markets").is_none(), "a body that doesn't match its metadata is not trusted");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
