//! Phase 3 Windows system utilities: Keep Awake, Presentation Mode, Clean Keyboard, Dead Pixel Test,
//! Wi-Fi Passwords, Mouse Settings, Display Control (DDC/CI), Windows Tweaks, Unblock Downloaded File,
//! Startup Items, Eject Drives, Uninstall App. Storage/disk speed live in storage.rs, the network
//! speed test in netspeed.rs and clipboard history in clipboard.rs.

use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

pub(crate) use crate::paths::kit_data;

pub(crate) fn read_json(name: &str) -> Option<serde_json::Value> {
    std::fs::read_to_string(kit_data().join(name)).ok().and_then(|s| serde_json::from_str(&s).ok())
}

/// Saves state that an undo/restore depends on. Callers MUST abort the system change when this fails.
pub(crate) fn write_json(name: &str, v: &serde_json::Value) -> Result<(), String> {
    write_json_in(&kit_data(), name, v)
}

fn write_json_in(dir: &std::path::Path, name: &str, v: &serde_json::Value) -> Result<(), String> {
    // Write a temp file and swap it in, so a crash can't leave a half-written state file behind.
    let tmp = dir.join(format!("{name}.tmp"));
    std::fs::write(&tmp, v.to_string()).map_err(|e| format!("Could not save Kit's undo data ({e}); nothing was changed"))?;
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};
        let from = wide(&tmp.to_string_lossy());
        let to = wide(&dir.join(name).to_string_lossy());
        if let Err(e) = unsafe { MoveFileExW(PCWSTR(from.as_ptr()), PCWSTR(to.as_ptr()), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) } {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("Could not save Kit's undo data ({}); nothing was changed", e.message()));
        }
    }
    #[cfg(not(windows))]
    {
        if let Err(e) = std::fs::rename(&tmp, dir.join(name)) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("Could not save Kit's undo data ({e}); nothing was changed"));
        }
    }
    Ok(())
}

/// Absolute path of a program in the Windows system folder. Bare names are never handed to ShellExecute,
/// which would search the current directory first; a name that already has a path is returned as is.
pub(crate) fn system_exe(program: &str) -> String {
    if program.contains(['\\', '/']) {
        return program.to_string();
    }
    let root = std::env::var("SystemRoot").or_else(|_| std::env::var("windir")).unwrap_or_else(|_| r"C:\Windows".into());
    format!(r"{}\System32\{}", root.trim_end_matches('\\'), program)
}

pub(crate) fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

// ------------------------------------------------------------------ elevation (shared by Phase 4C tools)

/// True when Kit itself runs elevated (as administrator).
#[cfg(windows)]
pub(crate) fn is_elevated_sync() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut tok = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok).is_err() {
            return false;
        }
        let mut e = TOKEN_ELEVATION::default();
        let mut len = 0u32;
        let ok = GetTokenInformation(tok, TokenElevation, Some(&mut e as *mut _ as *mut _), std::mem::size_of::<TOKEN_ELEVATION>() as u32, &mut len).is_ok();
        let _ = CloseHandle(tok);
        ok && e.TokenIsElevated != 0
    }
}
#[cfg(not(windows))]
pub(crate) fn is_elevated_sync() -> bool {
    false
}

#[tauri::command]
pub fn is_elevated() -> bool {
    is_elevated_sync()
}

/// Run one program elevated (UAC prompt, "runas"), hidden, and wait for it. Returns its exit code.
/// Only for single, specific actions (save hosts, write a system variable, end an elevated process);
/// Kit itself never asks for administrator rights at launch. Blocking: call from a worker thread.
/// `Err("cancelled")` when the user declines the UAC prompt.
#[cfg(windows)]
pub(crate) fn run_elevated(program: &str, params: &str) -> Result<u32, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, WAIT_OBJECT_0};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
    let exe = system_exe(program);
    let verb = wide("runas");
    let file = wide(&exe);
    let args = wide(params);
    let cwd = wide(std::path::Path::new(&exe).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default().as_str());
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(args.as_ptr()),
        lpDirectory: PCWSTR(cwd.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    unsafe {
        if let Err(e) = ShellExecuteExW(&mut info) {
            if e.code() == ERROR_CANCELLED.to_hresult() {
                return Err("cancelled".into());
            }
            return Err(format!("Could not start the administrator helper: {}", e.message()));
        }
        if info.hProcess.is_invalid() {
            return Err("The administrator helper did not start".into());
        }
        // The helpers (reg import, copy, taskkill) finish in moments; do not park a thread forever on a hung one.
        let w = WaitForSingleObject(info.hProcess, 120_000);
        let mut code = 1u32;
        let got = GetExitCodeProcess(info.hProcess, &mut code).is_ok();
        let _ = CloseHandle(info.hProcess);
        if w != WAIT_OBJECT_0 || !got {
            return Err("The administrator helper did not finish in time".into());
        }
        Ok(code)
    }
}
#[cfg(not(windows))]
pub(crate) fn run_elevated(_: &str, _: &str) -> Result<u32, String> {
    Err("only on Windows".into())
}

/// A payload file handed to an elevated helper (`reg import`, `copy`), safe against being swapped while the UAC
/// prompt is open: the name is random (128 bits, created with `create_new`), and once written the file is
/// re-opened with a sharing mode that refuses every other writer and deleter and its content is compared with
/// what was meant to be written, so what the elevated process reads is exactly `bytes`. The lock is held until
/// the value is dropped, which also deletes the file.
pub(crate) struct StagedFile {
    path: PathBuf,
    lock: Option<std::fs::File>,
}

impl StagedFile {
    pub(crate) fn new(prefix: &str, ext: &str, bytes: &[u8]) -> Result<StagedFile, String> {
        use std::io::{Read, Write};
        let mut rnd = [0u8; 16];
        getrandom::fill(&mut rnd).map_err(|e| format!("no random source: {e}"))?;
        let hex: String = rnd.iter().map(|b| format!("{b:02x}")).collect();
        let path = std::env::temp_dir().join(format!("kit-{prefix}-{hex}.{ext}"));
        // `create_new` fails if the name exists, and then nothing is ours to remove.
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
        let mut staged = StagedFile { path, lock: None };
        // Any failure below drops `staged`, which removes the file again.
        f.write_all(bytes).map_err(|e| e.to_string())?;
        f.flush().map_err(|e| e.to_string())?;
        drop(f);
        let mut opts = std::fs::OpenOptions::new();
        opts.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // FILE_SHARE_READ only: nobody else can open it for writing or deleting while we hold the handle.
            opts.share_mode(windows::Win32::Storage::FileSystem::FILE_SHARE_READ.0);
        }
        let mut lock = opts.open(&staged.path).map_err(|e| e.to_string())?;
        let mut back = Vec::with_capacity(bytes.len());
        lock.read_to_end(&mut back).map_err(|e| e.to_string())?;
        if back != bytes {
            return Err("the temporary file was changed by another program".into());
        }
        staged.lock = Some(lock);
        Ok(staged)
    }

    pub(crate) fn path(&self) -> &std::path::Path {
        &self.path
    }
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        drop(self.lock.take());
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Run blocking work (registry, shell, disk) off the UI thread; Tauri runs plain `fn` commands on the main thread.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// Start a second, elevated Kit window and close this one (the "Restart as administrator" button).
#[tauri::command]
pub fn restart_as_admin(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW};
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let verb = wide("runas");
        let file = wide(&exe.to_string_lossy());
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOASYNC,
            lpVerb: PCWSTR(verb.as_ptr()),
            lpFile: PCWSTR(file.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe { ShellExecuteExW(&mut info) }.map_err(|e| {
            if e.code() == windows::Win32::Foundation::ERROR_CANCELLED.to_hresult() { "cancelled".to_string() } else { e.message() }
        })?;
        app.exit(0);
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("only on Windows".into())
    }
}

// ------------------------------------------------------------------ registry helpers

#[cfg(windows)]
pub(crate) mod reg {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{ERROR_SUCCESS, WIN32_ERROR};
    use windows::Win32::System::Registry::*;

