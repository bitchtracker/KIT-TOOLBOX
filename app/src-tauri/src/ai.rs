//! Shared AI infrastructure (Phase 4D, section 4.0).
//!
//! * `ai_http`: one HTTP path for every AI feature (OpenAI-compatible servers, cloud providers, DeepL), through
//!   Windows' own `Windows.Web.Http` client. A request may only go to a loopback address, to a server the user
//!   configured (`ai_set_servers`), or to a fixed list of cloud hosts over https. API keys are read from
//!   Windows Credential Manager here and put into the request header; they never travel through the webview.
//! * Credential Manager commands (`ai_key_*`): the secret can be written, tested for presence and deleted, never read back.
//! * Model manager: downloads of built-in model files into `%APPDATA%\Kit\models\<id>\`, list, delete, cancel.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Notify;

const USER_AGENT: &str = "Kit/0.12 (Windows; AI)";
/// Cloud hosts that need no configuration (https only).
const CLOUD_HOSTS: &[&str] = &[
    "api.openai.com", "api.anthropic.com", "generativelanguage.googleapis.com", "api.deepl.com", "api-free.deepl.com",
    "api.mistral.ai", "api.x.ai", "api.groq.com", "openrouter.ai", "api.together.xyz",
];
/// Hosts model files may be downloaded from (https only; redirects to their CDNs are followed).
const MODEL_HOSTS: &[&str] = &["huggingface.co", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

#[derive(Default)]
pub struct Ai {
    cancels: Mutex<HashMap<String, Arc<Notify>>>,
    /// user-configured `host[:port]` entries (lowercase) besides loopback
    servers: Mutex<Vec<String>>,
}

impl Ai {
    fn token(&self, id: &str) -> Arc<Notify> {
        let n = Arc::new(Notify::new());
        self.cancels.lock().unwrap().insert(id.to_string(), n.clone());
        n
    }
    fn done(&self, id: &str) {
        self.cancels.lock().unwrap().remove(id);
    }
}

#[tauri::command]
pub fn ai_cancel(state: State<'_, Arc<Ai>>, id: String) {
    if let Some(n) = state.cancels.lock().unwrap().get(id.as_str()) {
        n.notify_one();
    }
}

/// Replace the list of extra servers (`host` or `host:port`) requests may go to.
#[tauri::command]
pub fn ai_set_servers(state: State<'_, Arc<Ai>>, hosts: Vec<String>) {
    *state.servers.lock().unwrap() = hosts.into_iter().map(|h| h.trim().to_ascii_lowercase()).filter(|h| !h.is_empty()).collect();
}

// ---------------------------------------------------------------- URL policy

/// (scheme, host, port, authority) of a plain `http(s)://host[:port]/…` URL; no userinfo.
fn split_url(url: &str) -> Option<(&str, String, Option<u16>)> {
    let (scheme, rest) = if let Some(r) = url.strip_prefix("https://") { ("https", r) } else if let Some(r) = url.strip_prefix("http://") { ("http", r) } else { return None };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let auth = &rest[..end];
    if auth.is_empty() || auth.contains('@') || auth.contains(' ') {
        return None;
    }
    let (host, port) = if let Some(r) = auth.strip_prefix('[') {
        let close = r.find(']')?;
        let after = &r[close + 1..];
        (format!("[{}]", &r[..close]), if after.is_empty() { None } else { Some(after.strip_prefix(':')?.parse().ok()?) })
    } else if let Some((h, p)) = auth.rsplit_once(':') {
        (h.to_string(), Some(p.parse().ok()?))
    } else {
        (auth.to_string(), None)
    };
    Some((scheme, host.to_ascii_lowercase(), port))
}

fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "[::1]") || host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_loopback())
}

/// May an AI request go to this URL?
fn allowed(url: &str, extra: &[String]) -> bool {
    let Some((scheme, host, port)) = split_url(url) else { return false };
    if is_loopback(&host) {
        return true;
    }
    let auth = match port { Some(p) => format!("{host}:{p}"), None => host.clone() };
    if extra.iter().any(|e| *e == auth || (port.is_none() && *e == host)) {
        return true;
    }
    scheme == "https" && port.is_none_or(|p| p == 443) && CLOUD_HOSTS.contains(&host.as_str())
}

fn model_host_ok(url: &str) -> bool {
    split_url(url).is_some_and(|(s, h, p)| s == "https" && p.is_none() && MODEL_HOSTS.iter().any(|m| h == *m || h.ends_with(&format!(".{m}"))))
}

// ---------------------------------------------------------------- Credential Manager

fn cred_target(name: &str) -> Result<String, String> {
    if name.is_empty() || name.len() > 64 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
        return Err("Invalid key name.".into());
    }
    Ok(format!("Kit/ai/{name}"))
}

/// A stored credential: the secret and the user-name field, which records the server a server-type key is bound to.
#[cfg(windows)]
struct StoredCred {
    secret: String,
    user: String,
}

#[cfg(windows)]
fn cred_read_full(name: &str) -> Result<Option<StoredCred>, String> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::Security::Credentials::{CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC};
    let target = HSTRING::from(cred_target(name)?);
    let mut p: *mut CREDENTIALW = std::ptr::null_mut();
    unsafe {
        match CredReadW(&target, CRED_TYPE_GENERIC, None, &mut p) {
            Ok(()) => {
                let c = &*p;
                let bytes = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec();
                let user = if c.UserName.is_null() { String::new() } else { c.UserName.to_string().unwrap_or_default() };
                CredFree(p as *const _);
                Ok(Some(StoredCred { secret: String::from_utf8_lossy(&bytes).to_string(), user }))
            }
            Err(e) if e.code() == ERROR_NOT_FOUND.to_hresult() => Ok(None),
            Err(e) => Err(format!("Credential Manager: {}", e.message().trim())),
        }
    }
}

#[cfg(windows)]
pub(crate) fn cred_read(name: &str) -> Result<Option<String>, String> {
    Ok(cred_read_full(name)?.map(|c| c.secret))
}

#[cfg(not(windows))]
pub(crate) fn cred_read(_: &str) -> Result<Option<String>, String> {
    Err("Credential Manager is only available on Windows.".into())
}

// ---------------------------------------------------------------- which key may go to which host

/// Test credentials (debug builds' self-tests) use this name prefix; they may also go to loopback mock servers.
const TEST_KEY_PREFIX: &str = "selftest-";

/// Where a credential may be sent.
#[derive(Debug, PartialEq)]
enum KeyHome {
    /// a provider's own hosts, fixed here
    Fixed(&'static [&'static str]),
    /// a server the user configured (LLM server, custom cloud): bound to the first server the key is used with
    Server,
}

