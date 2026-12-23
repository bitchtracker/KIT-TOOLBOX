//! File operations for the tools that change files in place (Batch Rename, Organize Folder,
//! Find Duplicates). Rules: never overwrite an existing file, and deleting goes to the Recycle Bin.

use std::path::Path;

fn same_file_ignoring_case(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

/// Rename/move `from` to `to`. Fails if `to` already exists (a case-only rename is allowed).
/// Creates missing parent folders. Falls back to copy + delete across drives.
#[tauri::command(async)]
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

/// Streaming writes (Mock Data Generator): raw body = bytes, `path` header = URI-encoded target,
/// `mode` header = "new" (create the file; fails if it already exists, so nothing is overwritten)
/// or "append" (add to a file this session created; fails if it's missing).
#[tauri::command]
pub async fn append_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing path header")?;
    let path = crate::percent_decode(path);
    let create = request.headers().get("mode").and_then(|v| v.to_str().ok()) == Some("new");
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw body".into());
    };
    let bytes = bytes.clone();
    tokio::task::spawn_blocking(move || append_bytes(Path::new(&path), &bytes, create))
        .await
        .map_err(|e| e.to_string())?
}

fn append_bytes(path: &Path, bytes: &[u8], create: bool) -> Result<(), String> {
    use std::io::Write;
    let shown = path.display();
    if create {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
    }
    let mut f = std::fs::OpenOptions::new()
        .append(true)
        .create_new(create)
        .open(path)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => format!("{shown} already exists"),
            std::io::ErrorKind::NotFound => format!("{shown} no longer exists"),
            _ => format!("{shown}: {e}"),
        })?;
    f.write_all(bytes).map_err(|e| format!("{shown}: {e}"))
}

#[tauri::command(async)]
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

/// Windows' classic path limit; a path this long cannot be restored from the Recycle Bin.
const MAX_RECYCLE_PATH: usize = 260;

/// Why `path` must not be handed to the shell for recycling, if so. Pure path checks only.
fn recycle_path_problem(path: &str) -> Option<String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Some("not a full path, so it cannot be moved to the Recycle Bin safely".into());
    }
    if p.components().any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::CurDir)) {
        return Some("contains '.' or '..' segments".into());
    }
    if path.starts_with(r"\\?\") || path.starts_with(r"\\.\") {
        return Some("device paths cannot be moved to the Recycle Bin".into());
    }
    if path.encode_utf16().count() >= MAX_RECYCLE_PATH {
        return Some("the path is too long for the Recycle Bin (it would be deleted permanently)".into());
    }
    None
}

/// Whether an item of `size` bytes fits in a Recycle Bin limited to `max_capacity_mb` (None = no limit known).
fn fits_in_bin(size: u64, max_capacity_mb: Option<u32>) -> bool {
    match max_capacity_mb {
        Some(mb) => size <= u64::from(mb) * 1024 * 1024,
        None => true,
    }
}

/// Total size of a file or folder tree, giving up (returning `limit + 1`) as soon as it exceeds `limit`.
fn size_up_to(path: &Path, limit: u64) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return 0 };
    if !meta.is_dir() {
        return meta.len();
    }
    let mut total = 0u64;
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let Ok(m) = e.metadata() else { continue };
            if m.is_dir() && !m.file_type().is_symlink() {
                stack.push(e.path());
            } else {
                total += m.len();
            }
            if total > limit {
                return limit + 1;
            }
        }
    }
    total
}

/// Move files/folders to the Recycle Bin (undoable from Explorer). Never deletes permanently: every
/// item is checked first (full path, short enough, drive has a Recycle Bin that is on, fits its size
/// limit: the shell itself would delete permanently otherwise) and recycled on its own; an item that
/// fails a check or cannot be recycled is left untouched and reported. Returns how many were recycled; if any item failed, the error lists each one.
#[cfg(windows)]
#[tauri::command(async)]
pub fn recycle(paths: Vec<String>) -> Result<usize, String> {
    let mut done = 0usize;
    let mut failed: Vec<String> = Vec::new();
    for p in &paths {
        if let Some(why) = recycle_path_problem(p) {
            failed.push(format!("{p}: {why}"));
            continue;
        }
        if !Path::new(p).exists() {
            continue; // already gone
        }
        match recycle_one(p) {
            Ok(()) => done += 1,
            Err(why) => failed.push(format!("{p}: {why}")),
        }
    }
    if failed.is_empty() {
        Ok(done)
    } else {
        Err(format!(
            "{done} of {} item(s) moved to the Recycle Bin; left in place: {}",
            paths.len(),
            failed.join("; ")
        ))
    }
}

