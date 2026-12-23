//! Song Identifier backend: decodes the selected part of an audio file with the bundled ffmpeg and talks to
//! the recognition service. This is the only part of Kit that sends anything to the internet, and only when
//! the user clicks "Identify Song". The signature itself is computed in the UI (src/lib/songsig.ts); this
//! module only ever transmits that signature (no audio, file names or tags) to a fixed endpoint.
//!
//! HTTP goes through Windows' own `Windows.Web.Http.HttpClient` (system TLS, proxy settings and certificate
//! store; no extra crates). Caching and cookies are switched off so nothing about a lookup is stored.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, State};
use tokio::io::AsyncReadExt;
use tokio::sync::Notify;

/// Recognition endpoint (Shazam's public, unofficial discovery API; no account or key).
const SHAZAM_BASE: &str = "https://amp.shazam.com";
const USER_AGENT: &str = "Kit/0.1 (Windows; Song Identifier)";
/// Hosts the result card may open in the browser.
const LINK_HOSTS: &[&str] = &[
    "www.shazam.com", "music.apple.com", "itunes.apple.com", "open.spotify.com", "www.deezer.com",
    "www.youtube.com", "music.youtube.com",
];
/// Hosts metadata lookups may query (keyless, read-only).
const LOOKUP_HOSTS: &[&str] = &["itunes.apple.com"];
/// Cover art is at most this large (bytes).
const MAX_ARTWORK: usize = 8 * 1024 * 1024;
/// Longest sample the UI may request (seconds); the service only needs ~3-12 s.
const MAX_SAMPLE_SECS: f64 = 20.0;

#[derive(Default)]
pub struct SongId {
    cancels: Mutex<HashMap<String, Arc<Notify>>>,
}

impl SongId {
    fn token(&self, id: &str) -> Arc<Notify> {
        let n = Arc::new(Notify::new());
        self.cancels.lock().unwrap().insert(id.to_string(), n.clone());
        n
    }
    fn done(&self, id: &str) {
        self.cancels.lock().unwrap().remove(id);
    }
}

/// Cancel a running decode or request started with this id.
#[tauri::command]
pub fn songid_cancel(state: State<'_, Arc<SongId>>, id: String) {
    if let Some(n) = state.cancels.lock().unwrap().get(&id) {
        n.notify_one();
    }
}

// ---------------------------------------------------------------- decoding

