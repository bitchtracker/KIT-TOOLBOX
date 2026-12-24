//! Kit backend: spawns the bundled open-source engines (ffmpeg, ffprobe, yt-dlp, qpdf),
//! exposes file I/O for the web UI, and implements a few native operations
//! (OCR via Windows.Media.Ocr, lossless metadata stripping, PNG optimisation, hashing).

mod fsops;
mod jobobj;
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
    /// process id → its Job Object: cancelling ends the job (the whole tree), and Windows ends it when Kit exits
    jobs: Mutex<HashMap<String, jobobj::Job>>,
}

/// Registers a program that runs outside `run_process` (ExifTool, ffprobe, encoder tests) in `Procs.programs`
/// for as long as it lives, so an engine switch waits for it.
struct ProgramGuard {
    procs: Arc<Procs>,
    key: String,
}

impl ProgramGuard {
    fn new(procs: &Arc<Procs>, program: &str) -> ProgramGuard {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let key = format!("untracked-{}", SEQ.fetch_add(1, Ordering::SeqCst));
        procs.programs.lock().unwrap().insert(key.clone(), program.to_string());
        ProgramGuard { procs: procs.clone(), key }
    }
}

impl Drop for ProgramGuard {
    fn drop(&mut self) {
        self.procs.programs.lock().unwrap().remove(&self.key);
    }
}

/// Longest a short capture command (ffprobe, version checks, device listing) may run.
const CAPTURE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(120);
/// How long the output readers get to finish after their process exited; a grandchild that kept the pipe open is ended after that.
const PUMP_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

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
    let kept = Arc::new(Mutex::new(Vec::new()));
    pump_into(reader, app, id, stream, keep, kept.clone()).await;
    let lines = kept.lock().unwrap().join("\n");
    lines
}

/// Like `pump`, but the last `keep` lines live in `kept` so they survive when the reader is aborted.
async fn pump_into<R: AsyncRead + Unpin>(
    reader: R,
    app: AppHandle,
    id: String,
    stream: &'static str,
    keep: usize,
    kept: Arc<Mutex<Vec<String>>>,
) {
    // Lines are split on \n and \r so carriage-return progress output arrives live.
    let mut buf = BufReader::new(reader);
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
        let mut k = kept.lock().unwrap();
        k.push(line);
        if k.len() > keep {
            k.remove(0);
        }
    }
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
    let job = jobobj::Job::adopt(pid);
    {
        // lock order everywhere: pids, then programs/cancelled/jobs
        let mut pids = procs.pids.lock().unwrap();
        pids.insert(id.clone(), pid);
        procs.programs.lock().unwrap().insert(id.clone(), program.clone());
        if let Some(j) = job {
            procs.jobs.lock().unwrap().insert(id.clone(), j);
        }
    }
    let keep = keep_lines.unwrap_or(60);
    let out_lines = Arc::new(Mutex::new(Vec::new()));
    let err_lines = Arc::new(Mutex::new(Vec::new()));
    let mut out = tokio::spawn(pump_into(child.stdout.take().unwrap(), app.clone(), id.clone(), "out", keep, out_lines.clone()));
    let mut err = tokio::spawn(pump_into(child.stderr.take().unwrap(), app.clone(), id.clone(), "err", keep, err_lines.clone()));
    let waited = child.wait().await;
    // The process is gone: from here on its id must not be cancellable (its PID can be reused) nor hold up an engine switch,
    // whatever `wait` returned and however long the readers take.
    let (cancelled, job) = {
        let mut pids = procs.pids.lock().unwrap();
        pids.remove(&id);
        procs.programs.lock().unwrap().remove(&id);
        let cancelled = procs.cancelled.lock().unwrap().remove(&id).unwrap_or(false);
        (cancelled, procs.jobs.lock().unwrap().remove(&id))
    };
    procs.stdins.lock().await.remove(&id);
    // A grandchild that inherited the pipes (yt-dlp -> ffmpeg, an orphaned encoder) can keep them open for ever:
    // give the readers a moment, then end whatever is left of the tree and stop waiting.
    let drained = tokio::time::timeout(PUMP_GRACE, async {
        let _ = (&mut out).await;
        let _ = (&mut err).await;
    })
    .await
    .is_ok();
    if !drained {
        if let Some(j) = &job {
            j.terminate();
        }
        out.abort();
        err.abort();
    }
    drop(job); // closing the job also ends anything still in it
    let status = waited.map_err(|e| e.to_string())?;
    let stdout = out_lines.lock().unwrap().join("\n");
    let stderr = err_lines.lock().unwrap().join("\n");
    Ok(ProcResult { code: status.code().unwrap_or(-1), cancelled, stdout, stderr })
}