#[cfg(windows)]
fn recycle_one(path: &str) -> Result<(), String> {
    if !recycle_bin_enabled(path.to_string()) {
        return Err("this drive has no Recycle Bin (or it is turned off); the item would be deleted permanently".into());
    }
    if let Some(mb) = bin_max_capacity_mb(path) {
        if !fits_in_bin(size_up_to(Path::new(path), u64::from(mb) * 1024 * 1024), Some(mb)) {
            return Err(format!("larger than the Recycle Bin size limit ({mb} MB); it would be deleted permanently"));
        }
    }
    shell_recycle(path)
}

#[cfg(windows)]
fn shell_recycle(path: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IFileOperationProgressSink, IShellItem, SHCreateItemFromParsingName, FILEOPERATION_FLAGS,
        FOFX_RECYCLEONDELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING,
    };
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    // Callers have already ruled out the cases where the shell would delete permanently.
    let flags = FILEOPERATION_FLAGS(
        FOF_ALLOWUNDO.0 | FOFX_RECYCLEONDELETE.0 | FOF_NOCONFIRMATION.0 | FOF_NOERRORUI.0 | FOF_SILENT.0 | FOF_WANTNUKEWARNING.0,
    );
    let inited = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
    let result = (|| unsafe {
        let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).map_err(|e| e.message())?;
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL).map_err(|e| e.message())?;
        op.SetOperationFlags(flags).map_err(|e| e.message())?;
        op.DeleteItem(&item, None::<&IFileOperationProgressSink>).map_err(|e| e.message())?;
        op.PerformOperations().map_err(|e| e.message())?;
        if op.GetAnyOperationsAborted().map(|b| b.as_bool()).unwrap_or(true) {
            return Err("cancelled".to_string());
        }
        Ok(())
    })();
    if inited {
        unsafe { CoUninitialize() };
    }
    result.map_err(|e| format!("could not move to the Recycle Bin: {e}"))?;
    if Path::new(path).exists() {
        return Err("the item is still there after the operation".into());
    }
    Ok(())
}

#[cfg(not(windows))]
#[tauri::command(async)]
pub fn recycle(_paths: Vec<String>) -> Result<usize, String> {
    Err("not supported".into())
}

#[cfg(windows)]
fn reg_dword(root: windows::Win32::System::Registry::HKEY, key: &str, name: &str) -> Option<u32> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegGetValueW, RRF_RT_REG_DWORD};
    let k: Vec<u16> = key.encode_utf16().chain(std::iter::once(0)).collect();
    let n: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let mut v: u32 = 0;
    let mut sz = 4u32;
    let r = unsafe { RegGetValueW(root, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr()), RRF_RT_REG_DWORD, None, Some(&mut v as *mut u32 as *mut _), Some(&mut sz)) };
    r.is_ok().then_some(v)
}

/// Registry key holding the Recycle Bin settings of the volume `path` lives on (None for drives without one).
#[cfg(windows)]
fn bin_volume_key(path: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW};
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut mount = [0u16; 512];
    unsafe { GetVolumePathNameW(PCWSTR(wide.as_ptr()), &mut mount) }.ok()?;
    // 2 = removable, 3 = fixed; network/optical drives have no Recycle Bin
    let ty = unsafe { GetDriveTypeW(PCWSTR(mount.as_ptr())) };
    if ty != 2 && ty != 3 {
        return None;
    }
    let mut vol = [0u16; 128];
    unsafe { GetVolumeNameForVolumeMountPointW(PCWSTR(mount.as_ptr()), &mut vol) }.ok()?;
    let vol = String::from_utf16_lossy(&vol);
    let guid = vol.find('{').and_then(|a| vol[a..].find('}').map(|b| vol[a..=a + b].to_string()))?;
    Some(format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{guid}"))
}

/// The drive's custom Recycle Bin size limit in MB (Properties → Recycle Bin), if the shell stored one.
#[cfg(windows)]
fn bin_max_capacity_mb(path: &str) -> Option<u32> {
    use windows::Win32::System::Registry::HKEY_CURRENT_USER;
    reg_dword(HKEY_CURRENT_USER, &bin_volume_key(path)?, "MaxCapacity")
}

