//! Engine updates (Phase 5C): the programs Kit runs (FFmpeg/ffprobe, yt-dlp, qpdf, 7-Zip, ExifTool) can be updated
//! without touching the copies bundled in the install folder.
//!
//! * Updated copies live in `%LOCALAPPDATA%\Kit\engines\<engine>\<version>\`; `engines\active.json` says which one is
//!   active (`{"ffmpeg": {"active": "n9.2", "previous": "n9.1"}}`). No entry = the bundled copy.
//! * **One resolver** (`program_dir` / `engine_dir`): the active updated copy when it is complete, else the bundled one.
//!   `resolve_program` in lib.rs and the ExifTool runner go through it.
//! * `engine_install` downloads to a temp folder (progress, cancel), verifies the SHA-256 the source publishes (if any),
//!   unpacks with the *bundled* 7-Zip, runs the engine's smoke test and only then leaves the new version ready;
//!   `engine_activate` switches (refused while a process uses the engine) and keeps the previous version for
//!   `engine_rollback`. A failed step deletes the download and changes nothing.
//! * Update checks are plain GETs through `engine_http` (allow-listed update hosts only, ETag support); the parsing of
//!   release data and the version comparison live in `src/lib/engineupdate.ts`.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Notify;

pub struct Spec {
    pub id: &'static str,
    pub name: &'static str,
    /// programs (as the UI names them) that come from this engine
    pub programs: &'static [&'static str],
    /// the file that proves a folder holds a complete copy
    pub primary: &'static str,
    /// download URLs must start with one of these (the engine's own project; CDN redirects are checked separately)
    pub url_prefixes: &'static [&'static str],
    /// program + args that print the version, and the word the version follows (or "" = the whole first line)
    version_cmd: (&'static str, &'static [&'static str]),
}

pub const SPECS: &[Spec] = &[
    Spec { id: "ffmpeg", name: "FFmpeg", programs: &["ffmpeg", "ffprobe"], primary: "ffmpeg.exe", url_prefixes: &["https://github.com/BtbN/FFmpeg-Builds/releases/download/"], version_cmd: ("ffmpeg.exe", &["-hide_banner", "-version"]) },
    Spec { id: "yt-dlp", name: "yt-dlp", programs: &["yt-dlp"], primary: "yt-dlp.exe", url_prefixes: &["https://github.com/yt-dlp/yt-dlp/releases/download/"], version_cmd: ("yt-dlp.exe", &["--version"]) },
    Spec { id: "qpdf", name: "qpdf", programs: &["qpdf"], primary: "qpdf.exe", url_prefixes: &["https://github.com/qpdf/qpdf/releases/download/"], version_cmd: ("qpdf.exe", &["--version"]) },
    Spec { id: "7zip", name: "7-Zip", programs: &["7z"], primary: "7z.exe", url_prefixes: &["https://github.com/ip7z/7zip/releases/download/"], version_cmd: ("7z.exe", &["i"]) },
    Spec { id: "exiftool", name: "ExifTool", programs: &["exiftool"], primary: "exiftool.exe", url_prefixes: &["https://sourceforge.net/projects/exiftool/files/", "https://exiftool.org/"], version_cmd: ("exiftool.exe", &["-ver"]) },
];

pub fn spec(id: &str) -> Option<&'static Spec> {
    SPECS.iter().find(|s| s.id == id)
}

/// The engine a program (`run_process` name) belongs to.
pub fn engine_of_program(program: &str) -> Option<&'static str> {
    SPECS.iter().find(|s| s.programs.contains(&program)).map(|s| s.id)
}

/// Encoders and filters Kit's tools use (video, audio, GIF, WebP, subtitles, stabilising, loudness, spectrograms…).
/// An updated FFmpeg must have every one of them or it is rejected.
const REQUIRED_ENCODERS: &[&str] = &[
    "libx264", "libx265", "libvpx-vp9", "libsvtav1", "libaom-av1", "aac", "libmp3lame", "libopus", "libvorbis", "flac", "pcm_s16le", "alac", "ac3", "gif",
    "libwebp", "mjpeg", "png", "h264_nvenc", "hevc_nvenc", "av1_nvenc", "h264_qsv", "hevc_qsv", "av1_qsv", "h264_amf", "hevc_amf", "av1_amf",
];
const REQUIRED_FILTERS: &[&str] = &[
    "subtitles", "ass", "drawtext", "vidstabdetect", "vidstabtransform", "arnndn", "loudnorm", "afftdn", "rubberband", "palettegen", "paletteuse",
    "showspectrumpic", "showwavespic", "ebur128", "xfade", "amix", "zoompan", "overlay", "atempo",
];

// ---------------------------------------------------------------- locations and the resolver

