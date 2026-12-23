//! Loopback listener for browser sign-in (Phase 6C).
//!
//! Kit opens the provider's authorization page in the default browser; the provider redirects to
//! `http://127.0.0.1:<port>/callback?code=…&state=…`. This module owns that one-shot listener:
//! `oauth_bind` opens it (127.0.0.1 only, free port unless a test asks for one), `oauth_wait` accepts the callback,
//! checks `state`, answers the browser with a plain "you can close this tab" page and closes the listener.
//! The authorization code is returned to the app; the token exchange itself happens in `ai::ai_oauth_post`, so the
//! resulting key goes straight into Windows Credential Manager and never reaches the webview.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;

struct Slot {
    listener: Option<TcpListener>,
    cancel: Arc<Notify>,
}

#[derive(Default)]
pub struct Oauth {
    slots: Mutex<HashMap<String, Slot>>,
}

async fn bind(port: Option<u16>) -> Result<TcpListener, String> {
    TcpListener::bind(("127.0.0.1", port.unwrap_or(0))).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::AddrInUse {
            format!("portbusy: Port {} is already in use, so Kit cannot listen for the sign-in. Close the program that uses it and try again.", port.unwrap_or(0))
        } else {
            format!("network: Kit could not open the local sign-in listener ({e}).")
        }
    })
}

/// Open the one-shot listener for sign-in `id`; returns the port to put into the redirect address.
#[tauri::command]
pub async fn oauth_bind(state: State<'_, Arc<Oauth>>, id: String, port: Option<u16>) -> Result<u16, String> {
    let l = bind(port).await?;
    let p = l.local_addr().map_err(|e| format!("network: {e}"))?.port();
    state.slots.lock().unwrap().insert(id, Slot { listener: Some(l), cancel: Arc::new(Notify::new()) });
    Ok(p)
}

/// Wait for the callback of sign-in `id`; the listener is closed when this returns, whatever the outcome.
/// Errors are `code: message` with the codes `denied`, `state`, `timeout`, `cancelled`, `protocol`, `network`.
#[tauri::command]
pub async fn oauth_wait(state: State<'_, Arc<Oauth>>, id: String, expected_state: String, timeout_ms: u64) -> Result<String, String> {
    let (listener, cancel) = {
        let mut s = state.slots.lock().unwrap();
        let slot = s.get_mut(&id).ok_or("protocol: No sign-in is waiting.")?;
        (slot.listener.take().ok_or("protocol: This sign-in is already waiting.")?, slot.cancel.clone())
    };
    let r = wait_callback(listener, &cancel, &expected_state, Duration::from_millis(timeout_ms.clamp(200, 600_000))).await;
    state.slots.lock().unwrap().remove(&id);
    r
}

/// Stop waiting (the user pressed Cancel): the listener closes at once.
#[tauri::command]
pub fn oauth_cancel(state: State<'_, Arc<Oauth>>, id: String) {
    let mut s = state.slots.lock().unwrap();
    if let Some(slot) = s.get_mut(&id) {
        slot.listener = None; // closes a listener nobody waits on yet
        slot.cancel.notify_one();
    }
}

fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() => {
                if let Some(v) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    out.push(v);
                    i += 2;
                } else {
                    out.push(b'%');
                }
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn query(q: &str) -> HashMap<String, String> {
    q.split('&').filter(|p| !p.is_empty()).map(|p| match p.split_once('=') {
        Some((k, v)) => (pct_decode(k), pct_decode(v)),
        None => (pct_decode(p), String::new()),
    }).collect()
}

