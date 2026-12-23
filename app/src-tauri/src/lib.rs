//! Kit backend: spawns the bundled open-source engines (ffmpeg, ffprobe, yt-dlp, qpdf),
//! exposes file I/O for the web UI, and implements a few native operations
//! (OCR via Windows.Media.Ocr, lossless metadata stripping, PNG optimisation, hashing).

mod fsops;
mod printpdf;
mod native;
mod extra;
mod pdfimg;
mod exiftool;
mod songid;
mod storage;
mod netspeed;
mod clipboard;
mod system;
mod hotkey;
mod encoders;
// Phase 4C
mod crypto;
mod currency;
mod audioviz;
mod ports;
mod hostsfile;
mod envvars;
mod sysinfo;
// Phase 4D
mod ai;
mod mcp;
mod oauth;
mod paths;
mod tts;
mod ocrwords;
// Phase 5C
mod engines;

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncRead, BufReader};
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Programs the UI is allowed to launch. Everything else is rejected.
const ALLOWED: &[&str] = &["ffmpeg", "ffprobe", "yt-dlp", "qpdf", "soffice", "7z"];

#[derive(Default)]
struct Procs {
    pids: Mutex<HashMap<String, u32>>,
    cancelled: Mutex<HashMap<String, bool>>,
    /// process id → program name, so an engine is never switched while one of its programs runs
    programs: Mutex<HashMap<String, String>>,
    /// stdin of processes started with `stdin: true` (recordings stop gracefully by writing "q")
    stdins: tokio::sync::Mutex<HashMap<String, tokio::process::ChildStdin>>,
}

struct Awake(Arc<AtomicBool>);

#[derive(Serialize, Clone)]
struct ProcLine {
    id: String,
    stream: &'static str,
    line: String,
}

#[derive(Serialize)]
struct ProcResult {
    code: i32,
    cancelled: bool,
    stdout: String,
    stderr: String,
}

/// Strip the Windows verbatim prefix (`\\?\C:\…`) that resource paths carry in release builds;
/// some tools (yt-dlp's --ffmpeg-location, cmd) don't accept it.
fn plain_path(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if !rest.starts_with("UNC\\") {
            return PathBuf::from(rest);
        }
    }
    p
}