/// The credential names `ai_*` commands may handle, with where each may go. Anything else (the MCP token, a name
/// invented by the webview) is refused.
fn key_home(name: &str) -> Option<(KeyHome, bool)> {
    let (base, test) = match name.strip_prefix(TEST_KEY_PREFIX) { Some(b) => (b, true), None => (name, false) };
    let home = match base {
        "deepl" => KeyHome::Fixed(&["api.deepl.com", "api-free.deepl.com"]),
        "llm-server" | "cloud-custom" => KeyHome::Server,
        "cloud-openai" => KeyHome::Fixed(&["api.openai.com"]),
        "cloud-anthropic" => KeyHome::Fixed(&["api.anthropic.com"]),
        "cloud-google" => KeyHome::Fixed(&["generativelanguage.googleapis.com"]),
        "cloud-mistral" => KeyHome::Fixed(&["api.mistral.ai"]),
        "cloud-groq" => KeyHome::Fixed(&["api.groq.com"]),
        "cloud-openrouter" => KeyHome::Fixed(&["openrouter.ai"]),
        "cloud-xai" => KeyHome::Fixed(&["api.x.ai"]),
        _ => return None,
    };
    Some((home, test))
}

fn known_key(name: &str) -> Result<(), String> {
    key_home(name).map(|_| ()).ok_or_else(|| format!("blocked: \"{name}\" is not an AI key name."))
}

fn authority_of(url: &str) -> Option<String> {
    split_url(url).map(|(_, h, p)| match p { Some(p) => format!("{h}:{p}"), None => h })
}

/// The server recorded in a credential's user-name field (`Kit|host=<authority>`).
fn bound_host(user: &str) -> Option<&str> {
    user.strip_prefix("Kit|host=").filter(|h| !h.is_empty())
}

#[derive(Debug, PartialEq)]
enum KeyUse {
    Send,
    /// send, and first record this server as the key's home
    BindThenSend(String),
}

/// May credential `name` (whose recorded home is `bound`) be put into a request to `url`?
fn key_use(name: &str, url: &str, bound: Option<&str>) -> Result<KeyUse, String> {
    let (home, test) = key_home(name).ok_or_else(|| format!("blocked: \"{name}\" is not an AI key name."))?;
    let Some((scheme, host, port)) = split_url(url) else { return Err("blocked: Bad address.".into()) };
    if test && is_loopback(&host) {
        return Ok(KeyUse::Send);
    }
    match home {
        KeyHome::Fixed(hosts) => {
            if scheme == "https" && port.is_none_or(|p| p == 443) && hosts.contains(&host.as_str()) {
                Ok(KeyUse::Send)
            } else {
                Err(format!("blocked: This key belongs to {} and is never sent to {host}.", hosts.join(" / ")))
            }
        }
        KeyHome::Server => {
            let auth = authority_of(url).unwrap_or_default();
            match bound {
                Some(b) if b == auth => Ok(KeyUse::Send),
                Some(b) => Err(format!("blocked: This key is stored for {b}. Enter it again in Settings → AI to use it with {auth}.")),
                None => Ok(KeyUse::BindThenSend(auth)),
            }
        }
    }
}

/// Read credential `name` for a request to `url`, after checking that it may go there (and recording the server of a
/// server-type key on first use).
#[cfg(windows)]
fn secret_for(name: &str, url: &str) -> Result<String, String> {
    let nokey = || "nokey: No API key is stored for this service. Enter it in Settings → AI.".to_string();
    known_key(name)?;
    let c = cred_read_full(name)?.ok_or_else(nokey)?;
    match key_use(name, url, bound_host(&c.user))? {
        KeyUse::Send => {}
        KeyUse::BindThenSend(auth) => cred_write_as(name, &c.secret, &format!("Kit|host={auth}"))?,
    }
    Ok(c.secret)
}

/// Store a secret in Windows Credential Manager (generic credential `Kit/ai/<name>`, this PC and user only). Any
/// previous server binding of the credential is dropped. Not restricted to AI key names: `mcp.rs` keeps its token here.
pub(crate) fn cred_write(name: &str, secret: &str) -> Result<(), String> {
    cred_write_as(name, secret, "Kit")
}

fn cred_write_as(name: &str, secret: &str, user: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::PWSTR;
        use windows::Win32::Security::Credentials::{CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC};
        let secret = secret.trim().to_string();
        if secret.is_empty() {
            return Err("The key is empty.".into());
        }
        let mut target: Vec<u16> = cred_target(name)?.encode_utf16().chain(Some(0)).collect();
        let mut user: Vec<u16> = user.encode_utf16().chain(Some(0)).collect();
        let mut blob = secret.into_bytes();
        let cred = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target.as_mut_ptr()),
            UserName: PWSTR(user.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        let r = unsafe { CredWriteW(&cred, 0) }.map_err(|e| format!("Credential Manager: {}", e.message().trim()));
        blob.iter_mut().for_each(|b| *b = 0);
        r
    }
    #[cfg(not(windows))]
    {
        let _ = (name, secret, user);
        Err("Credential Manager is only available on Windows.".into())
    }
}

#[tauri::command]
pub fn ai_key_set(name: String, secret: String) -> Result<(), String> {
    known_key(&name)?;
    cred_write(&name, &secret)
}

#[tauri::command]
pub fn ai_key_has(name: String) -> Result<bool, String> {
    known_key(&name)?;
    Ok(cred_read(&name)?.is_some())
}

/// The last four characters of a stored key, so the user can tell which key is saved. Keys shorter than 12
/// characters give nothing (four characters would be too large a part of them); the rest never leaves Rust.
fn key_tail(secret: &str) -> Option<String> {
    let chars: Vec<char> = secret.trim().chars().collect();
    (chars.len() >= 12).then(|| chars[chars.len() - 4..].iter().collect())
}

#[tauri::command]
pub fn ai_key_hint(name: String) -> Result<Option<String>, String> {
    known_key(&name)?;
    Ok(cred_read(&name)?.and_then(|s| key_tail(&s)))
}

#[tauri::command]
pub fn ai_key_delete(name: String) -> Result<(), String> {
    known_key(&name)?;
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        use windows::Win32::Foundation::ERROR_NOT_FOUND;
        use windows::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};
        match unsafe { CredDeleteW(&HSTRING::from(cred_target(&name)?), CRED_TYPE_GENERIC, None) } {
            Err(e) if e.code() != ERROR_NOT_FOUND.to_hresult() => Err(format!("Credential Manager: {}", e.message().trim())),
            _ => Ok(()),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = name;
        Err("Credential Manager is only available on Windows.".into())
    }
}

// ---------------------------------------------------------------- HTTP

#[derive(Serialize)]
pub struct AiReply {
    status: u16,
    body: String,
    ms: u64,
}

#[derive(Deserialize)]
pub struct KeyHeader {
    /// credential name (`ai_key_set`)
    key: String,
    /// header to put it in, e.g. `Authorization`
    header: String,
    /// text before the secret, e.g. `Bearer `
    prefix: String,
}

#[derive(Serialize, Clone)]
struct ChunkEvent {
    id: String,
    data: String,
}

#[derive(Serialize, Clone)]
struct DlEvent {
    id: String,
    file: String,
    done: u64,
    total: u64,
}