/// Run ffmpeg and collect stdout, unless cancelled. Returns (stdout, stderr, exit code).
async fn ffmpeg_stdout(app: &AppHandle, args: &[String], cancel: Arc<Notify>, mut sink: impl FnMut(&[u8])) -> Result<(String, i32), String> {
    let path = crate::resolve_program(app, "ffmpeg")?;
    let mut cmd = crate::base_command(&path);
    cmd.args(args);
    let mut child = cmd.spawn().map_err(|e| format!("could not start ffmpeg: {e}"))?;
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let err_task = tokio::spawn(async move {
        let mut s = Vec::new();
        let _ = err.read_to_end(&mut s).await;
        String::from_utf8_lossy(&s).to_string()
    });
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        tokio::select! {
            r = out.read(&mut buf) => match r {
                Ok(0) | Err(_) => break,
                Ok(n) => sink(&buf[..n]),
            },
            _ = cancel.notified() => {
                let _ = child.kill().await;
                return Err("cancelled: Cancelled.".into());
            }
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stderr = err_task.await.unwrap_or_default();
    Ok((stderr, status.code().unwrap_or(-1)))
}

fn last_error_line(stderr: &str) -> String {
    stderr.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("").to_string()
}

#[derive(Serialize)]
pub struct Analysis {
    /// decoded length in seconds
    duration: f64,
    /// peak level per bin, 0..1
    peaks: Vec<f32>,
}

/// Decode the whole file (8 kHz mono) once to get its real length and a waveform overview.
#[tauri::command]
pub async fn songid_analyze(app: AppHandle, state: State<'_, Arc<SongId>>, id: String, path: String, bins: usize) -> Result<Analysis, String> {
    const RATE: usize = 8000;
    const BLOCK: usize = 80; // 10 ms
    let bins = bins.clamp(16, 4000);
    let args: Vec<String> = ["-hide_banner", "-nostdin", "-v", "error", "-i", &path, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]
        .iter().map(|s| s.to_string()).collect();
    let cancel = state.token(&id);
    let mut blocks: Vec<u16> = Vec::new();
    let (mut cur, mut in_block, mut total) = (0u16, 0usize, 0usize);
    let mut carry: Option<u8> = None;
    let res = ffmpeg_stdout(&app, &args, cancel, |chunk| {
        let mut i = 0;
        let mut sample = |s: i16| {
            cur = cur.max(s.unsigned_abs());
            in_block += 1;
            total += 1;
            if in_block == BLOCK {
                blocks.push(cur);
                cur = 0;
                in_block = 0;
            }
        };
        if let Some(lo) = carry.take() {
            sample(i16::from_le_bytes([lo, chunk[0]]));
            i = 1;
        }
        while i + 1 < chunk.len() {
            sample(i16::from_le_bytes([chunk[i], chunk[i + 1]]));
            i += 2;
        }
        if i < chunk.len() {
            carry = Some(chunk[i]);
        }
    })
    .await;
    state.done(&id);
    let (stderr, code) = res?;
    if in_block > 0 {
        blocks.push(cur);
    }
    if total == 0 {
        let why = last_error_line(&stderr);
        return Err(if code != 0 && why.is_empty() { "decode: ffmpeg could not decode this file.".into() } else { format!("decode: {why}") });
    }
    let mut peaks = vec![0f32; bins.min(blocks.len()).max(1)];
    let n = peaks.len();
    for (i, b) in blocks.iter().enumerate() {
        let k = i * n / blocks.len();
        peaks[k] = peaks[k].max(*b as f32 / 32768.0);
    }
    Ok(Analysis { duration: total as f64 / RATE as f64, peaks })
}

/// Decode `duration` seconds from `start` to 16 kHz mono s16le, the format the signature needs.
/// The bytes stay in memory (no temp file).
#[tauri::command]
pub async fn songid_sample(app: AppHandle, state: State<'_, Arc<SongId>>, id: String, path: String, start: f64, duration: f64) -> Result<tauri::ipc::Response, String> {
    if !(start >= 0.0) || !(duration > 0.0) || duration > MAX_SAMPLE_SECS {
        return Err("decode: invalid section".into());
    }
    let args: Vec<String> = vec![
        "-hide_banner".into(), "-nostdin".into(), "-v".into(), "error".into(),
        "-ss".into(), format!("{start:.3}"), "-i".into(), path, "-t".into(), format!("{duration:.3}"),
        "-map".into(), "0:a:0".into(), "-vn".into(), "-ac".into(), "1".into(), "-ar".into(), "16000".into(),
        "-f".into(), "s16le".into(), "-".into(),
    ];
    let cancel = state.token(&id);
    let mut pcm = Vec::with_capacity((duration * 32000.0) as usize + 4096);
    let res = ffmpeg_stdout(&app, &args, cancel, |c| pcm.extend_from_slice(c)).await;
    state.done(&id);
    let (stderr, _) = res?;
    if pcm.is_empty() {
        return Err(format!("decode: {}", last_error_line(&stderr)));
    }
    Ok(tauri::ipc::Response::new(pcm))
}

// ---------------------------------------------------------------- HTTP

#[derive(Serialize)]
pub struct HttpReply {
    status: u16,
    body: String,
    ms: u64,
}

/// Test-only overrides (debug builds only; ignored in release builds).
#[derive(serde::Deserialize, Default)]
pub struct TestHook {
    base: Option<String>,
    timeout_ms: Option<u64>,
}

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
fn map_http_error(e: &windows::core::Error) -> String {
    let hr = e.code().0 as u32;
    let online = has_internet();
    match hr {
        0x800704C7 | 0x80004004 => "cancelled: Cancelled.".into(),
        0x80072EE2 => "timeout: The recognition service did not answer in time.".into(),
        0x80072EE7 | 0x80072EFD | 0x80072EFE | 0x80072EFF | 0x80072F78 | 0x80072EE4 | 0x80070102 if !online => {
            "offline: No internet connection.".into()
        }
        0x80072EE7 => "unreachable: The recognition service's address could not be found.".into(),
        0x80072EFD => "unreachable: Could not connect to the recognition service.".into(),
        0x80072F8F | 0x80072F7D | 0x80072F06 | 0x80072F0D | 0x80072F05 | 0x80072F17 => {
            format!("tls: A secure connection could not be established (0x{hr:08X}).")
        }
        _ if !online => "offline: No internet connection.".into(),
        _ => format!("network: Network error (0x{hr:08X}: {}).", e.message().trim()),
    }
}

#[cfg(windows)]
async fn http(cancel: Arc<Notify>, method: &str, url: &str, json: Option<String>, timeout: Duration) -> Result<HttpReply, String> {
    use windows::core::HSTRING;
    use windows::Foundation::Uri;
    use windows::Storage::Streams::UnicodeEncoding;
    use windows::Web::Http::Filters::{HttpBaseProtocolFilter, HttpCacheReadBehavior, HttpCacheWriteBehavior, HttpCookieUsageBehavior};
    use windows::Web::Http::{HttpClient, HttpStringContent};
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
        headers.UserAgent()?.TryParseAdd(&HSTRING::from(USER_AGENT))?;
        headers.Accept()?.TryParseAdd(&HSTRING::from("application/json"))?;
        let uri = Uri::CreateUri(&HSTRING::from(url))?;
        if method == "POST" {
            let body = HttpStringContent::CreateFromStringWithEncodingAndMediaType(
                &HSTRING::from(json.unwrap_or_default()), UnicodeEncoding::Utf8, &HSTRING::from("application/json"))?;
            client.PostAsync(&uri, &body)
        } else {
            client.GetAsync(&uri)
        }
    })()
    .map_err(|e| map_http_error(&e))?;
    // WinRT async operations are awaited on a blocking thread; Cancel() makes `get()` return at once.
    let handle = op.clone();
    let mut task = tokio::task::spawn_blocking(move || op.get());
    let resp = tokio::select! {
        r = &mut task => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_http_error(&e))?,
        _ = cancel.notified() => { let _ = handle.Cancel(); return Err("cancelled: Cancelled.".into()); }
        _ = tokio::time::sleep(timeout) => { let _ = handle.Cancel(); return Err("timeout: The recognition service did not answer in time.".into()); }
    };
    let status = resp.StatusCode().map_err(|e| map_http_error(&e))?.0 as u16;
    let read = resp.Content().and_then(|c| c.ReadAsStringAsync()).map_err(|e| map_http_error(&e))?;
    let rhandle = read.clone();
    let left = timeout.saturating_sub(started.elapsed()).max(Duration::from_secs(1));
    let mut rtask = tokio::task::spawn_blocking(move || read.get().map(|h| h.to_string()));
    let body = tokio::select! {
        r = &mut rtask => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_http_error(&e))?,
        _ = cancel.notified() => { let _ = rhandle.Cancel(); return Err("cancelled: Cancelled.".into()); }
        _ = tokio::time::sleep(left) => { let _ = rhandle.Cancel(); return Err("timeout: The recognition service did not answer in time.".into()); }
    };
    Ok(HttpReply { status, body, ms: started.elapsed().as_millis() as u64 })
}

