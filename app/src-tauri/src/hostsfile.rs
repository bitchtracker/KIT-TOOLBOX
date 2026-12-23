//! Phase 4C: Hosts File Editor. Reads the Windows hosts file with encoding detection, saves it with a
//! timestamped backup first (last 10 kept in `%APPDATA%\Kit\hosts-backups`), elevates only for the copy
//! into place, reads the file back to detect antivirus interference, and flushes the DNS cache.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const KEEP_BACKUPS: usize = 10;

const AV_HELP: &str = "Windows Security (Microsoft Defender) or another antivirus is probably protecting the hosts file. \
Open Windows Security → Virus & threat protection → Protection history, allow the blocked change \
(or add an exclusion for C:\\Windows\\System32\\drivers\\etc\\hosts in your antivirus), then save again.";

/// Debug-only test hook: point the tool at a temp hosts file and backup folder (no UAC, real file untouched).
/// Ignored in release builds.
#[derive(Deserialize, Default, Clone)]
pub struct HostsTest {
    path: Option<String>,
    backup_dir: Option<String>,
}

struct Target {
    path: PathBuf,
    backups: PathBuf,
    test: bool,
}

fn target(test: &Option<HostsTest>) -> Target {
    if cfg!(debug_assertions) {
        if let Some(t) = test {
            if let Some(p) = &t.path {
                let p = PathBuf::from(p);
                let backups = t.backup_dir.as_ref().map(PathBuf::from).unwrap_or_else(|| p.with_extension("kit-backups"));
                return Target { path: p, backups, test: true };
            }
        }
    }
    Target { path: real_hosts_path(), backups: crate::system::kit_data().join("hosts-backups"), test: false }
}

fn real_hosts_path() -> PathBuf {
    system_dir().join("drivers").join("etc").join("hosts")
}

#[cfg(windows)]
fn system_dir() -> PathBuf {
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buf = [0u16; 512];
    let n = unsafe { GetSystemDirectoryW(Some(&mut buf)) } as usize;
    if n > 0 && n < buf.len() {
        return PathBuf::from(String::from_utf16_lossy(&buf[..n]));
    }
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    PathBuf::from(root).join("System32")
}
#[cfg(not(windows))]
fn system_dir() -> PathBuf {
    PathBuf::from("/etc/hosts-sysdir")
}

// ------------------------------------------------------------------ encoding

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Encoding {
    Utf8,
    Utf8bom,
    Utf16le,
    /// Not valid UTF-8 and no BOM: bytes are kept 1:1 as Latin-1 characters.
    Ansi,
}

/// Decode bytes; returns text with "\n" line endings, the encoding and the dominant line ending.
fn decode(bytes: &[u8]) -> (String, Encoding, String) {
    let (raw, enc) = if bytes.starts_with(&[0xFF, 0xFE]) {
        let u: Vec<u16> = bytes[2..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        (String::from_utf16_lossy(&u), Encoding::Utf16le)
    } else if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        (String::from_utf8_lossy(&bytes[3..]).into_owned(), Encoding::Utf8bom)
    } else if let Ok(s) = std::str::from_utf8(bytes) {
        (s.to_string(), Encoding::Utf8)
    } else {
        (bytes.iter().map(|&b| b as char).collect(), Encoding::Ansi)
    };
    let crlf = raw.matches("\r\n").count();
    let lf = raw.matches('\n').count() - crlf;
    let eol = if crlf >= lf && crlf > 0 { "\r\n" } else if lf > 0 { "\n" } else { "\r\n" };
    (raw.replace("\r\n", "\n"), enc, eol.to_string())
}