#[cfg(windows)]
pub(crate) fn map_err(e: &windows::core::Error, who: &str) -> String {
    use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};
    let hr = e.code().0 as u32;
    match hr {
        0x800704C7 | 0x80004004 => "cancelled: Cancelled.".into(),
        0x80072EE2 => format!("timeout: {who} did not answer in time."),
        0x80072EE7 => format!("unreachable: The address of {who} could not be found."),
        0x80072EFD | 0x80072EFE | 0x80072EFF => format!("unreachable: Could not connect to {who}."),
        0x80072F8F | 0x80072F7D | 0x80072F06 | 0x80072F0D | 0x80072F05 | 0x80072F17 => format!("tls: A secure connection to {who} could not be established (0x{hr:08X})."),
        _ => {
            let offline = NetworkInformation::GetInternetConnectionProfile()
                .and_then(|p| p.GetNetworkConnectivityLevel())
                .map(|l| l != NetworkConnectivityLevel::InternetAccess)
                .unwrap_or(true);
            if offline && !who.starts_with("127.") && !who.starts_with("localhost") {
                "offline: No internet connection.".into()
            } else {
                format!("network: Network error (0x{hr:08X}: {}).", e.message().trim())
            }
        }
    }
}

#[cfg(windows)]
pub(crate) struct Request<'a> {
    pub(crate) method: &'a str,
    pub(crate) url: &'a str,
    pub(crate) headers: Vec<(String, String)>,
    pub(crate) body: Option<String>,
    /// multipart/form-data body and its full `Content-Type`
    pub(crate) form: Option<(Vec<u8>, String)>,
    /// `ResponseHeadersRead` (body is read incrementally)
    pub(crate) streaming: bool,
}

/// Send a request, following redirects wherever they lead (downloads from CDNs); returns the response (headers read).
#[cfg(windows)]
pub(crate) async fn send(cancel: &Arc<Notify>, rq: Request<'_>, timeout: Duration, who: &str) -> Result<windows::Web::Http::HttpResponseMessage, String> {
    send_once(cancel, &rq, timeout, who, true).await
}

/// Redirect statuses an API call follows by hand.
const REDIRECTS: [u16; 5] = [301, 302, 303, 307, 308];
const MAX_REDIRECTS: usize = 5;

/// Headers that carry a credential; dropped when a redirect leaves the origin the request was made to.
fn is_credential_header(name: &str, key_header: Option<&str>) -> bool {
    let n = name.to_ascii_lowercase();
    matches!(n.as_str(), "authorization" | "proxy-authorization" | "cookie" | "x-api-key" | "api-key" | "x-goog-api-key") || key_header.is_some_and(|k| k.eq_ignore_ascii_case(&n))
}

/// The absolute URL a `Location` header points to. Only absolute and origin-relative (`/path`) targets are understood.
fn resolve_location(base: &str, loc: &str) -> Option<String> {
    let loc = loc.trim();
    if loc.starts_with("https://") || loc.starts_with("http://") {
        return Some(loc.to_string());
    }
    if loc.starts_with('/') && !loc.starts_with("//") && !loc.contains('\\') {
        let (scheme, rest) = if let Some(r) = base.strip_prefix("https://") { ("https", r) } else { ("http", base.strip_prefix("http://")?) };
        let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        return Some(format!("{scheme}://{}{loc}", &rest[..end]));
    }
    None
}

/// Send an API request and follow redirects by hand: every hop must pass `allowed()` again, and credential headers
/// are dropped as soon as a hop leaves the origin (scheme, host, port) the credential was meant for. WinRT would
/// follow any redirect, to any host, with the custom headers.
#[cfg(windows)]
pub(crate) async fn send_api(cancel: &Arc<Notify>, rq: Request<'_>, timeout: Duration, who: &str, extra: &[String], key_header: Option<&str>) -> Result<windows::Web::Http::HttpResponseMessage, String> {
    let mut url = rq.url.to_string();
    let mut method = rq.method.to_string();
    let mut headers = rq.headers;
    let mut body = rq.body;
    let mut form = rq.form;
    for _ in 0..=MAX_REDIRECTS {
        let hop = Request { method: &method, url: &url, headers: headers.clone(), body: body.take(), form: form.take(), streaming: rq.streaming };
        let resp = send_once(cancel, &hop, timeout, who, false).await?;
        (body, form) = (hop.body, hop.form);
        let status = resp.StatusCode().map_err(|e| map_err(&e, who))?.0 as u16;
        if !REDIRECTS.contains(&status) {
            return Ok(resp);
        }
        let loc = resp.Headers().and_then(|h| h.Lookup(&windows::core::HSTRING::from("Location"))).map(|l| l.to_string()).unwrap_or_default();
        let next = resolve_location(&url, &loc).ok_or_else(|| format!("protocol: {who} sent a redirect Kit cannot follow."))?;
        if !allowed(&next, extra) {
            return Err(format!("blocked: {who} redirected to an address that is not on Kit's list of AI servers."));
        }
        let origin = |u: &str| split_url(u).map(|(s, h, p)| (s == "https", h, p.unwrap_or(if s == "https" { 443 } else { 80 })));
        if origin(&url) != origin(&next) {
            headers.retain(|(k, _)| !is_credential_header(k, key_header));
        }
        if status == 303 || (matches!(status, 301 | 302) && method == "POST") {
            method = "GET".into();
            body = None;
            form = None;
        }
        url = next;
    }
    Err(format!("network: {who} redirected too many times."))
}

#[cfg(windows)]
async fn send_once(cancel: &Arc<Notify>, rq: &Request<'_>, timeout: Duration, who: &str, follow_redirects: bool) -> Result<windows::Web::Http::HttpResponseMessage, String> {
    use windows::core::HSTRING;
    use windows::Foundation::Uri;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream, UnicodeEncoding};
    use windows::Web::Http::Filters::{HttpBaseProtocolFilter, HttpCacheReadBehavior, HttpCacheWriteBehavior, HttpCookieUsageBehavior};
    use windows::Web::Http::{HttpBufferContent, HttpClient, HttpCompletionOption, HttpMethod, HttpRequestMessage, HttpStringContent};
    let op = (|| -> windows::core::Result<_> {
        let filter = HttpBaseProtocolFilter::new()?;
        filter.SetAllowUI(false)?;
        filter.SetAllowAutoRedirect(follow_redirects)?;
        let cache = filter.CacheControl()?;
        cache.SetReadBehavior(HttpCacheReadBehavior::NoCache)?;
        cache.SetWriteBehavior(HttpCacheWriteBehavior::NoCache)?;
        filter.SetCookieUsageBehavior(HttpCookieUsageBehavior::NoCookies)?;
        let client = HttpClient::Create(&filter)?;
        client.DefaultRequestHeaders()?.UserAgent()?.TryParseAdd(&HSTRING::from(USER_AGENT))?;
        let msg = HttpRequestMessage::Create(&HttpMethod::Create(&HSTRING::from(rq.method))?, &Uri::CreateUri(&HSTRING::from(rq.url))?)?;
        let hdrs = msg.Headers()?;
        for (k, v) in &rq.headers {
            hdrs.TryAppendWithoutValidation(&HSTRING::from(k.as_str()), &HSTRING::from(v.as_str()))?;
        }
        if let Some(b) = &rq.body {
            let c = HttpStringContent::CreateFromStringWithEncodingAndMediaType(&HSTRING::from(b.as_str()), UnicodeEncoding::Utf8, &HSTRING::from("application/json"))?;
            msg.SetContent(&c)?;
        }
        if let Some((bytes, ctype)) = &rq.form {
            let w = DataWriter::CreateDataWriter(&InMemoryRandomAccessStream::new()?)?;
            w.WriteBytes(bytes)?;
            let c = HttpBufferContent::CreateFromBuffer(&w.DetachBuffer()?)?;
            c.Headers()?.TryAppendWithoutValidation(&HSTRING::from("Content-Type"), &HSTRING::from(ctype.as_str()))?;
            msg.SetContent(&c)?;
        }
        let opt = if rq.streaming { HttpCompletionOption::ResponseHeadersRead } else { HttpCompletionOption::ResponseContentRead };
        client.SendRequestWithOptionAsync(&msg, opt)
    })()
    .map_err(|e| map_err(&e, who))?;
    let handle = op.clone();
    let mut task = tokio::task::spawn_blocking(move || op.get());
    tokio::select! {
        r = &mut task => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_err(&e, who)),
        _ = cancel.notified() => { let _ = handle.Cancel(); Err("cancelled: Cancelled.".into()) }
        _ = tokio::time::sleep(timeout) => { let _ = handle.Cancel(); Err(format!("timeout: {who} did not answer in time.")) }
    }
}