/// Audio input devices ffmpeg can record from (DirectShow names).
#[tauri::command]
async fn list_capture_devices(app: AppHandle, procs: State<'_, Arc<Procs>>) -> Result<Vec<String>, String> {
    let path = resolve_program(&app, "ffmpeg")?;
    let mut cmd = base_command(&path);
    cmd.args(["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"]);
    let _running = ProgramGuard::new(&procs, "ffmpeg");
    let out = tokio::time::timeout(CAPTURE_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "Listing the capture devices took too long and was stopped.".to_string())?
        .map_err(|e| e.to_string())?;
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
async fn run_capture(app: AppHandle, procs: State<'_, Arc<Procs>>, program: String, args: Vec<String>) -> Result<ProcResult, String> {
    let path = resolve_program(&app, &program)?;
    let mut cmd = base_command(&path);
    cmd.args(&args);
    let _running = ProgramGuard::new(&procs, &program);
    // `kill_on_drop` ends the process when the timeout drops the future (a hung ffprobe on a dead network share)
    let out = tokio::time::timeout(CAPTURE_TIMEOUT, cmd.output())
        .await
        .map_err(|_| format!("{program} did not finish within {} s and was stopped.", CAPTURE_TIMEOUT.as_secs()))?
        .map_err(|e| format!("could not start {program}: {e}"))?;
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
        procs.cancelled.lock().unwrap().insert(id.clone(), true); // while pids is held: the flag belongs to the running process
        if let Some(job) = procs.jobs.lock().unwrap().get(&id) {
            job.terminate(); // the whole tree, through the job: no PID lookup that could hit a reused PID
            return Ok(());
        }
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

/// How deep and how many entries folder expansion goes before it stops and says so.
const MAX_WALK_DEPTH: usize = 64;
const MAX_WALK_ENTRIES: usize = 200_000;

struct Walk {
    out: Vec<FileEntry>,
    max_entries: usize,
    max_depth: usize,
    /// a limit was hit: the list is incomplete
    truncated: bool,
    /// the entry limit was hit: stop looking
    full: bool,
}

/// Collect the files below `p`. Symlinks and junctions found while descending are not followed (they can loop or leave
/// the folder), but the path the user picked is always used, whatever it is. Cloud placeholders (OneDrive, Dropbox)
/// are plain files here: their size comes from the directory entry, so nothing is downloaded.
fn walk(p: &Path, w: &mut Walk, depth: usize) {
    if w.full {
        return;
    }
    let meta = if depth == 0 { std::fs::metadata(p) } else { std::fs::symlink_metadata(p) };
    let Ok(meta) = meta else { return };
    if depth > 0 && meta.file_type().is_symlink() {
        return;
    }
    if meta.is_dir() {
        if depth >= w.max_depth {
            w.truncated = true;
            return;
        }
        if let Ok(rd) = std::fs::read_dir(p) {
            let mut entries: Vec<_> = rd.flatten().map(|e| e.path()).collect();
            entries.sort();
            for e in entries {
                walk(&e, w, depth + 1);
            }
        }
    } else {
        if w.out.len() >= w.max_entries {
            w.truncated = true;
            w.full = true;
            return;
        }
        w.out.push(FileEntry {
            path: p.to_string_lossy().to_string(),
            name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            size: meta.len(),
        });
    }
}

#[derive(Serialize)]
struct Expanded {
    files: Vec<FileEntry>,
    /// the folder tree was deeper or bigger than the limits, so `files` is incomplete
    truncated: bool,
}

fn expand(paths: &[String], max_entries: usize, max_depth: usize) -> Expanded {
    let mut w = Walk { out: Vec::new(), max_entries, max_depth, truncated: false, full: false };
    for p in paths {
        walk(Path::new(p), &mut w, 0);
    }
    Expanded { files: w.out, truncated: w.truncated }
}

/// Stat dropped/picked paths; folders are expanded recursively.
#[tauri::command]
async fn expand_paths(paths: Vec<String>) -> Expanded {
    tokio::task::spawn_blocking(move || expand(&paths, MAX_WALK_ENTRIES, MAX_WALK_DEPTH))
        .await
        .unwrap_or(Expanded { files: Vec::new(), truncated: false })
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
    fsops::write_atomic(Path::new(&path), bytes)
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
    fsops::write_atomic(Path::new(&path), text.as_bytes())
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
            return expand(&[path.clone()], usize::MAX, MAX_WALK_DEPTH).files.iter().map(|e| e.size).sum();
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

/// Whether `p` is inside Kit's own scratch folder (`%TEMP%\kit-tools`), resolved through `..` and links.
fn in_kit_temp(p: &Path) -> bool {
    use std::path::Component;
    let tmp = std::env::temp_dir().join("kit-tools");
    // Reject traversal components so a lexical prefix match can never escape the temp folder.
    if p.components().any(|c| matches!(c, Component::ParentDir)) {
        return false;
    }
    let (Ok(real), Ok(root)) = (p.canonicalize(), tmp.canonicalize()) else { return false };
    real.starts_with(&root) && real != root
}

fn remove_file_sync(path: &str) -> Result<(), String> {
    // Kit's own scratch files and folders (temp copies, LibreOffice profiles) are deleted for good.
    // Anything else (an intermediate result in the user's output folder) only ever goes to the Recycle Bin.
    // A file that is already gone is fine; one that exists and cannot be removed is an error.
    let p = Path::new(path);
    if !p.exists() {
        release_reservation(p);
        return Ok(());
    }
    if in_kit_temp(p) {
        let r = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
        if let Err(e) = r {
            if p.exists() {
                return Err(format!("{path}: {e}"));
            }
        }
        release_reservation(p);
        return Ok(());
    }
    if p.is_dir() {
        return Err(format!("{path}: folders are only removed inside Kit's own temp folder"));
    }
    match fsops::recycle(vec![path.to_string()]) {
        Ok(_) => {}
        // Recycle Bin turned off on this drive: the file goes to a "Kit review" folder next to it (never deleted for good).
        Err(_) if !fsops::recycle_bin_enabled(path.to_string()) => move_to_review(p)?,
        Err(e) => return Err(e),
    }
    release_reservation(p);
    Ok(())
}

/// Moves `p` into `<its folder>\Kit review\` under a free name; the user can delete that folder when they are sure.
fn move_to_review(p: &Path) -> Result<(), String> {
    let dir = p.parent().ok_or_else(|| format!("{}: no folder", p.display()))?.join("Kit review");
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let name = p.file_name().ok_or_else(|| format!("{}: no file name", p.display()))?.to_string_lossy().to_string();
    let (stem, ext) = match name.rfind('.') { Some(i) if i > 0 => (name[..i].to_string(), name[i..].to_string()), _ => (name.clone(), String::new()) };
    let mut dest = dir.join(&name);
    let mut n = 2;
    while dest.exists() {
        dest = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    std::fs::rename(p, &dest).map_err(|e| format!("{}: {e}", p.display()))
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

/// Names `unique_path` handed out and that may not exist yet, so two callers never get the same one.
/// An entry ends when the file shows up on disk, when it is deleted through `remove_file`, or after an hour.
static HANDED_OUT: Mutex<Option<HashMap<String, std::time::Instant>>> = Mutex::new(None);
const RESERVATION_TTL: std::time::Duration = std::time::Duration::from_secs(3600);

fn reservation_key(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

pub(crate) fn release_reservation(p: &Path) {
    if let Some(map) = HANDED_OUT.lock().unwrap().as_mut() {
        map.remove(&reservation_key(p));
    }
}

/// First free "name", "name (2).ext", ... in `dir`: not on disk and not already in `reserved`; the winner is reserved.
fn reserve_unique(reserved: &mut HashMap<String, std::time::Instant>, dir: &Path, name: &str) -> PathBuf {
    let now = std::time::Instant::now();
    reserved.retain(|k, t| now.duration_since(*t) < RESERVATION_TTL && !Path::new(k).exists());
    let mut take = |c: PathBuf| -> Option<PathBuf> {
        let key = reservation_key(&c);
        if c.exists() || reserved.contains_key(&key) {
            return None;
        }
        reserved.insert(key, now);
        Some(c)
    };
    if let Some(c) = take(dir.join(name)) {
        return c;
    }
    let p = Path::new(name);
    let mut stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let mut ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    // keep double extensions together: "x.tar.gz" -> "x (2).tar.gz"
    if stem.to_lowercase().ends_with(".tar") {
        ext = format!(".tar{ext}");
        stem.truncate(stem.len() - 4);
    }
    (2u64..)
        .find_map(|i| take(dir.join(format!("{stem} ({i}){ext}"))))
        .expect("an unbounded counter always finds a free name")
}

/// Return a path inside `dir` named `name` that does not exist yet and that no other caller has been given
/// ("name (2).ext", ...). The name stays reserved until the file exists (or an hour has passed).
pub(crate) fn unique_path_in(dir: &Path, name: &str) -> PathBuf {
    let mut guard = HANDED_OUT.lock().unwrap();
    reserve_unique(guard.get_or_insert_with(HashMap::new), dir, name)
}

#[tauri::command(async)]
fn unique_path(dir: String, name: String) -> String {
    unique_path_in(Path::new(&dir), &name).to_string_lossy().to_string()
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

/// File types Windows would run (or hand to a script host) when "opened": Kit never launches these from a path
/// the user did not type; they can be shown in Explorer instead.
const RUNNABLE_EXTENSIONS: &[&str] = &[
    "exe", "com", "scr", "pif", "bat", "cmd", "ps1", "psm1", "psd1", "ps1xml", "vbs", "vbe", "js", "jse", "wsf", "wsh", "ws", "hta", "msi", "msp",
    "msc", "cpl", "lnk", "url", "scf", "reg", "inf", "jar", "dll", "sys", "gadget", "application", "appref-ms", "appx", "msix", "msixbundle",
    "appxbundle", "sct", "xnk", "mht", "mhtml", "chm", "settingcontent-ms", "rdp", "docm", "xlsm", "pptm",
];

/// Whether opening `path` could run code: a runnable extension (Windows ignores trailing dots and spaces in names).
fn is_runnable_file(path: &Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let name = name.trim_end_matches(['.', ' ']);
    match name.rsplit_once('.') {
        Some((_, ext)) => RUNNABLE_EXTENSIONS.contains(&ext),
        None => false,
    }
}

/// Open a file or folder with its default program (ShellExecute, no cmd.exe quoting issues).
/// Executables and scripts are refused: show them in Explorer (`reveal`) instead.
#[tauri::command(async)]
fn open_path(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("{path} no longer exists"));
    }
    if p.is_file() && is_runnable_file(p) {
        return Err(format!("{path} is a program or script, so Kit will not run it. Use \"Show in folder\" instead."));
    }
    native::shell_open(&path)
}

/// A web address that is safe to hand to the shell: `http`/`https` only, no spaces or control characters.
fn checked_web_url(url: &str) -> Result<&str, String> {
    let u = url.trim();
    let lower = u.to_ascii_lowercase();
    let host_start = if lower.starts_with("https://") {
        8
    } else if lower.starts_with("http://") {
        7
    } else {
        return Err("Only http and https addresses can be opened.".into());
    };
    let rest = &u[host_start..];
    if rest.is_empty() || rest.starts_with(['/', '?', '#']) || u.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("That is not a valid web address.".into());
    }
    Ok(u)
}

/// Open a web address in the default browser (`http`/`https` only; use `open_path` for files).
#[tauri::command(async)]
fn open_url(url: String) -> Result<(), String> {
    native::shell_open(checked_web_url(&url)?)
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
            open_url,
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
            songid::songid_artwork,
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
            mcp::mcp_check_folder,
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

    /// AUD-028: `unique_path` reserves what it hands out, so two jobs asking for the same name never share a path
    /// (the second `ffmpeg -y` used to overwrite the first one's output).
    #[test]
    fn two_callers_never_get_the_same_output_path() {
        let d = std::env::temp_dir().join(format!("kit-audit-unique-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let a = unique_path(d.to_string_lossy().to_string(), "result.mp4".into());
        let b = unique_path(d.to_string_lossy().to_string(), "result.mp4".into());
        let _ = std::fs::remove_dir_all(&d);
        assert_ne!(a, b, "the name was handed out twice");
    }

    /// AUD-028: the numbering never gives up and returns a taken name (it used to fall back to the existing file after 9999).
    #[test]
    fn numbering_continues_past_ten_thousand() {
        let d = std::env::temp_dir().join(format!("kit-audit-unique-many-{}", std::process::id()));
        let mut reserved = HashMap::new();
        let now = std::time::Instant::now();
        reserved.insert(reservation_key(&d.join("x.txt")), now);
        for i in 2..10050u32 {
            reserved.insert(reservation_key(&d.join(format!("x ({i}).txt"))), now);
        }
        assert_eq!(reserve_unique(&mut reserved, &d, "x.txt"), d.join("x (10050).txt"));
    }

    /// AUD-028: names that exist on disk are skipped and double extensions stay together.
    #[test]
    fn existing_files_are_skipped_and_tar_gz_kept_together() {
        let d = std::env::temp_dir().join(format!("kit-audit-unique-exist-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("a.tar.gz"), b"x").unwrap();
        let mut reserved = HashMap::new();
        assert_eq!(reserve_unique(&mut reserved, &d, "a.tar.gz"), d.join("a (2).tar.gz"));
        assert_eq!(reserve_unique(&mut reserved, &d, "a.tar.gz"), d.join("a (3).tar.gz"));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// AUD-019 / AUD-090: programs and scripts are never opened by the shell; documents and folders are.
    #[test]
    fn open_path_refuses_runnable_files() {
        for f in ["a.exe", "B.BAT", "c.ps1", r"C:\x\d.lnk", "e.JS", "f.msi", "g.hta", "h.vbs", "i.cmd", "j.exe.", "k.scr ", "l.docm"] {
            assert!(is_runnable_file(Path::new(f)), "{f}");
        }
        for f in ["a.txt", "b.pdf", "c.png", "noext", "d.exe.txt", "folder.exe.d"] {
            assert!(!is_runnable_file(Path::new(f)), "{f}");
        }
        let d = std::env::temp_dir().join(format!("kit-audit-open-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let bat = d.join("report.bat");
        std::fs::write(&bat, b"echo hi").unwrap();
        let err = open_path(bat.to_string_lossy().to_string()).unwrap_err();
        assert!(err.contains("will not run"), "{err}");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// AUD-019: the map buttons need a URL opener; it accepts web addresses only.
    #[test]
    fn open_url_accepts_only_web_addresses() {
        assert!(checked_web_url("https://www.openstreetmap.org/?mlat=48.1&mlon=11.5#map=15/48.1/11.5").is_ok());
        assert!(checked_web_url("HTTP://example.com").is_ok());
        for bad in ["file:///C:/Windows/System32/calc.exe", r"C:\Windows\notepad.exe", "ms-msdt:/id", "javascript:alert(1)", "https://", "https:///x", "https://a b", "\\\\server\\share", "https://a\r\nb", ""] {
            assert!(checked_web_url(bad).is_err(), "{bad}");
        }
    }

    /// AUD-020: a file outside Kit's scratch folder is never deleted for good by `remove_file`.
    #[test]
    fn remove_file_never_hard_deletes_outside_the_kit_temp_folder() {
        let d = std::env::temp_dir().join(format!("kit-audit-remove-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let outside = d.join("a.docx");
        std::fs::write(&outside, b"mine").unwrap();
        assert!(!in_kit_temp(&outside));
        let kit = std::env::temp_dir().join("kit-tools").join(format!("audit-{}", std::process::id()));
        std::fs::create_dir_all(&kit).unwrap();
        let inside = kit.join("t.tmp");
        std::fs::write(&inside, b"x").unwrap();
        assert!(in_kit_temp(&inside));
        assert!(!in_kit_temp(&kit.join("..").join("..").join("kit-tools")));
        remove_file_sync(&inside.to_string_lossy()).unwrap();
        assert!(!inside.exists());
        // a missing file is not an error
        remove_file_sync(&inside.to_string_lossy()).unwrap();
        // outside the scratch folder it goes through the Recycle Bin path: either recycled or refused, but never gone for good
        let r = remove_file_sync(&outside.to_string_lossy());
        if r.is_err() {
            assert!(outside.exists(), "a refused delete must leave the file");
        } else if !outside.exists() && d.join("Kit review").join("a.docx").exists() {
            // Recycle Bin off on this drive: the file is kept in the review folder, never gone for good
            assert_eq!(std::fs::read(d.join("Kit review").join("a.docx")).unwrap(), b"mine");
        }
        let _ = std::fs::remove_dir_all(&kit);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A name handed out by `unique_path` and then used through `move_path` is free again once the file is moved away (organize, undo, organize).
    #[test]
    fn moved_in_then_moved_out_name_is_free_again() {
        let d = std::env::temp_dir().join(format!("kit-undo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let src = d.join("src.txt");
        std::fs::write(&src, b"x").unwrap();
        let dest = unique_path(d.to_string_lossy().to_string(), "Urlaub.txt".into());
        fsops::move_path(src.to_string_lossy().to_string(), dest.clone()).unwrap();
        fsops::move_path(dest.clone(), src.to_string_lossy().to_string()).unwrap(); // undo
        let again = unique_path(d.to_string_lossy().to_string(), "Urlaub.txt".into());
        assert_eq!(again, dest, "the undone name was still reserved");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// With the Recycle Bin off, a removed file lands in "Kit review" next to it, and a second file of the same name does not replace the first.
    #[test]
    fn review_folder_keeps_every_file() {
        let d = std::env::temp_dir().join(format!("kit-review-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("a.txt");
        std::fs::write(&f, b"one").unwrap();
        move_to_review(&f).unwrap();
        std::fs::write(&f, b"two").unwrap();
        move_to_review(&f).unwrap();
        assert!(!f.exists());
        assert_eq!(std::fs::read(d.join("Kit review").join("a.txt")).unwrap(), b"one");
        assert_eq!(std::fs::read(d.join("Kit review").join("a (2).txt")).unwrap(), b"two");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// AUD-027: dropped online-only/reparse files are kept, junctions inside are skipped, the dropped path itself is honoured,
    /// and a cut-off is reported instead of silent.
    #[test]
    fn expansion_reports_limits_and_never_skips_the_dropped_path() {
        let d = std::env::temp_dir().join(format!("kit-audit-expand-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("a").join("b")).unwrap();
        for i in 0..5 {
            std::fs::write(d.join("a").join(format!("f{i}.txt")), b"x").unwrap();
        }
        std::fs::write(d.join("a").join("b").join("deep.txt"), b"x").unwrap();
        let root = d.to_string_lossy().to_string();
        let all = expand(&[root.clone()], 100, 8);
        assert_eq!((all.files.len(), all.truncated), (6, false));
        let few = expand(&[root.clone()], 3, 8);
        assert_eq!((few.files.len(), few.truncated), (3, true));
        let shallow = expand(&[root.clone()], 100, 2); // a/b is at depth 2: its files are cut off
        assert!(shallow.truncated);
        assert_eq!(shallow.files.len(), 5);
        #[cfg(windows)]
        {
            // a junction inside the dropped folder is not followed, but dropping the junction itself is honoured
            let link = d.join("link");
            let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(d.join("a")).output().unwrap();
            assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stdout));
            assert_eq!(expand(&[root.clone()], 100, 8).files.len(), 6);
            assert_eq!(expand(&[link.to_string_lossy().to_string()], 100, 8).files.len(), 6);
            let _ = std::fs::remove_dir(&link);
        }
        let _ = std::fs::remove_dir_all(&d);
    }
}