fn encode(text: &str, enc: Encoding, eol: &str) -> Vec<u8> {
    let norm = text.replace("\r\n", "\n");
    let s = if eol == "\r\n" { norm.replace('\n', "\r\n") } else { norm };
    match enc {
        Encoding::Utf8 => s.into_bytes(),
        Encoding::Utf8bom => [&[0xEF, 0xBB, 0xBF][..], s.as_bytes()].concat(),
        Encoding::Utf16le => {
            let mut v = vec![0xFF, 0xFE];
            for u in s.encode_utf16() {
                v.extend_from_slice(&u.to_le_bytes());
            }
            v
        }
        Encoding::Ansi => s.chars().map(|c| if (c as u32) < 256 { c as u8 } else { b'?' }).collect(),
    }
}

// ------------------------------------------------------------------ backups

#[derive(Serialize, Clone, Debug)]
pub struct HostsBackup {
    name: String,
    ts_ms: u64,
    size: u64,
}

fn list_backups(dir: &Path) -> Vec<HostsBackup> {
    let mut v: Vec<HostsBackup> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let ts = name.strip_prefix("hosts-")?.strip_suffix(".bak")?.parse::<u64>().ok()?;
            Some(HostsBackup { size: e.metadata().map(|m| m.len()).unwrap_or(0), name, ts_ms: ts })
        })
        .collect();
    v.sort_by(|a, b| b.ts_ms.cmp(&a.ts_ms));
    v
}

/// Copy the current file into the backup folder and keep only the newest `KEEP_BACKUPS`.
/// Old backups beyond the limit go to the Recycle Bin (never deleted permanently); in test mode they are removed.
fn make_backup(path: &Path, dir: &Path, test: bool) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not create the backup folder: {e}"))?;
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read the hosts file for the backup: {e}"))?;
    let mut ts = crate::system::now_ms();
    while dir.join(format!("hosts-{ts}.bak")).exists() {
        ts += 1;
    }
    let name = format!("hosts-{ts}.bak");
    std::fs::write(dir.join(&name), bytes).map_err(|e| format!("Could not write the backup: {e}"))?;
    for old in list_backups(dir).into_iter().skip(KEEP_BACKUPS) {
        let p = dir.join(&old.name);
        if test {
            let _ = std::fs::remove_file(&p);
        } else {
            let _ = crate::fsops::recycle(vec![p.display().to_string()]);
        }
    }
    Ok(name)
}

// ------------------------------------------------------------------ write + verify

#[derive(Serialize, Debug)]
pub struct SaveResult {
    backup: String,
    elevated_helper: bool,
}

fn is_blocked_error(e: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION};
        if let Some(c) = e.raw_os_error() {
            if c as u32 == ERROR_SHARING_VIOLATION.0 || c as u32 == ERROR_LOCK_VIOLATION.0 {
                return true;
            }
        }
    }
    e.kind() == std::io::ErrorKind::PermissionDenied
}

/// Backup, write via `writer`, read back and compare. Shared by the real path and the tests.
fn save_with<W>(path: &Path, backups: &Path, bytes: &[u8], test: bool, writer: W) -> Result<SaveResult, String>
where
    W: FnOnce(&Path, &[u8]) -> Result<bool, String>,
{
    let backup = make_backup(path, backups, test)?;
    let elevated_helper = writer(path, bytes)?;
    verify(path, bytes)?;
    Ok(SaveResult { backup, elevated_helper })
}

fn verify(path: &Path, bytes: &[u8]) -> Result<(), String> {
    for attempt in 0..2 {
        match std::fs::read(path) {
            Ok(b) if b == bytes => {
                if attempt == 1 {
                    return Ok(());
                }
                // Some antivirus products revert the file a moment later; look again.
                std::thread::sleep(std::time::Duration::from_millis(400));
            }
            Ok(_) => return Err(format!("Saved, but reading the hosts file back shows different content — the change was reverted or blocked. {AV_HELP} Your previous version is in the backup list.")),
            Err(e) => return Err(format!("Could not read the hosts file back after saving: {e}")),
        }
    }
    Ok(())
}

fn direct_write(path: &Path, bytes: &[u8], elevated: bool) -> Result<bool, String> {
    // Overwrite in place (keeps the file's permissions and attributes).
    std::fs::write(path, bytes).map(|_| false).map_err(|e| {
        if elevated && is_blocked_error(&e) {
            format!("Writing the hosts file was blocked even with administrator rights ({e}). {AV_HELP}")
        } else {
            format!("Could not write the hosts file: {e}")
        }
    })
}

