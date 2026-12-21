//! MCP server transports (Phase 6E): a named pipe for `kit-mcp.exe` (stdio clients) and an optional localhost HTTP endpoint.
//!
//! This module only *carries* JSON-RPC messages. The protocol itself (initialize/discover, tools, safety rules, jobs) lives in
//! the webview (`src/lib/mcp/`): every message arrives there as an `mcp-msg` event and is answered with `mcp_send`.
//! What Rust enforces on its own:
//! * the pipe is created with a protected DACL that lets only the current Windows user connect (remote clients rejected);
//! * the HTTP listener binds 127.0.0.1 only, checks Host and Origin (DNS rebinding), a bearer token (constant-time compare,
//!   token kept in Credential Manager) and the MCP request headers of the 2026-07-28 revision;
//! * `mcp_canonical` resolves paths (symlinks, junctions, `..`, UNC and device paths) against the allowed folders.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, watch};

pub const TOKEN_CRED: &str = "mcp-http-token";
/// Protocol revisions without a handshake (every request carries its version).
const MODERN_VERSIONS: &[&str] = &["2026-07-28"];

struct Msg {
    data: String,
    done: bool,
}
type Conns = Arc<Mutex<HashMap<String, mpsc::UnboundedSender<Msg>>>>;

struct Running {
    stop: watch::Sender<bool>,
    conns: Conns,
    pipe: String,
    http: Option<u16>,
}

#[derive(Default)]
pub struct Mcp {
    running: Mutex<Option<Running>>,
}

static SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize, Clone)]
struct OpenEvent {
    conn: String,
    transport: &'static str,
}
#[derive(Serialize, Clone)]
struct MsgEvent {
    conn: String,
    data: String,
}
#[derive(Serialize, Clone)]
struct CloseEvent {
    conn: String,
}

#[derive(Serialize)]
pub struct StartInfo {
    pipe: String,
    http: Option<u16>,
    /// why one of the transports could not start (the other may still run)
    errors: Vec<String>,
}

// ---------------------------------------------------------------- paths

/// Why a path was refused, or the resolved path.
#[derive(Serialize, Debug)]
pub struct CanonPath {
    pub path: String,
    pub size: u64,
    pub is_dir: bool,
}

fn lower(p: &Path) -> PathBuf {
    PathBuf::from(p.to_string_lossy().to_lowercase())
}

fn strip_verbatim(p: PathBuf) -> Result<PathBuf, String> {
    let s = p.to_string_lossy().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if rest.starts_with("UNC\\") {
            return Err("outside: network paths are not allowed.".into());
        }
        return Ok(PathBuf::from(rest));
    }
    Ok(p)
}

/// Resolve `path` and require it to lie inside one of the `allowed` folders (after resolving those too).
/// Rejects relative paths, `..`, UNC and device paths, alternate data streams, and anything that a symlink or junction
/// leads out of the allowed folders (the *resolved* path is what is compared).
pub fn canonical_in(path: &str, allowed: &[String]) -> Result<CanonPath, String> {
    if path.is_empty() || path.contains('\0') {
        return Err("path: empty or invalid path.".into());
    }
    if path.starts_with(r"\\") || path.starts_with("//") {
        return Err("outside: network and device paths are not allowed.".into());
    }
    let p = Path::new(path);
    if !p.is_absolute() || !matches!(p.components().next(), Some(Component::Prefix(_))) {
        return Err("path: give the full path, starting with a drive letter (for example C:\\Users\\jdoe\\Downloads\\file.mp4).".into());
    }
    if p.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("outside: paths with \"..\" are not allowed.".into());
    }
    if path.get(2..).is_some_and(|rest| rest.contains(':')) {
        return Err("outside: alternate data streams are not allowed.".into());
    }
    let canon = std::fs::canonicalize(p).map_err(|e| format!("path: {path} cannot be read ({e})."))?;
    let canon = strip_verbatim(canon)?;
    let c = lower(&canon);
    let ok = allowed.iter().filter_map(|a| std::fs::canonicalize(a).ok()).filter_map(|a| strip_verbatim(a).ok()).any(|a| c.starts_with(lower(&a)));
    if !ok {
        return Err("outside: this path is not inside a folder you allowed in Kit's Settings → MCP server.".into());
    }
    let md = std::fs::metadata(&canon).map_err(|e| format!("path: {e}"))?;
    Ok(CanonPath { path: canon.to_string_lossy().to_string(), size: if md.is_dir() { 0 } else { md.len() }, is_dir: md.is_dir() })
}

