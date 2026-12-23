//! Network Speed Test: ping, download and upload against Cloudflare's speed endpoints (the only online
//! system tool). Uses Windows' own HTTP stack like Song Identifier; no cookies, cache or extra crates.
//! Hosts are fixed to speed.cloudflare.com; a debug-only test hook can point requests at a local server.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;
use tokio::sync::Notify;

const DEFAULT_BASE: &str = "https://speed.cloudflare.com";
const USER_AGENT: &str = "Kit/0.8 (Windows; Network Speed Test)";
const MAX_DOWNLOAD: u64 = 64 * 1024 * 1024;
const MAX_UPLOAD: u64 = 16 * 1024 * 1024;

#[derive(Default)]
pub struct NetSpeed {
    cancels: Mutex<HashMap<String, Arc<Notify>>>,
}

impl NetSpeed {
    fn token(&self, id: &str) -> Arc<Notify> {
        let n = Arc::new(Notify::new());
        self.cancels.lock().unwrap().insert(id.to_string(), n.clone());
        n
    }
    fn done(&self, id: &str) {
        self.cancels.lock().unwrap().remove(id);
    }
}

/// Removes the cancel token however the command ends (error, cancel, timeout, …).
struct TokenGuard(Arc<NetSpeed>, String);
impl Drop for TokenGuard {
    fn drop(&mut self) {
        self.0.done(&self.1);
    }
}

#[tauri::command]
pub fn netspeed_cancel(state: State<'_, Arc<NetSpeed>>, id: String) {
    if let Some(n) = state.cancels.lock().unwrap().get(&id) {
        n.notify_one();
    }
}

#[derive(Deserialize, Default, Clone)]
pub struct TestHook {
    base: Option<String>,
    timeout_ms: Option<u64>,
}

fn base_url(test: &TestHook) -> String {
    if cfg!(debug_assertions) {
        if let Some(b) = &test.base {
            return b.trim_end_matches('/').to_string();
        }
    }
    DEFAULT_BASE.to_string()
}

#[derive(Serialize)]
pub struct PingResult {
    samples_ms: Vec<f64>,
    min_ms: f64,
    avg_ms: f64,
    jitter_ms: f64,
}

#[derive(Serialize)]
pub struct TransferResult {
    bytes: u64,
    ms: f64,
    mbps: f64,
}

#[cfg(windows)]
fn map_http_error(e: &windows::core::Error) -> String {
    use windows::Networking::Connectivity::NetworkInformation;
    let hr = e.code().0 as u32;
    let online = NetworkInformation::GetInternetConnectionProfile().is_ok();
    match hr {
        0x800704C7 | 0x80004004 => "cancelled: Cancelled.".into(),
        0x80072EE2 => "timeout: The speed test service did not answer in time.".into(),
        0x80072EE7 | 0x80072EFD | 0x80072EFE | 0x80072EFF | 0x80072F78 | 0x80072EE4 | 0x80070102 if !online => {
            "offline: No internet connection.".into()
        }
        0x80072EE7 => "unreachable: The speed test service's address could not be found.".into(),
        0x80072EFD => "unreachable: Could not connect to the speed test service.".into(),
        0x80072F8F | 0x80072F7D | 0x80072F06 | 0x80072F0D | 0x80072F05 | 0x80072F17 => {
            format!("tls: A secure connection could not be established (0x{hr:08X}).")
        }
        _ if !online => "offline: No internet connection.".into(),
        _ => format!("network: Network error (0x{hr:08X}: {}).", e.message().trim()),
    }
}

#[cfg(windows)]
fn make_client() -> Result<windows::Web::Http::HttpClient, String> {
    use windows::core::HSTRING;
    use windows::Web::Http::Filters::{HttpBaseProtocolFilter, HttpCacheReadBehavior, HttpCacheWriteBehavior, HttpCookieUsageBehavior};
    use windows::Web::Http::HttpClient;
    (|| -> windows::core::Result<HttpClient> {
        let filter = HttpBaseProtocolFilter::new()?;
        filter.SetAllowUI(false)?;
        // the host was checked for this URL only: a redirect (to anywhere) fails the status check instead of being followed
        filter.SetAllowAutoRedirect(false)?;
        let cache = filter.CacheControl()?;
        cache.SetReadBehavior(HttpCacheReadBehavior::NoCache)?;
        cache.SetWriteBehavior(HttpCacheWriteBehavior::NoCache)?;
        filter.SetCookieUsageBehavior(HttpCookieUsageBehavior::NoCookies)?;
        let client = HttpClient::Create(&filter)?;
        let headers = client.DefaultRequestHeaders()?;
        headers.UserAgent()?.TryParseAdd(&HSTRING::from(USER_AGENT))?;
        Ok(client)
    })()
    .map_err(|e| map_http_error(&e))
}