    pub fn w(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn get_raw(root: HKEY, path: &str, name: Option<&str>) -> Option<(u32, Vec<u8>)> {
        let pw = w(path);
        let nw = name.map(w);
        let nptr = match &nw {
            Some(v) => PCWSTR(v.as_ptr()),
            None => PCWSTR::null(),
        };
        let mut ty = REG_VALUE_TYPE::default();
        let mut size = 0u32;
        // RRF_NOEXPAND: return REG_EXPAND_SZ values unexpanded, and keep their real type
        let flags = RRF_RT_ANY | RRF_NOEXPAND;
        let r = unsafe { RegGetValueW(root, PCWSTR(pw.as_ptr()), nptr, flags, Some(&mut ty), None, Some(&mut size)) };
        if r != ERROR_SUCCESS {
            return None;
        }
        let mut buf = vec![0u8; (size as usize).max(1)];
        let r = unsafe { RegGetValueW(root, PCWSTR(pw.as_ptr()), nptr, flags, Some(&mut ty), Some(buf.as_mut_ptr() as *mut _), Some(&mut size)) };
        if r != ERROR_SUCCESS {
            return None;
        }
        buf.truncate(size as usize);
        Some((ty.0, buf))
    }

    pub fn get_dword(root: HKEY, path: &str, name: Option<&str>) -> Option<u32> {
        let (ty, b) = get_raw(root, path, name)?;
        if ty != REG_DWORD.0 || b.len() < 4 {
            return None;
        }
        Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    pub fn get_string(root: HKEY, path: &str, name: Option<&str>) -> Option<String> {
        get_string_typed(root, path, name).map(|(s, _)| s)
    }

    /// Like get_string, but also returns the registry value type (REG_SZ / REG_EXPAND_SZ).
    pub fn get_string_typed(root: HKEY, path: &str, name: Option<&str>) -> Option<(String, u32)> {
        let (ty, b) = get_raw(root, path, name)?;
        if ty != REG_SZ.0 && ty != REG_EXPAND_SZ.0 {
            return None;
        }
        let units: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        let len = units.iter().position(|&c| c == 0).unwrap_or(units.len());
        Some((String::from_utf16_lossy(&units[..len]), ty))
    }

    pub fn exists(root: HKEY, path: &str) -> bool {
        let pw = w(path);
        let mut h = HKEY::default();
        let r = unsafe { RegOpenKeyExW(root, PCWSTR(pw.as_ptr()), Some(0), KEY_READ, &mut h) };
        if r == ERROR_SUCCESS {
            unsafe {
                let _ = RegCloseKey(h);
            }
            true
        } else {
            false
        }
    }

    fn create(root: HKEY, path: &str) -> Result<HKEY, String> {
        let pw = w(path);
        let mut h = HKEY::default();
        let r = unsafe {
            RegCreateKeyExW(root, PCWSTR(pw.as_ptr()), None, PCWSTR::null(), REG_OPTION_NON_VOLATILE, KEY_READ | KEY_SET_VALUE, None, &mut h, None)
        };
        if r == ERROR_SUCCESS {
            Ok(h)
        } else {
            Err(format!("Windows refused to change this setting (it may need administrator rights)"))
        }
    }

    pub fn set_dword(root: HKEY, path: &str, name: Option<&str>, v: u32) -> Result<(), String> {
        let h = create(root, path)?;
        let nw = name.map(w);
        let ptr = nw.as_ref().map_or(PCWSTR::null(), |x| PCWSTR(x.as_ptr()));
        let r = unsafe { RegSetValueExW(h, ptr, None, REG_DWORD, Some(&v.to_le_bytes())) };
        unsafe {
            let _ = RegCloseKey(h);
        }
        if r == ERROR_SUCCESS { Ok(()) } else { Err("Windows refused to write this setting (it may need administrator rights)".into()) }
    }

    pub fn set_string(root: HKEY, path: &str, name: Option<&str>, v: &str) -> Result<(), String> {
        set_string_typed(root, path, name, v, REG_SZ.0)
    }

    pub fn set_string_typed(root: HKEY, path: &str, name: Option<&str>, v: &str, ty: u32) -> Result<(), String> {
        let h = create(root, path)?;
        let nw = name.map(w);
        let ptr = nw.as_ref().map_or(PCWSTR::null(), |x| PCWSTR(x.as_ptr()));
        let wv: Vec<u16> = v.encode_utf16().chain(std::iter::once(0)).collect();
        let bytes: &[u8] = unsafe { std::slice::from_raw_parts(wv.as_ptr() as *const u8, wv.len() * 2) };
        let ty = if ty == REG_EXPAND_SZ.0 { REG_EXPAND_SZ } else { REG_SZ };
        let r = unsafe { RegSetValueExW(h, ptr, None, ty, Some(bytes)) };
        unsafe {
            let _ = RegCloseKey(h);
        }
        if r == ERROR_SUCCESS { Ok(()) } else { Err("Windows refused to write this setting (it may need administrator rights)".into()) }
    }

    pub fn delete_value(root: HKEY, path: &str, name: &str) -> Result<(), String> {
        let pw = w(path);
        let nw = w(name);
        let mut h = HKEY::default();
        let r = unsafe { RegOpenKeyExW(root, PCWSTR(pw.as_ptr()), Some(0), KEY_SET_VALUE, &mut h) };
        if r != ERROR_SUCCESS {
            return Err("Windows could not open this setting".into());
        }
        let r = unsafe { RegDeleteValueW(h, PCWSTR(nw.as_ptr())) };
        unsafe {
            let _ = RegCloseKey(h);
        }
        if r == ERROR_SUCCESS || r == WIN32_ERROR(2) { Ok(()) } else { Err("Windows refused to remove this setting".into()) }
    }

    pub fn delete_tree(root: HKEY, path: &str) -> Result<(), String> {
        let pw = w(path);
        let r = unsafe { RegDeleteTreeW(root, PCWSTR(pw.as_ptr())) };
        if r == ERROR_SUCCESS || r == WIN32_ERROR(2) { Ok(()) } else { Err("Windows refused to remove this setting (it may need administrator rights)".into()) }
    }

    /// All string values of a key.
    pub fn enum_values(root: HKEY, path: &str) -> Vec<(String, String)> {
        let mut out = Vec::new();
        let pw = w(path);
        let mut h = HKEY::default();
        if unsafe { RegOpenKeyExW(root, PCWSTR(pw.as_ptr()), Some(0), KEY_READ, &mut h) } != ERROR_SUCCESS {
            return out;
        }
        let mut idx = 0u32;
        loop {
            let mut name = [0u16; 1024];
            let mut namelen = name.len() as u32;
            let mut tyv = 0u32;
            let mut data = [0u8; 16384];
            let mut datalen = data.len() as u32;
            let r = unsafe {
                RegEnumValueW(h, idx, Some(windows::core::PWSTR(name.as_mut_ptr())), &mut namelen, None, Some(&mut tyv), Some(data.as_mut_ptr()), Some(&mut datalen))
            };
            if r != ERROR_SUCCESS {
                break;
            }
            idx += 1;
            if tyv == REG_SZ.0 || tyv == REG_EXPAND_SZ.0 {
                let units: Vec<u16> = data[..datalen as usize].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                let len = units.iter().position(|&c| c == 0).unwrap_or(units.len());
                let nm = String::from_utf16_lossy(&name[..(namelen as usize).min(1023)]);
                out.push((nm, String::from_utf16_lossy(&units[..len])));
            }
        }
        unsafe {
            let _ = RegCloseKey(h);
        }
        out
    }

    /// All REG_SZ / REG_EXPAND_SZ values of a key with their type, any length (buffers sized
    /// from RegQueryInfoKeyW). `None` when the key does not exist.
    pub fn enum_values_typed(root: HKEY, path: &str) -> Option<Vec<(String, String, u32)>> {
        let pw = w(path);
        let mut h = HKEY::default();
        if unsafe { RegOpenKeyExW(root, PCWSTR(pw.as_ptr()), Some(0), KEY_READ, &mut h) } != ERROR_SUCCESS {
            return None;
        }
        let mut out = Vec::new();
        let (mut maxname, mut maxdata) = (0u32, 0u32);
        unsafe {
            let _ = RegQueryInfoKeyW(h, None, None, None, None, None, None, None, Some(&mut maxname), Some(&mut maxdata), None, None);
        }
        let mut name = vec![0u16; maxname as usize + 2];
        let mut data = vec![0u8; maxdata as usize + 4];
        let mut idx = 0u32;
        loop {
            let mut namelen = name.len() as u32;
            let mut tyv = 0u32;
            let mut datalen = data.len() as u32;
            let r = unsafe {
                RegEnumValueW(h, idx, Some(windows::core::PWSTR(name.as_mut_ptr())), &mut namelen, None, Some(&mut tyv), Some(data.as_mut_ptr()), Some(&mut datalen))
            };
            if r == windows::Win32::Foundation::ERROR_MORE_DATA {
                // a value grew while enumerating; enlarge and retry the same index
                name.resize(name.len() * 2, 0);
                data.resize(data.len() * 2 + 1024, 0);
                continue;
            }
            if r != ERROR_SUCCESS {
                break;
            }
            idx += 1;
            if tyv == REG_SZ.0 || tyv == REG_EXPAND_SZ.0 {
                let units: Vec<u16> = data[..datalen as usize].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                let len = units.iter().position(|&c| c == 0).unwrap_or(units.len());
                let nm = String::from_utf16_lossy(&name[..namelen as usize]);
                out.push((nm, String::from_utf16_lossy(&units[..len]), tyv));
            }
        }
        unsafe {
            let _ = RegCloseKey(h);
        }
        Some(out)
    }

    pub fn enum_subkeys(root: HKEY, path: &str) -> Vec<String> {
        let mut out = Vec::new();
        let pw = w(path);
        let mut h = HKEY::default();
        if unsafe { RegOpenKeyExW(root, PCWSTR(pw.as_ptr()), Some(0), KEY_READ, &mut h) } != ERROR_SUCCESS {
            return out;
        }
        let mut idx = 0u32;
        loop {
            let mut name = [0u16; 512];
            let mut len = name.len() as u32;
            let r = unsafe { RegEnumKeyExW(h, idx, Some(windows::core::PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None) };
            if r != ERROR_SUCCESS {
                break;
            }
            idx += 1;
            out.push(String::from_utf16_lossy(&name[..len as usize]));
        }
        unsafe {
            let _ = RegCloseKey(h);
        }
        out
    }
}

#[cfg(windows)]
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

#[cfg(not(windows))]
pub(crate) mod reg {
    use super::*;
    pub const HKEY_CURRENT_USER: usize = 0;
    pub const HKEY_LOCAL_MACHINE: usize = 0;
    pub fn get_raw(_: usize, _: &str, _: Option<&str>) -> Option<(u32, Vec<u8>)> { None }
    pub fn get_dword(_: usize, _: &str, _: Option<&str>) -> Option<u32> { None }
    pub fn get_string(_: usize, _: &str, _: Option<&str>) -> Option<String> { None }
    pub fn get_string_typed(_: usize, _: &str, _: Option<&str>) -> Option<(String, u32)> { None }
    pub fn exists(_: usize, _: &str) -> bool { false }
    pub fn set_dword(_: usize, _: &str, _: Option<&str>, _: u32) -> Result<(), String> { Err("only on Windows".into()) }
    pub fn set_string(_: usize, _: &str, _: Option<&str>, _: &str) -> Result<(), String> { Err("only on Windows".into()) }
    pub fn set_string_typed(_: usize, _: &str, _: Option<&str>, _: &str, _: u32) -> Result<(), String> { Err("only on Windows".into()) }
    pub fn delete_value(_: usize, _: &str, _: &str) -> Result<(), String> { Err("only on Windows".into()) }
    pub fn delete_tree(_: usize, _: &str) -> Result<(), String> { Err("only on Windows".into()) }
    pub fn enum_values(_: usize, _: &str) -> Vec<(String, String)> { vec![] }
    pub fn enum_values_typed(_: usize, _: &str) -> Option<Vec<(String, String, u32)>> { None }
    pub fn enum_subkeys(_: usize, _: &str) -> Vec<String> { vec![] }
}

// ------------------------------------------------------------------ Keep Awake

struct KeepState {
    forever: bool,
    until: Option<Instant>,
    display: bool,
}

static KEEP: LazyLock<Mutex<KeepState>> = LazyLock::new(|| Mutex::new(KeepState { forever: false, until: None, display: false }));
static PRESENTATION: AtomicBool = AtomicBool::new(false);

#[derive(Serialize)]
pub struct KeepStatus {
    active: bool,
    forever: bool,
    remaining_secs: Option<u64>,
    display: bool,
    presentation: bool,
}

fn keep_status() -> KeepStatus {
    let mut k = KEEP.lock().unwrap();
    if let Some(u) = k.until {
        if Instant::now() >= u {
            k.until = None;
            k.forever = false;
        }
    }
    let pres = PRESENTATION.load(Ordering::SeqCst);
    let active = k.forever || k.until.is_some() || pres;
    KeepStatus {
        active,
        forever: k.forever,
        remaining_secs: k.until.map(|u| u.saturating_duration_since(Instant::now()).as_secs()),
        display: k.display || pres,
        presentation: pres,
    }
}

#[tauri::command]
pub fn keep_awake_set(on: bool, minutes: Option<u64>, display: bool) -> KeepStatus {
    {
        let mut k = KEEP.lock().unwrap();
        if on {
            match minutes {
                Some(m) => {
                    k.forever = false;
                    k.until = Some(Instant::now() + Duration::from_secs(m.clamp(1, 24 * 60) * 60));
                }
                None => {
                    k.forever = true;
                    k.until = None;
                }
            }
            k.display = display;
        } else {
            k.forever = false;
            k.until = None;
        }
    }
    keep_status()
}

#[tauri::command]
pub fn keep_awake_status() -> KeepStatus {
    keep_status()
}

/// Ticker thread: asks Windows to stay awake (and optionally keep the display on) while Keep Awake
/// or Presentation Mode is on. Started once at app start.
pub fn spawn_keepawake_ticker() {
    std::thread::spawn(|| loop {
        let s = keep_status();
        #[cfg(windows)]
        unsafe {
            use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
            let mut flags = ES_CONTINUOUS;
            if s.active {
                flags |= ES_SYSTEM_REQUIRED;
                if s.display {
                    flags |= ES_DISPLAY_REQUIRED;
                }
            }
            let _ = SetThreadExecutionState(flags);
        }
        std::thread::sleep(Duration::from_secs(1));
    });
}

// ------------------------------------------------------------------ Presentation Mode

const ADV_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
const NOTIF_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings";
const PRES_FILE: &str = "presentation.json";

#[derive(Serialize)]
pub struct PresentationStatus {
    on: bool,
    icons_hidden: bool,
    notifications_muted: bool,
    keep_awake: bool,
}

#[cfg(windows)]
fn desktop_icons_window() -> Option<windows::Win32::Foundation::HWND> {
    use windows::core::{w, PCWSTR};
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, FindWindowExW};
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let out = &mut *(lparam.0 as *mut Option<HWND>);
        if let Ok(view) = FindWindowExW(Some(hwnd), None, w!("SHELLDLL_DefView"), PCWSTR::null()) {
            if let Ok(list) = FindWindowExW(Some(view), None, w!("SysListView32"), PCWSTR::null()) {
                if !list.0.is_null() {
                    *out = Some(list);
                    return BOOL(0);
                }
            }
        }
        BOOL(1)
    }
    let mut found: Option<HWND> = None;
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut found as *mut _ as isize));
    }
    found
}

#[cfg(windows)]
fn show_desktop_icons(show: bool) {
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE, SW_SHOW};
    if let Some(h) = desktop_icons_window() {
        unsafe {
            let _ = ShowWindow(h, if show { SW_SHOW } else { SW_HIDE });
        }
    }
    use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    unsafe {
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
    }
}

#[cfg(not(windows))]
fn show_desktop_icons(_show: bool) {}