#[cfg(not(windows))]
async fn http(_: Arc<Notify>, _: &str, _: &str, _: Option<String>, _: Duration) -> Result<HttpReply, String> {
    Err("network: Online recognition is only available on Windows.".into())
}

fn guid() -> String {
    #[cfg(windows)]
    if let Ok(g) = windows::core::GUID::new() {
        return format!("{g:?}").to_uppercase();
    }
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    format!("{:08X}-{:04X}-4{:03X}-8{:03X}-{:012X}", (t >> 32) as u32, (t >> 16) as u16, (t & 0xfff) as u16, (t >> 4 & 0xfff) as u16, t as u64 & 0xffff_ffff_ffff)
}

/// Send a signature (`data:audio/vnd.shazam.sig;base64,…`) for recognition. Only the signature, its length,
/// the current time and the fixed time zone "UTC" are sent: no audio, location, file name or tags.
#[tauri::command]
pub async fn songid_recognize(state: State<'_, Arc<SongId>>, id: String, signature: String, sample_ms: u64, test: Option<TestHook>) -> Result<HttpReply, String> {
    if !signature.starts_with("data:audio/vnd.shazam.sig;base64,") || signature.len() > 200_000 {
        return Err("network: invalid signature".into());
    }
    let test = if cfg!(debug_assertions) { test.unwrap_or_default() } else { TestHook::default() };
    let base = test.base.unwrap_or_else(|| SHAZAM_BASE.to_string());
    let url = format!(
        "{base}/discovery/v5/en/US/iphone/-/tag/{}/{}?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3",
        guid(), guid()
    );
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    let body = serde_json::json!({
        "timezone": "UTC",
        "signature": { "uri": signature, "samplems": sample_ms },
        "timestamp": now,
        "context": {},
        "geolocation": {},
    })
    .to_string();
    let cancel = state.token(&id);
    let r = http(cancel, "POST", &url, Some(body), Duration::from_millis(test.timeout_ms.unwrap_or(20_000))).await;
    state.done(&id);
    r
}