/// Turns arbitrary byte chunks into text without cutting a multi-byte character in two: an incomplete sequence at
/// the end is held back until the next chunk, invalid bytes become U+FFFD and never stall the stream.
#[derive(Default)]
struct Utf8Carry(Vec<u8>);

impl Utf8Carry {
    fn push(&mut self, chunk: &[u8]) -> String {
        self.0.extend_from_slice(chunk);
        let mut out = String::new();
        let mut at = 0;
        loop {
            match std::str::from_utf8(&self.0[at..]) {
                Ok(s) => {
                    out.push_str(s);
                    at = self.0.len();
                    break;
                }
                Err(e) => {
                    let good = at + e.valid_up_to();
                    out.push_str(std::str::from_utf8(&self.0[at..good]).unwrap_or_default());
                    match e.error_len() {
                        Some(n) => {
                            out.push('\u{FFFD}');
                            at = good + n;
                        }
                        None => {
                            at = good;
                            break;
                        }
                    }
                }
            }
        }
        self.0.drain(..at);
        out
    }

    /// End of the body: an incomplete sequence still held back can no longer be completed.
    fn finish(&mut self) -> String {
        let s = String::from_utf8_lossy(&self.0).to_string();
        self.0.clear();
        s
    }
}

/// The whole body as text (decoded once, so a character split between two reads stays intact).
#[cfg(windows)]
async fn read_text(cancel: &Arc<Notify>, resp: &windows::Web::Http::HttpResponseMessage, idle: Duration, who: &str) -> Result<String, String> {
    let mut bytes: Vec<u8> = Vec::new();
    read_body(cancel, resp, idle, who, |b| {
        bytes.extend_from_slice(b);
        Ok(())
    })
    .await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// WinRT HTTP streams are free-threaded (agile), so holding one across an `await` is sound.
#[cfg(windows)]
struct AgileBox<T>(T);
#[cfg(windows)]
unsafe impl<T> Send for AgileBox<T> {}

/// Read a response body piece by piece; `idle` is the longest pause between pieces.
#[cfg(windows)]
pub(crate) async fn read_body(cancel: &Arc<Notify>, resp: &windows::Web::Http::HttpResponseMessage, idle: Duration, who: &str, mut on: impl FnMut(&[u8]) -> Result<(), String>) -> Result<(), String> {
    use windows::Storage::Streams::{Buffer, DataReader, InputStreamOptions};
    let stream = resp.Content().and_then(|c| c.ReadAsInputStreamAsync()).and_then(|o| o.get()).map_err(|e| map_err(&e, who))?;
    let stream = AgileBox(stream);
    let buf = Buffer::Create(64 * 1024).map_err(|e| map_err(&e, who))?;
    loop {
        let op = stream.0.ReadAsync(&buf, 64 * 1024, InputStreamOptions::Partial).map_err(|e| map_err(&e, who))?;
        let handle = op.clone();
        let mut task = tokio::task::spawn_blocking(move || -> windows::core::Result<Vec<u8>> {
            let got = op.get()?;
            let mut bytes = vec![0u8; got.Length()? as usize];
            if !bytes.is_empty() {
                DataReader::FromBuffer(&got)?.ReadBytes(&mut bytes)?;
            }
            Ok(bytes)
        });
        let bytes = tokio::select! {
            r = &mut task => r.map_err(|e| format!("network: {e}"))?.map_err(|e| map_err(&e, who))?,
            _ = cancel.notified() => { let _ = handle.Cancel(); return Err("cancelled: Cancelled.".into()); }
            _ = tokio::time::sleep(idle) => { let _ = handle.Cancel(); return Err(format!("timeout: {who} stopped sending data.")); }
        };
        if bytes.is_empty() {
            return Ok(());
        }
        on(&bytes)?;
    }
}

/// Request to an AI endpoint. With `stream`, response text is emitted as `ai-chunk` events and the reply body is empty
/// (error responses, status >= 400, are always returned whole in `body`).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ai_http(app: AppHandle, state: State<'_, Arc<Ai>>, id: String, method: String, url: String, headers: Vec<(String, String)>, body: Option<String>, key: Option<KeyHeader>, stream: bool, timeout_ms: u64) -> Result<AiReply, String> {
    let extra = state.servers.lock().unwrap().clone();
    if !allowed(&url, &extra) {
        return Err("blocked: This address is not on Kit's list of AI servers. Add it in Settings → AI first.".into());
    }
    if !matches!(method.as_str(), "GET" | "POST" | "DELETE") {
        return Err("blocked: method not allowed".into());
    }
    #[cfg(windows)]
    {
        let who = split_url(&url).map(|(_, h, _)| h).unwrap_or_default();
        let mut headers = headers;
        let mut key_header = None;
        if let Some(k) = key {
            let secret = secret_for(&k.key, &url)?;
            headers.push((k.header.clone(), format!("{}{}", k.prefix, secret)));
            key_header = Some(k.header);
        }
        let cancel = state.token(&id);
        let started = std::time::Instant::now();
        let timeout = Duration::from_millis(timeout_ms.clamp(500, 3_600_000));
        let res = async {
            let resp = send_api(&cancel, Request { method: &method, url: &url, headers, body, form: None, streaming: stream }, timeout, &who, &extra, key_header.as_deref()).await?;
            let status = resp.StatusCode().map_err(|e| map_err(&e, &who))?.0 as u16;
            let mut text = String::new();
            let mut carry = Utf8Carry::default();
            let idle = if stream { timeout } else { Duration::from_secs(60).max(timeout) };
            let emit = stream && status < 400;
            read_body(&cancel, &resp, idle, &who, |b| {
                let piece = carry.push(b);
                if emit {
                    let _ = app.emit("ai-chunk", ChunkEvent { id: id.clone(), data: piece });
                } else {
                    text.push_str(&piece);
                }
                Ok(())
            })
            .await?;
            let rest = carry.finish();
            if emit {
                if !rest.is_empty() {
                    let _ = app.emit("ai-chunk", ChunkEvent { id: id.clone(), data: rest });
                }
            } else {
                text.push_str(&rest);
            }
            Ok::<_, String>(AiReply { status, body: text, ms: started.elapsed().as_millis() as u64 })
        }
        .await;
        state.done(&id);
        res
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id, headers, body, key, stream, timeout_ms);
        Err("network: AI features need Windows.".into())
    }
}

