//! File operations for the tools that change files in place (Batch Rename, Organize Folder,
//! Find Duplicates). Rules: never overwrite an existing file, and deleting goes to the Recycle Bin.

use std::path::Path;

fn same_file_ignoring_case(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

/// Rename/move `from` to `to`. Fails if `to` already exists (a case-only rename is allowed).
/// Creates missing parent folders. Falls back to copy + delete across drives.
#[tauri::command]
pub fn move_path(from: String, to: String) -> Result<(), String> {
    let (src, dst) = (Path::new(&from), Path::new(&to));
    if !src.exists() {
        return Err(format!("{from} no longer exists"));
    }
    if dst.exists() && !same_file_ignoring_case(src, dst) {
        return Err(format!("{to} already exists"));
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    if same_file_ignoring_case(src, dst) && from != to {
        // Windows ignores case-only renames unless we go through a temporary name.
        let tmp = format!("{to}.kit-rename-tmp");
        std::fs::rename(src, &tmp).map_err(|e| format!("{from}: {e}"))?;
        return std::fs::rename(&tmp, dst).map_err(|e| format!("{to}: {e}"));
    }
    match std::fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) if src.is_file() => {
            std::fs::copy(src, dst).map_err(|e| format!("{to}: {e}"))?;
            std::fs::remove_file(src).map_err(|e| format!("{from}: {e}"))
        }
        Err(e) => Err(format!("{from}: {e}")),
    }
}

#[tauri::command]
pub fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// Files directly inside a folder (not recursive): name, path, size, modified (ms since epoch).
#[derive(serde::Serialize)]
pub struct DirEntry {
    path: String,
    name: String,
    size: u64,
    modified: u64,
    is_dir: bool,
}

#[tauri::command]
pub async fn list_dir(path: String) -> Result<Vec<DirEntry>, String> {
    tokio::task::spawn_blocking(move || list_dir_sync(path)).await.map_err(|e| e.to_string())?
}

fn list_dir_sync(path: String) -> Result<Vec<DirEntry>, String> {
    let rd = std::fs::read_dir(&path).map_err(|e| format!("{path}: {e}"))?;
    let mut out = Vec::new();
    for e in rd.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(DirEntry {
            path: e.path().to_string_lossy().to_string(),
            name: e.file_name().to_string_lossy().to_string(),
            size: meta.len(),
            modified,
            is_dir: meta.is_dir(),
        });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

/// Move files/folders to the Recycle Bin (undoable from Explorer). Returns how many were recycled.
#[cfg(windows)]
#[tauri::command]
pub fn recycle(paths: Vec<String>) -> Result<usize, String> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE, SHFILEOPSTRUCTW,
    };
    let existing: Vec<&String> = paths.iter().filter(|p| Path::new(p.as_str()).exists()).collect();
    if existing.is_empty() {
        return Ok(0);
    }
    // pFrom is a list of NUL-terminated paths ending with an extra NUL.
    let mut from: Vec<u16> = Vec::new();
    for p in &existing {
        from.extend(p.encode_utf16());
        from.push(0);
    }
    from.push(0);
    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(from.as_ptr()),
        fFlags: (FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_NOERRORUI.0 | FOF_SILENT.0) as u16,
        ..Default::default()
    };
    let r = unsafe { SHFileOperationW(&mut op) };
    if r != 0 {
        return Err(format!("Could not move to the Recycle Bin (error {r:#x})"));
    }
    if op.fAnyOperationsAborted.as_bool() {
        return Err("Cancelled".into());
    }
    Ok(existing.len())
}

#[cfg(not(windows))]
#[tauri::command]
pub fn recycle(_paths: Vec<String>) -> Result<usize, String> {
    Err("not supported".into())
}

/// Whether deleting files on this path's drive really goes to the Recycle Bin. False when the user
/// set "Don't move files to the Recycle Bin" for that drive (NukeOnDelete), a policy forbids it, or
/// the drive has no Recycle Bin (network shares).
#[cfg(windows)]
#[tauri::command]
pub fn recycle_bin_enabled(path: String) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD};

    fn dword(root: HKEY, key: &str, name: &str) -> Option<u32> {
        let k: Vec<u16> = key.encode_utf16().chain(std::iter::once(0)).collect();
        let n: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        let mut v: u32 = 0;
        let mut sz = 4u32;
        let r = unsafe { RegGetValueW(root, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()), RRF_RT_REG_DWORD, None, Some(&mut v as *mut u32 as *mut _), Some(&mut sz)) };
        r.is_ok().then_some(v)
    }
    let pol = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer";
    if dword(HKEY_CURRENT_USER, pol, "NoRecycleFiles") == Some(1) || dword(HKEY_LOCAL_MACHINE, pol, "NoRecycleFiles") == Some(1) {
        return false;
    }
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut mount = [0u16; 512];
    if unsafe { GetVolumePathNameW(PCWSTR(wide.as_ptr()), &mut mount) }.is_err() {
        return false;
    }
    // 2 = removable, 3 = fixed; network/optical drives have no Recycle Bin
    let ty = unsafe { GetDriveTypeW(PCWSTR(mount.as_ptr())) };
    if ty != 2 && ty != 3 {
        return false;
    }
    let mut vol = [0u16; 128];
    if unsafe { GetVolumeNameForVolumeMountPointW(PCWSTR(mount.as_ptr()), &mut vol) }.is_err() {
        return false;
    }
    let vol = String::from_utf16_lossy(&vol);
    let Some(guid) = vol.find('{').and_then(|a| vol[a..].find('}').map(|b| vol[a..=a + b].to_string())) else { return false };
    let key = format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{guid}");
    dword(HKEY_CURRENT_USER, &key, "NukeOnDelete") != Some(1)
}

#[cfg(not(windows))]
#[tauri::command]
pub fn recycle_bin_enabled(_path: String) -> bool {
    false
}
