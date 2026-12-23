//! Currency Converter backend: downloads the European Central Bank's euro reference rates (daily, last
//! 90 days, full history) and keeps the last copy of each under `%APPDATA%\Kit\currency\` so the tool works
//! offline. Parsing, cross rates and everything else happen in the UI (src/lib/currency.ts); this module
//! only fetches and caches the raw XML.
//!
//! HTTP goes through Windows' own `Windows.Web.Http.HttpClient` like Song Identifier and the speed test
//! (system TLS/proxy, no extra crates), with cookies and the HTTP cache off. Only the fixed source URLs in
//! `SOURCES` can be requested (HTTPS, allow-listed host); a debug-only test hook can point them at a local
//! server and a temp cache folder.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;
use tokio::sync::Notify;

const USER_AGENT: &str = "Kit/0.11 (Windows; Currency Converter)";
/// Hosts rate downloads may reach (HTTPS only).
const ALLOWED_HOSTS: &[&str] = &["www.ecb.europa.eu"];

/// One downloadable rate file. `kind` is what the UI asks for and also the cache file name.
struct Source {
    kind: &'static str,
    url: &'static str,
    /// The body must contain all of these to count as a rate table (guards the cache against error pages).
    markers: &'static [&'static str],
    /// Longest the whole download may take.
    timeout_ms: u64,
    /// Largest body accepted (the full ECB history is ~7 MB today).
    max_bytes: usize,
}

const ECB_MARKERS: &[&str] = &["<Cube", "time=", "currency=", "rate="];

const SOURCES: &[Source] = &[
    Source { kind: "ecb-daily", url: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", markers: ECB_MARKERS, timeout_ms: 20_000, max_bytes: 1 << 20 },
    Source { kind: "ecb-hist90", url: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml", markers: ECB_MARKERS, timeout_ms: 30_000, max_bytes: 4 << 20 },
    Source { kind: "ecb-hist", url: "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml", markers: ECB_MARKERS, timeout_ms: 120_000, max_bytes: 64 << 20 },
];

fn source(kind: &str) -> Result<&'static Source, String> {
    SOURCES.iter().find(|s| s.kind == kind).ok_or_else(|| format!("bad: Unknown rate file \"{kind}\"."))
}

// ---------------------------------------------------------------- test hook

/// Debug-only overrides, set with `currency_test_hook` (rejected in release builds):
/// `base` replaces `https://www.ecb.europa.eu` (e.g. `http://127.0.0.1:8123`), `dir` replaces the cache
/// folder, `timeout_ms` caps every download.
#[derive(Deserialize, Default, Clone)]
pub struct TestHook {
    base: Option<String>,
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
pub fn currency_test_hook(hook: Option<TestHook>) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("Test hooks are only available in debug builds.".into());
    }
    *HOOK.lock().unwrap() = hook.unwrap_or_default();
    Ok(())
}

fn cache_dir(test: &TestHook) -> PathBuf {
    let d = match &test.dir {
        Some(d) => PathBuf::from(d),
        None => crate::system::kit_data().join("currency"),
    };
    let _ = std::fs::create_dir_all(&d);
    d
}

/// The URL to request: the fixed source URL, or (debug test hook) the same path on the test base.
fn url_for(src: &Source, test: &TestHook) -> String {
    match &test.base {
        Some(b) => {
            let path = src.url.strip_prefix("https://").and_then(|r| r.find('/').map(|i| &r[i..])).unwrap_or("/");
            format!("{}{path}", b.trim_end_matches('/'))
        }
        None => src.url.to_string(),
    }
}

pub(crate) fn host_of(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = &rest[..end];
    if host.contains('@') || host.contains(':') || host.is_empty() { None } else { Some(host) }
}

fn allowed(url: &str, test: &TestHook) -> bool {
    test.base.is_some() || host_of(url).is_some_and(|h| ALLOWED_HOSTS.contains(&h))
}

// ---------------------------------------------------------------- cache

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CacheMeta {
    kind: String,
    /// When the file was downloaded (Unix ms).
    fetched_ms: u64,
    /// Body length in bytes, to detect a torn or foreign body file.
    bytes: usize,
}

#[derive(Serialize)]
pub struct CacheEntry {
    kind: String,
    fetched_ms: u64,
    body: String,
}