fn engines_root() -> PathBuf {
    if let Ok(p) = std::env::var("KIT_ENGINES_DIR") {
        if cfg!(debug_assertions) && !p.is_empty() {
            return PathBuf::from(p); // tests keep their engine cache away from the real one
        }
    }
    crate::paths::kit_local().join("engines")
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct Slot {
    #[serde(default)]
    active: Option<String>,
    #[serde(default)]
    previous: Option<String>,
}

fn read_active() -> HashMap<String, Slot> {
    std::fs::read_to_string(engines_root().join("active.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn write_active(m: &HashMap<String, Slot>) -> Result<(), String> {
    let root = engines_root();
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let tmp = root.join("active.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(m).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, root.join("active.json")).map_err(|e| e.to_string())
}

fn safe_version(v: &str) -> Option<String> {
    let ok = !v.is_empty() && v.len() <= 80 && !v.starts_with('.') && v.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'));
    ok.then(|| v.to_string())
}

fn version_dir(id: &str, version: &str) -> PathBuf {
    engines_root().join(id).join(version)
}

fn complete(id: &str, dir: &Path) -> bool {
    let Some(s) = spec(id) else { return false };
    dir.join(s.primary).exists() && (id != "exiftool" || dir.join("exiftool_files").join("exiftool.pl").exists()) && (id != "ffmpeg" || dir.join("ffprobe.exe").exists())
}

/// The folder an engine runs from: the active updated copy if it is complete, else the bundled folder.
pub fn engine_dir(app: &AppHandle, id: &str) -> PathBuf {
    if let Some(v) = read_active().get(id).and_then(|s| s.active.clone()) {
        let d = version_dir(id, &v);
        if complete(id, &d) {
            return d;
        }
    }
    crate::bin_dir(app)
}

/// Where a program (`ffmpeg`, `ffprobe`, `yt-dlp`, `qpdf`, `7z`, `exiftool`) is run from.
pub fn program_dir(app: &AppHandle, program: &str) -> PathBuf {
    match engine_of_program(program) {
        Some(id) => engine_dir(app, id),
        None => crate::bin_dir(app),
    }
}

// ---------------------------------------------------------------- running things

struct Out {
    code: i32,
    text: String,
}

async fn run(exe: &Path, args: &[&str], cwd: Option<&Path>, secs: u64) -> Result<Out, String> {
    let mut cmd = crate::base_command(exe);
    cmd.args(args);
    if let Some(c) = cwd {
        cmd.current_dir(c);
    }
    let out = tokio::time::timeout(Duration::from_secs(secs), cmd.output())
        .await
        .map_err(|_| format!("{} did not finish within {secs} s", exe.file_name().and_then(|n| n.to_str()).unwrap_or("program")))?
        .map_err(|e| format!("could not start {}: {e}", exe.display()))?;
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    Ok(Out { code: out.status.code().unwrap_or(-1), text })
}

/// "n9.1-55-g7b14…-20261218" / "2026.12.12" / "12.4.3" / "26.06" / "13.69", read from the engine's own output.
fn parse_version(id: &str, text: &str) -> Option<String> {
    let first = text.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("perl:") && !l.starts_with("LC_") && !l.starts_with("LANG") && !l.starts_with("are supported") && !l.starts_with("Please check"))?;
    match id {
        "ffmpeg" => first.split("ffmpeg version ").nth(1)?.split_whitespace().next().map(str::to_string),
        // qpdf prints the name it was started with, which can include a path ("C:\…\qpdf version 12.4.3")
        "qpdf" => first.split_once("qpdf version ").map(|(_, v)| v.trim().to_string()),
        "7zip" => text.lines().find_map(|l| l.trim().strip_prefix("7-Zip ").map(|r| r.split_whitespace().next().unwrap_or("").to_string())).filter(|s| !s.is_empty()),
        _ => Some(first.to_string()),
    }
}

async fn read_version(id: &str, dir: &Path) -> Option<String> {
    let s = spec(id)?;
    let (exe, args) = s.version_cmd;
    let out = run(&dir.join(exe), args, Some(dir), 30).await.ok()?;
    if out.code != 0 {
        return None;
    }
    parse_version(id, &out.text)
}

// ---------------------------------------------------------------- state and in-use tracking

#[derive(Default)]
pub struct Engines {
    cancels: Mutex<HashMap<String, Arc<Notify>>>,
    /// engines with an install in flight (one at a time per engine)
    installing: Mutex<HashSet<String>>,
}

impl Engines {
    /// Claim the install slot of an engine; false when another install of it is already running.
    fn begin(&self, id: &str) -> bool {
        self.installing.lock().unwrap().insert(id.to_string())
    }
    fn end(&self, id: &str) {
        self.installing.lock().unwrap().remove(id);
    }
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
pub fn engine_cancel(state: State<'_, Arc<Engines>>, id: String) {
    // installs register as "install:<engine>"
    if let Some(n) = state.cancels.lock().unwrap().get(&format!("install:{id}")) {
        n.notify_one();
    }
}

fn busy_with(procs: &crate::Procs, id: &str) -> Option<String> {
    let map = procs.programs.lock().unwrap();
    map.values().find(|p| engine_of_program(p) == Some(id)).cloned()
}

// ---------------------------------------------------------------- list

#[derive(Serialize)]
pub struct EngineInfo {
    id: String,
    name: String,
    /// version string printed by the copy that runs now
    installed: Option<String>,
    /// version of the bundled copy (differs from `installed` when an update is active)
    bundled: Option<String>,
    /// "bundled" | "updated"
    source: String,
    active: Option<String>,
    /// the version Roll back would switch to ("bundled" when it would go back to the install folder), if any
    previous: Option<String>,
    /// a version that is downloaded, tested and waiting for a free moment to be switched
    pending: Option<String>,
}

#[tauri::command]
pub async fn engine_list(app: AppHandle) -> Result<Vec<EngineInfo>, String> {
    let slots = read_active();
    let bundled_dir = crate::bin_dir(&app);
    let mut out = Vec::new();
    for s in SPECS {
        let slot = slots.get(s.id).cloned().unwrap_or_default();
        let active_dir = slot.active.as_deref().map(|v| version_dir(s.id, v)).filter(|d| complete(s.id, d));
        let bundled = read_version(s.id, &bundled_dir).await;
        let installed = match &active_dir {
            Some(d) => read_version(s.id, d).await,
            None => bundled.clone(),
        };
        let previous = match (&active_dir, &slot.previous) {
            (Some(_), Some(p)) if complete(s.id, &version_dir(s.id, p)) => Some(p.clone()),
            (Some(_), _) => Some("bundled".to_string()),
            _ => None,
        };
        let pending = std::fs::read_dir(engines_root().join(s.id)).ok().and_then(|rd| {
            let tested: Vec<(String, Option<std::time::SystemTime>)> = rd
                .flatten()
                .filter_map(|e| {
                    let marker = e.path().join(".tested");
                    let when = marker.metadata().ok()?.modified().ok();
                    Some((e.file_name().to_string_lossy().to_string(), when))
                })
                .collect();
            pick_pending(&tested, slot.active.as_deref(), slot.previous.as_deref())
        });
        out.push(EngineInfo {
            id: s.id.into(),
            name: s.name.into(),
            installed,
            bundled,
            source: if active_dir.is_some() { "updated" } else { "bundled" }.into(),
            active: active_dir.and(slot.active),
            previous,
            pending,
        });
    }
    Ok(out)
}

/// The tested-but-inactive version to report: the most recently tested one (ties: the greatest name), so the answer
/// does not depend on directory order.
fn pick_pending(tested: &[(String, Option<std::time::SystemTime>)], active: Option<&str>, previous: Option<&str>) -> Option<String> {
    tested
        .iter()
        .filter(|(v, _)| Some(v.as_str()) != active && Some(v.as_str()) != previous)
        .max_by(|a, b| (a.1, &a.0).cmp(&(b.1, &b.0)))
        .map(|(v, _)| v.clone())
}

/// Versions to delete after `keep` was installed: everything except the active, previous and the new one.
fn prunable(found: &[String], active: Option<&str>, previous: Option<&str>, keep: &str) -> Vec<String> {
    found.iter().filter(|v| v.as_str() != keep && Some(v.as_str()) != active && Some(v.as_str()) != previous).cloned().collect()
}

/// A version that is already in place: Ok(Some(reported)) when this exact version is downloaded and tested (nothing
/// to do), Err when it is the active or previous one, Ok(None) when it has to be installed.
fn existing_install(name: &str, id: &str, version: &str) -> Result<Option<String>, String> {
    if read_active().get(id).is_some_and(|s| s.active.as_deref() == Some(version) || s.previous.as_deref() == Some(version)) {
        return Err(format!("{name} {version} is already installed."));
    }
    Ok(std::fs::read_to_string(version_dir(id, version).join(".tested")).ok())
}

// ---------------------------------------------------------------- HTTP (update checks)

/// Hosts update checks and downloads may talk to (https only; redirects to the CDNs behind them are followed).
const UPDATE_HOSTS: &[&str] = &[
    "api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "exiftool.org", "sourceforge.net",
    "downloads.sourceforge.net", "7-zip.org", "www.7-zip.org",
];

fn split(url: &str) -> Option<(String, String, Option<u16>)> {
    let (scheme, rest) = url.split_once("://")?;
    let auth = rest.split(['/', '?', '#']).next()?;
    if auth.contains('@') || auth.is_empty() {
        return None;
    }
    let (host, port) = match auth.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(']') || h.starts_with('[') => (h, Some(p.parse::<u16>().ok()?)),
        _ => (auth, None),
    };
    Some((scheme.to_ascii_lowercase(), host.to_ascii_lowercase(), port))
}

pub fn update_url_ok(url: &str) -> bool {
    let Some((scheme, host, port)) = split(url) else { return false };
    if cfg!(debug_assertions) && scheme == "http" && (host == "127.0.0.1" || host == "localhost") {
        return true; // the test server of scripts/engine-update-test.mjs (development builds only)
    }
    scheme == "https" && port.is_none_or(|p| p == 443) && (UPDATE_HOSTS.contains(&host.as_str()) || host.ends_with(".dl.sourceforge.net"))
}

/// The address a response really came from, after redirects.
#[cfg(windows)]
fn final_url(resp: &windows::Web::Http::HttpResponseMessage) -> Option<String> {
    resp.RequestMessage().ok()?.RequestUri().ok()?.AbsoluteUri().ok().map(|s| s.to_string())
}

/// What `engine_install` requires before it downloads anything: an allowed host, the engine's own project path, and a
/// published checksum (or the user's explicit choice to go without).
fn check_install_policy(sp: &Spec, url: &str, sha256: Option<&str>, allow_unverified: bool) -> Result<(), String> {
    if !update_url_ok(url) {
        return Err(format!("blocked: {url} is not an allowed download address."));
    }
    let local_test = cfg!(debug_assertions) && split(url).is_some_and(|(scheme, host, _)| scheme == "http" && (host == "127.0.0.1" || host == "localhost"));
    if !local_test && !sp.url_prefixes.iter().any(|p| url.len() > p.len() && url.get(..p.len()).is_some_and(|h| h.eq_ignore_ascii_case(p))) {
        return Err(format!("blocked: {url} is not a download address of {}.", sp.name));
    }
    match sha256 {
        Some(s) if !is_hex_sha(s) => Err("verify: the published checksum is malformed.".into()),
        Some(_) => Ok(()),
        None if allow_unverified => Ok(()),
        None => Err(format!("verify: no checksum is published for this {} download, so it was not installed.", sp.name)),
    }
}

#[derive(Serialize)]
pub struct HttpReply {
    status: u16,
    body: String,
    etag: Option<String>,
}

/// GET an update-check URL (release API, version file, checksum list). `etag` makes it a conditional request:
/// status 304 means "unchanged" (and does not count against GitHub's rate limit).
#[tauri::command]
pub async fn engine_http(state: State<'_, Arc<Engines>>, url: String, etag: Option<String>) -> Result<HttpReply, String> {
    if !update_url_ok(&url) {
        return Err(format!("blocked: {url} is not an update address."));
    }
    #[cfg(windows)]
    {
        use windows::core::HSTRING;
        let cancel = state.token("http");
        let mut headers = vec![("Accept".to_string(), "application/vnd.github+json, text/plain, */*".to_string())];
        if let Some(t) = &etag {
            headers.push(("If-None-Match".to_string(), t.clone()));
        }
        let res = async {
            let resp = crate::ai::send(&cancel, crate::ai::Request { method: "GET", url: &url, headers, body: None, form: None, streaming: true }, Duration::from_secs(20), "the update server").await?;
            if let Some(fin) = final_url(&resp) {
                if !update_url_ok(&fin) {
                    return Err(format!("blocked: the update server redirected to {fin}, which is not an update address."));
                }
            }
            let status = resp.StatusCode().map_err(|e| crate::ai::map_err(&e, "the update server"))?.0 as u16;
            let tag = resp.Headers().ok().and_then(|h| h.Lookup(&HSTRING::from("ETag")).ok()).map(|s| s.to_string()).filter(|s| !s.is_empty());
            let mut body = Vec::new();
            if status != 304 {
                crate::ai::read_body(&cancel, &resp, Duration::from_secs(20), "the update server", |b| {
                    if body.len() + b.len() > 4 * 1024 * 1024 {
                        return Err("network: The update answer is unexpectedly large.".into());
                    }
                    body.extend_from_slice(b);
                    Ok(())
                })
                .await?;
            }
            Ok::<_, String>(HttpReply { status, body: String::from_utf8_lossy(&body).to_string(), etag: tag })
        }
        .await;
        state.done("http");
        res
    }
    #[cfg(not(windows))]
    {
        let _ = (state, etag);
        Err("network: update checks need Windows.".into())
    }
}

// ---------------------------------------------------------------- install

#[derive(Deserialize)]
pub struct InstallArgs {
    id: String,
    /// label of the new version (folder name), e.g. "2026.12.20" or "n9.2"
    version: String,
    url: String,
    /// SHA-256 published by the source; without one the install is refused unless `allow_unverified` is set
    sha256: Option<String>,
    /// the user was shown "no published checksum" and chose to install anyway (never set by automatic updates)
    #[serde(default)]
    allow_unverified: bool,
    /// "exe" (a single program), "zip" or "7z" (an archive; also installers 7-Zip can open)
    archive: String,
    /// the version the new copy must report (substring match); None = don't check
    expect: Option<String>,
}

#[derive(Serialize, Clone)]
struct ProgressEvent {
    id: String,
    /// downloading | verifying | extracting | testing | ready
    step: String,
    done: u64,
    total: u64,
    /// bytes per second while downloading
    speed: u64,
}

fn emit(app: &AppHandle, id: &str, step: &str, done: u64, total: u64, speed: u64) {
    let _ = app.emit("engine-progress", ProgressEvent { id: id.into(), step: step.into(), done, total, speed });
}

fn clear_readonly(p: &Path) {
    if let Ok(md) = std::fs::metadata(p) {
        let mut perm = md.permissions();
        if perm.readonly() {
            #[allow(clippy::permissions_set_readonly_false)]
            perm.set_readonly(false);
            let _ = std::fs::set_permissions(p, perm);
        }
        if md.is_dir() {
            if let Ok(rd) = std::fs::read_dir(p) {
                for e in rd.flatten() {
                    clear_readonly(&e.path());
                }
            }
        }
    }
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let t = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_tree(&e.path(), &t)?;
        } else {
            std::fs::copy(e.path(), t)?;
        }
    }
    Ok(())
}

/// The folder (within `depth` levels) that holds `file`.
fn find_dir_with(root: &Path, file: &str, depth: u32) -> Option<PathBuf> {
    if root.join(file).exists() {
        return Some(root.to_path_buf());
    }
    if depth == 0 {
        return None;
    }
    for e in std::fs::read_dir(root).ok()?.flatten() {
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            if let Some(d) = find_dir_with(&e.path(), file, depth - 1) {
                return Some(d);
            }
        }
    }
    None
}

