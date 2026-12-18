//! HTML / web page → PDF using WebView2's own print engine (no browser install needed).
//! A hidden window loads the page; when it has finished loading we call ICoreWebView2_7::PrintToPdf.
//! The hidden window has no capabilities, so a remote page gets no access to Kit's commands.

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
    let label = format!("print-{}", chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0));
    let (load_tx, load_rx) = tokio::sync::oneshot::channel::<()>();
    let load_tx = std::sync::Mutex::new(Some(load_tx));
    let win = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed))
        .visible(false)
        .inner_size(1100.0, 1400.0)
        .on_page_load(move |_w, p| {
            if matches!(p.event(), tauri::webview::PageLoadEvent::Finished) {
                if let Some(tx) = load_tx.lock().unwrap().take() {
                    let _ = tx.send(());
                }
            }
        })
        .build()
        .map_err(|e| format!("Could not open a page renderer: {e}"))?;

    let result = async {
        tokio::time::timeout(Duration::from_secs(60), load_rx)
            .await
            .map_err(|_| "The page took longer than 60 seconds to load.".to_string())?
            .map_err(|_| "The page could not be loaded.".to_string())?;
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