/// Write `data` to a temp file next to `path` and swap it in, so a crash never leaves half a file.
pub(crate) fn atomic_write(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}.tmp", path.extension().and_then(|e| e.to_str()).unwrap_or("")));
    std::fs::write(&tmp, data).map_err(|e| format!("cache: Could not save the rates ({e})."))?;
    #[cfg(windows)]
    unsafe {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};
        let from = crate::system::wide(&tmp.to_string_lossy());
        let to = crate::system::wide(&path.to_string_lossy());
        MoveFileExW(PCWSTR(from.as_ptr()), PCWSTR(to.as_ptr()), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)
            .map_err(|e| format!("cache: Could not save the rates ({}).", e.message().trim()))?;
    }
    #[cfg(not(windows))]
    std::fs::rename(&tmp, path).map_err(|e| format!("cache: Could not save the rates ({e})."))?;
    Ok(())
}

/// Save a downloaded body: body file first, then its metadata, both atomically. A reader that sees the
/// new body with the old metadata rejects it by length and simply reports "no cache" for that kind.
fn save_cache(dir: &Path, kind: &str, body: &str, fetched_ms: u64) -> Result<(), String> {
    atomic_write(&dir.join(format!("{kind}.xml")), body.as_bytes())?;
    let meta = CacheMeta { kind: kind.to_string(), fetched_ms, bytes: body.len() };
    atomic_write(&dir.join(format!("{kind}.json")), serde_json::to_string(&meta).unwrap_or_default().as_bytes())
}

fn load_cache(dir: &Path, kind: &str) -> Option<CacheEntry> {
    let meta: CacheMeta = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("{kind}.json"))).ok()?).ok()?;
    let body = std::fs::read_to_string(dir.join(format!("{kind}.xml"))).ok()?;
    if meta.kind != kind || meta.bytes != body.len() {
        return None;
    }
    Some(CacheEntry { kind: meta.kind, fetched_ms: meta.fetched_ms, body })
}

/// Saved copy of a rate file with its download time, or `null` if there is none. Never goes online.
#[tauri::command]
pub async fn currency_cached(kind: String) -> Result<Option<CacheEntry>, String> {
    source(&kind)?;
    let dir = cache_dir(&hook());
    tokio::task::spawn_blocking(move || load_cache(&dir, &kind)).await.map_err(|e| format!("cache: {e}"))
}

// ---------------------------------------------------------------- HTTP

#[cfg(windows)]
fn has_internet() -> bool {
    use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};
    match NetworkInformation::GetInternetConnectionProfile() {
        Ok(p) => p.GetNetworkConnectivityLevel().map(|l| l == NetworkConnectivityLevel::InternetAccess).unwrap_or(true),
        Err(_) => false,
    }
}

/// Map a WinHTTP/WinINet HRESULT to `code: message` for the UI.
#[cfg(windows)]
pub(crate) fn map_http_error(e: &windows::core::Error, who: &str) -> String {
    let hr = e.code().0 as u32;
    let online = has_internet();
    match hr {
        0x800704C7 | 0x80004004 => "cancelled: Cancelled.".into(),
        0x80072EE2 => format!("timeout: {who} did not answer in time."),
        0x80072EE7 | 0x80072EFD | 0x80072EFE | 0x80072EFF | 0x80072F78 | 0x80072EE4 | 0x80070102 if !online => {
            "offline: No internet connection.".into()
        }
        0x80072EE7 => format!("unreachable: {who}'s address could not be found."),
        0x80072EFD => format!("unreachable: Could not connect to {}{}.", who[..1].to_lowercase(), &who[1..]),
        0x80072F8F | 0x80072F7D | 0x80072F06 | 0x80072F0D | 0x80072F05 | 0x80072F17 => {
            format!("tls: A secure connection could not be established (0x{hr:08X}).")
        }
        _ if !online => "offline: No internet connection.".into(),
        _ => format!("network: Network error (0x{hr:08X}: {}).", e.message().trim()),
    }
}

/// A finished GET: status, body text and the `Retry-After` seconds when the server sent them.
pub(crate) struct Reply {
    pub status: u16,
    pub body: String,
    pub retry_after: Option<u64>,
}