fn bin_dir(app: &AppHandle) -> PathBuf {
    if let Ok(res) = app.path().resource_dir() {
        let p = plain_path(res.join("bin"));
        if p.join("ffmpeg.exe").exists() {
            return p;
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("bin")
}

fn soffice_path() -> Option<PathBuf> {
    for base in [r"C:\Program Files\LibreOffice", r"C:\Program Files (x86)\LibreOffice"] {
        let p = Path::new(base).join("program").join("soffice.exe");
        if p.exists() {
            return Some(p);
        }
    }
    None
}

fn resolve_program(app: &AppHandle, program: &str) -> Result<PathBuf, String> {
    if !ALLOWED.contains(&program) {
        return Err(format!("program not allowed: {program}"));
    }
    if program == "soffice" {
        return soffice_path().ok_or_else(|| "LibreOffice was not found".into());
    }
    let p = engines::program_dir(app, program).join(format!("{program}.exe"));
    if p.exists() {
        Ok(p)
    } else {
        Err(format!("{program} is missing from {}", p.display()))
    }
}

fn base_command(path: &Path) -> Command {
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.env("PYTHONIOENCODING", "utf-8");
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.kill_on_drop(true);
    cmd
}

async fn pump<R: AsyncRead + Unpin>(
    reader: R,
    app: AppHandle,
    id: String,
    stream: &'static str,
    keep: usize,
) -> String {
    // Lines are split on \n and \r so carriage-return progress output arrives live.
    let mut buf = BufReader::new(reader);
    let mut kept: Vec<String> = Vec::new();
    let mut raw = Vec::new();
    loop {
        raw.clear();
        let mut byte = [0u8; 1];
        let mut got_any = false;
        loop {
            match tokio::io::AsyncReadExt::read(&mut buf, &mut byte).await {
                Ok(0) => break,
                Ok(_) => {
                    got_any = true;
                    if byte[0] == b'\n' || byte[0] == b'\r' {
                        break;
                    }
                    raw.push(byte[0]);
                }
                Err(_) => break,
            }
        }
        if !got_any {
            break;
        }
        if raw.is_empty() {
            continue;
        }
        let line = String::from_utf8_lossy(&raw).to_string();
        let _ = app.emit("proc-line", ProcLine { id: id.clone(), stream, line: line.clone() });
        kept.push(line);
        if kept.len() > keep {
            kept.remove(0);
        }
    }
    kept.join("\n")
}

/// Run an allowed program, streaming every output line to the UI as `proc-line` events.
#[tauri::command]
async fn run_process(
    app: AppHandle,
    procs: State<'_, Arc<Procs>>,
    id: String,
    program: String,
    args: Vec<String>,
    cwd: Option<String>,
    keep_lines: Option<usize>,
    stdin: Option<bool>,
) -> Result<ProcResult, String> {
    let path = resolve_program(&app, &program)?;
    let mut cmd = base_command(&path);
    cmd.args(&args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    if stdin == Some(true) {
        cmd.stdin(Stdio::piped());
    }
    let mut child = cmd.spawn().map_err(|e| format!("could not start {program}: {e}"))?;
    if let Some(si) = child.stdin.take() {
        procs.stdins.lock().await.insert(id.clone(), si);
    }
    let pid = child.id().unwrap_or(0);
    procs.pids.lock().unwrap().insert(id.clone(), pid);
    procs.programs.lock().unwrap().insert(id.clone(), program.clone());
    let keep = keep_lines.unwrap_or(60);
    let out = tokio::spawn(pump(child.stdout.take().unwrap(), app.clone(), id.clone(), "out", keep));
    let err = tokio::spawn(pump(child.stderr.take().unwrap(), app.clone(), id.clone(), "err", keep));
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stdout = out.await.unwrap_or_default();
    let stderr = err.await.unwrap_or_default();
    // `pids` is always locked before `cancelled`, so cancel_process can't leave a stale cancelled flag.
    let cancelled = {
        let mut pids = procs.pids.lock().unwrap();
        pids.remove(&id);
        procs.programs.lock().unwrap().remove(&id);
        procs.cancelled.lock().unwrap().remove(&id).unwrap_or(false)
    };
    procs.stdins.lock().await.remove(&id);
    Ok(ProcResult { code: status.code().unwrap_or(-1), cancelled, stdout, stderr })
}

/// Audio input devices ffmpeg can record from (DirectShow names).
#[tauri::command]
async fn list_capture_devices(app: AppHandle) -> Result<Vec<String>, String> {
    let path = resolve_program(&app, "ffmpeg")?;
    let mut cmd = base_command(&path);
    cmd.args(["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"]);
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stderr);
    let mut devs = Vec::new();
    for line in text.lines() {
        // [dshow @ 000001] "Mikrofon (Realtek(R) Audio)" (audio)
        if line.contains("(audio)") {
            if let (Some(a), Some(b)) = (line.find('"'), line.rfind('"')) {
                if b > a {
                    devs.push(line[a + 1..b].to_string());
                }
            }
        }
    }
    Ok(devs)
}

/// Write to the stdin of a process started with `stdin: true` (e.g. "q" stops an ffmpeg recording cleanly).
#[tauri::command]
async fn proc_write(procs: State<'_, Arc<Procs>>, id: String, data: String) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let mut map = procs.stdins.lock().await;
    let si = map.get_mut(&id).ok_or("process is not running")?;
    si.write_all(data.as_bytes()).await.map_err(|e| e.to_string())?;
    si.flush().await.map_err(|e| e.to_string())
}

/// Run a short command and capture all output (used for ffprobe, versions, ...).
#[tauri::command]
async fn run_capture(app: AppHandle, program: String, args: Vec<String>) -> Result<ProcResult, String> {
    let path = resolve_program(&app, &program)?;
    let mut cmd = base_command(&path);
    cmd.args(&args);
    let out = cmd.output().await.map_err(|e| format!("could not start {program}: {e}"))?;
    Ok(ProcResult {
        code: out.status.code().unwrap_or(-1),
        cancelled: false,
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    })
}

/// Kill a running process and its children (yt-dlp spawns ffmpeg).
#[tauri::command]
async fn cancel_process(procs: State<'_, Arc<Procs>>, id: String) -> Result<(), String> {
    let pids = procs.pids.lock().unwrap();
    let pid = pids.get(&id).copied();
    if let Some(pid) = pid {
        procs.cancelled.lock().unwrap().insert(id, true); // while pids is held: the flag belongs to the running process
        drop(pids);
        let mut cmd = std::process::Command::new("taskkill");
        cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let _ = cmd.output();
    }
    Ok(())
}

#[derive(Serialize)]
struct FileEntry {
    path: String,
    name: String,
    size: u64,
}

/// Junctions, mount points and symlinks: never descend into them when expanding dropped folders.
fn is_link_like(p: &Path) -> bool {
    let Ok(m) = std::fs::symlink_metadata(p) else { return true };
    if m.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return m.file_attributes() & 0x400 != 0; // FILE_ATTRIBUTE_REPARSE_POINT
    }
    #[cfg(not(windows))]
    false
}

fn walk(p: &Path, out: &mut Vec<FileEntry>, depth: usize) {
    if is_link_like(p) {
        return;
    }
    if p.is_dir() {
        if depth > 8 {
            return;
        }
        if let Ok(rd) = std::fs::read_dir(p) {
            let mut entries: Vec<_> = rd.flatten().map(|e| e.path()).collect();
            entries.sort();
            for e in entries {
                walk(&e, out, depth + 1);
            }
        }
    } else if let Ok(meta) = std::fs::metadata(p) {
        out.push(FileEntry {
            path: p.to_string_lossy().to_string(),
            name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            size: meta.len(),
        });
    }
}

/// Stat dropped/picked paths; folders are expanded recursively.
#[tauri::command]
async fn expand_paths(paths: Vec<String>) -> Vec<FileEntry> {
    tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        for p in paths {
            walk(Path::new(&p), &mut out, 0);
        }
        out
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn read_file(path: String) -> Result<tauri::ipc::Response, String> {
    tokio::task::spawn_blocking(move || std::fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| format!("{path}: {e}")))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_text(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || std::fs::read(&path).map(|b| String::from_utf8_lossy(&b).to_string()).map_err(|e| format!("{path}: {e}")))
        .await
        .map_err(|e| e.to_string())?
}

/// Raw-body write: the bytes are the request body, the target path is the `path` header (URI-encoded).
#[tauri::command(async)]
fn write_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing path header")?;
    let path = percent_decode(path);
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw body".into());
    };
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, bytes).map_err(|e| format!("{path}: {e}"))
}