#[tauri::command]
pub fn mcp_canonical(path: String, allowed: Vec<String>) -> Result<CanonPath, String> {
    canonical_in(&path, &allowed)
}

/// Every file below `dir` (already checked), each re-resolved: a junction inside the folder that leads out is dropped.
#[tauri::command]
pub fn mcp_list_files(dir: String, allowed: Vec<String>, limit: usize) -> Result<Vec<CanonPath>, String> {
    let root = canonical_in(&dir, &allowed)?;
    let mut out = Vec::new();
    let mut stack = vec![PathBuf::from(&root.path)];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            let Ok(c) = canonical_in(&p.to_string_lossy(), &allowed) else { continue };
            if c.is_dir {
                stack.push(PathBuf::from(&c.path));
            } else {
                out.push(c);
                if out.len() >= limit {
                    return Ok(out);
                }
            }
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

// ---------------------------------------------------------------- token

fn random_hex(n: usize) -> Result<String, String> {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).map_err(|e| format!("random: {e}"))?;
    Ok(hex::encode(b))
}

/// The bearer token of the HTTP endpoint (created on first use); `regenerate` replaces it.
#[tauri::command]
pub fn mcp_token(regenerate: bool) -> Result<String, String> {
    if !regenerate {
        if let Some(t) = crate::ai::cred_read(TOKEN_CRED)? {
            return Ok(t);
        }
    }
    let t = random_hex(32)?;
    crate::ai::ai_key_set(TOKEN_CRED.into(), t.clone())?;
    Ok(t)
}

fn ct_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut d = (a.len() != b.len()) as u8;
    for i in 0..a.len().min(b.len()) {
        d |= a[i] ^ b[i];
    }
    d == 0
}