/// GET `url` and return the reply, unless cancelled or timed out. `who` names the server in error messages
/// ("The ECB server"), `accept` is the Accept header.
#[cfg(windows)]
pub(crate) async fn http_get(cancel: Arc<Notify>, url: &str, timeout: Duration, accept: &str, who: &str, agent: &str) -> Result<Reply, String> {
    use windows::core::HSTRING;
    use windows::Foundation::Uri;
    use windows::Web::Http::Filters::{HttpBaseProtocolFilter, HttpCacheReadBehavior, HttpCacheWriteBehavior, HttpCookieUsageBehavior};
    use windows::Web::Http::HttpClient;
    let started = std::time::Instant::now();
    let op = (|| -> windows::core::Result<_> {
        let filter = HttpBaseProtocolFilter::new()?;
        filter.SetAllowUI(false)?;
        // the host was checked for this URL only: a redirect (to anywhere) is an error, not something to follow
        filter.SetAllowAutoRedirect(false)?;
        let cache = filter.CacheControl()?;
        cache.SetReadBehavior(HttpCacheReadBehavior::NoCache)?;
        cache.SetWriteBehavior(HttpCacheWriteBehavior::NoCache)?;
        filter.SetCookieUsageBehavior(HttpCookieUsageBehavior::NoCookies)?;
        let client = HttpClient::Create(&filter)?;
        let headers = client.DefaultRequestHeaders()?;
        headers.UserAgent()?.TryParseAdd(&HSTRING::from(agent))?;
        headers.Accept()?.TryParseAdd(&HSTRING::from(accept))?;
        client.GetAsync(&Uri::CreateUri(&HSTRING::from(url))?)
    })()
    .map_err(|e| map_http_error(&e, who))?;
    // WinRT async operations are awaited on a blocking thread; Cancel() makes `get()` return at once.
    let handle = op.clone();
    let mut task = tokio::task::spawn_blocking(move || op.get());
    let resp = tokio::select! {
        r = &mut task => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_http_error(&e, who))?,
        _ = cancel.notified() => { let _ = handle.Cancel(); return Err("cancelled: Cancelled.".into()); }
        _ = tokio::time::sleep(timeout) => { let _ = handle.Cancel(); return Err(format!("timeout: {who} did not answer in time.")); }
    };
    let status = resp.StatusCode().map_err(|e| map_http_error(&e, who))?.0 as u16;
    let retry_after = resp.Headers().ok().and_then(|h| h.Lookup(&HSTRING::from("Retry-After")).ok()).and_then(|v| v.to_string().trim().parse::<u64>().ok());
    let read = resp.Content().and_then(|c| c.ReadAsStringAsync()).map_err(|e| map_http_error(&e, who))?;
    let rhandle = read.clone();
    let left = timeout.saturating_sub(started.elapsed()).max(Duration::from_secs(1));
    let mut rtask = tokio::task::spawn_blocking(move || read.get().map(|h| h.to_string()));
    let body = tokio::select! {
        r = &mut rtask => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_http_error(&e, who))?,
        _ = cancel.notified() => { let _ = rhandle.Cancel(); return Err("cancelled: Cancelled.".into()); }
        _ = tokio::time::sleep(left) => { let _ = rhandle.Cancel(); return Err(format!("timeout: {who} did not answer in time.")); }
    };
    Ok(Reply { status, body, retry_after })
}

#[cfg(not(windows))]
pub(crate) async fn http_get(_: Arc<Notify>, _: &str, _: Duration, _: &str, _: &str, _: &str) -> Result<Reply, String> {
    Err("network: Downloading rates is only available on Windows.".into())
}

/// Check a downloaded reply before it may replace the cache.
fn validate(src: &Source, status: u16, body: &str) -> Result<(), String> {
    if status != 200 {
        return Err(format!("http: The ECB server answered with status {status}."));
    }
    if body.len() > src.max_bytes {
        return Err("bad: The rate file is unexpectedly large.".into());
    }
    if !src.markers.iter().all(|m| body.contains(m)) {
        return Err("bad: The ECB server sent something that isn't a rate table.".into());
    }
    Ok(())
}

