//! HTML / web page → PDF using WebView2's own print engine (no browser install needed).
//! A hidden, incognito window loads the page; when the navigation has completed successfully we call
//! ICoreWebView2_7::PrintToPdf. A failed navigation (offline, DNS, TLS, HTTP 4xx/5xx) is reported as an
//! error instead of printing WebView2's error page. The hidden window has no capabilities, so a remote
//! page gets no access to Kit's commands, and `incognito` keeps its cookies/cache out of Kit's profile.

use std::time::Duration;
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};

#[derive(serde::Deserialize)]
pub struct PrintOpts {
    /// "a4" | "letter"
    pub paper: String,
    pub landscape: bool,
    pub backgrounds: bool,
    /// margin in inches
    pub margin: f64,
    /// extra wait after load for late content (ms)
    pub wait_ms: u64,
}

#[tauri::command]
pub async fn html_to_pdf(app: AppHandle, url: String, out: String, opts: PrintOpts) -> Result<(), String> {
    let parsed: tauri::Url = if url.starts_with("http://") || url.starts_with("https://") {
        url.parse().map_err(|e| format!("Invalid address: {e}"))?
    } else {
        tauri::Url::from_file_path(&url).map_err(|_| format!("Invalid file path: {url}"))?
    };
    if let Some(dir) = std::path::Path::new(&out).parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Could not create the output folder: {e}"))?;
    }
    let label = format!("print-{}", chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0));
    let (load_tx, load_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    // The window starts on a blank page so the navigation handler is attached before the real load starts.
    let blank: tauri::Url = "about:blank".parse().map_err(|_| "Internal error".to_string())?;
    let win = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(blank))
        .visible(false)
        .incognito(true)
        .inner_size(1100.0, 1400.0)
        .build()
        .map_err(|e| format!("Could not open a page renderer: {e}"))?;

    let result = async {
        let target = parsed.to_string();
        win.with_webview(move |wv| {
            #[cfg(windows)]
            unsafe {
                start_navigation(wv, &target, load_tx);
            }
            #[cfg(not(windows))]
            {
                let _ = (wv, target, load_tx);
            }
        })
        .map_err(|e| e.to_string())?;
        tokio::time::timeout(Duration::from_secs(60), load_rx)
            .await
            .map_err(|_| "The page took longer than 60 seconds to load.".to_string())?
            .map_err(|_| "The page could not be loaded.".to_string())??;
        tokio::time::sleep(Duration::from_millis(opts.wait_ms.min(15000))).await;
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let out2 = out.clone();
        win.with_webview(move |wv| {
            #[cfg(windows)]
            unsafe {
                if let Err(e) = start_print(wv, &out2, &opts, tx) {
                    eprintln!("print failed: {e}");
                }
            }
        })
        .map_err(|e| e.to_string())?;
        tokio::time::timeout(Duration::from_secs(120), rx)
            .await
            .map_err(|_| "Printing took too long.".to_string())?
            .map_err(|_| "Printing was interrupted.".to_string())?
    }
    .await;
    let _ = win.destroy();
    result?;
    if !std::path::Path::new(&out).exists() {
        return Err("The PDF was not created.".into());
    }
    Ok(())
}

/// Human-readable reason for a failed top-level navigation.
#[cfg(windows)]
fn web_error_text(s: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS) -> &'static str {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    match s {
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => "The address could not be found (are you online?).",
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE | COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => {
            "The page could not be reached (are you online?)."
        }
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => "The server did not answer in time.",
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS => "The site's security certificate is not valid.",
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => "The connection was interrupted.",
        _ => "The page could not be loaded.",
    }
}

/// Attach a NavigationCompleted handler (success / HTTP status → `tx`) and then navigate to `url`.
#[cfg(windows)]
unsafe fn start_navigation(wv: tauri::webview::PlatformWebview, url: &str, tx: tokio::sync::oneshot::Sender<Result<(), String>>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::NavigationCompletedEventHandler;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows_core::{Interface, BOOL, HSTRING, PWSTR};

    let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    let fail = |tx: &std::sync::Mutex<Option<tokio::sync::oneshot::Sender<Result<(), String>>>>, msg: String| {
        if let Some(t) = tx.lock().unwrap().take() {
            let _ = t.send(Err(msg));
        }
    };
    let core = match wv.controller().CoreWebView2() {
        Ok(c) => c,
        Err(e) => return fail(&tx, e.message().to_string()),
    };
    let tx2 = tx.clone();
    let core2 = core.clone();
    let handler = NavigationCompletedEventHandler::create(Box::new(move |_sender, args| {
        let Some(args) = args else { return Ok(()) };
        let mut ok = BOOL(0);
        args.IsSuccess(&mut ok)?;
        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
        args.WebErrorStatus(&mut status)?;
        let mut src = PWSTR::null();
        let source = if core2.Source(&mut src).is_ok() && !src.is_null() {
            let s = src.to_string().unwrap_or_default();
            CoTaskMemFree(Some(src.0 as _));
            s
        } else {
            String::new()
        };
        let result = if ok.as_bool() {
            if source.starts_with("about:blank") {
                return Ok(()); // the initial blank page, not our target
            }
            let mut code = 0i32;
            if let Ok(a2) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                let _ = a2.HttpStatusCode(&mut code);
            }
            if code >= 400 { Err(format!("The server answered with HTTP error {code}.")) } else { Ok(()) }
        } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
            return Ok(()); // superseded by our own Navigate
        } else {
            Err(web_error_text(status).to_string())
        };
        if let Some(t) = tx2.lock().unwrap().take() {
            let _ = t.send(result);
        }
        Ok(())
    }));
    let mut token = 0i64;
    if let Err(e) = core.add_NavigationCompleted(&handler, &mut token) {
        return fail(&tx, e.message().to_string());
    }
    if let Err(e) = core.Navigate(&HSTRING::from(url)) {
        fail(&tx, e.message().to_string());
    }
}

#[cfg(windows)]
unsafe fn start_print(
    wv: tauri::webview::PlatformWebview,
    out: &str,
    o: &PrintOpts,
    tx: tokio::sync::oneshot::Sender<Result<(), String>>,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::PrintToPdfCompletedHandler;
    use windows_core::{Interface, HSTRING};

    let core = wv.controller().CoreWebView2()?;
    let core7: ICoreWebView2_7 = core.cast()?;
    let env6: ICoreWebView2Environment6 = core.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
    let s = env6.CreatePrintSettings()?;
    let (w, h) = if o.paper == "letter" { (8.5, 11.0) } else { (8.27, 11.69) };
    s.SetPageWidth(w)?;
    s.SetPageHeight(h)?;
    s.SetOrientation(if o.landscape { COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE } else { COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT })?;
    s.SetMarginTop(o.margin)?;
    s.SetMarginBottom(o.margin)?;
    s.SetMarginLeft(o.margin)?;
    s.SetMarginRight(o.margin)?;
    s.SetShouldPrintBackgrounds(o.backgrounds.into())?;
    s.SetShouldPrintHeaderAndFooter(false.into())?;
    let tx = std::sync::Mutex::new(Some(tx));
    let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
        let r = match hr {
            Ok(()) if ok => Ok(()),
            Ok(()) => Err("WebView2 could not print this page.".to_string()),
            Err(e) => Err(e.message().to_string()),
        };
        if let Some(t) = tx.lock().unwrap().take() {
            let _ = t.send(r);
        }
        Ok(())
    }));
    core7.PrintToPdf(&HSTRING::from(out), &s, &handler)
}