/// Not elevated: write a temp file and copy it into place with one elevated `cmd /c copy /y`.
/// `copy /y` overwrites the existing file's contents, so the hosts file keeps its ACL, owner and attributes
/// (unlike move/replace); the UAC prompt covers only this copy.
fn elevated_write(path: &Path, bytes: &[u8]) -> Result<bool, String> {
    // Random name, locked against other writers until the copy is done (deleted when `staged` drops).
    let staged = crate::system::StagedFile::new("hosts", "tmp", bytes).map_err(|e| format!("Could not prepare the new hosts file: {e}"))?;
    let params = format!("/c copy /y /b \"{}\" \"{}\"", staged.path().display(), path.display());
    let res = crate::system::run_elevated("cmd.exe", &params);
    drop(staged);
    match res {
        Ok(0) => Ok(true),
        Ok(code) => Err(format!("The administrator copy failed (exit code {code}). {AV_HELP}")),
        Err(e) if e == "cancelled" => Err("Saving cancelled — administrator permission was declined. Nothing was changed.".into()),
        Err(e) => Err(e),
    }
}

fn save_bytes(t: &Target, bytes: &[u8]) -> Result<SaveResult, String> {
    let elevated = crate::system::is_elevated_sync();
    if t.test || elevated {
        save_with(&t.path, &t.backups, bytes, t.test, |p, b| direct_write(p, b, elevated))
    } else {
        save_with(&t.path, &t.backups, bytes, false, elevated_write)
    }
}

// ------------------------------------------------------------------ commands

#[derive(Serialize)]
pub struct HostsFile {
    path: String,
    text: String,
    encoding: Encoding,
    eol: String,
    elevated: bool,
    test: bool,
}