/// Download one rate file (`ecb-daily`, `ecb-hist90` or `ecb-hist`), save it to the cache and return it.
/// The cache is only replaced by a valid rate table; on any error the old copy stays.
#[tauri::command]
pub async fn currency_refresh(id: String, kind: String) -> Result<CacheEntry, String> {
    let src = source(&kind)?;
    let test = hook();
    let url = url_for(src, &test);
    if !allowed(&url, &test) {
        return Err("bad: Rate host not allowed.".into());
    }
    let timeout = Duration::from_millis(test.timeout_ms.unwrap_or(src.timeout_ms));
    let cancel = Arc::new(Notify::new());
    CANCELS.lock().unwrap().insert(id.clone(), cancel.clone());
    let r = http_get(cancel, &url, timeout, "text/xml, application/xml", "The ECB server", USER_AGENT).await;
    CANCELS.lock().unwrap().remove(&id);
    let Reply { status, body, .. } = r?;
    validate(src, status, &body)?;
    let fetched_ms = crate::system::now_ms();
    let dir = cache_dir(&test);
    tokio::task::spawn_blocking(move || {
        save_cache(&dir, &kind, &body, fetched_ms)?;
        Ok(CacheEntry { kind, fetched_ms, body })
    })
    .await
    .map_err(|e| format!("cache: {e}"))?
}

/// Cancel a running download started with this id.
#[tauri::command]
pub fn currency_cancel(id: String) {
    if let Some(n) = CANCELS.lock().unwrap().get(&id) {
        n.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("kit-currency-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn sources_are_allow_listed_https() {
        for s in SOURCES {
            assert!(allowed(s.url, &TestHook::default()), "{}", s.url);
        }
        assert!(source("ecb-daily").is_ok());
        assert!(source("nope").is_err());
    }

    #[test]
    fn host_allow_list() {
        let t = TestHook::default();
        assert!(allowed("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", &t));
        assert!(!allowed("http://www.ecb.europa.eu/stats/x.xml", &t));
        assert!(!allowed("https://evil.com@www.ecb.europa.eu/", &t));
        assert!(!allowed("https://www.ecb.europa.eu:444/", &t));
        assert!(!allowed("https://ecb.europa.eu.evil.com/", &t));
    }

    #[test]
    fn test_base_keeps_path() {
        let t = TestHook { base: Some("http://127.0.0.1:8123/".into()), ..Default::default() };
        assert_eq!(url_for(source("ecb-hist90").unwrap(), &t), "http://127.0.0.1:8123/stats/eurofxref/eurofxref-hist-90d.xml");
        assert_eq!(url_for(source("ecb-daily").unwrap(), &TestHook::default()), "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml");
    }

    #[test]
    fn validation() {
        let s = source("ecb-daily").unwrap();
        assert!(validate(s, 200, "<gesmes:Envelope><Cube><Cube time='2026-12-18'><Cube currency='USD' rate='1.05'/></Cube></Cube>").is_ok());
        assert!(validate(s, 200, "<Cube></Cube>").is_err());
        assert!(validate(s, 404, "<Cube").unwrap_err().starts_with("http:"));
        assert!(validate(s, 200, "<html>Service unavailable</html>").unwrap_err().starts_with("bad:"));
    }

    #[test]
    fn cache_round_trip_and_torn_body() {
        let dir = temp_dir("cache");
        assert!(load_cache(&dir, "ecb-daily").is_none());
        save_cache(&dir, "ecb-daily", "<Cube time='2026-12-18'>", 1234).unwrap();
        let e = load_cache(&dir, "ecb-daily").unwrap();
        assert_eq!((e.kind.as_str(), e.fetched_ms, e.body.as_str()), ("ecb-daily", 1234, "<Cube time='2026-12-18'>"));
        // A newer body without matching metadata is rejected instead of being dated wrongly.
        std::fs::write(dir.join("ecb-daily.xml"), "<Cube time='2026-12-19'> and more").unwrap();
        assert!(load_cache(&dir, "ecb-daily").is_none());
        // Overwriting replaces both files; no temp files stay behind.
        save_cache(&dir, "ecb-daily", "<Cube new>", 99).unwrap();
        assert_eq!(load_cache(&dir, "ecb-daily").unwrap().fetched_ms, 99);
        let left: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect();
        assert!(left.iter().all(|n| !n.ends_with(".tmp")), "{left:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