fn percent_decode(s: &str) -> String {
    let hex = |c: u8| -> Option<u8> {
        match c {
            b'0'..=b'9' => Some(c - b'0'),
            b'a'..=b'f' => Some(c - b'a' + 10),
            b'A'..=b'F' => Some(c - b'A' + 10),
            _ => None,
        }
    };
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[tauri::command(async)]
fn write_text(path: String, text: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, text).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command(async)]
fn make_dir(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
async fn file_size(path: String) -> u64 {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        if p.is_dir() {
            let mut v = Vec::new();
            walk(p, &mut v, 0);
            return v.iter().map(|e| e.size).sum();
        }
        std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
    })
    .await
    .unwrap_or(0)
}

#[tauri::command]
async fn remove_file(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || remove_file_sync(&path)).await.map_err(|e| e.to_string())?
}

fn remove_file_sync(path: &str) -> Result<(), String> {
    // Files: our own temp files and intermediate results. Folders: only inside our temp folder
    // (LibreOffice profiles, scratch dirs), never anywhere else.
    let p = Path::new(path);
    if p.is_dir() {
        use std::path::Component;
        let tmp = std::env::temp_dir().join("kit-tools");
        // Reject traversal components so a lexical prefix match can never escape the temp folder.
        let has_parent = p.components().any(|c| matches!(c, Component::ParentDir));
        if !has_parent && p.starts_with(&tmp) && p != tmp {
            let _ = std::fs::remove_dir_all(p);
        }
        return Ok(());
    }
    let _ = std::fs::remove_file(p);
    Ok(())
}