/// Bring Kit's window to the front (an agent is waiting for an answer to a question in it).
#[tauri::command]
pub fn mcp_focus(app: AppHandle) {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Where `kit-mcp.exe` lives (installed and portable: `bin\` next to the exe).
#[tauri::command]
pub fn mcp_exe_path(app: AppHandle) -> String {
    crate::bin_dir(&app).join("kit-mcp.exe").to_string_lossy().to_string()
}

// ---------------------------------------------------------------- start / stop / send

#[tauri::command]
pub async fn mcp_start(app: AppHandle, state: State<'_, Arc<Mcp>>, http_port: Option<u16>) -> Result<StartInfo, String> {
    mcp_stop(state.clone());
    let (stop_tx, stop_rx) = watch::channel(false);
    let conns: Conns = Arc::new(Mutex::new(HashMap::new()));
    let mut errors = Vec::new();
    let pipe_name = pipe::name()?;
    match pipe::serve(app.clone(), conns.clone(), pipe_name.clone(), stop_rx.clone()) {
        Ok(()) => {}
        Err(e) => errors.push(e),
    }
    let mut http = None;
    if let Some(port) = http_port {
        match TcpListenerExt::bind_local(port).await {
            Ok(l) => {
                http = Some(l.local_addr().map(|a| a.port()).unwrap_or(port));
                tokio::spawn(http_serve(app.clone(), conns.clone(), l, http.unwrap_or(port), stop_rx.clone()));
            }
            Err(e) => errors.push(e),
        }
    }
    *state.running.lock().unwrap() = Some(Running { stop: stop_tx, conns, pipe: pipe_name.clone(), http });
    Ok(StartInfo { pipe: pipe_name, http, errors })
}

#[tauri::command]
pub fn mcp_stop(state: State<'_, Arc<Mcp>>) {
    if let Some(r) = state.running.lock().unwrap().take() {
        let _ = r.stop.send(true);
        r.conns.lock().unwrap().clear();
        let _ = (r.pipe, r.http);
    }
}

/// Send a JSON-RPC message to connection `conn`. `done` marks the final response of an HTTP request (ends its stream).
#[tauri::command]
pub fn mcp_send(state: State<'_, Arc<Mcp>>, conn: String, data: String, done: bool) {
    let tx = state.running.lock().unwrap().as_ref().and_then(|r| r.conns.lock().unwrap().get(&conn).cloned());
    if let Some(tx) = tx {
        let _ = tx.send(Msg { data, done });
    }
}

struct TcpListenerExt;
impl TcpListenerExt {
    async fn bind_local(port: u16) -> Result<tokio::net::TcpListener, String> {
        tokio::net::TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| {
            if e.kind() == std::io::ErrorKind::AddrInUse {
                format!("portbusy: Port {port} is already in use, so the HTTP endpoint could not start.")
            } else {
                format!("network: The HTTP endpoint could not start ({e}).")
            }
        })
    }
}

fn emit_open(app: &AppHandle, conn: &str, transport: &'static str) {
    let _ = app.emit("mcp-open", OpenEvent { conn: conn.to_string(), transport });
}
fn emit_msg(app: &AppHandle, conn: &str, data: String) {
    let _ = app.emit("mcp-msg", MsgEvent { conn: conn.to_string(), data });
}
fn emit_close(app: &AppHandle, conn: &str) {
    let _ = app.emit("mcp-close", CloseEvent { conn: conn.to_string() });
}

// ---------------------------------------------------------------- named pipe (stdio clients)

mod pipe {
    use super::*;

    /// `\\.\pipe\kit-mcp-<SID of the current user>`
    pub fn name() -> Result<String, String> {
        Ok(format!(r"\\.\pipe\kit-mcp-{}", user_sid()?))
    }

    #[cfg(windows)]
    pub fn user_sid() -> Result<String, String> {
        use windows::core::PWSTR;
        use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
        use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
        use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
        unsafe {
            let mut tok = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok).map_err(|e| format!("pipe: {e}"))?;
            let mut len = 0u32;
            let _ = GetTokenInformation(tok, TokenUser, None, 0, &mut len);
            let mut buf = vec![0u8; len as usize];
            let r = GetTokenInformation(tok, TokenUser, Some(buf.as_mut_ptr() as *mut _), len, &mut len);
            let _ = CloseHandle(tok);
            r.map_err(|e| format!("pipe: {e}"))?;
            let tu = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut s = PWSTR::null();
            ConvertSidToStringSidW(tu.User.Sid, &mut s).map_err(|e| format!("pipe: {e}"))?;
            let out = s.to_string().map_err(|e| format!("pipe: {e}"));
            let _ = LocalFree(Some(HLOCAL(s.0 as *mut _)));
            out
        }
    }
    #[cfg(not(windows))]
    pub fn user_sid() -> Result<String, String> {
        Err("pipe: the MCP pipe needs Windows.".into())
    }

    /// A SECURITY_ATTRIBUTES whose DACL grants access to the current user only.
    #[cfg(windows)]
    pub struct UserOnly {
        sa: windows::Win32::Security::SECURITY_ATTRIBUTES,
        sd: windows::Win32::Security::PSECURITY_DESCRIPTOR,
    }
    #[cfg(windows)]
    unsafe impl Send for UserOnly {}
    #[cfg(windows)]
    unsafe impl Sync for UserOnly {}

    #[cfg(windows)]
    impl UserOnly {
        pub fn new(sid: &str) -> Result<Self, String> {
            use windows::core::HSTRING;
            use windows::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
            use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
            let sddl = HSTRING::from(format!("D:P(A;;GA;;;{sid})"));
            let mut sd = PSECURITY_DESCRIPTOR::default();
            unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(&sddl, SDDL_REVISION_1, &mut sd, None) }.map_err(|e| format!("pipe: {e}"))?;
            let sa = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd.0, bInheritHandle: false.into() };
            Ok(Self { sa, sd })
        }
        pub fn ptr(&self) -> *mut std::ffi::c_void {
            &self.sa as *const _ as *mut _
        }
        #[cfg(test)]
        pub fn ptr_sd(&self) -> *mut std::ffi::c_void {
            self.sd.0
        }
    }
    #[cfg(windows)]
    impl Drop for UserOnly {
        fn drop(&mut self) {
            use windows::Win32::Foundation::{HLOCAL, LocalFree};
            unsafe {
                let _ = LocalFree(Some(HLOCAL(self.sd.0)));
            }
        }
    }

    #[cfg(windows)]
    pub fn serve(app: AppHandle, conns: Conns, name: String, stop: watch::Receiver<bool>) -> Result<(), String> {
        use tokio::net::windows::named_pipe::ServerOptions;
        let sa = Arc::new(UserOnly::new(&user_sid()?)?);
        let create = |first: bool, sa: &UserOnly| unsafe { ServerOptions::new().first_pipe_instance(first).reject_remote_clients(true).create_with_security_attributes_raw(&name, sa.ptr()) };
        let first = create(true, &sa).map_err(|e| format!("pipe: Kit could not open its MCP pipe ({e}). Another program may already use the name."))?;
        let name2 = name.clone();
        tokio::spawn(async move {
            let mut next = first;
            let mut stop = stop;
            loop {
                tokio::select! {
                    r = next.connect() => { if r.is_err() { break } }
                    _ = stop.changed() => break,
                }
                let server = next;
                next = match unsafe { ServerOptions::new().reject_remote_clients(true).create_with_security_attributes_raw(&name2, sa.ptr()) } {
                    Ok(n) => n,
                    Err(_) => break,
                };
                let id = format!("pipe-{}", SEQ.fetch_add(1, Ordering::SeqCst));
                tokio::spawn(conn(app.clone(), conns.clone(), id, server, stop.clone()));
            }
        });
        Ok(())
    }
    #[cfg(not(windows))]
    pub fn serve(_: AppHandle, _: Conns, _: String, _: watch::Receiver<bool>) -> Result<(), String> {
        Err("pipe: the MCP pipe needs Windows.".into())
    }

    #[cfg(windows)]
    async fn conn(app: AppHandle, conns: Conns, id: String, pipe: tokio::net::windows::named_pipe::NamedPipeServer, mut stop: watch::Receiver<bool>) {
        let (rd, mut wr) = tokio::io::split(pipe);
        let (tx, mut rx) = mpsc::unbounded_channel::<Msg>();
        conns.lock().unwrap().insert(id.clone(), tx);
        emit_open(&app, &id, "stdio");
        let writer = tokio::spawn(async move {
            while let Some(m) = rx.recv().await {
                if wr.write_all(format!("{}\n", m.data).as_bytes()).await.is_err() {
                    break;
                }
            }
        });
        let mut lines = BufReader::new(rd).lines();
        loop {
            tokio::select! {
                l = lines.next_line() => match l {
                    Ok(Some(l)) if l.len() <= 16 * 1024 * 1024 => { if !l.trim().is_empty() { emit_msg(&app, &id, l) } }
                    _ => break,
                },
                _ = stop.changed() => break,
            }
        }
        conns.lock().unwrap().remove(&id);
        writer.abort();
        emit_close(&app, &id);
    }
}

// ---------------------------------------------------------------- HTTP (clients that want a URL)

fn json_error(code: i64, message: &str, data: Option<serde_json::Value>) -> String {
    let mut e = serde_json::json!({ "code": code, "message": message });
    if let Some(d) = data {
        e["data"] = d;
    }
    serde_json::json!({ "jsonrpc": "2.0", "error": e }).to_string()
}

async fn http_reply(sock: &mut tokio::net::TcpStream, status: &str, ctype: &str, body: &str, extra: &str) {
    let msg = format!("HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n{extra}\r\n{body}", body.len());
    let _ = sock.write_all(msg.as_bytes()).await;
    let _ = sock.shutdown().await;
}

struct Head {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_request(sock: &mut tokio::net::TcpStream) -> Option<Head> {
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    let end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if buf.len() > 64 * 1024 {
            return None;
        }
        let n = tokio::time::timeout(Duration::from_secs(10), sock.read(&mut chunk)).await.ok()?.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..end]).to_string();
    let mut lines = head.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let (method, path) = (first.next()?.to_string(), first.next()?.to_string());
    let headers: HashMap<String, String> = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string())).collect();
    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if len > 8 * 1024 * 1024 {
        return None;
    }
    let mut body = buf[end + 4..].to_vec();
    while body.len() < len {
        let n = tokio::time::timeout(Duration::from_secs(10), sock.read(&mut chunk)).await.ok()?.ok()?;
        if n == 0 {
            return None;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(len);
    Some(Head { method, path, headers, body })
}

fn local_host(h: &str, port: u16) -> bool {
    let h = h.to_ascii_lowercase();
    h == format!("127.0.0.1:{port}") || h == format!("localhost:{port}")
}

fn local_origin(o: &str) -> bool {
    let o = o.to_ascii_lowercase();
    ["http://127.0.0.1", "http://localhost", "https://127.0.0.1", "https://localhost"].iter().any(|p| o == *p || o.starts_with(&format!("{p}:")))
}

/// Validation that needs no knowledge of the tools: Host, Origin, token, method, JSON shape and the 2026-07-28 headers.
/// `Err((status, body))` is the answer to send; `Ok(json)` the parsed message.
fn check_http(h: &Head, port: u16, token: Option<&str>) -> Result<serde_json::Value, (&'static str, String)> {
    if h.path != "/mcp" {
        return Err(("404 Not Found", json_error(-32601, "Not found. The MCP endpoint is /mcp.", None)));
    }
    if h.headers.get("host").is_none_or(|v| !local_host(v, port)) {
        return Err(("403 Forbidden", json_error(-32600, "Forbidden host.", None)));
    }
    if h.headers.get("origin").is_some_and(|o| !local_origin(o)) {
        return Err(("403 Forbidden", json_error(-32600, "Forbidden origin.", None)));
    }
    let given = h.headers.get("authorization").and_then(|a| a.strip_prefix("Bearer ").or_else(|| a.strip_prefix("bearer "))).map(str::trim);
    match (given, token) {
        (Some(g), Some(t)) if !t.is_empty() && ct_eq(g, t) => {}
        _ => return Err(("401 Unauthorized", json_error(-32600, "Missing or wrong bearer token. Copy it from Kit's Settings → MCP server.", None))),
    }
    if h.method != "POST" {
        return Err(("405 Method Not Allowed", json_error(-32600, "Use POST.", None)));
    }
    let v: serde_json::Value = serde_json::from_slice(&h.body).map_err(|_| ("400 Bad Request", json_error(-32700, "Parse error.", None)))?;
    if !v.is_object() {
        return Err(("400 Bad Request", json_error(-32600, "Send one JSON-RPC message per request (batches are not supported).", None)));
    }
    if let Some(ver) = v.pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion").and_then(|x| x.as_str()) {
        if !MODERN_VERSIONS.contains(&ver) {
            let d = serde_json::json!({ "supported": MODERN_VERSIONS, "requested": ver });
            return Err(("400 Bad Request", json_error(-32022, "Unsupported protocol version", Some(d))));
        }
        let mismatch = |what: &str| ("400 Bad Request", json_error(-32020, &format!("Header mismatch: {what}"), None));
        if h.headers.get("mcp-protocol-version").map(String::as_str) != Some(ver) {
            return Err(mismatch("MCP-Protocol-Version"));
        }
        let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
        if h.headers.get("mcp-method").is_some_and(|m| m != method) || (v.get("id").is_some() && h.headers.get("mcp-method").is_none()) {
            return Err(mismatch("Mcp-Method"));
        }
        if method == "tools/call" {
            let name = v.pointer("/params/name").and_then(|n| n.as_str()).unwrap_or("");
            if h.headers.get("mcp-name").map(String::as_str) != Some(name) {
                return Err(mismatch("Mcp-Name"));
            }
        }
    }
    Ok(v)
}

async fn http_serve(app: AppHandle, conns: Conns, listener: tokio::net::TcpListener, port: u16, mut stop: watch::Receiver<bool>) {
    loop {
        let (sock, _) = tokio::select! {
            r = listener.accept() => match r { Ok(s) => s, Err(_) => break },
            _ = stop.changed() => break,
        };
        tokio::spawn(http_conn(app.clone(), conns.clone(), sock, port, stop.clone()));
    }
}

async fn http_conn(app: AppHandle, conns: Conns, mut sock: tokio::net::TcpStream, port: u16, mut stop: watch::Receiver<bool>) {
    let Some(h) = read_request(&mut sock).await else { return };
    let token = crate::ai::cred_read(TOKEN_CRED).ok().flatten();
    let msg = match check_http(&h, port, token.as_deref()) {
        Ok(m) => m,
        Err((status, body)) => {
            let extra = if status.starts_with("401") { "WWW-Authenticate: Bearer\r\n" } else if status.starts_with("405") { "Allow: POST\r\n" } else { "" };
            return http_reply(&mut sock, status, "application/json", &body, extra).await;
        }
    };
    let id = format!("http-{}", SEQ.fetch_add(1, Ordering::SeqCst));
    let is_request = msg.get("id").is_some() && msg.get("method").is_some();
    if !is_request {
        emit_open(&app, &id, "http");
        emit_msg(&app, &id, msg.to_string());
        emit_close(&app, &id);
        return http_reply(&mut sock, "202 Accepted", "application/json", "", "").await;
    }
    let (tx, mut rx) = mpsc::unbounded_channel::<Msg>();
    conns.lock().unwrap().insert(id.clone(), tx);
    emit_open(&app, &id, "http");
    emit_msg(&app, &id, msg.to_string());
    // The first message decides: a final answer goes out as plain JSON; anything else (progress) switches to an SSE stream.
    let first = tokio::select! {
        m = rx.recv() => m,
        _ = stop.changed() => None,
    };
    let finish = |conns: &Conns| {
        conns.lock().unwrap().remove(&id);
        emit_close(&app, &id);
    };
    let Some(first) = first else {
        finish(&conns);
        return http_reply(&mut sock, "503 Service Unavailable", "application/json", &json_error(-32603, "Kit's MCP server stopped.", None), "").await;
    };
    if first.done {
        finish(&conns);
        return http_reply(&mut sock, "200 OK", "application/json", &first.data, "").await;
    }
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nX-Accel-Buffering: no\r\nConnection: close\r\n\r\n";
    let mut ok = sock.write_all(head.as_bytes()).await.is_ok();
    let mut pending = Some(first);
    let mut tick = tokio::time::interval(Duration::from_secs(15));
    let mut probe = [0u8; 1];
    while ok {
        let m = match pending.take() {
            Some(m) => Some(m),
            None => tokio::select! {
                m = rx.recv() => m,
                _ = tick.tick() => { ok = sock.write_all(b": keep-alive\n\n").await.is_ok(); continue }
                // the client closed the stream: that is the cancel signal of this revision
                r = sock.read(&mut probe) => { if matches!(r, Ok(0) | Err(_)) { ok = false } continue }
                _ = stop.changed() => None,
            },
        };
        let Some(m) = m else { break };
        ok = sock.write_all(format!("event: message\ndata: {}\n\n", m.data).as_bytes()).await.is_ok();
        if m.done {
            break;
        }
    }
    let _ = sock.shutdown().await;
    finish(&conns);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(path: &str, method: &str, hdr: &[(&str, &str)], body: &str) -> Head {
        let mut headers: HashMap<String, String> = hdr.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        headers.entry("host".into()).or_insert("127.0.0.1:5000".into());
        Head { method: method.into(), path: path.into(), headers, body: body.as_bytes().to_vec() }
    }
    const GOOD: &str = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
    const T: Option<&str> = Some("secret-token");
    fn auth() -> (&'static str, &'static str) {
        ("authorization", "Bearer secret-token")
    }
    fn status(r: Result<serde_json::Value, (&'static str, String)>) -> String {
        match r {
            Ok(_) => "ok".into(),
            Err((s, _)) => s.split(' ').next().unwrap().into(),
        }
    }

    #[test]
    fn http_checks() {
        assert_eq!(status(check_http(&head("/mcp", "POST", &[auth()], GOOD), 5000, T)), "ok");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[], GOOD), 5000, T)), "401", "no token");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[("authorization", "Bearer wrong")], GOOD), 5000, T)), "401");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[("authorization", "Bearer secret-token-longer")], GOOD), 5000, T)), "401");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[auth()], GOOD), 5000, None)), "401", "no token stored: nothing matches");
        assert_eq!(status(check_http(&head("/mcp", "GET", &[auth()], ""), 5000, T)), "405");
        assert_eq!(status(check_http(&head("/other", "POST", &[auth()], GOOD), 5000, T)), "404");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[auth(), ("host", "evil.example.com")], GOOD), 5000, T)), "403", "DNS rebinding: wrong Host");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[auth(), ("origin", "https://evil.example.com")], GOOD), 5000, T)), "403", "wrong Origin");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[auth(), ("origin", "http://localhost:3000")], GOOD), 5000, T)), "ok");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[auth()], "[]"), 5000, T)), "400", "batches");
        assert_eq!(status(check_http(&head("/mcp", "POST", &[auth()], "{nope"), 5000, T)), "400");
    }

    #[test]
    fn modern_headers_must_match_the_body() {
        let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"hash_files","_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}"#;
        let good = [auth(), ("mcp-protocol-version", "2026-07-28"), ("mcp-method", "tools/call"), ("mcp-name", "hash_files")];
        assert_eq!(status(check_http(&head("/mcp", "POST", &good, body), 5000, T)), "ok");
        let bad_name = [auth(), ("mcp-protocol-version", "2026-07-28"), ("mcp-method", "tools/call"), ("mcp-name", "other_tool")];
        let r = check_http(&head("/mcp", "POST", &bad_name, body), 5000, T);
        assert!(matches!(&r, Err((s, b)) if s.starts_with("400") && b.contains("-32020")));
        let no_version = [auth(), ("mcp-method", "tools/call"), ("mcp-name", "hash_files")];
        assert_eq!(status(check_http(&head("/mcp", "POST", &no_version, body), 5000, T)), "400");
        let old = body.replace("2026-07-28", "1900-01-01");
        let r = check_http(&head("/mcp", "POST", &good, &old), 5000, T);
        assert!(matches!(&r, Err((s, b)) if s.starts_with("400") && b.contains("-32022") && b.contains("2026-07-28")));
    }

    #[test]
    fn token_compare() {
        assert!(ct_eq("abc", "abc"));
        assert!(!ct_eq("abc", "abd"));
        assert!(!ct_eq("abc", "abcd"));
        assert!(!ct_eq("", "a"));
    }

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("kit-mcp-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn paths_inside_and_outside() {
        let root = scratch("paths");
        let allowed = root.join("allowed");
        let outside = root.join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(allowed.join("a.txt"), "hi").unwrap();
        std::fs::write(outside.join("secret.txt"), "no").unwrap();
        let al = vec![allowed.to_string_lossy().to_string()];
        let ok = canonical_in(&allowed.join("a.txt").to_string_lossy(), &al).unwrap();
        assert_eq!(ok.size, 2);
        assert!(!ok.is_dir);
        // upper/lower case of the drive and folders does not matter on Windows
        assert!(canonical_in(&allowed.join("a.txt").to_string_lossy().to_uppercase(), &al).is_ok());
        for bad in [
            outside.join("secret.txt").to_string_lossy().to_string(),
            format!("{}\\..\\outside\\secret.txt", allowed.display()),
            format!("{}\\sub\\..\\a.txt", allowed.display()),
            "relative\\a.txt".to_string(),
            "a.txt".to_string(),
            r"\\server\share\a.txt".to_string(),
            r"\\.\C:\Windows\win.ini".to_string(),
            r"\\?\C:\Windows\win.ini".to_string(),
            r"\\?\UNC\server\share\a.txt".to_string(),
            "//server/share/a.txt".to_string(),
            format!("{}:stream", allowed.join("a.txt").display()),
            String::new(),
            r"C:\Windows\win.ini".to_string(),
        ] {
            assert!(canonical_in(&bad, &al).is_err(), "must be refused: {bad}");
        }
        assert!(canonical_in(&allowed.join("missing.txt").to_string_lossy(), &al).is_err());
        assert!(canonical_in(&allowed.to_string_lossy(), &[]).is_err(), "no allowed folder, no access");
        let sibling = root.join("allowed-evil");
        std::fs::create_dir_all(&sibling).unwrap();
        std::fs::write(sibling.join("x.txt"), "x").unwrap();
        assert!(canonical_in(&sibling.join("x.txt").to_string_lossy(), &al).is_err(), "a folder whose name merely starts like the allowed one");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn junction_and_symlink_escapes() {
        let root = scratch("junction");
        let allowed = root.join("allowed");
        let outside = root.join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), "no").unwrap();
        std::fs::write(allowed.join("ok.txt"), "yes").unwrap();
        let junction = allowed.join("jump");
        let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J", &junction.to_string_lossy(), &outside.to_string_lossy()]).output().unwrap();
        assert!(made.status.success(), "mklink /J failed: {}", String::from_utf8_lossy(&made.stdout));
        let al = vec![allowed.to_string_lossy().to_string()];
        assert!(canonical_in(&junction.join("secret.txt").to_string_lossy(), &al).is_err(), "a junction out of the allowed folder");
        assert!(canonical_in(&junction.to_string_lossy(), &al).is_err());
        // a folder listing drops what the junction leads to, and keeps the rest
        let files = mcp_list_files(allowed.to_string_lossy().to_string(), al.clone(), 100).unwrap();
        assert_eq!(files.len(), 1, "{files:?}");
        assert!(files[0].path.to_lowercase().ends_with("ok.txt"));
        // a junction inside the allowed folders to another allowed folder is fine
        let other = root.join("other");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("o.txt"), "o").unwrap();
        let both = vec![allowed.to_string_lossy().to_string(), other.to_string_lossy().to_string()];
        let j2 = allowed.join("toother");
        assert!(std::process::Command::new("cmd").args(["/c", "mklink", "/J", &j2.to_string_lossy(), &other.to_string_lossy()]).output().unwrap().status.success());
        assert!(canonical_in(&j2.join("o.txt").to_string_lossy(), &both).is_ok());
        let _ = std::process::Command::new("cmd").args(["/c", "rmdir", &junction.to_string_lossy()]).output();
        let _ = std::process::Command::new("cmd").args(["/c", "rmdir", &j2.to_string_lossy()]).output();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn the_pipe_belongs_to_the_current_user() {
        let sid = pipe::user_sid().unwrap();
        assert!(sid.starts_with("S-1-5-"), "{sid}");
        assert_eq!(pipe::name().unwrap(), format!(r"\\.\pipe\kit-mcp-{sid}"));
        let sa = pipe::UserOnly::new(&sid).unwrap();
        // the descriptor round-trips to a protected DACL naming only this user
        use windows::Win32::Security::Authorization::{ConvertSecurityDescriptorToStringSecurityDescriptorW, SDDL_REVISION_1};
        use windows::Win32::Security::{DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
        let mut out = windows::core::PWSTR::null();
        unsafe { ConvertSecurityDescriptorToStringSecurityDescriptorW(PSECURITY_DESCRIPTOR(sa.ptr_sd()), SDDL_REVISION_1, DACL_SECURITY_INFORMATION, &mut out, None) }.unwrap();
        let s = unsafe { out.to_string().unwrap() };
        assert!(s.starts_with("D:P"), "{s}");
        assert_eq!(s.matches("(A;").count(), 1, "exactly one ACE: {s}");
        assert!(s.contains(&sid), "{s}");
    }
}