/// Whether deleting files on this path's drive really goes to the Recycle Bin. False when the user
/// set "Don't move files to the Recycle Bin" for that drive (NukeOnDelete), a policy forbids it, or
/// the drive has no Recycle Bin (network shares).
#[cfg(windows)]
#[tauri::command(async)]
pub fn recycle_bin_enabled(path: String) -> bool {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    let pol = r"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer";
    if reg_dword(HKEY_CURRENT_USER, pol, "NoRecycleFiles") == Some(1) || reg_dword(HKEY_LOCAL_MACHINE, pol, "NoRecycleFiles") == Some(1) {
        return false;
    }
    let Some(key) = bin_volume_key(&path) else { return false };
    reg_dword(HKEY_CURRENT_USER, &key, "NukeOnDelete") != Some(1)
}

#[cfg(not(windows))]
#[tauri::command(async)]
pub fn recycle_bin_enabled(_path: String) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recycle_rejects_unsafe_paths() {
        assert!(recycle_path_problem("notes.txt").is_some());
        assert!(recycle_path_problem(r"C:notes.txt").is_some());
        assert!(recycle_path_problem(r"\Users\jdoe\a.txt").is_some());
        assert!(recycle_path_problem(r"C:\Users\jdoe\..\a.txt").is_some());
        assert!(recycle_path_problem(&format!(r"C:\Users\jdoe\{}", "a".repeat(300))).is_some());
        assert!(recycle_path_problem(r"C:\Users\jdoe\a.txt").is_none());
    }

    #[test]
    fn bin_capacity_rule() {
        assert!(fits_in_bin(10 * 1024 * 1024, Some(10)));
        assert!(!fits_in_bin(10 * 1024 * 1024 + 1, Some(10)));
        assert!(fits_in_bin(u64::MAX, None));
    }

    #[cfg(windows)]
    #[test]
    fn recycle_refuses_relative_and_long_paths_and_leaves_the_file() {
        let dir = std::env::temp_dir().join(format!("kit-recycle-long-{}", std::process::id()));
        let mut deep = dir.clone();
        while deep.to_string_lossy().len() < 300 {
            deep.push("d".repeat(50));
        }
        let verbatim = format!(r"\\?\{}", deep.display());
        std::fs::create_dir_all(&verbatim).unwrap();
        let file = deep.join("keep.txt");
        std::fs::write(format!(r"\\?\{}", file.display()), b"x").unwrap();
        let err = recycle(vec![file.to_string_lossy().to_string()]).unwrap_err();
        assert!(err.contains("too long"), "{err}");
        assert!(std::fs::metadata(format!(r"\\?\{}", file.display())).is_ok(), "file must still exist");
        assert!(recycle(vec!["keep.txt".into()]).is_err());
        std::fs::remove_dir_all(format!(r"\\?\{}", dir.display())).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn recycle_moves_a_temp_file_to_the_bin() {
        let p = std::env::temp_dir().join(format!("kit-recycle-ok-{}.txt", std::process::id()));
        std::fs::write(&p, b"x").unwrap();
        let bin_on = recycle_bin_enabled(p.to_string_lossy().to_string());
        let r = recycle(vec![p.to_string_lossy().to_string()]);
        let still_there = p.exists();
        if bin_on {
            assert_eq!(r.unwrap(), 1);
            assert!(!still_there);
        } else {
            // Recycle Bin off for this drive: the file must be refused and left, never deleted.
            assert!(r.is_err());
            assert!(still_there);
            assert!(p.exists());
            let _ = std::fs::remove_file(&p);
        }
    }

    #[test]
    fn append_creates_then_appends_and_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("kit-append-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let p = dir.join("sub").join("out.csv");
        // appending to a missing file fails (the first chunk must create it)
        assert!(append_bytes(&p, b"x", false).is_err());
        append_bytes(&p, b"a,b\r\n", true).unwrap();
        append_bytes(&p, b"1,2\r\n", false).unwrap();
        append_bytes(&p, b"", false).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"a,b\r\n1,2\r\n");
        // "new" never overwrites an existing file
        let err = append_bytes(&p, b"zzz", true).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert_eq!(std::fs::read(&p).unwrap(), b"a,b\r\n1,2\r\n");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