fn presentation_state() -> PresentationStatus {
    let on = PRESENTATION.load(Ordering::SeqCst) || read_json(PRES_FILE).is_some();
    PresentationStatus {
        on,
        icons_hidden: reg::get_dword(HKEY_CURRENT_USER, ADV_KEY, Some("HideIcons")) == Some(1),
        notifications_muted: reg::get_dword(HKEY_CURRENT_USER, NOTIF_KEY, Some("NOC_GLOBAL_SETTING_TOASTS_ENABLED")) == Some(0),
        keep_awake: keep_status().active,
    }
}

#[tauri::command]
pub fn presentation_status() -> PresentationStatus {
    presentation_state()
}

#[tauri::command]
pub async fn presentation_set(on: bool) -> Result<PresentationStatus, String> {
    blocking(move || presentation_set_sync(on)).await?
}

fn presentation_set_sync(on: bool) -> Result<PresentationStatus, String> {
    if on {
        if PRESENTATION.load(Ordering::SeqCst) || read_json(PRES_FILE).is_some() {
            return Ok(presentation_state());
        }
        let prev_icons = reg::get_dword(HKEY_CURRENT_USER, ADV_KEY, Some("HideIcons"));
        let prev_toasts = reg::get_dword(HKEY_CURRENT_USER, NOTIF_KEY, Some("NOC_GLOBAL_SETTING_TOASTS_ENABLED"));
        let state = serde_json::json!({ "icons": prev_icons, "toasts": prev_toasts });
        // Write the restore data first, so even a crash after this point can be undone on next start.
        write_json(PRES_FILE, &state)?;
        let r1 = reg::set_dword(HKEY_CURRENT_USER, ADV_KEY, Some("HideIcons"), 1);
        let r2 = reg::set_dword(HKEY_CURRENT_USER, NOTIF_KEY, Some("NOC_GLOBAL_SETTING_TOASTS_ENABLED"), 0);
        if let Err(e) = r1.and(r2) {
            let _ = presentation_restore();
            return Err(e);
        }
        show_desktop_icons(false);
        PRESENTATION.store(true, Ordering::SeqCst);
    } else {
        presentation_restore()?;
    }
    Ok(presentation_state())
}

fn presentation_restore() -> Result<(), String> {
    if let Some(st) = read_json(PRES_FILE) {
        let icons = st.get("icons").and_then(|v| v.as_u64());
        let toasts = st.get("toasts").and_then(|v| v.as_u64());
        match icons {
            Some(v) => reg::set_dword(HKEY_CURRENT_USER, ADV_KEY, Some("HideIcons"), v as u32)?,
            None => reg::delete_value(HKEY_CURRENT_USER, ADV_KEY, "HideIcons")?,
        }
        match toasts {
            Some(v) => reg::set_dword(HKEY_CURRENT_USER, NOTIF_KEY, Some("NOC_GLOBAL_SETTING_TOASTS_ENABLED"), v as u32)?,
            None => reg::delete_value(HKEY_CURRENT_USER, NOTIF_KEY, "NOC_GLOBAL_SETTING_TOASTS_ENABLED")?,
        }
        let _ = std::fs::remove_file(kit_data().join(PRES_FILE));
    }
    show_desktop_icons(true);
    PRESENTATION.store(false, Ordering::SeqCst);
    Ok(())
}

/// Called at app start: if a previous run stopped (crash) while Presentation Mode was on, put
/// the desktop icons and notifications back.
pub fn recover_presentation() {
    if read_json(PRES_FILE).is_some() {
        let _ = presentation_restore();
    }
}

// ------------------------------------------------------------------ Clean Keyboard

static KB_STOP: AtomicBool = AtomicBool::new(false);
static KB_ACTIVE: AtomicBool = AtomicBool::new(false);
static KB_THREAD: AtomicU32 = AtomicU32::new(0);
static KB_UNTIL_MS: AtomicU64 = AtomicU64::new(0);

#[cfg(windows)]
static ESC_SINCE: LazyLock<Mutex<Option<Instant>>> = LazyLock::new(|| Mutex::new(None));

#[cfg(windows)]
unsafe extern "system" fn kb_hook(code: i32, wparam: windows::Win32::Foundation::WPARAM, lparam: windows::Win32::Foundation::LPARAM) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::UI::WindowsAndMessaging::KBDLLHOOKSTRUCT;
    if code >= 0 {
        // Holding Esc for 2 seconds unlocks (emergency exit). The key events must come from the hook itself:
        // GetAsyncKeyState does not report keys that the hook swallows (returns 0).
        let kb = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        if kb.vkCode == 0x1B {
            let msg = wparam.0 as u32;
            let mut since = ESC_SINCE.lock().unwrap();
            if msg == 0x0100 || msg == 0x0104 {
                // WM_KEYDOWN / WM_SYSKEYDOWN (also sent repeatedly while the key is held)
                match *since {
                    Some(t) if t.elapsed() >= Duration::from_millis(2000) => KB_STOP.store(true, Ordering::SeqCst),
                    Some(_) => {}
                    None => *since = Some(Instant::now()),
                }
            } else if msg == 0x0101 || msg == 0x0105 {
                // WM_KEYUP / WM_SYSKEYUP
                *since = None;
            }
        }
        return LRESULT(1);
    }
    windows::Win32::UI::WindowsAndMessaging::CallNextHookEx(None, code, wparam, lparam)
}

#[cfg(windows)]
unsafe extern "system" fn mouse_hook(code: i32, wparam: windows::Win32::Foundation::WPARAM, lparam: windows::Win32::Foundation::LPARAM) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::Foundation::LRESULT;
    if code >= 0 {
        return LRESULT(1);
    }
    windows::Win32::UI::WindowsAndMessaging::CallNextHookEx(None, code, wparam, lparam)
}

#[derive(Serialize)]
pub struct KeyboardLockStatus {
    active: bool,
    remaining_ms: u64,
}

#[tauri::command]
pub fn keyboard_lock_status() -> KeyboardLockStatus {
    let active = KB_ACTIVE.load(Ordering::SeqCst);
    let until = KB_UNTIL_MS.load(Ordering::SeqCst);
    KeyboardLockStatus { active, remaining_ms: if active { until.saturating_sub(now_ms()) } else { 0 } }
}

#[tauri::command]
pub fn keyboard_lock_stop() {
    KB_STOP.store(true, Ordering::SeqCst);
    #[cfg(windows)]
    {
        let tid = KB_THREAD.load(Ordering::SeqCst);
        if tid != 0 {
            unsafe {
                let _ = windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW(
                    tid,
                    windows::Win32::UI::WindowsAndMessaging::WM_QUIT,
                    windows::Win32::Foundation::WPARAM(0),
                    windows::Win32::Foundation::LPARAM(0),
                );
            }
        }
    }
}

#[tauri::command]
pub fn keyboard_lock_start(duration_ms: u64) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = duration_ms;
        return Err("only on Windows".into());
    }
    #[cfg(windows)]
    {
        if KB_ACTIVE.load(Ordering::SeqCst) {
            return Err("The keyboard is already locked.".into());
        }
        let duration_ms = duration_ms.clamp(1000, 24 * 3600 * 1000);
        KB_STOP.store(false, Ordering::SeqCst);
        #[cfg(windows)]
        {
            *ESC_SINCE.lock().unwrap() = None;
        }
        KB_UNTIL_MS.store(now_ms() + duration_ms, Ordering::SeqCst);
        KB_ACTIVE.store(true, Ordering::SeqCst);
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        std::thread::spawn(move || {
            use windows::Win32::Foundation::{LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{
                CallNextHookEx, DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage,
                UnhookWindowsHookEx, MSG, WH_KEYBOARD_LL, WH_MOUSE_LL,
            };
            use windows::Win32::System::Threading::GetCurrentThreadId;
            unsafe {
                let tid = GetCurrentThreadId();
                KB_THREAD.store(tid, Ordering::SeqCst);
                let kb = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(kb_hook), None, 0) {
                    Ok(h) => h,
                    Err(e) => {
                        KB_ACTIVE.store(false, Ordering::SeqCst);
                        KB_THREAD.store(0, Ordering::SeqCst);
                        let _ = tx.send(Err(format!("Windows refused the keyboard hook: {e}")));
                        return;
                    }
                };
                let ms = match SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), None, 0) {
                    Ok(h) => h,
                    Err(e) => {
                        let _ = UnhookWindowsHookEx(kb);
                        KB_ACTIVE.store(false, Ordering::SeqCst);
                        KB_THREAD.store(0, Ordering::SeqCst);
                        let _ = tx.send(Err(format!("Windows refused the mouse hook: {e}")));
                        return;
                    }
                };
                let _ = tx.send(Ok(()));
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let _ = UnhookWindowsHookEx(kb);
                let _ = UnhookWindowsHookEx(ms);
                let _ = CallNextHookEx(None, 0, WPARAM(0), LPARAM(0));
                KB_ACTIVE.store(false, Ordering::SeqCst);
                KB_THREAD.store(0, Ordering::SeqCst);
            }
        });
        // Watchdog: ends the lock when the time is up, when stop was requested, or when Esc has been held.
        std::thread::spawn(|| {
            loop {
                if !KB_ACTIVE.load(Ordering::SeqCst) {
                    break;
                }
                #[cfg(windows)]
                {
                    use windows::Win32::Foundation::{LPARAM, WPARAM};
                    use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
                    // kb_hook records when Esc went down; end the lock once it has been held for 2 seconds.
                    {
                        let since = ESC_SINCE.lock().unwrap();
                        if let Some(t) = *since {
                            if t.elapsed() >= Duration::from_millis(2000) {
                                KB_STOP.store(true, Ordering::SeqCst);
                            }
                        }
                    }
                    if KB_STOP.load(Ordering::SeqCst) || now_ms() >= KB_UNTIL_MS.load(Ordering::SeqCst) {
                        let tid = KB_THREAD.load(Ordering::SeqCst);
                        if tid != 0 {
                            unsafe {
                                let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
                            }
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(40));
            }
        });
        match rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(e)) => Err(e),
            Err(_) => {
                KB_STOP.store(true, Ordering::SeqCst);
                Err("The keyboard lock did not start.".into())
            }
        }
    }
}

// ------------------------------------------------------------------ Dead Pixel Test window

