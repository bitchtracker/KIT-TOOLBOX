//! Hardware video encoder detection: runs a tiny test encode for every candidate (NVENC / QSV / AMF),
//! caches the result in %APPDATA%\Kit\encoders.json, and re-tests when the GPU driver version changes.
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;
use tauri::AppHandle;
use tokio::process::Command;

#[derive(Serialize, Deserialize, Clone)]
pub struct Encoder {
    id: String,
    label: String,
    codec: String,
    vendor: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct EncoderInfo {
    driver: String,
    encoders: Vec<Encoder>,
    tested_at: u64,
}

const CANDIDATES: [(&str, &str, &str, &str); 9] = [
    ("h264_nvenc", "NVIDIA NVENC H.264", "h264", "nvidia"),
    ("hevc_nvenc", "NVIDIA NVENC H.265", "hevc", "nvidia"),
    ("av1_nvenc", "NVIDIA NVENC AV1", "av1", "nvidia"),
    ("h264_qsv", "Intel Quick Sync H.264", "h264", "intel"),
    ("hevc_qsv", "Intel Quick Sync H.265", "hevc", "intel"),
    ("av1_qsv", "Intel Quick Sync AV1", "av1", "intel"),
    ("h264_amf", "AMD AMF H.264", "h264", "amd"),
    ("hevc_amf", "AMD AMF H.265", "hevc", "amd"),
    ("av1_amf", "AMD AMF AV1", "av1", "amd"),
];

fn data_dir() -> PathBuf {
    crate::paths::kit_data()
}

fn cache_path() -> PathBuf {
    data_dir().join("encoders.json")
}

fn read_cache() -> Option<EncoderInfo> {
    let s = std::fs::read_to_string(cache_path()).ok()?;
    serde_json::from_str(&s).ok()
}

fn write_cache(info: &EncoderInfo) {
    let dir = data_dir();
    let tmp = dir.join("encoders.json.tmp");
    let Ok(text) = serde_json::to_string(info) else { return };
    if std::fs::write(&tmp, text).is_err() {
        return;
    }
    let dest = dir.join("encoders.json");
    if std::fs::rename(&tmp, &dest).is_err() {
        let _ = std::fs::remove_file(&dest);
        let _ = std::fs::rename(&tmp, &dest);
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// A signature of the installed GPU driver versions (display adapter class registry keys).
#[cfg(windows)]
fn driver_signature() -> String {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegGetValueW, RegOpenKeyExW, RegCloseKey, HKEY, HKEY_LOCAL_MACHINE, KEY_READ, RRF_RT_REG_SZ};
    let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let mut versions: Vec<String> = Vec::new();
    let base = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    for i in 0..64 {
        let path = format!("{base}\\{i:04}");
        let pw = wide(&path);
        let mut h = HKEY::default();
        let opened = unsafe { RegOpenKeyExW(HKEY_LOCAL_MACHINE, PCWSTR(pw.as_ptr()), Some(0), KEY_READ, &mut h) };
        if opened != windows::Win32::Foundation::ERROR_SUCCESS {
            continue;
        }
        let name = wide("DriverVersion");
        let mut ty = Default::default();
        let mut size = 0u32;
        let r = unsafe { RegGetValueW(h, PCWSTR::null(), PCWSTR(name.as_ptr()), RRF_RT_REG_SZ, Some(&mut ty), None, Some(&mut size)) };
        if r == windows::Win32::Foundation::ERROR_SUCCESS && size >= 2 {
            let mut buf = vec![0u16; (size as usize).div_ceil(2)];
            let r = unsafe { RegGetValueW(h, PCWSTR::null(), PCWSTR(name.as_ptr()), RRF_RT_REG_SZ, Some(&mut ty), Some(buf.as_mut_ptr() as *mut _), Some(&mut size)) };
            if r == windows::Win32::Foundation::ERROR_SUCCESS {
                let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                let v = String::from_utf16_lossy(&buf[..end]).trim().to_string();
                if !v.is_empty() {
                    versions.push(v);
                }
            }
        }
        unsafe { let _ = RegCloseKey(h); }
    }
    versions.sort();
    versions.dedup();
    versions.join("|")
}

#[cfg(not(windows))]
fn driver_signature() -> String {
    String::new()
}

/// Outcome of one test encode. Only `Works` and `Unsupported` are facts about the machine;
/// `Unknown` (timeout, ffmpeg could not start, killed) says nothing and must not be remembered.
#[derive(Debug, PartialEq, Clone, Copy)]
enum Probe {
    Works,
    Unsupported,
    Unknown,
}

async fn test_encoder(ffmpeg: &PathBuf, id: &str) -> Probe {
    let mut cmd: Command = crate::base_command(ffmpeg);
    cmd.args([
        "-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=256x256:r=30",
        "-frames:v", "15", "-pix_fmt", "yuv420p", "-c:v", id, "-f", "null", "NUL",
    ]);
    let Ok(mut child) = cmd.spawn() else { return Probe::Unknown };
    match tokio::time::timeout(Duration::from_secs(12), child.wait()).await {
        Ok(Ok(status)) => probe_from_exit(status.code()),
        _ => {
            let _ = child.kill().await;
            Probe::Unknown
        }
    }
}

/// ffmpeg exits 0 when the encoder ran; any other exit code after a clean start means it is not usable here.
/// No exit code (the process was terminated) tells us nothing.
fn probe_from_exit(code: Option<i32>) -> Probe {
    match code {
        Some(0) => Probe::Works,
        Some(_) => Probe::Unsupported,
        None => Probe::Unknown,
    }
}

/// What the cache is valid for: the GPU driver versions plus the ffmpeg build that ran the tests.
fn cache_key(driver: &str, ffmpeg: &std::path::Path) -> String {
    let meta = std::fs::metadata(ffmpeg).ok();
    let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let modified = meta
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{driver}|{}|{len}|{modified}", ffmpeg.display())
}

/// Only a run where every probe gave a clear answer may be written to the cache.
fn cacheable(results: &[Probe]) -> bool {
    !results.contains(&Probe::Unknown)
}

static DETECT_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Detect working hardware encoders (cached; forced re-test with `force`, automatic when the driver or ffmpeg changed).
#[tauri::command]
pub async fn video_encoders(app: AppHandle, procs: tauri::State<'_, std::sync::Arc<crate::Procs>>, force: bool) -> Result<EncoderInfo, String> {
    let ffmpeg = crate::resolve_program(&app, "ffmpeg")?;
    let key = cache_key(&driver_signature(), &ffmpeg);
    let _one_at_a_time = DETECT_LOCK.lock().await; // concurrent callers wait and then reuse the fresh cache
    if !force {
        if let Some(c) = read_cache() {
            if c.driver == key && c.tested_at > 0 {
                return Ok(c);
            }
        }
    }
    let _running = crate::ProgramGuard::new(&procs, "ffmpeg");
    let mut encoders = Vec::new();
    let mut results = Vec::new();
    for (id, label, codec, vendor) in CANDIDATES {
        let r = test_encoder(&ffmpeg, id).await;
        results.push(r);
        if r == Probe::Works {
            encoders.push(Encoder { id: id.to_string(), label: label.to_string(), codec: codec.to_string(), vendor: vendor.to_string() });
        }
    }
    let info = EncoderInfo { driver: key, encoders, tested_at: now_ms() };
    if cacheable(&results) {
        write_cache(&info);
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AUD-026: a timeout / killed / failed-to-start test is not "encoder missing" and must not be cached.
    #[test]
    fn only_clear_answers_are_cached() {
        assert_eq!(probe_from_exit(Some(0)), Probe::Works);
        assert_eq!(probe_from_exit(Some(1)), Probe::Unsupported);
        assert_eq!(probe_from_exit(None), Probe::Unknown);
        assert!(cacheable(&[Probe::Works, Probe::Unsupported]));
        assert!(!cacheable(&[Probe::Unsupported, Probe::Unknown]));
    }

    /// AUD-026: a different ffmpeg build or driver invalidates the cache.
    #[test]
    fn cache_key_changes_with_driver_and_ffmpeg() {
        let d = std::env::temp_dir().join(format!("kit-enc-key-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join("ffmpeg.exe");
        std::fs::write(&f, b"one").unwrap();
        let a = cache_key("drv1", &f);
        assert_ne!(a, cache_key("drv2", &f));
        std::fs::write(&f, b"another build").unwrap();
        assert_ne!(a, cache_key("drv1", &f));
        let _ = std::fs::remove_dir_all(&d);
    }
}