// ---------------------------------------------------------------- Browser sign-in (Phase 6C)

fn pct_encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// POST of a sign-in step (code → key exchange, device-code polling, token refresh) to an allow-listed auth endpoint.
/// On a 2xx answer the field `field` of the JSON reply is stored in Credential Manager as `store` (and `refresh_token` as
/// `refresh_store`), and the reply body that goes back to the webview holds only `{"expires_in": n}`: the token itself
/// never reaches it. Other answers (errors, "authorization_pending", …) are returned whole. `{secret}` in `body` is
/// replaced by the stored credential `secret_from` (percent-encoded), for refreshing with a stored refresh token.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ai_oauth_post(state: State<'_, Arc<Ai>>, id: String, url: String, body: String, content_type: String, store: Option<String>, field: String, refresh_store: Option<String>, secret_from: Option<String>, timeout_ms: u64) -> Result<AiReply, String> {
    if !allowed(&url, &[]) {
        return Err("blocked: This address is not on Kit's list of sign-in servers.".into());
    }
    for name in store.iter().chain(refresh_store.iter()) {
        known_key(name)?;
    }
    let store_name = store.clone().unwrap_or_default();
    #[cfg(windows)]
    {
        let who = split_url(&url).map(|(_, h, _)| h).unwrap_or_default();
        let body = match &secret_from {
            Some(name) => {
                known_key(name)?;
                if !name.starts_with(TEST_KEY_PREFIX) && split_url(&url).is_some_and(|(_, h, _)| is_loopback(&h)) {
                    return Err("blocked: A stored sign-in is only sent to the provider's own servers.".into());
                }
                let secret = cred_read(name)?.ok_or_else(|| "nokey: You are not signed in.".to_string())?;
                body.replace("{secret}", &pct_encode(&secret))
            }
            None => body,
        };
        let cancel = state.token(&id);
        let started = std::time::Instant::now();
        let timeout = Duration::from_millis(timeout_ms.clamp(500, 120_000));
        let res = async {
            let json = content_type.starts_with("application/json");
            let rq = Request { method: "POST", url: &url, headers: vec![("Accept".into(), "application/json".into())], body: json.then(|| body.clone()), form: (!json).then(|| (body.clone().into_bytes(), content_type.clone())), streaming: false };
            let resp = send_api(&cancel, rq, timeout, &who, &[], None).await?;
            let status = resp.StatusCode().map_err(|e| map_err(&e, &who))?.0 as u16;
            let text = read_text(&cancel, &resp, timeout, &who).await?;
            let ms = started.elapsed().as_millis() as u64;
            if !(200..300).contains(&status) || store.is_none() {
                return Ok(AiReply { status, body: text, ms });
            }
            let j: serde_json::Value = serde_json::from_str(&text).map_err(|_| format!("protocol: {who} answered with something that is not JSON."))?;
            let token = j.get(field.as_str()).and_then(|v| v.as_str()).filter(|t| !t.is_empty()).ok_or_else(|| format!("protocol: The answer of {who} had no \"{field}\"."))?;
            cred_write(&store_name, token)?;
            if let (Some(name), Some(r)) = (&refresh_store, j.get("refresh_token").and_then(|v| v.as_str()).filter(|t| !t.is_empty())) {
                cred_write(name, r)?;
            }
            Ok::<_, String>(AiReply { status, body: serde_json::json!({ "expires_in": j.get("expires_in").and_then(|v| v.as_u64()) }).to_string(), ms })
        }
        .await;
        state.done(&id);
        res
    }
    #[cfg(not(windows))]
    {
        let _ = (state, id, body, content_type, store, field, refresh_store, secret_from, timeout_ms);
        Err("network: AI features need Windows.".into())
    }
}

// ---------------------------------------------------------------- Model manager

fn models_dir() -> PathBuf {
    let override_dir = std::env::var("KIT_MODELS_DIR").ok().filter(|p| cfg!(debug_assertions) && !p.is_empty()); // tests keep their models away from the real ones
    let d = override_dir.map(PathBuf::from).unwrap_or_else(|| crate::paths::kit_data().join("models"));
    let _ = std::fs::create_dir_all(&d);
    d
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') && !id.starts_with('.')
}

#[derive(Serialize)]
pub struct InstalledModel {
    id: String,
    bytes: u64,
    path: String,
}

fn dir_size(p: &std::path::Path) -> u64 {
    std::fs::read_dir(p).map(|rd| rd.flatten().map(|e| match e.metadata() { Ok(m) if m.is_dir() => dir_size(&e.path()), Ok(m) => m.len(), _ => 0 }).sum()).unwrap_or(0)
}

/// Installed models: folders that have a `.complete` marker (written after every file was downloaded and verified).
#[tauri::command]
pub fn ai_models_list() -> Vec<InstalledModel> {
    let root = models_dir();
    let mut v: Vec<InstalledModel> = std::fs::read_dir(&root)
        .map(|rd| rd.flatten().filter(|e| e.path().join(".complete").is_file()).map(|e| InstalledModel { id: e.file_name().to_string_lossy().to_string(), bytes: dir_size(&e.path()), path: e.path().to_string_lossy().to_string() }).collect())
        .unwrap_or_default();
    v.sort_by(|a, b| a.id.cmp(&b.id));
    v
}

#[tauri::command]
pub fn ai_models_root() -> String {
    models_dir().to_string_lossy().to_string()
}