#[tauri::command]
pub async fn pixel_test_open(app: tauri::AppHandle, monitor: Option<usize>) -> Result<(), String> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
    let monitors = app.available_monitors().unwrap_or_default();
    // Reuse the window if it's already open: closing and immediately re-creating the same label can race
    // ("label already exists").
    let win = if let Some(w) = app.get_webview_window("pixel-test") {
        w
    } else {
        WebviewWindowBuilder::new(&app, "pixel-test", WebviewUrl::App("index.html?pixel=1".into()))
            .title("Dead Pixel Test")
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .inner_size(640.0, 480.0)
            .build()
            .map_err(|e| format!("Could not open the test window: {e}"))?
    };
    if let Some(m) = monitor.and_then(|i| monitors.get(i)) {
        let _ = win.set_fullscreen_on_monitor(tauri::PhysicalPosition::new(m.position().x as f64, m.position().y as f64));
    } else {
        let _ = win.set_fullscreen(true);
    }
    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub fn pixel_test_close(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    if let Some(w) = app.get_webview_window("pixel-test") {
        w.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ------------------------------------------------------------------ Wi-Fi Passwords

#[derive(Serialize)]
pub struct WifiProfile {
    name: String,
    interface: String,
    connected: bool,
    xml: String,
}

#[cfg(windows)]
fn wifi_list() -> Result<Vec<WifiProfile>, String> {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::NetworkManagement::WiFi::*;
    let mut handle = HANDLE::default();
    let mut neg = 0u32;
    let code = unsafe { WlanOpenHandle(2, None, &mut neg, &mut handle) };
    if code != 0 {
        return Err(format!("Wi-Fi is not available on this PC (error {code})"));
    }
    let mut out = Vec::new();
    let res = (|| -> Result<(), String> {
        let mut list_ptr: *mut WLAN_INTERFACE_INFO_LIST = std::ptr::null_mut();
        let code = unsafe { WlanEnumInterfaces(handle, None, &mut list_ptr) };
        if code != 0 || list_ptr.is_null() {
            return Err(format!("Could not list network adapters (error {code})"));
        }
        let list = unsafe { &*list_ptr };
        let items = unsafe { std::slice::from_raw_parts(list.InterfaceInfo.as_ptr(), list.dwNumberOfItems as usize) };
        for info in items {
            let iface = {
                let raw = &info.strInterfaceDescription;
                let len = raw.iter().position(|&c| c == 0).unwrap_or(raw.len());
                String::from_utf16_lossy(&raw[..len])
            };
            let connected = info.isState.0 == 1;
            let mut plist: *mut WLAN_PROFILE_INFO_LIST = std::ptr::null_mut();
            let code = unsafe { WlanGetProfileList(handle, &info.InterfaceGuid, None, &mut plist) };
            if code != 0 || plist.is_null() {
                continue;
            }
            let pl = unsafe { &*plist };
            let profs = unsafe { std::slice::from_raw_parts(pl.ProfileInfo.as_ptr(), pl.dwNumberOfItems as usize) };
            for p in profs {
                let len = p.strProfileName.iter().position(|&c| c == 0).unwrap_or(p.strProfileName.len());
                let name = String::from_utf16_lossy(&p.strProfileName[..len]);
                let wname = wide(&name);
                let mut xml = windows::core::PWSTR::null();
                let mut flags = WLAN_PROFILE_GET_PLAINTEXT_KEY;
                let code = unsafe { WlanGetProfile(handle, &info.InterfaceGuid, windows::core::PCWSTR(wname.as_ptr()), None, &mut xml, Some(&mut flags), None) };
                let xml_s = if code == 0 && !xml.is_null() {
                    let s = unsafe { xml.to_string() }.unwrap_or_default();
                    unsafe { WlanFreeMemory(xml.0 as *const core::ffi::c_void) };
                    s
                } else {
                    String::new()
                };
                out.push(WifiProfile { name: name.clone(), interface: iface.clone(), connected, xml: xml_s });
            }
            unsafe { WlanFreeMemory(plist as *const core::ffi::c_void) };
        }
        unsafe { WlanFreeMemory(list_ptr as *const core::ffi::c_void) };
        Ok(())
    })();
    unsafe {
        WlanCloseHandle(handle, None);
    }
    res?;
    Ok(out)
}

#[tauri::command]
pub async fn wifi_profiles() -> Result<Vec<WifiProfile>, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(wifi_list).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        Err("only on Windows".into())
    }
}

// ------------------------------------------------------------------ Windows Tweaks

struct TweakDef {
    id: &'static str,
    name: &'static str,
    desc: &'static str,
    value: Option<&'static str>, // None = classic context menu (key exists)
    on: u32,
    off: u32,
    explorer: bool,
}

const TWEAKS: &[TweakDef] = &[
    TweakDef { id: "file-extensions", name: "Show file extensions", desc: "Show the extension (.png, .docx…) in File Explorer for every file name.", value: Some("HideFileExt"), on: 0, off: 1, explorer: true },
    TweakDef { id: "hidden-files", name: "Show hidden files and folders", desc: "Show files and folders marked as hidden.", value: Some("Hidden"), on: 1, off: 2, explorer: true },
    TweakDef { id: "classic-menu", name: "Classic right-click menu", desc: "Use the full Windows 10 style context menu instead of the Windows 11 one.", value: None, on: 1, off: 0, explorer: true },
    TweakDef { id: "clock-seconds", name: "Seconds in the taskbar clock", desc: "Show seconds in the clock at the bottom right.", value: Some("ShowSecondsInSystemClock"), on: 1, off: 0, explorer: true },
    TweakDef { id: "end-task", name: "“End task” in the taskbar menu", desc: "Right-click a taskbar button to end that program, like in Task Manager.", value: Some("TaskbarEndTask"), on: 1, off: 0, explorer: true },
    TweakDef { id: "widgets", name: "Hide the Widgets button", desc: "Hide the Widgets (weather, news) button on the taskbar.", value: Some("TaskbarDa"), on: 0, off: 1, explorer: true },
];

const CLASSIC_KEY: &str = r"Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\InprocServer32";
const TWEAKS_BACKUP: &str = "tweaks-backup.json";

#[derive(Serialize)]
pub struct TweakInfo {
    id: String,
    name: String,
    desc: String,
    state: bool,
    needs_explorer: bool,
    changed: bool,
}

fn tweak_state(t: &TweakDef) -> bool {
    match t.value {
        Some(v) => reg::get_dword(HKEY_CURRENT_USER, ADV_KEY, Some(v)) == Some(t.on),
        None => reg::exists(HKEY_CURRENT_USER, CLASSIC_KEY),
    }
}

fn tweaks_info() -> Vec<TweakInfo> {
    let backup = read_json(TWEAKS_BACKUP).unwrap_or_default();
    TWEAKS
        .iter()
        .map(|t| TweakInfo {
            id: t.id.to_string(),
            name: t.name.to_string(),
            desc: t.desc.to_string(),
            state: tweak_state(t),
            needs_explorer: t.explorer,
            changed: backup.get(t.id).is_some(),
        })
        .collect()
}

#[tauri::command]
pub async fn tweaks_list() -> Result<Vec<TweakInfo>, String> {
    blocking(tweaks_info).await
}

fn notify_shell() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
        SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
    }
}

#[tauri::command]
pub async fn tweaks_set(id: String, on: bool) -> Result<Vec<TweakInfo>, String> {
    blocking(move || tweaks_set_sync(id, on)).await?
}

fn tweaks_set_sync(id: String, on: bool) -> Result<Vec<TweakInfo>, String> {
    let Some(t) = TWEAKS.iter().find(|t| t.id == id) else { return Err("Unknown tweak".into()) };
    let mut backup = read_json(TWEAKS_BACKUP).unwrap_or_else(|| serde_json::json!({}));
    let mut added = false;
    if backup.get(&id).is_none() {
        // Remember the original value so Undo can put it back exactly.
        let orig = match t.value {
            Some(v) => match reg::get_dword(HKEY_CURRENT_USER, ADV_KEY, Some(v)) {
                Some(d) => serde_json::json!({ "exists": true, "value": d }),
                None => serde_json::json!({ "exists": false }),
            },
            None => serde_json::json!({ "exists": reg::exists(HKEY_CURRENT_USER, CLASSIC_KEY) }),
        };
        backup[&id] = orig;
        write_json(TWEAKS_BACKUP, &backup)?;
        added = true;
    }
    let changed: Result<(), String> = match t.value {
        Some(v) => reg::set_dword(HKEY_CURRENT_USER, ADV_KEY, Some(v), if on { t.on } else { t.off }),
        None => {
            if on {
                reg::set_string(HKEY_CURRENT_USER, CLASSIC_KEY, None, "")
            } else {
                reg::delete_tree(HKEY_CURRENT_USER, r"Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}")
            }
        }
    };
    if let Err(e) = changed {
        if added {
            // The tweak is unchanged, so it must not be listed as changed.
            if let Some(o) = backup.as_object_mut() {
                o.remove(&id);
            }
            let _ = write_json(TWEAKS_BACKUP, &backup);
        }
        return Err(e);
    }
    notify_shell();
    Ok(tweaks_info())
}

#[tauri::command]
pub async fn tweaks_undo(id: String) -> Result<Vec<TweakInfo>, String> {
    blocking(move || tweaks_undo_sync(id)).await?
}

fn tweaks_undo_sync(id: String) -> Result<Vec<TweakInfo>, String> {
    let Some(t) = TWEAKS.iter().find(|t| t.id == id) else { return Err("Unknown tweak".into()) };
    let mut backup = read_json(TWEAKS_BACKUP).unwrap_or_else(|| serde_json::json!({}));
    let Some(orig) = backup.get(&id).cloned() else { return Ok(tweaks_info()) };
    match t.value {
        Some(v) => {
            if orig.get("exists").and_then(|x| x.as_bool()) == Some(true) {
                reg::set_dword(HKEY_CURRENT_USER, ADV_KEY, Some(v), orig.get("value").and_then(|x| x.as_u64()).unwrap_or(0) as u32)?;
            } else {
                reg::delete_value(HKEY_CURRENT_USER, ADV_KEY, v)?;
            }
        }
        None => {
            if orig.get("exists").and_then(|x| x.as_bool()) == Some(true) {
                reg::set_string(HKEY_CURRENT_USER, CLASSIC_KEY, None, "")?;
            } else {
                reg::delete_tree(HKEY_CURRENT_USER, r"Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}")?;
            }
        }
    }
    if let Some(o) = backup.as_object_mut() {
        o.remove(&id);
    }
    write_json(TWEAKS_BACKUP, &backup)?;
    notify_shell();
    Ok(tweaks_info())
}

#[tauri::command]
pub async fn explorer_restart() -> Result<(), String> {
    blocking(explorer_restart_sync).await?
}

fn explorer_restart_sync() -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Absolute paths, no cmd: nothing is resolved through the current directory or PATH.
        let _ = std::process::Command::new(system_exe("taskkill.exe"))
            .args(["/F", "/IM", "explorer.exe"])
            .creation_flags(0x08000000)
            .output();
        let root = std::env::var("SystemRoot").or_else(|_| std::env::var("windir")).unwrap_or_else(|_| r"C:\Windows".into());
        std::process::Command::new(format!(r"{}\explorer.exe", root.trim_end_matches('\\')))
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| format!("Could not restart Explorer: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("only on Windows".into())
}

/// Hide/show desktop icons quickly (used by tests); not exposed as a UI feature.
#[tauri::command]
pub async fn desktop_icons_show(show: bool) -> Result<(), String> {
    blocking(move || show_desktop_icons(show)).await
}

// ------------------------------------------------------------------ Mouse Settings

#[derive(Serialize)]
pub struct MouseInfo {
    speed: u32,
    accel: bool,
    scroll_lines: u32,
    swap: bool,
}

