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
    let d = dirs::data_dir().unwrap_or_else(std::env::temp_dir).join("Kit");
    let _ = std::fs::create_dir_all(&d);
    d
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

async fn test_encoder(ffmpeg: &PathBuf, id: &str) -> bool {
    let mut cmd: Command = crate::base_command(ffmpeg);
    cmd.args([
        "-hide_banner", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=256x256:r=30",
        "-frames:v", "15", "-pix_fmt", "yuv420p", "-c:v", id, "-f", "null", "NUL",
    ]);
    let Ok(mut child) = cmd.spawn() else { return false };
    match tokio::time::timeout(Duration::from_secs(12), child.wait()).await {
        Ok(Ok(status)) => status.success(),
        _ => {
            let _ = child.kill().await;
            false
        }
    }
}

/// Detect working hardware encoders (cached; forced re-test with `force`, automatic when the driver changed).
#[tauri::command]
pub async fn video_encoders(app: AppHandle, force: bool) -> Result<EncoderInfo, String> {
    let driver = driver_signature();
    if !force {
        if let Some(c) = read_cache() {
            if c.driver == driver && c.tested_at > 0 {
                return Ok(c);
            }
        }
    }
    let ffmpeg = crate::resolve_program(&app, "ffmpeg")?;
    let mut encoders = Vec::new();
    for (id, label, codec, vendor) in CANDIDATES {
        if test_encoder(&ffmpeg, id).await {
            encoders.push(Encoder { id: id.to_string(), label: label.to_string(), codec: codec.to_string(), vendor: vendor.to_string() });
        }
    }
    let info = EncoderInfo { driver, encoders, tested_at: now_ms() };
    write_cache(&info);
    Ok(info)
}