#[tauri::command]
pub async fn hosts_read(test: Option<HostsTest>) -> Result<HostsFile, String> {
    tokio::task::spawn_blocking(move || {
        let t = target(&test);
        let bytes = std::fs::read(&t.path).map_err(|e| format!("Could not read the hosts file ({}): {e}", t.path.display()))?;
        let (text, encoding, eol) = decode(&bytes);
        Ok(HostsFile { path: t.path.display().to_string(), text, encoding, eol, elevated: crate::system::is_elevated_sync(), test: t.test })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn hosts_save(text: String, encoding: Encoding, eol: String, test: Option<HostsTest>) -> Result<SaveResult, String> {
    tokio::task::spawn_blocking(move || {
        let t = target(&test);
        let eol = if eol == "\n" { "\n" } else { "\r\n" };
        save_bytes(&t, &encode(&text, encoding, eol))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn hosts_backups(test: Option<HostsTest>) -> Result<Vec<HostsBackup>, String> {
    tokio::task::spawn_blocking(move || Ok(list_backups(&target(&test).backups))).await.map_err(|e| e.to_string())?
}

/// Restore a backup byte-for-byte. The current file is backed up first, so a restore can be undone too.
#[tauri::command]
pub async fn hosts_restore(name: String, test: Option<HostsTest>) -> Result<SaveResult, String> {
    tokio::task::spawn_blocking(move || {
        let t = target(&test);
        if !list_backups(&t.backups).iter().any(|b| b.name == name) {
            return Err("That backup no longer exists.".into());
        }
        let bytes = std::fs::read(t.backups.join(&name)).map_err(|e| format!("Could not read the backup: {e}"))?;
        save_bytes(&t, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Read a backup's text (for preview).
#[tauri::command]
pub async fn hosts_backup_text(name: String, test: Option<HostsTest>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let t = target(&test);
        if !list_backups(&t.backups).iter().any(|b| b.name == name) {
            return Err("That backup no longer exists.".into());
        }
        let bytes = std::fs::read(t.backups.join(&name)).map_err(|e| format!("Could not read the backup: {e}"))?;
        Ok(decode(&bytes).0)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Run `ipconfig /flushdns` hidden and report its result.
#[tauri::command]
pub async fn hosts_flush_dns() -> Result<String, String> {
    tokio::task::spawn_blocking(|| {
        let mut cmd = std::process::Command::new(system_dir().join("ipconfig.exe"));
        cmd.arg("/flushdns");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            use windows::Win32::System::Threading::CREATE_NO_WINDOW;
            cmd.creation_flags(CREATE_NO_WINDOW.0);
        }
        let out = cmd.output().map_err(|e| format!("Could not run ipconfig: {e}"))?;
        if out.status.success() {
            Ok("DNS cache flushed".into())
        } else {
            let msg = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Err(format!("Flushing the DNS cache failed (exit code {}). {msg}", out.status.code().unwrap_or(-1)))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("kit-hosts-test-{tag}-{}-{}", std::process::id(), crate::system::now_ms()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn encoding_round_trip() {
        let text = "# comment ü\n127.0.0.1 localhost\n";
        for enc in [Encoding::Utf8, Encoding::Utf8bom, Encoding::Utf16le, Encoding::Ansi] {
            for eol in ["\r\n", "\n"] {
                let b = encode(text, enc, eol);
                let (t, e, l) = decode(&b);
                assert_eq!(t, text);
                assert_eq!(e, enc, "{enc:?}");
                assert_eq!(l, eol);
                assert_eq!(encode(&t, e, &l), b);
            }
        }
    }

    #[test]
    fn decode_detects_boms() {
        assert_eq!(decode(&[0xEF, 0xBB, 0xBF, b'a']).1, Encoding::Utf8bom);
        assert_eq!(decode(&[0xFF, 0xFE, b'a', 0]).0, "a");
        assert_eq!(decode(&[b'a', 0xE9]).1, Encoding::Ansi);
    }

    #[test]
    fn backup_rotation_keeps_ten() {
        let d = tmpdir("rot");
        let f = d.join("hosts");
        let b = d.join("backups");
        std::fs::write(&f, b"x").unwrap();
        for i in 0..13 {
            let r = save_with(&f, &b, format!("v{i}").as_bytes(), true, |p, x| direct_write(p, x, false)).unwrap();
            assert!(b.join(&r.backup).exists());
        }
        let list = list_backups(&b);
        assert_eq!(list.len(), KEEP_BACKUPS);
        // newest backup holds the state before the last save
        assert_eq!(std::fs::read(b.join(&list[0].name)).unwrap(), b"v11");
        assert_eq!(std::fs::read(&f).unwrap(), b"v12");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn restore_backs_up_current_first() {
        let d = tmpdir("restore");
        let f = d.join("hosts");
        std::fs::write(&f, b"original").unwrap();
        let test = Some(HostsTest { path: Some(f.display().to_string()), backup_dir: Some(d.join("b").display().to_string()) });
        let t = target(&test);
        assert!(t.test);
        let first = save_bytes(&t, b"changed").unwrap();
        assert_eq!(std::fs::read(t.backups.join(&first.backup)).unwrap(), b"original");
        let bytes = std::fs::read(t.backups.join(&first.backup)).unwrap();
        let r = save_bytes(&t, &bytes).unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"original");
        assert_eq!(std::fs::read(t.backups.join(&r.backup)).unwrap(), b"changed");
        assert_eq!(list_backups(&t.backups).len(), 2);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn read_back_mismatch_is_reported() {
        let d = tmpdir("mismatch");
        let f = d.join("hosts");
        std::fs::write(&f, b"old").unwrap();
        // Simulate an antivirus that reverts/alters the write.
        let err = save_with(&f, &d.join("b"), b"new", true, |p, _| {
            std::fs::write(p, b"old").unwrap();
            Ok(false)
        })
        .unwrap_err();
        assert!(err.contains("reverted or blocked"), "{err}");
        assert_eq!(list_backups(&d.join("b")).len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }
}