#[tauri::command(async)]
fn temp_dir() -> Result<String, String> {
    let d = std::env::temp_dir().join("kit-tools");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.to_string_lossy().to_string())
}

#[tauri::command]
fn default_output_root() -> String {
    dirs::download_dir()
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join("Downloads"))
        .join("Kit")
        .to_string_lossy()
        .to_string()
}

/// Create (if needed) today's dated output folder below `root`.
#[tauri::command(async)]
fn make_output_dir(root: String) -> Result<String, String> {
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let d = Path::new(&root).join(day);
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d.to_string_lossy().to_string())
}

/// Return a path inside `dir` named `name` that does not exist yet ("name (2).ext", ...).
#[tauri::command(async)]
fn unique_path(dir: String, name: String) -> String {
    let dir = Path::new(&dir);
    let candidate = dir.join(&name);
    if !candidate.exists() {
        return candidate.to_string_lossy().to_string();
    }
    let p = Path::new(&name);
    let mut stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let mut ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    // keep double extensions together: "x.tar.gz" -> "x (2).tar.gz"
    if stem.to_lowercase().ends_with(".tar") {
        ext = format!(".tar{ext}");
        stem.truncate(stem.len() - 4);
    }
    for i in 2..10000 {
        let c = dir.join(format!("{stem} ({i}){ext}"));
        if !c.exists() {
            return c.to_string_lossy().to_string();
        }
    }
    candidate.to_string_lossy().to_string()
}

/// Show a file selected in Explorer (or open a folder). Uses the shell API directly so names with
/// spaces, commas, brackets or `&` work; `explorer /select,<path>` breaks on those.
#[tauri::command(async)]
fn reveal(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("{path} no longer exists"));
    }
    std::thread::spawn(move || native::reveal_in_explorer(&p))
        .join()
        .map_err(|_| "Explorer could not be opened".to_string())?
}

/// Open a file or folder with its default program (ShellExecute, no cmd.exe quoting issues).
#[tauri::command(async)]
fn open_path(path: String) -> Result<(), String> {
    if !Path::new(&path).exists() {
        return Err(format!("{path} no longer exists"));
    }
    native::shell_open(&path)
}

#[tauri::command]
fn keep_awake(state: State<'_, Awake>, on: bool) {
    state.0.store(on, Ordering::SeqCst);
}

#[derive(Serialize)]
struct Engines {
    bin_dir: String,
    /// folder of the FFmpeg that runs now (the updated copy, else the bundled one): yt-dlp needs it for --ffmpeg-location
    ffmpeg_dir: String,
    soffice: Option<String>,
}

#[tauri::command]
fn engines(app: AppHandle) -> Engines {
    Engines {
        bin_dir: bin_dir(&app).to_string_lossy().to_string(),
        ffmpeg_dir: engines::engine_dir(&app, "ffmpeg").to_string_lossy().to_string(),
        soffice: soffice_path().map(|p| p.to_string_lossy().to_string()),
    }
}