#[cfg(windows)]
fn mouse_get_raw() -> MouseInfo {
    use windows::Win32::UI::WindowsAndMessaging::*;
    let mut speed = 10u32;
    let mut lines = 3u32;
    let mut th = [0i32; 3];
    unsafe {
        let _ = SystemParametersInfoW(SPI_GETMOUSESPEED, 0, Some(&mut speed as *mut _ as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
        let _ = SystemParametersInfoW(SPI_GETWHEELSCROLLLINES, 0, Some(&mut lines as *mut _ as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
        let _ = SystemParametersInfoW(SPI_GETMOUSE, 0, Some(th.as_mut_ptr() as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
    }
    // There is no working SPI_GET for the button swap; Windows stores it in the Mouse key.
    let swap = reg::get_string(HKEY_CURRENT_USER, r"Control Panel\Mouse", Some("SwapMouseButtons")).map(|s| s.trim() == "1").unwrap_or(false);
    MouseInfo { speed: speed.clamp(1, 20), accel: th[1] != 0 || th[2] != 0, scroll_lines: lines, swap }
}

#[cfg(not(windows))]
fn mouse_get_raw() -> MouseInfo {
    MouseInfo { speed: 10, accel: true, scroll_lines: 3, swap: false }
}

#[tauri::command]
pub fn mouse_get() -> MouseInfo {
    mouse_get_raw()
}

#[tauri::command]
pub async fn mouse_set(speed: Option<u32>, accel: Option<bool>, scroll_lines: Option<u32>, swap: Option<bool>) -> Result<MouseInfo, String> {
    blocking(move || mouse_set_sync(speed, accel, scroll_lines, swap)).await?
}

fn mouse_set_sync(speed: Option<u32>, accel: Option<bool>, scroll_lines: Option<u32>, swap: Option<bool>) -> Result<MouseInfo, String> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::*;
        let flags = SPIF_UPDATEINIFILE | SPIF_SENDCHANGE;
        if let Some(s) = speed {
            // SPI_SETMOUSESPEED takes the new speed as the pvParam value itself (not a pointer to it).
            let s = s.clamp(1, 20);
            unsafe {
                SystemParametersInfoW(SPI_SETMOUSESPEED, 0, Some(s as usize as *mut core::ffi::c_void), flags).map_err(|e| e.message().to_string())?;
            }
        }
        if let Some(on) = accel {
            let mut backup = read_json("mouse-backup.json").unwrap_or_default();
            let mut cur = [0i32; 3];
            unsafe {
                let _ = SystemParametersInfoW(SPI_GETMOUSE, 0, Some(cur.as_mut_ptr() as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
            }
            if on {
                let a = backup.get("accel_on").and_then(|v| v.as_array());
                let th: [i32; 3] = match a {
                    Some(v) if v.len() == 3 => [v[0].as_i64().unwrap_or(6) as i32, v[1].as_i64().unwrap_or(10) as i32, v[2].as_i64().unwrap_or(1) as i32],
                    _ => [6, 10, 1],
                };
                unsafe {
                    SystemParametersInfoW(SPI_SETMOUSE, 0, Some(th.as_ptr() as *mut _), flags).map_err(|e| e.message().to_string())?;
                }
            } else {
                // Remember the thresholds that were on, so switching pointer precision back on restores them.
                if cur[1] != 0 || cur[2] != 0 {
                    backup["accel_on"] = serde_json::json!([cur[0], cur[1], cur[2]]);
                    write_json("mouse-backup.json", &backup)?;
                }
                let th = [0i32, 0, 0];
                unsafe {
                    SystemParametersInfoW(SPI_SETMOUSE, 0, Some(th.as_ptr() as *mut _), flags).map_err(|e| e.message().to_string())?;
                }
            }
        }
        if let Some(l) = scroll_lines {
            unsafe {
                SystemParametersInfoW(SPI_SETWHEELSCROLLLINES, l, None, flags).map_err(|e| e.message().to_string())?;
            }
        }
        if let Some(s) = swap {
            // uiParam TRUE swaps the buttons, FALSE restores the normal order.
            unsafe {
                SystemParametersInfoW(SPI_SETMOUSEBUTTONSWAP, if s { 1 } else { 0 }, None, flags).map_err(|e| e.message().to_string())?;
            }
        }
        Ok(mouse_get_raw())
    }
    #[cfg(not(windows))]
    {
        let _ = (speed, accel, scroll_lines, swap);
        Err("only on Windows".into())
    }
}

// ------------------------------------------------------------------ Display Control (DDC/CI)

#[derive(Serialize)]
pub struct VcpInfo {
    current: u32,
    max: u32,
}

#[derive(Serialize)]
pub struct DdcMonitor {
    index: usize,
    device: String,
    name: String,
    brightness: Option<VcpInfo>,
    contrast: Option<VcpInfo>,
}

#[cfg(windows)]
fn ddc_enumerate() -> Result<Vec<DdcMonitor>, String> {
    use windows::Win32::Devices::Display::*;
    use windows::core::BOOL;
    use windows::Win32::Foundation::{LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, EnumDisplayMonitors, HDC, HMONITOR, MONITORINFOEXW};
    unsafe extern "system" fn cb(hmon: HMONITOR, _: HDC, _: *mut RECT, lparam: LPARAM) -> BOOL {
        let v = &mut *(lparam.0 as *mut Vec<HMONITOR>);
        v.push(hmon);
        BOOL(1)
    }
    let mut mons: Vec<HMONITOR> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(cb), LPARAM(&mut mons as *mut _ as isize));
    }
    let mut out = Vec::new();
    let mut index = 0usize;
    for hmon in mons {
        let mut mi = MONITORINFOEXW::default();
        mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        let ok = unsafe { GetMonitorInfoW(hmon, &mut mi.monitorInfo as *mut _) }.as_bool();
        let device = if ok {
            let raw = &mi.szDevice;
            let len = raw.iter().position(|&c| c == 0).unwrap_or(raw.len());
            String::from_utf16_lossy(&raw[..len])
        } else {
            String::new()
        };
        let mut count = 0u32;
        if unsafe { GetNumberOfPhysicalMonitorsFromHMONITOR(hmon, &mut count) }.is_err() || count == 0 {
            continue;
        }
        let mut arr = vec![PHYSICAL_MONITOR::default(); count as usize];
        if unsafe { GetPhysicalMonitorsFromHMONITOR(hmon, &mut arr) }.is_err() {
            continue;
        }
        for pm in &arr {
            let desc_raw = pm.szPhysicalMonitorDescription;
            let len = desc_raw.iter().position(|&c| c == 0).unwrap_or(desc_raw.len());
            let name = String::from_utf16_lossy(&desc_raw[..len]);
            let query = |code: u8| -> Option<VcpInfo> {
                let mut cur = 0u32;
                let mut max = 0u32;
                let ok = unsafe { GetVCPFeatureAndVCPFeatureReply(pm.hPhysicalMonitor, code, None, &mut cur, Some(&mut max)) };
                if ok != 0 && max > 0 {
                    Some(VcpInfo { current: cur, max })
                } else {
                    None
                }
            };
            out.push(DdcMonitor { index, device: device.clone(), name, brightness: query(0x10), contrast: query(0x12) });
            index += 1;
        }
        unsafe {
            let _ = DestroyPhysicalMonitors(&arr);
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn monitors_list() -> Result<Vec<DdcMonitor>, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(ddc_enumerate).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        Err("only on Windows".into())
    }
}

#[tauri::command]
pub async fn monitor_set(index: usize, code: u8, value: u32) -> Result<DdcMonitor, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(move || -> Result<DdcMonitor, String> {
            use windows::Win32::Devices::Display::*;
            use windows::core::BOOL;
            use windows::Win32::Foundation::{LPARAM, RECT};
            use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW};
            if code != 0x10 && code != 0x12 {
                return Err("Unsupported monitor control".into());
            }
            unsafe extern "system" fn cb(hmon: HMONITOR, _: HDC, _: *mut RECT, lparam: LPARAM) -> BOOL {
                let v = &mut *(lparam.0 as *mut Vec<HMONITOR>);
                v.push(hmon);
                BOOL(1)
            }
            let mut mons: Vec<HMONITOR> = Vec::new();
            unsafe {
                let _ = EnumDisplayMonitors(None, None, Some(cb), LPARAM(&mut mons as *mut _ as isize));
            }
            let mut idx = 0usize;
            for hmon in mons {
                let mut count = 0u32;
                if unsafe { GetNumberOfPhysicalMonitorsFromHMONITOR(hmon, &mut count) }.is_err() || count == 0 {
                    continue;
                }
                let mut arr = vec![PHYSICAL_MONITOR::default(); count as usize];
                if unsafe { GetPhysicalMonitorsFromHMONITOR(hmon, &mut arr) }.is_err() {
                    continue;
                }
                for pm in &arr {
                    if idx == index {
                        let mut cur = 0u32;
                        let mut max = 0u32;
                        let ok = unsafe { GetVCPFeatureAndVCPFeatureReply(pm.hPhysicalMonitor, code, None, &mut cur, Some(&mut max)) };
                        let res = if ok != 0 && max > 0 {
                            let set = unsafe { SetVCPFeature(pm.hPhysicalMonitor, code, value.min(max)) };
                            if set == 0 { Err("The monitor did not accept the new value.".to_string()) } else { Ok(()) }
                        } else {
                            Err("This monitor does not support that control over DDC/CI.".to_string())
                        };
                        if let Ok(()) = res {
                            let mut cur2 = 0u32;
                            let mut max2 = 0u32;
                            let _ = unsafe { GetVCPFeatureAndVCPFeatureReply(pm.hPhysicalMonitor, code, None, &mut cur2, Some(&mut max2)) };
                            cur = cur2.max(0);
                            max = max2.max(max);
                        }
                        unsafe {
                            let _ = DestroyPhysicalMonitors(&arr);
                        }
                        res?;
                        return Ok(DdcMonitor { index: idx, device: String::new(), name: String::new(), brightness: if code == 0x10 { Some(VcpInfo { current: cur, max }) } else { None }, contrast: if code == 0x12 { Some(VcpInfo { current: cur, max }) } else { None } });
                    }
                    idx += 1;
                }
                let _ = GetMonitorInfoW;
                let _ = MONITORINFOEXW::default();
                unsafe {
                    let _ = DestroyPhysicalMonitors(&arr);
                }
            }
            Err("Monitor not found".into())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (index, code, value);
        Err("only on Windows".into())
    }
}

// ------------------------------------------------------------------ Unblock Downloaded File

#[derive(Serialize)]
pub struct ZoneItem {
    path: String,
    dir: bool,
    raw: Option<String>,
}

fn zone_raw(path: &str) -> Option<String> {
    let p = format!("{path}:Zone.Identifier");
    std::fs::read(&p).ok().map(|b| String::from_utf8_lossy(&b).to_string())
}

fn collect_zone(path: &str, out: &mut Vec<ZoneItem>, depth: usize) {
    if out.len() >= 50_000 {
        return;
    }
    let p = std::path::Path::new(path);
    let Ok(meta) = std::fs::symlink_metadata(p) else { return };
    #[cfg(windows)]
    let reparse = {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let reparse = false;
    if meta.is_dir() {
        if let Some(raw) = zone_raw(path) {
            out.push(ZoneItem { path: path.to_string(), dir: true, raw: Some(raw) });
        }
        if reparse || depth > 32 {
            return;
        }
        if let Ok(rd) = std::fs::read_dir(p) {
            for e in rd.flatten() {
                collect_zone(&e.path().to_string_lossy(), out, depth + 1);
            }
        }
    } else if let Some(raw) = zone_raw(path) {
        out.push(ZoneItem { path: path.to_string(), dir: false, raw: Some(raw) });
    }
}

fn zone_list_sync(paths: Vec<String>) -> Vec<ZoneItem> {
    let mut out = Vec::new();
    for p in paths {
        collect_zone(&p, &mut out, 0);
    }
    out
}

#[tauri::command]
pub async fn zone_list(paths: Vec<String>) -> Vec<ZoneItem> {
    tokio::task::spawn_blocking(move || zone_list_sync(paths)).await.unwrap_or_default()
}

#[derive(Serialize)]
pub struct ZoneResult {
    checked: usize,
    removed: usize,
    failed: Vec<String>,
}

#[tauri::command]
pub async fn zone_unblock(paths: Vec<String>) -> ZoneResult {
    tokio::task::spawn_blocking(move || zone_unblock_sync(paths)).await.unwrap_or(ZoneResult { checked: 0, removed: 0, failed: Vec::new() })
}

fn zone_unblock_sync(paths: Vec<String>) -> ZoneResult {
    let items = zone_list_sync(paths);
    let mut res = ZoneResult { checked: 0, removed: 0, failed: Vec::new() };
    for it in items {
        if it.raw.is_none() {
            continue;
        }
        res.checked += 1;
        #[cfg(windows)]
        {
            let w = wide(&format!("{}:Zone.Identifier", it.path));
            let ok = unsafe { windows::Win32::Storage::FileSystem::DeleteFileW(windows::core::PCWSTR(w.as_ptr())).is_ok() };
            if ok && zone_raw(&it.path).is_none() {
                res.removed += 1;
            } else {
                res.failed.push(it.path);
            }
        }
        #[cfg(not(windows))]
        res.failed.push(it.path);
    }
    res
}

// ------------------------------------------------------------------ Drives / Eject

#[derive(Serialize)]
pub struct ExtDrive {
    letter: String,
    label: String,
    fs: String,
    total: u64,
    free: u64,
    drive_type: String,
    bus: String,
    disk: Option<u32>,
    system: bool,
}

#[cfg(windows)]
fn bus_name(b: u32) -> &'static str {
    match b {
        1 => "SCSI",
        2 => "ATAPI",
        3 => "ATA",
        4 => "1394",
        5 => "SSA",
        6 => "Fibre Channel",
        7 => "USB",
        8 => "RAID",
        9 => "iSCSI",
        10 => "SAS",
        11 => "SATA",
        12 => "SD",
        13 => "MMC",
        14 => "Virtual",
        15 => "Virtual",
        _ => "Unknown",
    }
}

#[cfg(windows)]
fn volume_first_disk(letter: &str) -> Option<u32> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, HANDLE};
    use windows::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL};
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::Storage::FileSystem::IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS;
    let path = wide(&format!(r"\\.\{}:", letter));
    unsafe {
        let h: HANDLE = CreateFileW(PCWSTR(path.as_ptr()), GENERIC_READ.0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None).ok()?;
        let mut buf = [0u8; 256];
        let mut ret = 0u32;
        let ok = DeviceIoControl(h, IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS, None, 0, Some(buf.as_mut_ptr() as *mut _), buf.len() as u32, Some(&mut ret), None);
        let _ = CloseHandle(h);
        if ok.is_err() || ret < 12 {
            return None;
        }
        Some(u32::from_le_bytes([buf[8], buf[9], buf[10], buf[11]]))
    }
}

#[cfg(windows)]
fn disk_bus(disk: u32) -> Option<u32> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, HANDLE};
    use windows::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL};
    use windows::Win32::System::IO::DeviceIoControl;
    use windows::Win32::System::Ioctl::IOCTL_STORAGE_QUERY_PROPERTY;
    let path = wide(&format!(r"\\.\PhysicalDrive{}", disk));
    unsafe {
        let h: HANDLE = CreateFileW(PCWSTR(path.as_ptr()), GENERIC_READ.0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None).ok()?;
        // STORAGE_PROPERTY_QUERY: PropertyId = StorageDeviceProperty (0), QueryType = PropertyStandardQuery (0)
        let query = [0u8; 12];
        let mut out = [0u8; 1024];
        let mut ret = 0u32;
        let ok = DeviceIoControl(h, IOCTL_STORAGE_QUERY_PROPERTY, Some(query.as_ptr() as *const _), query.len() as u32, Some(out.as_mut_ptr() as *mut _), out.len() as u32, Some(&mut ret), None);
        let _ = CloseHandle(h);
        if ok.is_err() || ret < 32 {
            return None;
        }
        Some(u32::from_le_bytes([out[28], out[29], out[30], out[31]]))
    }
}