fn host_of(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = &rest[..end];
    if host.contains('@') || host.contains(':') { None } else { Some(host) }
}

/// Keyless metadata lookup (iTunes Search API) for fields the recognition answer lacks.
#[tauri::command]
pub async fn songid_lookup(state: State<'_, Arc<SongId>>, id: String, url: String) -> Result<HttpReply, String> {
    if !host_of(&url).is_some_and(|h| LOOKUP_HOSTS.contains(&h)) {
        return Err("network: lookup host not allowed".into());
    }
    let cancel = state.token(&id);
    let r = http(cancel, "GET", &url, None, Duration::from_secs(10)).await;
    state.done(&id);
    r
}

/// Cover art may only come from the recognition service's own image hosts (`images.shazam.com`, Apple's `*.mzstatic.com`).
fn artwork_host_ok(host: &str) -> bool {
    host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') && (host == "images.shazam.com" || host.strip_suffix(".mzstatic.com").is_some_and(|p| !p.is_empty() && !p.starts_with('.')))
}

#[cfg(windows)]
async fn fetch_image(cancel: Arc<Notify>, url: &str, timeout: Duration) -> Result<Vec<u8>, String> {
    use windows::core::HSTRING;
    use windows::Foundation::Uri;
    use windows::Storage::Streams::DataReader;
    use windows::Web::Http::Filters::{HttpBaseProtocolFilter, HttpCacheReadBehavior, HttpCacheWriteBehavior, HttpCookieUsageBehavior};
    use windows::Web::Http::HttpClient;
    let started = std::time::Instant::now();
    let op = (|| -> windows::core::Result<_> {
        let filter = HttpBaseProtocolFilter::new()?;
        filter.SetAllowUI(false)?;
        // the artwork host was checked for this URL only: a redirect (to anywhere) is an error, not something to follow
        filter.SetAllowAutoRedirect(false)?;
        let cache = filter.CacheControl()?;
        cache.SetReadBehavior(HttpCacheReadBehavior::NoCache)?;
        cache.SetWriteBehavior(HttpCacheWriteBehavior::NoCache)?;
        filter.SetCookieUsageBehavior(HttpCookieUsageBehavior::NoCookies)?;
        let client = HttpClient::Create(&filter)?;
        client.DefaultRequestHeaders()?.UserAgent()?.TryParseAdd(&HSTRING::from(USER_AGENT))?;
        client.GetAsync(&Uri::CreateUri(&HSTRING::from(url))?)
    })()
    .map_err(|e| map_http_error(&e))?;
    let handle = op.clone();
    let mut task = tokio::task::spawn_blocking(move || op.get());
    let resp = tokio::select! {
        r = &mut task => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_http_error(&e))?,
        _ = cancel.notified() => { let _ = handle.Cancel(); return Err("cancelled: Cancelled.".into()); }
        _ = tokio::time::sleep(timeout) => { let _ = handle.Cancel(); return Err("timeout: The cover art did not arrive in time.".into()); }
    };
    // (WinRT objects are not `Send`: they are dropped before the next await)
    let read = {
        let status = resp.StatusCode().map_err(|e| map_http_error(&e))?.0;
        if !(200..300).contains(&status) {
            return Err(format!("network: The cover art request failed (HTTP {status})."));
        }
        let content = resp.Content().map_err(|e| map_http_error(&e))?;
        if let Ok(len) = content.Headers().and_then(|h| h.ContentLength()).and_then(|r| r.Value()) {
            if len > MAX_ARTWORK as u64 {
                return Err("network: The cover art is too large.".into());
            }
        }
        content.ReadAsBufferAsync().map_err(|e| map_http_error(&e))?
    };
    drop(resp);
    let rhandle = read.clone();
    let left = timeout.saturating_sub(started.elapsed()).max(Duration::from_secs(1));
    // the IBuffer is not `Send`: it is turned into bytes on the blocking thread
    let mut rtask = tokio::task::spawn_blocking(move || -> windows::core::Result<Vec<u8>> {
        let buf = read.get()?;
        let reader = DataReader::FromBuffer(&buf)?;
        let mut bytes = vec![0u8; reader.UnconsumedBufferLength()? as usize];
        reader.ReadBytes(&mut bytes)?;
        Ok(bytes)
    });
    let bytes = tokio::select! {
        r = &mut rtask => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_http_error(&e))?,
        _ = cancel.notified() => { let _ = rhandle.Cancel(); return Err("cancelled: Cancelled.".into()); }
        _ = tokio::time::sleep(left) => { let _ = rhandle.Cancel(); return Err("timeout: The cover art did not arrive in time.".into()); }
    };
    if bytes.len() > MAX_ARTWORK {
        return Err("network: The cover art is too large.".into());
    }
    Ok(bytes)
}