async fn read_head(sock: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let read = async {
        while buf.len() < 16 * 1024 && !buf.windows(4).any(|w| w == b"\r\n\r\n") {
            match sock.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(5), read).await.ok()?;
    Some(String::from_utf8_lossy(&buf).to_string())
}

async fn respond(sock: &mut TcpStream, status: &str, title: &str, text: &str) {
    let html = format!("<!doctype html><html><head><meta charset=\"utf-8\"><title>Kit</title></head><body style=\"font-family:system-ui,sans-serif;background:#16161a;color:#eee;display:grid;place-items:center;height:100vh;margin:0\"><div style=\"text-align:center\"><h2>{title}</h2><p>{text}</p></div></body></html>");
    let msg = format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{html}", html.len());
    let _ = sock.write_all(msg.as_bytes()).await;
    let _ = sock.shutdown().await;
}

async fn wait_callback(listener: TcpListener, cancel: &Arc<Notify>, expected_state: &str, timeout: Duration) -> Result<String, String> {
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    loop {
        let (mut sock, _) = tokio::select! {
            r = listener.accept() => r.map_err(|e| format!("network: {e}"))?,
            _ = &mut deadline => return Err("timeout: The sign-in was not finished in time. Try again.".into()),
            _ = cancel.notified() => return Err("cancelled: Cancelled.".into()),
        };
        let Some(head) = read_head(&mut sock).await else { continue };
        let line = head.lines().next().unwrap_or("");
        let mut parts = line.split(' ');
        let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let (path, q) = target.split_once('?').unwrap_or((target, ""));
        if method != "GET" || path != "/callback" {
            respond(&mut sock, "404 Not Found", "Not found", "").await;
            continue;
        }
        let q = query(q);
        if let Some(e) = q.get("error") {
            respond(&mut sock, "200 OK", "Sign-in cancelled", "You can close this tab and return to Kit.").await;
            let why = q.get("error_description").filter(|d| !d.is_empty()).unwrap_or(e);
            return Err(format!("denied: The sign-in was not allowed ({}).", why.chars().take(120).collect::<String>()));
        }
        if q.get("state").map(String::as_str) != Some(expected_state) {
            respond(&mut sock, "400 Bad Request", "Sign-in failed", "This answer does not belong to the sign-in Kit started. Close this tab and try again from Kit.").await;
            return Err("state: The sign-in answer did not match the request Kit started, so it was ignored.".into());
        }
        let Some(code) = q.get("code").filter(|c| !c.is_empty()) else {
            respond(&mut sock, "400 Bad Request", "Sign-in failed", "The answer had no code. Close this tab and try again from Kit.").await;
            return Err("protocol: The provider's answer had no authorization code.".into());
        };
        respond(&mut sock, "200 OK", "Signed in", "You can close this tab and return to Kit.").await;
        return Ok(code.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One GET to `127.0.0.1:port`, returns the whole answer.
    async fn get(port: u16, target: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).await.unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }

    async fn start(state: &'static str, ms: u64) -> (u16, Arc<Notify>, tokio::task::JoinHandle<Result<String, String>>) {
        let l = bind(None).await.unwrap();
        let port = l.local_addr().unwrap().port();
        let cancel = Arc::new(Notify::new());
        let c = cancel.clone();
        (port, cancel, tokio::spawn(async move { wait_callback(l, &c, state, Duration::from_millis(ms)).await }))
    }

    #[tokio::test]
    async fn good_flow_returns_code_and_closes() {
        let (port, _c, h) = start("st-1", 5000).await;
        assert!(get(port, "/favicon.ico").await.starts_with("HTTP/1.1 404"), "other paths are ignored");
        let page = get(port, "/callback?code=a%2Fb+c&state=st-1").await;
        assert!(page.starts_with("HTTP/1.1 200") && page.contains("close this tab"));
        assert_eq!(h.await.unwrap().unwrap(), "a/b c");
        assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err(), "listener is closed after the callback");
    }

    #[tokio::test]
    async fn wrong_state_is_refused() {
        let (port, _c, h) = start("st-2", 5000).await;
        assert!(get(port, "/callback?code=x&state=evil").await.starts_with("HTTP/1.1 400"));
        assert!(h.await.unwrap().unwrap_err().starts_with("state:"));
        let (port, _c, h) = start("st-2", 5000).await;
        get(port, "/callback?code=x").await;
        assert!(h.await.unwrap().unwrap_err().starts_with("state:"), "missing state");
    }

    #[tokio::test]
    async fn denied_by_the_user() {
        let (port, _c, h) = start("st-3", 5000).await;
        get(port, "/callback?error=access_denied&error_description=User+said+no").await;
        let e = h.await.unwrap().unwrap_err();
        assert!(e.starts_with("denied:") && e.contains("User said no"), "{e}");
    }

    #[tokio::test]
    async fn times_out_and_cancels() {
        let (port, _c, h) = start("st-4", 300).await;
        assert!(h.await.unwrap().unwrap_err().starts_with("timeout:"));
        assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err(), "listener is closed after the timeout");
        let (_p, c, h) = start("st-4", 5000).await;
        c.notify_one();
        assert!(h.await.unwrap().unwrap_err().starts_with("cancelled:"));
    }

    #[tokio::test]
    async fn port_in_use_is_reported() {
        let l = bind(None).await.unwrap();
        let port = l.local_addr().unwrap().port();
        assert!(l.local_addr().unwrap().ip().is_loopback());
        let e = bind(Some(port)).await.unwrap_err();
        assert!(e.starts_with("portbusy:"), "{e}");
    }

    /// `%aé` once sliced through a multi-byte character and panicked, which killed the sign-in wait.
    #[test]
    fn decoding_never_panics_on_multibyte_text() {
        assert_eq!(pct_decode("%aé"), "%aé");
        assert_eq!(pct_decode("%é1"), "%é1");
        assert_eq!(pct_decode("x=%日本"), "x=%日本");
        assert_eq!(pct_decode("%e2%82%ac%é"), "€%é");
    }

    #[test]
    fn decodes_queries() {
        let q = query("code=a%2Fb&state=x+y&flag&bad=%zz&end=%4");
        assert_eq!(q["code"], "a/b");
        assert_eq!(q["state"], "x y");
        assert_eq!(q["flag"], "");
        assert_eq!(q["bad"], "%zz");
        assert_eq!(q["end"], "%4");
    }
}