#[tauri::command]
pub fn ai_model_delete(id: String) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("Invalid model id.".into());
    }
    let p = models_dir().join(&id);
    if p.exists() {
        std::fs::remove_dir_all(&p).map_err(|e| format!("Could not delete {id}: {e}"))?;
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct ModelFile {
    /// file name inside the model folder (no path separators)
    name: String,
    url: String,
    /// lowercase hex SHA-256 (required; the download is verified against it)
    sha256: Option<String>,
    /// extract this .zip into the model folder after download (the archive is removed)
    unzip: Option<bool>,
}

/// Download every file of a model into `models\<id>\`, verified and atomically renamed. Progress is emitted as
/// `ai-dl` events (`done`/`total` bytes of the current file; `total` is 0 when the server does not say).
#[tauri::command]
pub async fn ai_model_download(app: AppHandle, state: State<'_, Arc<Ai>>, id: String, files: Vec<ModelFile>) -> Result<String, String> {
    #[cfg(windows)]
    {
        use sha2::{Digest, Sha256};
        use std::io::Write;
        if !valid_id(&id) || files.is_empty() {
            return Err("Invalid model.".into());
        }
        for f in &files {
            if f.name.is_empty() || f.name.contains(['/', '\\', ':']) || f.name.starts_with('.') || !model_host_ok(&f.url) {
                return Err(format!("Download not allowed: {}", f.url));
            }
            // redirects (to CDNs) are followed, so the checksum is what makes the file trustworthy
            if !f.sha256.as_deref().is_some_and(|h| h.len() == 64 && h.bytes().all(|c| c.is_ascii_hexdigit())) {
                return Err(format!("verify: {} has no checksum, so Kit will not download it.", f.name));
            }
        }
        let dir = models_dir().join(&id);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let cancel = state.token(&format!("dl:{id}"));
        let res: Result<(), String> = async {
            for f in &files {
                let part = dir.join(format!("{}.part", f.name));
                let resp = send(&cancel, Request { method: "GET", url: &f.url, headers: vec![], body: None, form: None, streaming: true }, Duration::from_secs(60), "the download server").await?;
                let status = resp.StatusCode().map_err(|e| map_err(&e, "the download server"))?.0;
                if status != 200 {
                    return Err(format!("network: The download server answered HTTP {status} for {}.", f.name));
                }
                let total = resp.Content().and_then(|c| c.Headers()).and_then(|h| h.ContentLength()).and_then(|r| r.Value()).unwrap_or(0);
                let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
                let mut hasher = Sha256::new();
                let mut done = 0u64;
                let mut last = std::time::Instant::now();
                read_body(&cancel, &resp, Duration::from_secs(60), "the download server", |b| {
                    out.write_all(b).map_err(|e| format!("disk: {e}"))?;
                    hasher.update(b);
                    done += b.len() as u64;
                    if last.elapsed() > Duration::from_millis(150) {
                        last = std::time::Instant::now();
                        let _ = app.emit("ai-dl", DlEvent { id: id.clone(), file: f.name.clone(), done, total });
                    }
                    Ok(())
                })
                .await?;
                drop(out);
                let _ = app.emit("ai-dl", DlEvent { id: id.clone(), file: f.name.clone(), done, total: total.max(done) });
                if total > 0 && done != total {
                    return Err(format!("network: {} is incomplete ({done} of {total} bytes).", f.name));
                }
                if let Some(want) = &f.sha256 {
                    let got = hex::encode(hasher.finalize());
                    if !got.eq_ignore_ascii_case(want) {
                        return Err(format!("verify: {} does not match its checksum; it was discarded.", f.name));
                    }
                }
                let dest = dir.join(&f.name);
                std::fs::rename(&part, &dest).map_err(|e| e.to_string())?;
                if f.unzip == Some(true) {
                    let st = crate::base_command(std::path::Path::new("tar.exe")).arg("-xf").arg(&dest).arg("-C").arg(&dir).output().await.map_err(|e| format!("extract: {e}"))?;
                    if !st.status.success() {
                        return Err(format!("extract: {} could not be unpacked.", f.name));
                    }
                    let _ = std::fs::remove_file(&dest);
                }
            }
            std::fs::write(dir.join(".complete"), b"ok").map_err(|e| e.to_string())
        }
        .await;
        state.done(&format!("dl:{id}"));
        if let Err(e) = res {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(e);
        }
        Ok(dir.to_string_lossy().to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, state, id, files);
        Err("network: model downloads need Windows.".into())
    }
}

#[tauri::command]
pub fn ai_model_cancel(state: State<'_, Arc<Ai>>, id: String) {
    ai_cancel(state, format!("dl:{id}"));
}

// ---------------------------------------------------------------- multipart upload, file download, engine processes

#[derive(Deserialize)]
pub struct FormFile {
    field: String,
    path: String,
    mime: String,
}

fn multipart(boundary: &str, fields: &[(String, String)], file: Option<(&FormFile, Vec<u8>)>) -> Vec<u8> {
    let mut b: Vec<u8> = Vec::new();
    for (k, v) in fields {
        b.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"\r\n\r\n{v}\r\n", k.replace('"', "")).as_bytes());
    }
    if let Some((f, bytes)) = file {
        let name = std::path::Path::new(&f.path).file_name().map(|n| n.to_string_lossy().replace(['"', '\r', '\n'], "_")).unwrap_or_else(|| "file".into());
        b.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"; filename=\"{name}\"\r\nContent-Type: {}\r\n\r\n", f.field.replace('"', ""), f.mime.replace(['\r', '\n'], "")).as_bytes());
        b.extend_from_slice(&bytes);
        b.extend_from_slice(b"\r\n");
    }
    b.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    b
}

/// POST multipart/form-data (text fields + one file read from disk) to an allow-listed AI endpoint.
/// Used for cloud transcription and DeepL document translation. Files up to 200 MB.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ai_form(state: State<'_, Arc<Ai>>, id: String, url: String, fields: Vec<(String, String)>, file: Option<FormFile>, key: Option<KeyHeader>, timeout_ms: u64) -> Result<AiReply, String> {
    let extra = state.servers.lock().unwrap().clone();
    if !allowed(&url, &extra) {
        return Err("blocked: This address is not on Kit's list of AI servers. Add it in Settings → AI first.".into());
    }
    #[cfg(windows)]
    {
        let who = split_url(&url).map(|(_, h, _)| h).unwrap_or_default();
        let mut headers = vec![];
        let mut key_header = None;
        if let Some(k) = key {
            let secret = secret_for(&k.key, &url)?;
            headers.push((k.header.clone(), format!("{}{}", k.prefix, secret)));
            key_header = Some(k.header);
        }
        let bytes = match &file {
            Some(f) => {
                let len = std::fs::metadata(&f.path).map_err(|e| format!("file: {e}"))?.len();
                if len > 200 * 1024 * 1024 {
                    return Err("file: The file is larger than 200 MB, which is more than Kit uploads.".into());
                }
                Some(std::fs::read(&f.path).map_err(|e| format!("file: {e}"))?)
            }
            None => None,
        };
        let boundary = format!("----KitForm{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
        let body = multipart(&boundary, &fields, file.as_ref().zip(bytes).map(|(f, b)| (f, b)));
        let cancel = state.token(&id);
        let started = std::time::Instant::now();
        let timeout = Duration::from_millis(timeout_ms.clamp(1000, 3_600_000));
        let res = async {
            let resp = send_api(&cancel, Request { method: "POST", url: &url, headers, body: None, form: Some((body, format!("multipart/form-data; boundary={boundary}"))), streaming: false }, timeout, &who, &extra, key_header.as_deref()).await?;
            let status = resp.StatusCode().map_err(|e| map_err(&e, &who))?.0 as u16;
            let text = read_text(&cancel, &resp, timeout, &who).await?;
            Ok::<_, String>(AiReply { status, body: text, ms: started.elapsed().as_millis() as u64 })
        }
        .await;
        state.done(&id);
        res
    }
    #[cfg(not(windows))]
    {
        let _ = (id, fields, file, key, timeout_ms);
        Err("network: AI features need Windows.".into())
    }
}