/// Put the unpacked files into `dest` in the same flat layout the bundled folder has.
fn lay_out(id: &str, unpacked: &Path, dest: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let copy_flat = |dir: &Path, only: Option<&[&str]>| -> Result<(), String> {
        for e in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !e.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            if let Some(list) = only {
                if !list.contains(&name.as_str()) {
                    continue;
                }
            }
            std::fs::copy(e.path(), dest.join(&name)).map_err(|e| format!("extract: {e}"))?;
        }
        Ok(())
    };
    match id {
        "yt-dlp" => {
            let d = find_dir_with(unpacked, "yt-dlp.exe", 1).ok_or("extract: yt-dlp.exe was not in the download.")?;
            std::fs::copy(d.join("yt-dlp.exe"), dest.join("yt-dlp.exe")).map_err(|e| format!("extract: {e}"))?;
        }
        "ffmpeg" => copy_flat(&find_dir_with(unpacked, "ffmpeg.exe", 3).ok_or("extract: ffmpeg.exe was not in the download.")?, None)?,
        "qpdf" => copy_flat(&find_dir_with(unpacked, "qpdf.exe", 3).ok_or("extract: qpdf.exe was not in the download.")?, None)?,
        "7zip" => copy_flat(&find_dir_with(unpacked, "7z.exe", 2).ok_or("extract: 7z.exe was not in the download.")?, Some(&["7z.exe", "7z.dll", "License.txt"]))?,
        "exiftool" => {
            let d = find_dir_with(unpacked, "exiftool(-k).exe", 2).ok_or("extract: exiftool(-k).exe was not in the download.")?;
            std::fs::copy(d.join("exiftool(-k).exe"), dest.join("exiftool.exe")).map_err(|e| format!("extract: {e}"))?;
            copy_tree(&d.join("exiftool_files"), &dest.join("exiftool_files")).map_err(|e| format!("extract: {e}"))?;
        }
        _ => return Err("Unknown engine.".into()),
    }
    clear_readonly(dest); // zip entries are read-only; Kit must be able to delete the version later
    Ok(())
}