#[tauri::command]
async fn ocr_image(path: String, lang: Option<String>) -> Result<native::OcrResult, String> {
    tokio::task::spawn_blocking(move || native::ocr(&path, lang.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn ocr_languages() -> Vec<native::OcrLang> {
    native::ocr_languages()
}

#[tauri::command]
fn ocr_max_dimension() -> u32 {
    native::ocr_max_dimension()
}

#[tauri::command]
async fn strip_metadata(input: String, output: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || native::strip_metadata(&input, &output))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn optimize_png(input: String, output: String, level: u8, strip: bool) -> Result<(), String> {
    tokio::task::spawn_blocking(move || native::optimize_png(&input, &output, level, strip))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn hash_file(app: AppHandle, id: String, path: String, algos: Vec<String>) -> Result<HashMap<String, String>, String> {
    tokio::task::spawn_blocking(move || native::hash_file(&app, &id, &path, &algos))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn compress_pdf_images(input: String, output: String, quality: u8, max_dim: u32) -> Result<pdfimg::PdfImageStats, String> {
    tokio::task::spawn_blocking(move || pdfimg::compress_pdf_images(&input, &output, quality, max_dim))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn extract_pdf_images(input: String, out_dir: String, min_size: u32) -> Result<pdfimg::ExtractStats, String> {
    tokio::task::spawn_blocking(move || pdfimg::extract_pdf_images(&input, &out_dir, min_size))
        .await
        .map_err(|e| e.to_string())?
}

/// True when the first-run setup must not open by itself (tests and the release smoke run start Kit with `KIT_NO_SETUP=1`).
#[tauri::command]
fn setup_suppressed() -> bool {
    std::env::var("KIT_NO_SETUP").is_ok_and(|v| !v.is_empty() && v != "0")
}

pub fn run() {
    paths::init();
    native::ensure_webview2();
    native::announce_running();
    let awake = Arc::new(AtomicBool::new(false));
    {
        // Keep-awake ticker: while a job runs, tell Windows the system is in use.
        let flag = awake.clone();
        std::thread::spawn(move || loop {
            if flag.load(Ordering::SeqCst) {
                native::poke_awake();
            }
            std::thread::sleep(std::time::Duration::from_secs(20));
        });
    }

    system::spawn_keepawake_ticker();
    system::recover_presentation();
    clipboard::spawn_watcher();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let hk = hotkey::spawn(app.handle().clone());
            app.manage(hk);
            // `kit-mcp.exe` starts Kit with --background when an AI agent calls and Kit is not running: out of the way, not in the face
            if std::env::args().any(|a| a == "--background") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.minimize();
                }
            }
            Ok(())
        })
        .manage(Arc::new(Procs::default()))
        .manage(Awake(awake))
        .manage(Arc::new(songid::SongId::default()))
        .manage(Arc::new(netspeed::NetSpeed::default()))
        .manage(Arc::new(ai::Ai::default()))
        .manage(Arc::new(oauth::Oauth::default()))
        .manage(Arc::new(mcp::Mcp::default()))
        .manage(Arc::new(engines::Engines::default()))
        .invoke_handler(tauri::generate_handler![
            run_process,
            run_capture,
            cancel_process,
            expand_paths,
            read_file,
            read_text,
            write_file,
            write_text,
            file_size,
            make_dir,
            remove_file,
            temp_dir,
            default_output_root,
            make_output_dir,
            unique_path,
            reveal,
            open_path,
            keep_awake,
            engines,
            ocr_image,
            ocr_languages,
            ocr_max_dimension,
            strip_metadata,
            ocrwords::ocr_words_image,
            optimize_png,
            hash_file,
            compress_pdf_images,
            fsops::move_path,
            fsops::path_exists,
            fsops::list_dir,
            fsops::recycle,
            fsops::recycle_bin_enabled,
            proc_write,
            printpdf::html_to_pdf,
            list_capture_devices,
            extract_pdf_images,
            extra::read_head,
            extra::split_file,
            extra::join_files,
            exiftool::exiftool_run,
            songid::songid_analyze,
            songid::songid_sample,
            songid::songid_recognize,
            songid::songid_lookup,
            songid::songid_open,
            songid::songid_cancel,
            engines::engine_list,
            engines::engine_http,
            engines::engine_install,
            engines::engine_activate,
            engines::engine_rollback,
            engines::engine_cancel,
            engines::engine_cleanup,
            engines::engines_root_path,
            ai::ai_cancel,
            ai::ai_open,
            ai::ai_form,
            ai::ai_fetch_file,
            ai::ai_exec,
            ai::ai_set_servers,
            ai::ai_http,
            paths::data_info,
            mcp::mcp_start,
            mcp::mcp_stop,
            mcp::mcp_send,
            mcp::mcp_token,
            mcp::mcp_canonical,
            mcp::mcp_list_files,
            mcp::mcp_exe_path,
            mcp::mcp_focus,
            ai::ai_oauth_post,
            oauth::oauth_bind,
            oauth::oauth_wait,
            oauth::oauth_cancel,
            ai::ai_key_set,
            ai::ai_key_has,
            ai::ai_key_hint,
            setup_suppressed,
            ai::ai_key_delete,
            ai::ai_models_list,
            ai::ai_models_root,
            ai::ai_model_download,
            ai::ai_model_cancel,
            ai::ai_model_delete,
            tts::tts_win_voices,
            tts::tts_win_synth,
            tts::tts_cancel,
            storage::storage_scan,
            storage::storage_cancel,
            storage::dir_size,
            storage::disk_list,
            storage::disk_speed_test,
            storage::disk_speed_cancel,
            netspeed::netspeed_ping,
            netspeed::netspeed_download,
            netspeed::netspeed_upload,
            netspeed::netspeed_cancel,
            clipboard::clipboard_enable,
            clipboard::clipboard_status,
            clipboard::clipboard_list,
            clipboard::clipboard_copy,
            clipboard::clipboard_copy_text,
            clipboard::clipboard_copy_secret,
            clipboard::clipboard_image,
            clipboard::clipboard_pin,
            clipboard::clipboard_delete,
            clipboard::clipboard_clear,
            system::keep_awake_set,
            system::keep_awake_status,
            system::presentation_set,
            system::presentation_status,
            system::keyboard_lock_start,
            system::keyboard_lock_stop,
            system::keyboard_lock_status,
            system::pixel_test_open,
            system::pixel_test_close,
            system::wifi_profiles,
            system::tweaks_list,
            system::tweaks_set,
            system::tweaks_undo,
            system::explorer_restart,
            system::desktop_icons_show,
            system::mouse_get,
            system::mouse_set,
            system::monitors_list,
            system::monitor_set,
            system::zone_list,
            system::zone_unblock,
            system::eject_list,
            system::eject_drive,
            system::installed_apps,
            system::uninstall_launch,
            system::leftover_folders,
            system::startup_list,
            system::startup_set,
            hotkey::hotkey_set,
            encoders::video_encoders,
            // Phase 4C: shared elevation helpers
            system::is_elevated,
            system::restart_as_admin,
            // 4C-misc (fsops etc.)
            fsops::append_file,
            // 4C-currency
            currency::currency_cached,
            currency::currency_refresh,
            currency::currency_cancel,
            currency::currency_test_hook,
            // 6A-crypto
            crypto::crypto_cached,
            crypto::crypto_refresh,
            crypto::crypto_cancel,
            crypto::crypto_test_hook,
            // 4C-audioviz
            audioviz::audioviz_open,
            audioviz::audioviz_close,
            audioviz::audioviz_peaks,
            audioviz::audioviz_raw,
            audioviz::audioviz_frames,
            audioviz::audioviz_stats,
            // 4C-ports
            ports::ports_list,
            ports::ports_alive,
            ports::ports_close,
            ports::ports_terminate,
            ports::ports_terminate_elevated,
            // 4C-hosts
            hostsfile::hosts_read,
            hostsfile::hosts_save,
            hostsfile::hosts_backups,
            hostsfile::hosts_restore,
            hostsfile::hosts_backup_text,
            hostsfile::hosts_flush_dns,
            // 4C-envvars
            envvars::env_read,
            envvars::env_save,
            envvars::env_backups,
            envvars::env_backup_read,
            envvars::env_restore,
            envvars::env_snapshot,
            envvars::env_check_paths,
            // 4C-sysinfo
            sysinfo::sysinfo_section,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Kit")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                system::recover_presentation();
            }
        });
}

#[cfg(test)]
mod audit_tests {
    use super::*;

    /// Audit AUD-028 (Medium): `unique_path` only looks at the disk, so two jobs asking for the same name get the same path and
    /// the second `ffmpeg -y` overwrites the first one's output. Expected to fail until 6G (`cargo test -- --ignored`).
    #[test]
    #[ignore = "audit AUD-028: expected to fail until 6G"]
    fn two_callers_never_get_the_same_output_path() {
        let d = std::env::temp_dir().join(format!("kit-audit-unique-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let a = unique_path(d.to_string_lossy().to_string(), "result.mp4".into());
        let b = unique_path(d.to_string_lossy().to_string(), "result.mp4".into());
        let _ = std::fs::remove_dir_all(&d);
        assert_ne!(a, b, "the name was handed out twice");
    }
}