#[cfg(windows)]
fn list_external_drives() -> Vec<ExtDrive> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetVolumeInformationW};
    let sys_drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()).chars().next().unwrap_or('C');
    let mut out = Vec::new();
    for b in b'A'..=b'Z' {
        let letter = b as char;
        if letter == 'A' || letter == 'B' {
            continue;
        }
        let root = format!("{}:\\", letter);
        let w = wide(&root);
        let ty = unsafe { GetDriveTypeW(PCWSTR(w.as_ptr())) };
        let dtype = match ty {
            2 => "removable",
            3 => "fixed",
            _ => continue,
        };
        let disk = volume_first_disk(&letter.to_string());
        let bus = disk.and_then(disk_bus);
        let external = dtype == "removable" || matches!(bus, Some(7) | Some(12) | Some(13));
        if !external || letter == sys_drive {
            continue;
        }
        let mut label = [0u16; 261];
        let mut fsname = [0u16; 32];
        let ok = unsafe { GetVolumeInformationW(PCWSTR(w.as_ptr()), Some(&mut label), None, None, None, Some(&mut fsname)) };
        if ok.is_err() {
            continue;
        }
        let mut free = 0u64;
        let mut total = 0u64;
        let _ = unsafe { GetDiskFreeSpaceExW(PCWSTR(w.as_ptr()), None, Some(&mut total), Some(&mut free)) };
        let ts = |a: &[u16]| String::from_utf16_lossy(a).trim_end_matches('\0').to_string();
        out.push(ExtDrive {
            letter: letter.to_string(),
            label: ts(&label),
            fs: ts(&fsname),
            total,
            free,
            drive_type: dtype.to_string(),
            bus: bus.map(|x| bus_name(x).to_string()).unwrap_or_else(|| "Unknown".into()),
            disk,
            system: false,
        });
    }
    out
}

#[tauri::command]
pub async fn eject_list() -> Result<Vec<ExtDrive>, String> {
    blocking(|| {
        #[cfg(windows)]
        {
            list_external_drives()
        }
        #[cfg(not(windows))]
        {
            vec![]
        }
    })
    .await
}

#[cfg(windows)]
fn disk_instance_ids() -> Vec<(u32, String)> {
    use windows::core::PCWSTR;
    use windows::Win32::Devices::DeviceAndDriverInstallation::*;
    use windows::Win32::Foundation::{CloseHandle, GENERIC_READ, HANDLE};
    use windows::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL};
    use windows::Win32::System::Ioctl::{GUID_DEVINTERFACE_DISK, IOCTL_STORAGE_GET_DEVICE_NUMBER};
    use windows::Win32::System::IO::DeviceIoControl;
    let mut out = Vec::new();
    unsafe {
        let Ok(hdev) = SetupDiGetClassDevsW(Some(&GUID_DEVINTERFACE_DISK), PCWSTR::null(), None, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE) else { return out };
        for i in 0..64u32 {
            let mut did = SP_DEVICE_INTERFACE_DATA { cbSize: std::mem::size_of::<SP_DEVICE_INTERFACE_DATA>() as u32, ..Default::default() };
            if SetupDiEnumDeviceInterfaces(hdev, None, &GUID_DEVINTERFACE_DISK, i, &mut did).is_err() {
                break;
            }
            let mut req = 0u32;
            let _ = SetupDiGetDeviceInterfaceDetailW(hdev, &did, None, 0, Some(&mut req), None);
            if req == 0 {
                continue;
            }
            let mut buf = vec![0u64; (req as usize + 7) / 8];
            let detail = buf.as_mut_ptr() as *mut SP_DEVICE_INTERFACE_DETAIL_DATA_W;
            (*detail).cbSize = std::mem::size_of::<SP_DEVICE_INTERFACE_DETAIL_DATA_W>() as u32;
            let mut devinfo = SP_DEVINFO_DATA { cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32, ..Default::default() };
            if SetupDiGetDeviceInterfaceDetailW(hdev, &did, Some(detail), req, None, Some(&mut devinfo)).is_err() {
                continue;
            }
            // device path starts right after cbSize
            let base = detail as *const u8;
            let path_ptr = base.add(4) as *const u16;
            let mut plen = 0usize;
            while plen < (req as usize - 4) / 2 && *path_ptr.add(plen) != 0 {
                plen += 1;
            }
            let devpath = String::from_utf16_lossy(std::slice::from_raw_parts(path_ptr, plen));
            let mut idbuf = [0u16; 512];
            if SetupDiGetDeviceInstanceIdW(hdev, &devinfo, Some(&mut idbuf), None).is_err() {
                continue;
            }
            let ilen = idbuf.iter().position(|&c| c == 0).unwrap_or(idbuf.len());
            let instance_id = String::from_utf16_lossy(&idbuf[..ilen]);
            // Map the device path to its physical disk number.
            let wp = wide(&devpath);
            let h: HANDLE = match CreateFileW(PCWSTR(wp.as_ptr()), GENERIC_READ.0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None) {
                Ok(h) => h,
                Err(_) => continue,
            };
            let mut num = [0u8; 12];
            let mut ret = 0u32;
            let ok = DeviceIoControl(h, IOCTL_STORAGE_GET_DEVICE_NUMBER, None, 0, Some(num.as_mut_ptr() as *mut _), num.len() as u32, Some(&mut ret), None);
            let _ = CloseHandle(h);
            if ok.is_err() || ret < 8 {
                continue;
            }
            let disk = u32::from_le_bytes([num[4], num[5], num[6], num[7]]);
            out.push((disk, instance_id));
        }
        let _ = SetupDiDestroyDeviceInfoList(hdev);
    }
    out
}

/// The drive letter `input` ("e", "E:") names, if it is one of the `ejectable` drives (the removable/external,
/// non-system volumes `eject_list` shows). Anything else is refused before the volume is touched.
fn ejectable_letter(input: &str, ejectable: &[char]) -> Result<char, String> {
    let mut chars = input.trim().trim_end_matches(':').chars();
    let l = match (chars.next(), chars.next()) {
        (Some(c), None) if c.is_ascii_alphabetic() => c.to_ascii_uppercase(),
        _ => return Err("That is not a drive letter.".into()),
    };
    if !ejectable.contains(&l) {
        return Err(format!("Drive {l}: is not a removable or external drive, so Kit will not eject it."));
    }
    Ok(l)
}

/// Flush the volume's cache, then lock it and dismount it so the eject below is clean. The lock fails while any
/// program has a file open on the drive; then nothing is dismounted (a forced dismount would pull the drive out
/// from under that program) and the caller reports "in use". Opening the volume can be denied without
/// administrator rights; in that case Windows' own eject request is the only (and still vetoing) path.
#[cfg(windows)]
fn flush_and_dismount_volume(letter: char) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, GENERIC_READ, GENERIC_WRITE};
    use windows::Win32::Storage::FileSystem::{CreateFileW, FlushFileBuffers, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    use windows::Win32::System::Ioctl::{FSCTL_DISMOUNT_VOLUME, FSCTL_LOCK_VOLUME};
    use windows::Win32::System::IO::DeviceIoControl;
    let wp = wide(&format!("\\\\.\\{letter}:"));
    let h = match unsafe {
        CreateFileW(PCWSTR(wp.as_ptr()), (GENERIC_READ | GENERIC_WRITE).0, FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, None)
    } {
        Ok(h) => h,
        Err(e) if e.code() == ERROR_ACCESS_DENIED.to_hresult() => return Ok(()),
        Err(e) => return Err(format!("Could not open drive {letter}: ({})", e.message())),
    };
    let r = unsafe {
        let r = (|| {
            FlushFileBuffers(h).map_err(|e| format!("Could not write the cached data to drive {letter}: ({})", e.message()))?;
            DeviceIoControl(h, FSCTL_LOCK_VOLUME, None, 0, None, 0, None, None)
                .map_err(|_| format!("Drive {letter}: is in use. Close every program and window that is using it (including Explorer windows and running copies), then try again."))?;
            DeviceIoControl(h, FSCTL_DISMOUNT_VOLUME, None, 0, None, 0, None, None)
                .map_err(|e| format!("Windows could not dismount drive {letter}: ({})", e.message()))
        })();
        let _ = CloseHandle(h);
        r
    };
    r
}

#[tauri::command]
pub async fn eject_drive(letter: String) -> Result<(), String> {
    blocking(move || eject_drive_sync(&letter)).await?
}

fn eject_drive_sync(letter: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Devices::DeviceAndDriverInstallation::*;
        let allowed: Vec<char> = list_external_drives().iter().filter_map(|d| d.letter.chars().next()).collect();
        let l = ejectable_letter(letter, &allowed)?;
        let disk = volume_first_disk(&l.to_string()).ok_or("Could not find that drive")?;
        flush_and_dismount_volume(l)?;
        let ids = disk_instance_ids();
        let Some((_, instance)) = ids.iter().find(|(d, _)| *d == disk) else {
            return Err("Could not find the drive's device".into());
        };
        let wid = wide(instance);
        unsafe {
            let mut devinst = 0u32;
            if CM_Locate_DevNodeW(&mut devinst, PCWSTR(wid.as_ptr()), CM_LOCATE_DEVNODE_NORMAL) != CR_SUCCESS {
                return Err("Could not locate the drive's device".into());
            }
            let r = CM_Request_Device_EjectW(devinst, None, None, 0);
            if r == CR_REMOVE_VETOED {
                return Err(format!("Windows refused to eject drive {l}: because a program is still using it."));
            }
            if r != CR_SUCCESS {
                return Err(format!("Windows did not allow ejecting drive {}: (code {})", l, r.0));
            }
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = letter;
        Err("only on Windows".into())
    }
}

// ------------------------------------------------------------------ Uninstall App