const TINY_PDF: &str = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 72 72]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n";
/// 1×1 PNG
const TINY_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
    0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0xF8, 0xCF, 0xC0, 0xF0, 0x1F, 0x00, 0x05, 0x00,
    0x01, 0xFF, 0x89, 0x99, 0x3D, 0x1D, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

fn has_name(listing: &str, name: &str) -> bool {
    listing.lines().any(|l| l.split_whitespace().nth(1) == Some(name))
}

/// Run the engine's smoke test in `dir`. Returns the version it reports.
async fn smoke(id: &str, dir: &Path, expect: Option<&str>, work: &Path) -> Result<String, String> {
    let fail = |m: String| format!("test: {m}");
    let reported = read_version(id, dir).await.ok_or_else(|| fail(format!("{} did not start or printed no version.", id)))?;
    if let Some(e) = expect {
        if !reported.contains(e) {
            return Err(fail(format!("the download reports version {reported}, not {e} as announced.")));
        }
    }
    std::fs::create_dir_all(work).map_err(|e| e.to_string())?;
    match id {
        "ffmpeg" => {
            let ffmpeg = dir.join("ffmpeg.exe");
            let frame = work.join("frame.mp4");
            let r = run(&ffmpeg, &["-hide_banner", "-y", "-f", "lavfi", "-i", "testsrc=duration=0.2:size=128x128:rate=10", "-frames:v", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", &frame.to_string_lossy()], Some(work), 60).await.map_err(fail)?;
            if r.code != 0 || std::fs::metadata(&frame).map(|m| m.len()).unwrap_or(0) == 0 {
                return Err(fail(format!("encoding one frame failed: {}", r.text.lines().last().unwrap_or(""))));
            }
            let probe = run(&dir.join("ffprobe.exe"), &["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", &frame.to_string_lossy()], Some(work), 30).await.map_err(fail)?;
            if probe.code != 0 {
                return Err(fail("ffprobe could not read the test clip.".into()));
            }
            let enc = run(&ffmpeg, &["-hide_banner", "-encoders"], None, 30).await.map_err(fail)?;
            let missing_enc: Vec<&str> = REQUIRED_ENCODERS.iter().copied().filter(|e| !has_name(&enc.text, e)).collect();
            let fil = run(&ffmpeg, &["-hide_banner", "-filters"], None, 30).await.map_err(fail)?;
            let missing_fil: Vec<&str> = REQUIRED_FILTERS.iter().copied().filter(|f| !has_name(&fil.text, f)).collect();
            if !missing_enc.is_empty() || !missing_fil.is_empty() {
                return Err(fail(format!(
                    "this FFmpeg build lacks things Kit uses. Encoders: {}. Filters: {}.",
                    if missing_enc.is_empty() { "none missing".into() } else { missing_enc.join(", ") },
                    if missing_fil.is_empty() { "none missing".into() } else { missing_fil.join(", ") },
                )));
            }
        }
        "qpdf" => {
            let pdf = work.join("t.pdf");
            std::fs::write(&pdf, TINY_PDF).map_err(|e| e.to_string())?;
            let r = run(&dir.join("qpdf.exe"), &["--check", &pdf.to_string_lossy()], Some(work), 30).await.map_err(fail)?;
            if r.code != 0 && r.code != 3 {
                return Err(fail(format!("qpdf could not check the test PDF: {}", r.text.lines().last().unwrap_or(""))));
            }
        }
        "exiftool" => {
            let png = work.join("t.png");
            std::fs::write(&png, TINY_PNG).map_err(|e| e.to_string())?;
            let r = run(&dir.join("exiftool.exe"), &["-s3", "-FileType", &png.to_string_lossy()], Some(work), 60).await.map_err(fail)?;
            if r.code != 0 || !r.text.contains("PNG") {
                return Err(fail(format!("ExifTool could not read the test image: {}", r.text.lines().last().unwrap_or(""))));
            }
        }
        "7zip" => {
            let txt = work.join("hello.txt");
            std::fs::write(&txt, "hello").map_err(|e| e.to_string())?;
            let zip = work.join("t.zip");
            let seven = dir.join("7z.exe");
            let a = run(&seven, &["a", "-tzip", &zip.to_string_lossy(), &txt.to_string_lossy()], Some(work), 30).await.map_err(fail)?;
            let l = run(&seven, &["l", &zip.to_string_lossy()], Some(work), 30).await.map_err(fail)?;
            if a.code != 0 || l.code != 0 || !l.text.contains("hello.txt") {
                return Err(fail("7-Zip could not create and list a test archive.".into()));
            }
        }
        _ => {} // yt-dlp: starting and reporting the announced version is the test
    }
    Ok(reported)
}

fn is_hex_sha(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

fn tmp_root() -> PathBuf {
    engines_root().join(".tmp")
}

/// Download, verify, unpack and test a new engine version; on success it sits in `engines\<id>\<version>\` (marked
/// `.tested`) and nothing is switched yet. Emits `engine-progress` events.
#[tauri::command]
pub async fn engine_install(app: AppHandle, state: State<'_, Arc<Engines>>, args: InstallArgs) -> Result<String, String> {
    #[cfg(windows)]
    {
        use sha2::{Digest, Sha256};
        use std::io::Write;
        let id = args.id.clone();
        let sp = spec(&id).ok_or("Unknown engine.")?;
        let version = safe_version(&args.version).ok_or("Invalid version.")?;
        check_install_policy(sp, &args.url, args.sha256.as_deref(), args.allow_unverified)?;
        if !matches!(args.archive.as_str(), "exe" | "zip" | "7z") {
            return Err("Invalid archive type.".into());
        }
        let dest = version_dir(&id, &version);
        // one install per engine: the dialog and the background updater can both ask at once
        if !state.begin(&id) {
            return Err(format!("{} is already being installed.", sp.name));
        }
        static WORK_SEQ: AtomicU64 = AtomicU64::new(0);
        let work = tmp_root().join(format!("{id}-{}-{}", std::process::id(), WORK_SEQ.fetch_add(1, Ordering::Relaxed)));
        let cancel = state.token(&format!("install:{id}"));
        let res: Result<String, String> = async {
            if let Some(reported) = existing_install(sp.name, &id, &version)? {
                return Ok(reported); // this exact version is already downloaded and tested
            }
            std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
            // 1. download
            let file = work.join(if args.archive == "exe" { "download.exe" } else { "download.bin" });
            emit(&app, &id, "downloading", 0, 0, 0);
            let resp = crate::ai::send(&cancel, crate::ai::Request { method: "GET", url: &args.url, headers: vec![], body: None, form: None, streaming: true }, Duration::from_secs(60), "the download server").await?;
            let status = resp.StatusCode().map_err(|e| crate::ai::map_err(&e, "the download server"))?.0;
            if status != 200 {
                return Err(format!("network: The download server answered HTTP {status}."));
            }
            if let Some(fin) = final_url(&resp) {
                if !update_url_ok(&fin) {
                    return Err(format!("blocked: the download was redirected to {fin}, which is not an allowed download address."));
                }
            }
            let total = resp.Content().and_then(|c| c.Headers()).and_then(|h| h.ContentLength()).and_then(|r| r.Value()).unwrap_or(0);
            let mut out = std::fs::File::create(&file).map_err(|e| e.to_string())?;
            let mut hasher = Sha256::new();
            let (mut done, started, mut last) = (0u64, std::time::Instant::now(), std::time::Instant::now());
            crate::ai::read_body(&cancel, &resp, Duration::from_secs(60), "the download server", |b| {
                out.write_all(b).map_err(|e| format!("disk: {e}"))?;
                hasher.update(b);
                done += b.len() as u64;
                if last.elapsed() > Duration::from_millis(150) {
                    last = std::time::Instant::now();
                    emit(&app, &id, "downloading", done, total, (done as f64 / started.elapsed().as_secs_f64().max(0.05)) as u64);
                }
                Ok(())
            })
            .await?;
            drop(out);
            emit(&app, &id, "downloading", done, total.max(done), (done as f64 / started.elapsed().as_secs_f64().max(0.05)) as u64);
            if total > 0 && done != total {
                return Err(format!("network: The download is incomplete ({done} of {total} bytes)."));
            }
            // 2. verify
            emit(&app, &id, "verifying", 0, 0, 0);
            let got = hex::encode(hasher.finalize());
            if let Some(want) = &args.sha256 {
                if !got.eq_ignore_ascii_case(want) {
                    return Err("verify: the download does not match the checksum the publisher lists; it was discarded.".into());
                }
            }
            // 3. extract with the bundled 7-Zip (never an updated one)
            emit(&app, &id, "extracting", 0, 0, 0);
            let unpacked = work.join("unpacked");
            if args.archive == "exe" {
                std::fs::create_dir_all(&unpacked).map_err(|e| e.to_string())?;
                std::fs::copy(&file, unpacked.join(format!("{}.exe", id))).map_err(|e| e.to_string())?;
            } else {
                let seven = crate::bin_dir(&app).join("7z.exe");
                let out_arg = format!("-o{}", unpacked.display());
                let in_arg = file.to_string_lossy().to_string();
                let x_args = ["x", "-y", out_arg.as_str(), in_arg.as_str()];
                let o = tokio::select! {
                    r = run(&seven, &x_args, Some(&work), 600) => r.map_err(|e| format!("extract: {e}"))?,
                    _ = cancel.notified() => return Err("cancelled: Cancelled.".into()),
                };
                if o.code != 0 {
                    return Err(format!("extract: the archive could not be unpacked ({}).", o.text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("")));
                }
            }
            let staged = work.join("staged");
            lay_out(&id, &unpacked, &staged)?;
            if !complete(&id, &staged) {
                return Err("extract: the download is missing files this engine needs.".into());
            }
            // 4. smoke test, in place (the folder name is the version, so it is tested where it will run)
            emit(&app, &id, "testing", 0, 0, 0);
            let reported = smoke(&id, &staged, args.expect.as_deref(), &work.join("smoke")).await?;
            // 5. keep it, ready to be switched
            // the marker goes in before the folder gets its final name, and the rename is one step on the same
            // volume (the temp folder is inside the engines folder), so `dest` is either absent or complete
            std::fs::write(staged.join(".tested"), reported.as_bytes()).map_err(|e| e.to_string())?;
            std::fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
            // `dest` can only hold an untested leftover here (existing_install ran under this engine's install slot)
            let _ = std::fs::remove_dir_all(&dest);
            std::fs::rename(&staged, &dest).map_err(|e| format!("disk: the new version could not be put in place ({e})."))?;
            // older tested-but-never-switched versions are superseded
            let found: Vec<String> = std::fs::read_dir(dest.parent().unwrap())
                .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect())
                .unwrap_or_default();
            let slot = read_active().remove(&id).unwrap_or_default();
            for v in prunable(&found, slot.active.as_deref(), slot.previous.as_deref(), &version) {
                delete_version(&id, &v);
            }
            emit(&app, &id, "ready", 0, 0, 0);
            Ok(reported)
        }
        .await;
        state.done(&format!("install:{id}"));
        state.end(&id);
        let _ = std::fs::remove_dir_all(&work);
        res
    }
    #[cfg(not(windows))]
    {
        let _ = (app, state, args);
        Err("network: engine updates need Windows.".into())
    }
}

/// Drop everything an interrupted or discarded install left behind (temp downloads), keep active/previous/pending.
#[tauri::command(async)]
pub fn engine_cleanup() {
    let _ = std::fs::remove_dir_all(tmp_root());
}

fn delete_version(id: &str, version: &str) {
    if safe_version(version).is_some() {
        let d = version_dir(id, version);
        if d.starts_with(engines_root()) {
            clear_readonly(&d);
            let _ = std::fs::remove_dir_all(d); // may fail while a process still runs from it; retried on the next switch
        }
    }
}

/// Switch to a tested version. Refused ("busy: …") while a process of that engine is running.
#[tauri::command(async)]
pub fn engine_activate(procs: State<'_, Arc<crate::Procs>>, id: String, version: String) -> Result<(), String> {
    let sp = spec(&id).ok_or("Unknown engine.")?;
    let version = safe_version(&version).ok_or("Invalid version.")?;
    let dir = version_dir(&id, &version);
    if !complete(&id, &dir) || !dir.join(".tested").exists() {
        return Err(format!("{} {version} is not installed or has not passed its test.", sp.name));
    }
    if let Some(p) = busy_with(&procs, &id) {
        return Err(format!("busy: {} is running ({p}).", sp.name));
    }
    let mut all = read_active();
    let slot = all.entry(id.clone()).or_default();
    let old_prev = slot.previous.take();
    slot.previous = slot.active.take(); // None = the bundled copy
    slot.active = Some(version.clone());
    let new_prev = slot.previous.clone();
    write_active(&all)?;
    if let Some(p) = old_prev {
        if Some(&p) != new_prev.as_ref() && p != version {
            delete_version(&id, &p);
        }
    }
    Ok(())
}

/// Go back to the previous version (or to the bundled copy). The version being left stays as the new "previous"
/// only if it was an update; Kit keeps at most one old version.
#[tauri::command(async)]
pub fn engine_rollback(procs: State<'_, Arc<crate::Procs>>, id: String) -> Result<String, String> {
    let sp = spec(&id).ok_or("Unknown engine.")?;
    if let Some(p) = busy_with(&procs, &id) {
        return Err(format!("busy: {} is running ({p}).", sp.name));
    }
    let mut all = read_active();
    let slot = all.get_mut(&id).ok_or("There is nothing to roll back.")?;
    let Some(left) = slot.active.take() else { return Err("There is nothing to roll back.".into()) };
    let target = slot.previous.take().filter(|p| complete(&id, &version_dir(&id, p)));
    slot.active = target.clone();
    slot.previous = None;
    write_active(&all)?;
    delete_version(&id, &left);
    Ok(target.unwrap_or_else(|| "bundled".into()))
}

#[tauri::command]
pub fn engines_root_path() -> String {
    engines_root().to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_install_per_engine() {
        let e = Engines::default();
        assert!(e.begin("ffmpeg"));
        assert!(!e.begin("ffmpeg"), "a second install of the same engine is refused");
        assert!(e.begin("yt-dlp"), "other engines are independent");
        e.end("ffmpeg");
        assert!(e.begin("ffmpeg"), "released after the install ends");
    }

    #[test]
    fn pending_is_deterministic_and_newest() {
        use std::time::{Duration, SystemTime};
        let t0 = SystemTime::UNIX_EPOCH + Duration::from_secs(1000);
        let older = ("v1".to_string(), Some(t0));
        let newer = ("v2".to_string(), Some(t0 + Duration::from_secs(60)));
        let active = ("v0".to_string(), Some(t0 + Duration::from_secs(120)));
        for order in [vec![older.clone(), newer.clone(), active.clone()], vec![active.clone(), newer.clone(), older.clone()]] {
            assert_eq!(pick_pending(&order, Some("v0"), None).as_deref(), Some("v2"));
        }
        assert_eq!(pick_pending(&[older.clone(), active.clone()], Some("v0"), Some("v1")), None, "active and previous are never pending");
        assert_eq!(pick_pending(&[], None, None), None);
    }

    #[test]
    fn install_prunes_superseded_versions() {
        let found: Vec<String> = ["v1", "v2", "v3", "v4"].iter().map(|s| s.to_string()).collect();
        assert_eq!(prunable(&found, Some("v3"), Some("v2"), "v4"), vec!["v1".to_string()]);
        assert!(prunable(&found, None, None, "v4").contains(&"v1".to_string()));
        assert!(!prunable(&found, None, None, "v4").contains(&"v4".to_string()));
    }

    #[test]
    fn hosts_policy() {
        assert!(update_url_ok("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest"));
        assert!(update_url_ok("https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe"));
        assert!(update_url_ok("https://exiftool.org/ver.txt"));
        assert!(update_url_ok("https://netcologne.dl.sourceforge.net/project/exiftool/x.zip"));
        assert!(!update_url_ok("http://api.github.com/x"), "https only");
        assert!(!update_url_ok("https://api.github.com.evil.com/x"));
        assert!(!update_url_ok("https://evil.com@api.github.com/x"));
        assert!(!update_url_ok("https://api.github.com:8443/x"));
        assert!(!update_url_ok("https://example.org/"));
        assert!(!update_url_ok("file:///C:/x"));
        assert_eq!(update_url_ok("http://127.0.0.1:5999/x"), cfg!(debug_assertions));
        assert!(!update_url_ok("http://192.168.1.5/x"));
    }

    /// AUD-009: no checksum = refused (unless the user chose otherwise); the URL must be the engine's own project.
    #[test]
    fn install_policy_fails_closed() {
        let yt = spec("yt-dlp").unwrap();
        let good = "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe";
        let sha = "a".repeat(64);
        assert!(check_install_policy(yt, good, Some(&sha), false).is_ok());
        assert!(check_install_policy(yt, good, None, false).unwrap_err().starts_with("verify:"), "no checksum: refused by default");
        assert!(check_install_policy(yt, good, None, true).is_ok(), "explicit user choice");
        assert!(check_install_policy(yt, good, Some("zz"), true).is_err(), "a malformed checksum is never accepted");
        // allowed host, wrong project
        assert!(check_install_policy(yt, "https://github.com/someone/x/releases/download/v1/yt-dlp.exe", Some(&sha), false).unwrap_err().starts_with("blocked:"));
        assert!(check_install_policy(yt, "https://github.com/yt-dlp/yt-dlp-evil/releases/download/v1/a.exe", Some(&sha), false).is_err());
        assert!(check_install_policy(yt, "https://github.com/yt-dlp/yt-dlp/releases/download", Some(&sha), false).is_err());
        // another engine's project is not this engine's
        assert!(check_install_policy(spec("qpdf").unwrap(), good, Some(&sha), false).is_err());
        let ex = spec("exiftool").unwrap();
        assert!(check_install_policy(ex, "https://sourceforge.net/projects/exiftool/files/exiftool-13.69_64.zip/download", Some(&sha), false).is_ok());
        assert!(check_install_policy(ex, "https://sourceforge.net/projects/other/files/x.zip/download", Some(&sha), false).is_err());
        assert!(check_install_policy(ex, "https://exiftool.org/exiftool-13.69_64.zip", None, false).is_err());
    }

    /// AUD-009: a redirect target is judged by the same host rules (CDN mirrors of SourceForge yes, others no).
    #[test]
    fn redirect_targets_use_the_host_policy() {
        assert!(update_url_ok("https://release-assets.githubusercontent.com/github-production-release-asset/1/2"));
        assert!(update_url_ok("https://netcologne.dl.sourceforge.net/project/exiftool/x.zip"));
        assert!(!update_url_ok("https://evil.example/x.zip"));
        assert!(!update_url_ok("http://netcologne.dl.sourceforge.net/x.zip"), "no downgrade to http");
        assert!(!update_url_ok("https://dl.sourceforge.net.evil.com/x.zip"));
    }

    #[test]
    fn versions_and_labels() {
        assert_eq!(parse_version("ffmpeg", "ffmpeg version n9.1-55-g7b14643730-20261218 Copyright (c) 2000-2026").as_deref(), Some("n9.1-55-g7b14643730-20261218"));
        assert_eq!(parse_version("qpdf", "qpdf version 12.4.3\nRun qpdf --copyright").as_deref(), Some("12.4.3"));
        assert_eq!(parse_version("qpdf", "engines-test\\.tmp\\staged\\qpdf version 12.4.3\r\nRun x --copyright").as_deref(), Some("12.4.3"), "name with a path in front");
        assert_eq!(parse_version("7zip", "\n7-Zip 26.06 (x64) : Copyright (c) 1999-2026 Igor Pavlov : 2026-11-06\n").as_deref(), Some("26.06"));
        assert_eq!(parse_version("exiftool", "perl: warning: Setting locale failed.\nLC_ALL = \"C.UTF-8\"\n13.69").as_deref(), Some("13.69"));
        assert_eq!(parse_version("yt-dlp", "2026.12.12\n").as_deref(), Some("2026.12.12"));
        assert!(safe_version("2026.12.12").is_some() && safe_version("n9.1-55-g7b14").is_some());
        assert!(safe_version("..").is_none() && safe_version("a/b").is_none() && safe_version("a b").is_none() && safe_version("").is_none());
        assert_eq!(engine_of_program("ffprobe"), Some("ffmpeg"));
        assert_eq!(engine_of_program("7z"), Some("7zip"));
        assert_eq!(engine_of_program("soffice"), None);
    }

    /// The key the frontend sends must be the one serde reads: a misnamed key silently meant "never confirmed".
    #[test]
    fn install_args_read_allow_unverified() {
        let a: InstallArgs = serde_json::from_str(r#"{"id":"qpdf","version":"1","url":"https://github.com/qpdf/qpdf/x.zip","sha256":null,"allow_unverified":true,"archive":"zip","expect":null}"#).unwrap();
        assert!(a.allow_unverified);
        let b: InstallArgs = serde_json::from_str(r#"{"id":"qpdf","version":"1","url":"u","sha256":null,"archive":"zip","expect":null}"#).unwrap();
        assert!(!b.allow_unverified);
    }

    #[test]
    fn listing_names() {
        assert!(has_name("  Enc  libx264   H.264\n V....D libx265 HEVC", "libx265") || has_name(" V....D libx265  HEVC", "libx265"));
        assert!(!has_name(" V....D libx2650  HEVC", "libx265"));
    }
}