/// Download a binary answer (DeepL translated document, cloud audio) to `dest` (written as `.part`, then renamed).
/// `body` is sent as JSON when given. Status >= 400 returns an error `http: <status> <body>`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn ai_fetch_file(app: AppHandle, state: State<'_, Arc<Ai>>, id: String, method: String, url: String, body: Option<String>, key: Option<KeyHeader>, dest: String, timeout_ms: u64) -> Result<u64, String> {
    let extra = state.servers.lock().unwrap().clone();
    if !allowed(&url, &extra) || !matches!(method.as_str(), "GET" | "POST") {
        return Err("blocked: This address is not on Kit's list of AI servers. Add it in Settings → AI first.".into());
    }
    #[cfg(windows)]
    {
        use std::io::Write;
        let who = split_url(&url).map(|(_, h, _)| h).unwrap_or_default();
        let mut headers = vec![("Content-Type".to_string(), "application/json".to_string())];
        let mut key_header = None;
        if let Some(k) = key {
            let secret = secret_for(&k.key, &url)?;
            headers.push((k.header.clone(), format!("{}{}", k.prefix, secret)));
            key_header = Some(k.header);
        }
        let cancel = state.token(&id);
        let timeout = Duration::from_millis(timeout_ms.clamp(1000, 3_600_000));
        let part = format!("{dest}.part");
        let res = async {
            let resp = send_api(&cancel, Request { method: &method, url: &url, headers, body, form: None, streaming: true }, timeout, &who, &extra, key_header.as_deref()).await?;
            let status = resp.StatusCode().map_err(|e| map_err(&e, &who))?.0;
            if status >= 400 {
                let text = read_text(&cancel, &resp, timeout, &who).await?;
                return Err(format!("http: {status} {}", text.chars().take(400).collect::<String>()));
            }
            let mut out = std::fs::File::create(&part).map_err(|e| format!("disk: {e}"))?;
            let mut n = 0u64;
            let mut last = std::time::Instant::now();
            read_body(&cancel, &resp, timeout, &who, |b| {
                out.write_all(b).map_err(|e| format!("disk: {e}"))?;
                n += b.len() as u64;
                if last.elapsed() > Duration::from_millis(200) {
                    last = std::time::Instant::now();
                    let _ = app.emit("ai-dl", DlEvent { id: id.clone(), file: dest.clone(), done: n, total: 0 });
                }
                Ok(())
            })
            .await?;
            drop(out);
            std::fs::rename(&part, &dest).map_err(|e| format!("disk: {e}"))?;
            Ok::<_, String>(n)
        }
        .await;
        state.done(&id);
        if res.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        res
    }
    #[cfg(not(windows))]
    {
        let _ = (app, id, body, key, dest, timeout_ms);
        Err("network: AI features need Windows.".into())
    }
}

#[derive(Serialize)]
pub struct ExecResult {
    code: i32,
    cancelled: bool,
    stdout: String,
    stderr: String,
}

/// Run an executable from an installed model/engine folder (`models\<model>\<exe>`), with no console window.
/// Output lines stream as `proc-line` events (`id`, `stream`, `line`); `ai_cancel(id)` kills it. `stdin_text` is written to its stdin.
#[tauri::command]
pub async fn ai_exec(app: AppHandle, state: State<'_, Arc<Ai>>, id: String, model: String, exe: String, args: Vec<String>, stdin_text: Option<String>, keep_lines: Option<usize>) -> Result<ExecResult, String> {
    use tokio::io::AsyncWriteExt;
    if !valid_id(&model) || exe.is_empty() || exe.contains("..") || exe.contains(':') || exe.starts_with(['/', '\\']) {
        return Err("Invalid engine path.".into());
    }
    let dir = models_dir().join(&model);
    if !dir.join(".complete").is_file() {
        return Err(format!("{model} is not installed."));
    }
    let path = dir.join(exe.replace('/', "\\"));
    if !path.is_file() {
        return Err(format!("{exe} was not found in {model}."));
    }
    let mut cmd = crate::base_command(&path);
    cmd.args(&args).current_dir(&dir);
    if stdin_text.is_some() {
        cmd.stdin(std::process::Stdio::piped());
    }
    let mut child = cmd.spawn().map_err(|e| format!("Could not start {exe}: {e}"))?;
    if let (Some(text), Some(mut si)) = (stdin_text, child.stdin.take()) {
        tokio::spawn(async move {
            let _ = si.write_all(text.as_bytes()).await;
            let _ = si.shutdown().await;
        });
    }
    let keep = keep_lines.unwrap_or(200);
    let out = tokio::spawn(crate::pump(child.stdout.take().unwrap(), app.clone(), id.clone(), "out", keep));
    let err = tokio::spawn(crate::pump(child.stderr.take().unwrap(), app.clone(), id.clone(), "err", keep));
    let cancel = state.token(&id);
    let mut cancelled = false;
    let status = tokio::select! {
        s = child.wait() => s.map_err(|e| e.to_string())?,
        _ = cancel.notified() => { cancelled = true; let _ = child.kill().await; child.wait().await.map_err(|e| e.to_string())? }
    };
    state.done(&id);
    Ok(ExecResult { code: status.code().unwrap_or(-1), cancelled, stdout: out.await.unwrap_or_default(), stderr: err.await.unwrap_or_default() })
}

/// Help links the AI settings may open in the browser.
const LINK_HOSTS: &[&str] = &["github.com", "exiftool.org", "ffmpeg.org", "ollama.com", "lmstudio.ai", "jan.ai", "huggingface.co", "www.deepl.com",
    // where the first-run setup sends the user to create an API key
    "console.anthropic.com", "platform.openai.com", "console.x.ai", "aistudio.google.com",
    // the OpenRouter sign-in page and the key pages of the other providers
    "openrouter.ai", "console.mistral.ai", "console.groq.com",
    // the Crypto Converter's price-source attribution link
    "www.coingecko.com"];