#[cfg(not(windows))]
async fn fetch_image(_: Arc<Notify>, _: &str, _: Duration) -> Result<Vec<u8>, String> {
    Err("network: Online recognition is only available on Windows.".into())
}

/// The cover art of a result (JPEG/PNG bytes), fetched here so that the webview never contacts the image host itself.
#[tauri::command]
pub async fn songid_artwork(state: State<'_, Arc<SongId>>, id: String, url: String) -> Result<tauri::ipc::Response, String> {
    if !host_of(&url).is_some_and(artwork_host_ok) {
        return Err("network: artwork host not allowed".into());
    }
    let cancel = state.token(&id);
    let r = fetch_image(cancel, &url, Duration::from_secs(15)).await;
    state.done(&id);
    r.map(tauri::ipc::Response::new)
}

/// Open a result link (Shazam, Apple Music, Spotify, Deezer, YouTube) in the default browser.
#[tauri::command]
pub fn songid_open(url: String) -> Result<(), String> {
    if !host_of(&url).is_some_and(|h| LINK_HOSTS.contains(&h)) {
        return Err(format!("Not an allowed link: {url}"));
    }
    crate::native::shell_open(&url)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hosts() {
        assert_eq!(host_of("https://music.apple.com/us/album/x?i=1"), Some("music.apple.com"));
        assert_eq!(host_of("https://open.spotify.com"), Some("open.spotify.com"));
        assert_eq!(host_of("http://music.apple.com/"), None);
        assert_eq!(host_of("https://evil.com@music.apple.com/"), None);
        assert_eq!(host_of("https://music.apple.com:444/"), None);
        assert_eq!(host_of("file:///C:/x"), None);
    }

    #[test]
    fn artwork_hosts() {
        for ok in ["https://is1-ssl.mzstatic.com/image/thumb/Music/a.jpg", "https://images.shazam.com/coverart/x.jpg", "https://a.b.mzstatic.com/x"] {
            assert!(host_of(ok).is_some_and(artwork_host_ok), "{ok}");
        }
        for bad in [
            "http://is1-ssl.mzstatic.com/a.jpg",
            "https://mzstatic.com/a.jpg",
            "https://evil.example/a.jpg",
            "https://images.shazam.com.evil.example/a.jpg",
            "https://is1-ssl.mzstatic.com.evil.example/a.jpg",
            "https://notmzstatic.com/a.jpg",
            "https://evil.example\\.mzstatic.com/a.jpg",
            "https://images.shazam.com@evil.example/a.jpg",
            "https://images.shazam.com:8443/a.jpg",
            "https://.mzstatic.com/a.jpg",
        ] {
            assert!(!host_of(bad).is_some_and(artwork_host_ok), "{bad}");
        }
    }
}