/// Await a WinRT operation with cancel + timeout, turning `Cancel()` into an immediate return.
#[cfg(windows)]
macro_rules! await_op {
    ($op:expr, $cancel:expr, $timeout:expr) => {{
        let op = $op;
        let handle = op.clone();
        let mut task = tokio::task::spawn_blocking(move || op.get());
        tokio::select! {
            r = &mut task => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_http_error(&e))?,
            _ = $cancel.notified() => { let _ = handle.Cancel(); return Err("cancelled: Cancelled.".into()); }
            _ = tokio::time::sleep($timeout) => { let _ = handle.Cancel(); return Err("timeout: The speed test service did not answer in time.".into()); }
        }
    }};
}

#[cfg(windows)]
fn timeout_for(test: &TestHook, default_ms: u64) -> Duration {
    let ms = if cfg!(debug_assertions) { test.timeout_ms.unwrap_or(default_ms) } else { default_ms };
    Duration::from_millis(ms)
}

#[tauri::command]
pub async fn netspeed_ping(state: State<'_, Arc<NetSpeed>>, id: String, test: Option<TestHook>) -> Result<PingResult, String> {
    #[cfg(not(windows))]
    {
        let _ = (state, id, test);
        return Err("network: The Network Speed Test is only available on Windows.".into());
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Foundation::Uri;
        let test = test.unwrap_or_default();
        let base = base_url(&test);
        let url = format!("{base}/__down?bytes=0");
        let cancel = state.token(&id);
        let _guard = TokenGuard(Arc::clone(&state), id.clone());
        let mut samples = Vec::new();
        let timeout = timeout_for(&test, 15_000);
        // One client for all samples (keeps the connection warm) and one warm-up request so the first
        // sample isn't a cold connection.
        let client = make_client()?;
        {
            let op = client.GetAsync(&Uri::CreateUri(&HSTRING::from(url.as_str())).map_err(|e| map_http_error(&e))?).map_err(|e| map_http_error(&e))?;
            let resp = await_op!(op, cancel, timeout);
            let status = resp.StatusCode().map_err(|e| map_http_error(&e))?.0 as u16;
            if !(200..300).contains(&status) {
                return Err(format!("service: The speed test service answered with HTTP {status}."));
            }
            let read = resp.Content().and_then(|c| c.ReadAsStringAsync()).map_err(|e| map_http_error(&e))?;
            let _ = await_op!(read, cancel, timeout);
        }
        for _ in 0..5 {
            let started = std::time::Instant::now();
            let op = client.GetAsync(&Uri::CreateUri(&HSTRING::from(url.as_str())).map_err(|e| map_http_error(&e))?).map_err(|e| map_http_error(&e))?;
            let resp = await_op!(op, cancel, timeout);
            let status = resp.StatusCode().map_err(|e| map_http_error(&e))?.0 as u16;
            if !(200..300).contains(&status) {
                return Err(format!("service: The speed test service answered with HTTP {status}."));
            }
            let read = resp.Content().and_then(|c| c.ReadAsStringAsync()).map_err(|e| map_http_error(&e))?;
            let _ = await_op!(read, cancel, timeout);
            samples.push(started.elapsed().as_secs_f64() * 1000.0);
        }
        let min = samples.iter().cloned().fold(f64::INFINITY, f64::min);
        let avg = samples.iter().sum::<f64>() / samples.len() as f64;
        let jitter = if samples.len() > 1 {
            samples.windows(2).map(|w| (w[1] - w[0]).abs()).sum::<f64>() / (samples.len() - 1) as f64
        } else {
            0.0
        };
        Ok(PingResult { samples_ms: samples, min_ms: min, avg_ms: avg, jitter_ms: jitter })
    }
}