#[derive(Serialize, Clone)]
pub struct InstalledApp {
    id: String,
    name: String,
    version: String,
    publisher: String,
    install_location: String,
    uninstall_string: String,
    size_kb: u64,
    hive: String,
    key: String,
}

#[cfg(windows)]
fn uninstall_roots() -> Vec<(&'static str, windows::Win32::System::Registry::HKEY, &'static str)> {
    use windows::Win32::System::Registry::{HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY};
    let _ = KEY_WOW64_64KEY;
    vec![
        ("HKLM", HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
        ("HKLM", HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
        ("HKCU", windows::Win32::System::Registry::HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
}

#[tauri::command]
pub async fn installed_apps() -> Result<Vec<InstalledApp>, String> {
    #[cfg(windows)]
    {
        tokio::task::spawn_blocking(|| {
            let mut out = Vec::new();
            for (hive, root, path) in uninstall_roots() {
                for sub in reg::enum_subkeys(root, path) {
                    let full = format!(r"{path}\{sub}");
                    let get = |n: &str| reg::get_string(root, &full, Some(n)).unwrap_or_default();
                    let name = get("DisplayName");
                    if name.trim().is_empty() {
                        continue;
                    }
                    if reg::get_dword(root, &full, Some("SystemComponent")) == Some(1) {
                        continue;
                    }
                    if !get("ParentKeyName").is_empty() {
                        continue;
                    }
                    let uninstall = get("UninstallString");
                    if uninstall.trim().is_empty() {
                        continue;
                    }
                    out.push(InstalledApp {
                        id: format!("{hive}|{full}|{sub}"),
                        name: name.trim().to_string(),
                        version: get("DisplayVersion"),
                        publisher: get("Publisher"),
                        install_location: get("InstallLocation"),
                        uninstall_string: uninstall,
                        size_kb: reg::get_dword(root, &full, Some("EstimatedSize")).unwrap_or(0) as u64,
                        hive: hive.to_string(),
                        key: full.clone(),
                    });
                }
            }
            out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            out
        })
        .await
        .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        Err("only on Windows".into())
    }
}

/// True when `key` is a subkey of one of the Uninstall roots of `hive` (so the caller cannot make Kit run an
/// arbitrary registry value).
#[cfg(windows)]
fn uninstall_key_ok(hive: &str, key: &str) -> bool {
    if key.contains("..") || key.contains('\0') {
        return false;
    }
    uninstall_roots().iter().any(|(h, _, path)| {
        *h == hive && key.len() > path.len() + 1 && key[..path.len()].eq_ignore_ascii_case(path) && key.as_bytes()[path.len()] == b'\\'
    })
}

/// Run an UninstallString exactly as Windows would (`cmd /C ""C:\Program Files\App\unins000.exe" /SILENT"`).
/// The command line is handed to cmd verbatim with `raw_arg`: std's normal quoting would turn every inner `"`
/// into `\"`, which cmd does not understand. A failure that shows up right away (wrong path, command not found)
/// is reported instead of claiming success.
#[cfg(windows)]
fn launch_uninstaller(cmd: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use windows::Win32::System::Threading::CREATE_NO_WINDOW;
    if cmd.is_empty() || cmd.contains(['\0', '\r', '\n']) {
        return Err("The registered uninstall command is empty or malformed".into());
    }
    let mut child = std::process::Command::new("cmd")
        .raw_arg(format!("/C \"{cmd}\""))
        .creation_flags(CREATE_NO_WINDOW.0)
        .spawn()
        .map_err(|e| format!("Could not start the uninstaller: {e}"))?;
    let deadline = Instant::now() + Duration::from_millis(1500);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => {
                return Err(format!("The uninstaller did not start (exit code {}). The registered command may be wrong: {cmd}", status.code().unwrap_or(-1)));
            }
            Ok(None) if Instant::now() >= deadline => return Ok(()),
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(e) => return Err(format!("Could not check the uninstaller: {e}")),
        }
    }
}

/// Start the uninstaller registered for an app (the command comes from the registry, not the caller).
#[tauri::command]
pub async fn uninstall_launch(hive: String, key: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        let root = match hive.as_str() {
            "HKLM" => HKEY_LOCAL_MACHINE,
            "HKCU" => HKEY_CURRENT_USER,
            _ => return Err("Unknown registry root".into()),
        };
        if !uninstall_key_ok(&hive, &key) {
            return Err("That is not an app registered for uninstalling".into());
        }
        let cmd = reg::get_string(root, &key, Some("UninstallString")).ok_or("That app has no uninstaller registered")?;
        let cmd = cmd.trim().to_string();
        blocking(move || launch_uninstaller(&cmd)).await?
    }
    #[cfg(not(windows))]
    {
        let _ = (hive, key);
        Err("only on Windows".into())
    }
}

#[derive(Serialize)]
pub struct LeftoverFolder {
    root: String,
    name: String,
    path: String,
}

#[tauri::command]
pub async fn leftover_folders() -> Vec<LeftoverFolder> {
    tokio::task::spawn_blocking(leftover_folders_sync).await.unwrap_or_default()
}

fn leftover_folders_sync() -> Vec<LeftoverFolder> {
    let mut roots: Vec<(String, PathBuf)> = Vec::new();
    if let Ok(a) = std::env::var("APPDATA") {
        roots.push(("AppData\\Roaming".into(), PathBuf::from(a)));
    }
    if let Ok(a) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(&a);
        roots.push(("AppData\\Local".into(), p.clone()));
        if let Some(parent) = p.parent() {
            roots.push(("AppData\\LocalLow".into(), parent.join("LocalLow")));
        }
    }
    for v in ["ProgramData", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Ok(a) = std::env::var(v) {
            let label = v.replace("(x86)", " (x86)");
            roots.push((label, PathBuf::from(a)));
        }
    }
    let mut out = Vec::new();
    for (label, root) in roots {
        let Ok(rd) = std::fs::read_dir(&root) else { continue };
        for e in rd.flatten() {
            let Ok(m) = e.metadata() else { continue };
            if !m.is_dir() {
                continue;
            }
            let p = e.path();
            out.push(LeftoverFolder { root: label.clone(), name: e.file_name().to_string_lossy().to_string(), path: p.to_string_lossy().to_string() });
        }
    }
    out
}

// ------------------------------------------------------------------ Startup Items

#[derive(Serialize, Clone)]
pub struct StartupItem {
    id: String,
    name: String,
    command: String,
    location: String,
    kind: String,
    scope: String,
    enabled: bool,
}

const RUN_SUB: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const STARTUP_BACKUP: &str = r"Software\Kit\StartupBackup";

fn startup_dirs() -> Vec<(String, PathBuf, String)> {
    let mut v = Vec::new();
    if let Ok(a) = std::env::var("APPDATA") {
        v.push(("user".to_string(), PathBuf::from(a).join(r"Microsoft\Windows\Start Menu\Programs\Startup"), "Startup folder (user)".into()));
    }
    if let Ok(a) = std::env::var("ProgramData") {
        v.push(("common".to_string(), PathBuf::from(a).join(r"Microsoft\Windows\Start Menu\Programs\Startup"), "Startup folder (all users)".into()));
    }
    v
}

fn parse_reg_id(id: &str) -> Option<(String, String)> {
    // reg|hku|key path|value name  (or hklm / hklm32)
    let parts: Vec<&str> = id.splitn(4, '|').collect();
    if parts.len() == 4 && parts[0] == "reg" {
        Some((parts[1].to_string(), format!("{}|{}", parts[2], parts[3])))
    } else {
        None
    }
}

fn reg_root_for(hive: &str) -> (windows::Win32::System::Registry::HKEY, String) {
    match hive {
        "hku" => (HKEY_CURRENT_USER, RUN_SUB.to_string()),
        "hklm" => (HKEY_LOCAL_MACHINE, RUN_SUB.to_string()),
        "hklm32" => (HKEY_LOCAL_MACHINE, format!(r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run")),
        _ => (HKEY_CURRENT_USER, RUN_SUB.to_string()),
    }
}

fn collect_startup_entries() -> Vec<StartupItem> {
    let mut out = Vec::new();
    for (hive, label, scope) in [
        ("hku", "Registry (current user)", "user"),
        ("hklm", "Registry (all users)", "machine"),
        ("hklm32", "Registry (all users, 32-bit)", "machine"),
    ] {
        let (root, path) = reg_root_for(hive);
        for (name, cmd) in reg::enum_values(root, &path) {
            out.push(StartupItem {
                id: format!("reg|{hive}|{RUN_SUB}|{name}"),
                name: name.clone(),
                command: cmd,
                location: label.to_string(),
                kind: "registry".into(),
                scope: scope.to_string(),
                enabled: true,
            });
        }
    }
    // Items Kit disabled earlier (moved out of the Run keys, never deleted).
    for (id, cmd) in reg::enum_values(HKEY_CURRENT_USER, STARTUP_BACKUP) {
        if let Some((hive, rest)) = parse_reg_id(&id) {
            let name = rest.rsplit('|').next().unwrap_or("").to_string();
            let label = match hive.as_str() {
                "hklm" => "Registry (all users)",
                "hklm32" => "Registry (all users, 32-bit)",
                _ => "Registry (current user)",
            };
            out.push(StartupItem {
                id,
                name,
                command: cmd,
                location: label.to_string(),
                kind: "registry".into(),
                scope: if hive == "hku" { "user".into() } else { "machine".into() },
                enabled: false,
            });
        }
    }
    for (scope, dir, label) in startup_dirs() {
        let disabled = dir.join("KitDisabled");
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                let Ok(m) = e.metadata() else { continue };
                if !m.is_file() {
                    continue;
                }
                let name = e.file_name().to_string_lossy().to_string();
                out.push(StartupItem {
                    id: format!("folder|{scope}|{name}"),
                    name: name.clone(),
                    command: e.path().to_string_lossy().to_string(),
                    location: label.clone(),
                    kind: "folder".into(),
                    scope: scope.clone(),
                    enabled: true,
                });
            }
        }
        if let Ok(rd) = std::fs::read_dir(&disabled) {
            for e in rd.flatten() {
                let Ok(m) = e.metadata() else { continue };
                if !m.is_file() {
                    continue;
                }
                let name = e.file_name().to_string_lossy().to_string();
                out.push(StartupItem {
                    id: format!("folder|{scope}|{name}"),
                    name: name.clone(),
                    command: e.path().to_string_lossy().to_string(),
                    location: label.clone(),
                    kind: "folder".into(),
                    scope: scope.clone(),
                    enabled: false,
                });
            }
        }
    }
    out
}

#[cfg(windows)]
fn collect_startup_tasks() -> Vec<StartupItem> {
    use windows::core::BSTR;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
    use windows::Win32::System::TaskScheduler::*;
    use windows::Win32::System::Variant::VARIANT;
    let mut out = Vec::new();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let svc = match CoCreateInstance::<_, ITaskService>(&TaskScheduler, None, CLSCTX_INPROC_SERVER) {
            Ok(s) => s,
            Err(_) => {
                CoUninitialize();
                return out;
            }
        };
        let empty = VARIANT::default();
        if svc.Connect(&empty, &empty, &empty, &empty).is_err() {
            CoUninitialize();
            return out;
        }
        let Ok(root) = svc.GetFolder(&BSTR::from("\\")) else {
            CoUninitialize();
            return out;
        };
        let Ok(tasks) = root.GetTasks(0) else {
            CoUninitialize();
            return out;
        };
        let n = tasks.Count().unwrap_or(0);
        for i in 1..=n {
            let var = var_i4(i);
            let Ok(task) = tasks.get_Item(&var) else { continue };
            let path = task.Path().map(|b| b.to_string()).unwrap_or_default();
            if path.is_empty() || path.to_lowercase().starts_with(r"\microsoft\") {
                continue;
            }
            let Ok(def) = task.Definition() else { continue };
            if is_logon_trigger(&def) != Some(true) {
                continue;
            }
            let name = path.trim_start_matches('\\').to_string();
            let enabled = task.Enabled().map(|b| b.as_bool()).unwrap_or(true);
            out.push(StartupItem {
                id: format!("task|{path}"),
                name,
                command: path.clone(),
                location: "Task Scheduler".into(),
                kind: "task".into(),
                scope: "machine".into(),
                enabled,
            });
        }
        CoUninitialize();
    }
    out
}