#[tauri::command]
pub fn ai_open(url: String) -> Result<(), String> {
    match split_url(&url) {
        Some(("https", h, None)) if LINK_HOSTS.contains(&h.as_str()) => crate::native::shell_open(&url),
        _ => Err(format!("Not an allowed link: {url}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy() {
        let extra = vec!["192.168.1.5:5001".to_string(), "llm.example.com".to_string()];
        assert!(allowed("http://127.0.0.1:5001/v1/models", &extra));
        assert!(allowed("http://localhost:11434/v1/models", &extra));
        assert!(allowed("http://[::1]:1234/v1/models", &extra));
        assert!(allowed("http://192.168.1.5:5001/v1/models", &extra));
        assert!(!allowed("http://192.168.1.5:5002/v1/models", &extra), "other port of a configured host");
        assert!(!allowed("http://192.168.1.6:5001/v1/models", &extra));
        assert!(allowed("https://llm.example.com/v1/chat/completions", &extra));
        assert!(allowed("https://api.openai.com/v1/models", &extra));
        assert!(!allowed("http://api.openai.com/v1/models", &extra), "cloud needs https");
        assert!(!allowed("https://api.openai.com.evil.com/v1", &extra));
        assert!(!allowed("https://evil.com@api.openai.com/v1", &extra), "userinfo");
        assert!(!allowed("https://api.openai.com:8443/v1", &extra));
        assert!(allowed("https://api.x.ai/v1/chat/completions", &extra), "xAI");
        assert!(!allowed("http://api.x.ai/v1/models", &extra));
        assert!(!allowed("file:///C:/x", &extra));
        assert!(!allowed("https://example.org/", &extra));
        assert!(!allowed("http://127.0.0.1.evil.com/", &extra));
    }

    #[test]
    fn sign_in_posts_stay_on_auth_hosts() {
        assert!(allowed("https://openrouter.ai/api/v1/auth/keys", &[]));
        assert!(allowed("http://127.0.0.1:4555/token", &[]), "the test mock");
        assert!(!allowed("https://evil.example.com/token", &[]));
        assert!(!allowed("http://openrouter.ai/api/v1/auth/keys", &[]), "https only");
        assert_eq!(pct_encode("a b/c~"), "a%20b%2Fc~");
    }

    #[test]
    fn key_pages_may_be_opened() {
        for u in ["https://console.anthropic.com/settings/keys", "https://platform.openai.com/api-keys", "https://console.x.ai", "https://aistudio.google.com/apikey", "https://www.deepl.com/en/pro-api"] {
            assert!(matches!(split_url(u), Some(("https", h, None)) if LINK_HOSTS.contains(&h.as_str())), "{u}");
        }
        assert!(!matches!(split_url("https://console.anthropic.com.evil.com/"), Some((_, h, _)) if LINK_HOSTS.contains(&h.as_str())));
    }

    #[test]
    fn key_tail_shows_only_long_keys() {
        assert_eq!(key_tail("sk-abcdefghijklmnop1234").as_deref(), Some("1234"));
        assert_eq!(key_tail("  sk-abcdefghijk9876 \n").as_deref(), Some("9876"));
        assert_eq!(key_tail("short-key"), None);
        assert_eq!(key_tail(""), None);
    }

    #[test]
    fn model_hosts() {
        assert!(model_host_ok("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin"));
        assert!(model_host_ok("https://github.com/x/y/releases/download/v1/a.zip"));
        assert!(!model_host_ok("http://huggingface.co/x"));
        assert!(!model_host_ok("https://nothuggingface.co/x"));
        assert!(!model_host_ok("https://evil.com/huggingface.co"));
    }

    #[test]
    fn keys_only_go_to_their_own_host() {
        // fixed providers
        assert_eq!(key_use("cloud-openai", "https://api.openai.com/v1/chat", None), Ok(KeyUse::Send));
        assert_eq!(key_use("deepl", "https://api-free.deepl.com/v2/translate", None), Ok(KeyUse::Send));
        assert!(key_use("cloud-openai", "https://evil.example/", None).is_err(), "other host");
        assert!(key_use("cloud-openai", "https://api.anthropic.com/", None).is_err(), "another provider's host");
        assert!(key_use("cloud-openai", "http://api.openai.com/", None).is_err(), "https only");
        assert!(key_use("cloud-openai", "http://127.0.0.1:9/", None).is_err(), "loopback is not a home of a real key");
        // the MCP token and invented names are not AI keys at all
        assert!(key_use("mcp-http-token", "http://127.0.0.1:9/", None).is_err());
        assert!(key_use("whatever", "https://api.openai.com/", None).is_err());
        assert!(known_key("mcp-http-token").is_err());
        assert!(known_key("cloud-openrouter").is_ok());
        // server keys are bound to the first server they are used with
        assert_eq!(key_use("llm-server", "http://192.168.1.5:5001/v1", None), Ok(KeyUse::BindThenSend("192.168.1.5:5001".into())));
        assert_eq!(key_use("llm-server", "http://192.168.1.5:5001/v1/x", Some("192.168.1.5:5001")), Ok(KeyUse::Send));
        assert!(key_use("llm-server", "http://127.0.0.1:9/", Some("192.168.1.5:5001")).is_err(), "a server added later does not get the key");
        assert!(key_use("cloud-custom", "https://evil.example/", Some("llm.example.com")).is_err());
        // test credentials may reach loopback mocks, real ones may not
        assert_eq!(key_use("selftest-cloud-openai", "http://127.0.0.1:4555/v1", None), Ok(KeyUse::Send));
        assert!(key_use("selftest-cloud-openai", "https://evil.example/", None).is_err());
        assert_eq!(bound_host("Kit|host=llm.example.com"), Some("llm.example.com"));
        assert_eq!(bound_host("Kit"), None);
    }

    #[test]
    fn redirects_stay_on_the_list_and_drop_credentials() {
        assert_eq!(resolve_location("https://api.openai.com/v1/x?a=1", "/v2/y").as_deref(), Some("https://api.openai.com/v2/y"));
        assert_eq!(resolve_location("http://127.0.0.1:9/a", "http://evil.example/z").as_deref(), Some("http://evil.example/z"));
        assert_eq!(resolve_location("https://a.example/", "//evil.example/z"), None, "scheme-relative");
        assert_eq!(resolve_location("https://a.example/", "next"), None, "path-relative");
        assert_eq!(resolve_location("https://a.example/", "file:///C:/x"), None);
        assert!(is_credential_header("Authorization", None));
        assert!(is_credential_header("X-Api-Key", None));
        assert!(is_credential_header("X-Custom-Token", Some("x-custom-token")));
        assert!(!is_credential_header("Accept", Some("x-custom-token")));
        // the hop target is judged by the same allow-list as the first URL
        assert!(!allowed("http://169.254.169.254/latest", &[]));
        assert!(!allowed("https://evil.example/", &[]));
    }

    #[test]
    fn text_survives_chunk_boundaries() {
        let text = "Привет, 世界 😀 ok";
        let bytes = text.as_bytes();
        for cut in 0..=bytes.len() {
            let mut c = Utf8Carry::default();
            let mut got = c.push(&bytes[..cut]);
            got.push_str(&c.push(&bytes[cut..]));
            got.push_str(&c.finish());
            assert_eq!(got, text, "split at {cut}");
        }
        // one-byte chunks
        let mut c = Utf8Carry::default();
        let got: String = bytes.iter().map(|b| c.push(&[*b])).collect::<String>() + &c.finish();
        assert_eq!(got, text);
    }

    #[test]
    fn invalid_bytes_do_not_stall_the_stream() {
        let mut c = Utf8Carry::default();
        assert_eq!(c.push(b"ab\xFFcd"), "ab\u{FFFD}cd");
        assert_eq!(c.push(b"ef"), "ef", "later data is not held back");
        assert_eq!(c.push(&[0xE4, 0xB8]), "", "incomplete tail waits");
        assert_eq!(c.push(&[0xAD, b'!']), "中!");
        assert_eq!(c.push(&[0xE4]), "");
        assert_eq!(c.finish(), "\u{FFFD}");
    }

    #[test]
    fn names() {
        assert!(cred_target("openai").is_ok());
        assert!(cred_target("../x").is_err());
        assert!(valid_id("whisper-tiny"));
        assert!(!valid_id("..\\x"));
        assert!(!valid_id(".hidden"));
    }
}