#[tauri::command]
pub async fn netspeed_download(state: State<'_, Arc<NetSpeed>>, id: String, bytes: u64, test: Option<TestHook>) -> Result<TransferResult, String> {
    #[cfg(not(windows))]
    {
        let _ = (state, id, bytes, test);
        return Err("network: The Network Speed Test is only available on Windows.".into());
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Foundation::Uri;
        use windows::Storage::Streams::DataReader;
        let bytes = bytes.clamp(1024, MAX_DOWNLOAD);
        let test = test.unwrap_or_default();
        let base = base_url(&test);
        let url = format!("{base}/__down?bytes={bytes}");
        let cancel = state.token(&id);
        let _guard = TokenGuard(Arc::clone(&state), id.clone());
        let timeout = timeout_for(&test, 60_000);
        let client = make_client()?;
        let started = std::time::Instant::now();
        let op = client.GetAsync(&Uri::CreateUri(&HSTRING::from(url.as_str())).map_err(|e| map_http_error(&e))?).map_err(|e| map_http_error(&e))?;
        let resp = await_op!(op, cancel, timeout);
        let status = resp.StatusCode().map_err(|e| map_http_error(&e))?.0 as u16;
        if !(200..300).contains(&status) {
            return Err(format!("service: The speed test service answered with HTTP {status}."));
        }
        let read = resp.Content().and_then(|c| c.ReadAsBufferAsync()).map_err(|e| map_http_error(&e))?;
        let handle = read.clone();
        let mut task = tokio::task::spawn_blocking(move || -> Result<(u64, Vec<u8>), String> {
            let ibuf = read.get().map_err(|e| map_http_error(&e))?;
            let len = ibuf.Length().map_err(|e| map_http_error(&e))? as usize;
            let reader = DataReader::FromBuffer(&ibuf).map_err(|e| map_http_error(&e))?;
            let mut data = vec![0u8; len];
            reader.ReadBytes(&mut data).map_err(|e| map_http_error(&e))?;
            Ok((len as u64, data))
        });
        let (len, _data) = tokio::select! {
            r = &mut task => r.map_err(|e| format!("network: {e}"))??,
            _ = cancel.notified() => { let _ = handle.Cancel(); return Err("cancelled: Cancelled.".into()); }
            _ = tokio::time::sleep(timeout) => { let _ = handle.Cancel(); return Err("timeout: The speed test service did not answer in time.".into()); }
        };
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        if len == 0 {
            return Err("service: The speed test service sent no data.".into());
        }
        let secs = (ms / 1000.0).max(1e-6);
        Ok(TransferResult { bytes: len, ms, mbps: len as f64 * 8.0 / secs / 1_000_000.0 })
    }
}

#[tauri::command]
pub async fn netspeed_upload(state: State<'_, Arc<NetSpeed>>, id: String, bytes: u64, test: Option<TestHook>) -> Result<TransferResult, String> {
    #[cfg(not(windows))]
    {
        let _ = (state, id, bytes, test);
        return Err("network: The Network Speed Test is only available on Windows.".into());
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Foundation::Uri;
        use windows::Storage::Streams::UnicodeEncoding;
        use windows::Web::Http::HttpStringContent;
        let bytes = bytes.clamp(1024, MAX_UPLOAD) as usize;
        let test = test.unwrap_or_default();
        let base = base_url(&test);
        let url = format!("{base}/__up");
        let cancel = state.token(&id);
        let _guard = TokenGuard(Arc::clone(&state), id.clone());
        let timeout = timeout_for(&test, 60_000);
        // Deterministic payload (repeating pattern) so the server gets real, incompressible-enough data.
        let chunk = "Kit-Speed-Test-0123456789abcdefghijklmnopqrstuvwxyz-ABCDEFGHIJKLMNOPQRSTUVWXYZ!";
        let mut payload = String::with_capacity(bytes + chunk.len());
        while payload.len() < bytes {
            payload.push_str(chunk);
        }
        payload.truncate(bytes);
        let client = make_client()?;
        let started = std::time::Instant::now();
        let content = HttpStringContent::CreateFromStringWithEncodingAndMediaType(
            &HSTRING::from(payload.as_str()),
            UnicodeEncoding::Utf8,
            &HSTRING::from("application/octet-stream"),
        )
        .map_err(|e| map_http_error(&e))?;
        let uri = Uri::CreateUri(&HSTRING::from(url.as_str())).map_err(|e| map_http_error(&e))?;
        let op = client.PostAsync(&uri, &content).map_err(|e| map_http_error(&e))?;
        let resp = await_op!(op, cancel, timeout);
        let status = resp.StatusCode().map_err(|e| map_http_error(&e))?.0 as u16;
        if !(200..300).contains(&status) {
            return Err(format!("service: The speed test service answered with HTTP {status}."));
        }
        let read = resp.Content().and_then(|c| c.ReadAsStringAsync()).map_err(|e| map_http_error(&e))?;
        let _ = await_op!(read, cancel, timeout);
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        let secs = (ms / 1000.0).max(1e-6);
        Ok(TransferResult { bytes: bytes as u64, ms, mbps: bytes as f64 * 8.0 / secs / 1_000_000.0 })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn base_defaults_to_cloudflare() {
        assert_eq!(base_url(&TestHook::default()), DEFAULT_BASE);
    }
}