#[cfg(windows)]
fn is_logon_trigger(def: &windows::Win32::System::TaskScheduler::ITaskDefinition) -> Option<bool> {
    use windows::Win32::System::TaskScheduler::*;
    unsafe {
        let trigs = def.Triggers().ok()?;
        let mut cnt = 0i32;
        trigs.Count(&mut cnt).ok()?;
        for j in 1..=cnt {
            let Ok(tr) = trigs.get_Item(j) else { continue };
            let mut ty = TASK_TRIGGER_TYPE2(0);
            if tr.Type(&mut ty).is_ok() && (ty == TASK_TRIGGER_LOGON || ty == TASK_TRIGGER_BOOT) {
                return Some(true);
            }
        }
    }
    Some(false)
}

#[cfg(windows)]
fn var_i4(n: i32) -> windows::Win32::System::Variant::VARIANT {
    use windows::Win32::System::Variant::{VARENUM, VARIANT};
    let mut v = VARIANT::default();
    unsafe {
        let inner = &mut *v.Anonymous.Anonymous;
        inner.vt = VARENUM(3); // VT_I4
        inner.Anonymous.lVal = n;
    }
    v
}

#[tauri::command]
pub async fn startup_list() -> Vec<StartupItem> {
    let mut items = collect_startup_entries();
    #[cfg(windows)]
    {
        if let Ok(mut t) = tokio::task::spawn_blocking(collect_startup_tasks).await {
            items.append(&mut t);
        }
    }
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    items
}

#[tauri::command]
pub async fn startup_set(id: String, on: bool) -> Result<(), String> {
    blocking(move || startup_set_sync(id, on)).await?
}

/// A startup-folder entry is one file name: no separators, drive or parent references, so it cannot
/// reach outside the Startup folder (or its KitDisabled subfolder).
fn startup_file_name_ok(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['\\', '/', ':']) && std::path::Path::new(name).file_name() == Some(std::ffi::OsStr::new(name))
}

fn startup_set_sync(id: String, on: bool) -> Result<(), String> {
    if let Some(rest) = id.strip_prefix("reg|") {
        let parts: Vec<&str> = rest.splitn(3, '|').collect();
        if parts.len() != 3 {
            return Err("Bad item".into());
        }
        let (hive, _key, name) = (parts[0], parts[1], parts[2]);
        let (root, path) = reg_root_for(hive);
        if on {
            let (cmd, ty) = reg::get_string_typed(HKEY_CURRENT_USER, STARTUP_BACKUP, Some(&id)).ok_or("The saved command was not found")?;
            reg::set_string_typed(root, &path, Some(name), &cmd, ty)?;
            reg::delete_value(HKEY_CURRENT_USER, STARTUP_BACKUP, &id)?;
        } else {
            if hive != "hku" {
                return Err("This item belongs to all users. Disabling it needs administrator rights.".into());
            }
            let (cmd, ty) = reg::get_string_typed(root, &path, Some(name)).ok_or("This item no longer exists")?;
            reg::set_string_typed(HKEY_CURRENT_USER, STARTUP_BACKUP, Some(&id), &cmd, ty)?;
            reg::delete_value(root, &path, name)?;
        }
        return Ok(());
    }
    if let Some(rest) = id.strip_prefix("folder|") {
        let parts: Vec<&str> = rest.splitn(2, '|').collect();
        if parts.len() != 2 {
            return Err("Bad item".into());
        }
        let (scope, name) = (parts[0], parts[1]);
        if !startup_file_name_ok(name) {
            return Err("Bad item".into());
        }
        if scope == "common" && !on {
            return Err("This item belongs to all users. Disabling it needs administrator rights.".into());
        }
        let dirs = startup_dirs();
        let Some((_, dir, _)) = dirs.iter().find(|(s, _, _)| s == scope) else { return Err("Startup folder not found".into()) };
        let disabled = dir.join("KitDisabled");
        let _ = std::fs::create_dir_all(&disabled);
        let (from, to) = if on { (disabled.join(name), dir.join(name)) } else { (dir.join(name), disabled.join(name)) };
        if !from.exists() {
            return Err("The file is no longer there".into());
        }
        if to.exists() {
            return Err(format!("{} already exists", to.display()));
        }
        std::fs::rename(&from, &to).map_err(|e| format!("Could not move the file: {e}"))?;
        return Ok(());
    }
    if let Some(path) = id.strip_prefix("task|") {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let out = std::process::Command::new("schtasks")
                .args(["/Change", "/TN", path, if on { "/ENABLE" } else { "/DISABLE" }])
                .creation_flags(0x08000000)
                .output()
                .map_err(|e| format!("Could not run schtasks: {e}"))?;
            if !out.status.success() {
                let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if msg.is_empty() { "Windows did not change the task.".into() } else { msg });
            }
            return Ok(());
        }
        #[cfg(not(windows))]
        return Err("only on Windows".into());
    }
    Err("Unknown item".into())
}

// ------------------------------------------------------------------ Scoped Explorer refreshes

#[cfg(test)]
mod tests {
    use super::*;

    /// AUD-008: the payload for an elevated helper has a random name, is locked against other writers and
    /// deleters while held, and is removed when dropped.
    #[test]
    fn staged_file_is_random_locked_and_cleaned_up() {
        let a = StagedFile::new("test", "bin", b"payload-a").unwrap();
        let b = StagedFile::new("test", "bin", b"payload-b").unwrap();
        assert_ne!(a.path(), b.path());
        assert_eq!(std::fs::read(a.path()).unwrap(), b"payload-a");
        #[cfg(windows)]
        {
            assert!(std::fs::OpenOptions::new().write(true).open(a.path()).is_err(), "another process could swap the file");
            assert!(std::fs::remove_file(a.path()).is_err(), "another process could delete the file");
            assert!(std::fs::rename(a.path(), a.path().with_extension("moved")).is_err(), "another process could rename the file");
        }
        assert_eq!(std::fs::read(a.path()).unwrap(), b"payload-a");
        let (pa, pb) = (a.path().to_path_buf(), b.path().to_path_buf());
        drop(a);
        drop(b);
        assert!(!pa.exists() && !pb.exists());
    }

    /// AUD-007: only letters of the eject list are accepted.
    #[test]
    fn eject_accepts_only_listed_drives() {
        let listed = ['E', 'G'];
        assert_eq!(ejectable_letter("e", &listed), Ok('E'));
        assert_eq!(ejectable_letter(" G: ", &listed), Ok('G'));
        assert!(ejectable_letter("D", &listed).is_err(), "a fixed drive that is not external");
        assert!(ejectable_letter("C:", &listed).is_err());
        assert!(ejectable_letter("", &listed).is_err());
        assert!(ejectable_letter("EG", &listed).is_err());
        assert!(ejectable_letter("1", &listed).is_err());
        assert!(ejectable_letter("E:\\x", &listed).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn uninstall_keys_must_sit_below_an_uninstall_root() {
        let root = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
        assert!(uninstall_key_ok("HKLM", &format!(r"{root}\{{ABC}}")));
        assert!(uninstall_key_ok("HKCU", &format!(r"{root}\App")));
        assert!(!uninstall_key_ok("HKCU", root));
        assert!(!uninstall_key_ok("HKCU", &format!(r"{root}\..\..\Run")));
        assert!(!uninstall_key_ok("HKCU", r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run"));
        assert!(!uninstall_key_ok("HKCR", &format!(r"{root}\App")));
    }

    /// AUD-006: a quoted UninstallString whose path has spaces really runs, and an unrunnable one is an error.
    #[cfg(windows)]
    #[test]
    fn quoted_uninstall_string_runs() {
        let dir = std::env::temp_dir().join(format!("kit uninstall test {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bat = dir.join("unins 000.bat");
        std::fs::write(&bat, "@echo off\r\necho %1> \"%~dp0ran.txt\"\r\n").unwrap();
        launch_uninstaller(&format!("\"{}\" /SILENT", bat.display())).unwrap();
        let ran = std::fs::read_to_string(dir.join("ran.txt")).expect("the uninstaller did not run");
        assert_eq!(ran.trim(), "/SILENT");
        let missing = dir.join("nope dir").join("x.exe");
        assert!(launch_uninstaller(&format!("\"{}\" /S", missing.display())).is_err(), "a missing uninstaller must not report success");
        assert!(launch_uninstaller("").is_err());
        assert!(launch_uninstaller("calc\r\ncalc").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_reg_ids() {
        assert_eq!(parse_reg_id("reg|hku|Software\\Microsoft\\Windows\\CurrentVersion\\Run|OneDrive"), Some(("hku".into(), "Software\\Microsoft\\Windows\\CurrentVersion\\Run|OneDrive".into())));
        assert_eq!(parse_reg_id("folder|user|x.lnk"), None);
    }

    /// AUD-033: a startup-folder item name is one file name.
    #[test]
    fn startup_names_cannot_escape_the_folder() {
        assert!(startup_file_name_ok("App.lnk"));
        assert!(startup_file_name_ok("My App (x86).lnk"));
        for bad in ["", ".", "..", r"..\evil.lnk", "../evil.lnk", r"sub\a.lnk", r"C:\x.lnk", "C:x.lnk", "a:b"] {
            assert!(!startup_file_name_ok(bad), "accepted {bad:?}");
        }
        assert!(startup_set_sync(r"folder|user|..\evil.lnk".into(), false).is_err());
    }

    /// AUD-035: a state file that cannot be written is an error, and a good write replaces the old one.
    #[test]
    fn write_json_reports_failure() {
        let dir = std::env::temp_dir().join(format!("kit-wj-{}-{}", std::process::id(), now_ms()));
        let v = serde_json::json!({ "a": 1 });
        assert!(write_json_in(&dir, "x.json", &v).is_err(), "missing folder must be an error");
        std::fs::create_dir_all(&dir).unwrap();
        write_json_in(&dir, "x.json", &v).unwrap();
        write_json_in(&dir, "x.json", &serde_json::json!({ "a": 2 })).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("x.json")).unwrap(), r#"{"a":2}"#);
        // a directory squatting on the target name makes the swap fail
        std::fs::create_dir_all(dir.join("y.json")).unwrap();
        assert!(write_json_in(&dir, "y.json", &v).is_err());
        assert!(!dir.join("y.json.tmp").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// AUD-036: elevated helpers are started from the system folder by absolute path.
    #[test]
    fn elevated_programs_get_absolute_system_paths() {
        let p = system_exe("reg.exe");
        assert!(p.to_ascii_lowercase().ends_with(r"\system32\reg.exe"), "{p}");
        assert!(std::path::Path::new(&p).is_absolute());
        assert_eq!(system_exe(r"C:\x\y.exe"), r"C:\x\y.exe");
    }

    #[test]
    fn reg_roundtrip_hkcu() {
        if !cfg!(windows) {
            return;
        }
        let key = &format!(r"Software\Kit\SelfTest\Reg-{}", std::process::id());
        reg::set_string(HKEY_CURRENT_USER, key, Some("a"), "hello").unwrap();
        assert_eq!(reg::get_string(HKEY_CURRENT_USER, key, Some("a")).as_deref(), Some("hello"));
        reg::set_dword(HKEY_CURRENT_USER, key, Some("d"), 7).unwrap();
        assert_eq!(reg::get_dword(HKEY_CURRENT_USER, key, Some("d")), Some(7));
        let v = reg::enum_values(HKEY_CURRENT_USER, key);
        assert!(v.iter().any(|(n, x)| n == "a" && x == "hello"));
        reg::delete_value(HKEY_CURRENT_USER, key, "a").unwrap();
        assert!(reg::get_string(HKEY_CURRENT_USER, key, Some("a")).is_none());
        let _ = reg::delete_tree(HKEY_CURRENT_USER, key);
        assert!(!reg::exists(HKEY_CURRENT_USER, key));
    }
}
