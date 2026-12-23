//! Environment Variables editor: reads/writes the User (HKCU\Environment) and System
//! (HKLM\...\Session Manager\Environment) variables with their registry types preserved, takes a
//! snapshot of both scopes before every save (%APPDATA%\Kit\env-backups, last 20 kept), writes System
//! variables through a single elevated `reg.exe import` when Kit is not elevated, broadcasts
//! WM_SETTINGCHANGE("Environment") and reads every changed value back.
//!
//! Debug builds accept `test_root` (an HKCU path below `Software\Kit\SelfTest`) on every command; the
//! User/System scopes then live in `<test_root>\User` / `<test_root>\System`, no UAC and no broadcast.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const KEEP_BACKUPS: usize = 20;
/// Longest value Windows accepts for one environment variable (characters, without terminator).
const MAX_VALUE: usize = 32_767;
const USER_KEY: &str = "Environment";
const SYSTEM_KEY: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EnvVar {
    pub name: String,
    pub value: String,
    /// true = REG_EXPAND_SZ (`%VAR%` references are expanded by Windows), false = REG_SZ
    pub expand: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct EnvChange {
    pub name: String,
    /// None = delete the variable
    pub value: Option<String>,
    #[serde(default)]
    pub expand: bool,
}

#[derive(Serialize)]
pub struct EnvState {
    pub user: Vec<EnvVar>,
    pub system: Vec<EnvVar>,
    pub elevated: bool,
    pub test: bool,
    /// Kit's own process environment (for `%VAR%` previews of variables Windows sets itself)
    pub process: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Snapshot {
    pub version: u32,
    pub created_ms: u64,
    pub reason: String,
    pub user: Vec<EnvVar>,
    pub system: Vec<EnvVar>,
}

#[derive(Serialize)]
pub struct BackupInfo {
    pub id: String,
    pub created_ms: u64,
    pub reason: String,
    pub user_count: usize,
    pub system_count: usize,
}

#[derive(Serialize)]
pub struct SaveResult {
    pub backup_id: String,
    pub vars: Vec<EnvVar>,
    /// names whose read-back value/type differs from what was written
    pub mismatched: Vec<String>,
    pub broadcast: bool,
}

#[derive(Serialize)]
pub struct PathCheck {
    pub expanded: String,
    pub exists: bool,
    pub is_dir: bool,
}

// ------------------------------------------------------------------ pure helpers

/// Longest value name the registry accepts (UTF-16 units).
const MAX_NAME: usize = 16_383;

/// A name that can safely be written to the registry and into .reg text: not empty, no “=”, no control
/// characters (a line break would start a new line in the elevated .reg import), not longer than the registry allows.
fn check_name(name: &str) -> Result<(), String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("A variable needs a name".into());
    }
    if n.contains('=') {
        return Err(format!("“{}” is not a valid variable name (no “=” allowed)", n.escape_debug()));
    }
    // Checked on the raw name: `trim` would hide a leading/trailing line break, which build_reg writes as is.
    if name.chars().any(char::is_control) {
        return Err(format!("“{}” is not a valid variable name (no line breaks or control characters allowed)", name.escape_debug()));
    }
    if n.encode_utf16().count() > MAX_NAME {
        return Err(format!("A variable name is longer than Windows allows ({MAX_NAME} characters)"));
    }
    Ok(())
}

fn validate(changes: &[EnvChange]) -> Result<(), String> {
    for c in changes {
        check_name(&c.name)?;
        let n = c.name.trim();
        if let Some(v) = &c.value {
            if v.contains('\0') {
                return Err(format!("The value of {n} contains an invalid character"));
            }
            if v.encode_utf16().count() > MAX_VALUE {
                return Err(format!("The value of {n} is longer than Windows allows (32,767 characters)"));
            }
        }
    }
    Ok(())
}

/// Changes that turn `current` into `target` (used for restore).
fn diff_changes(current: &[EnvVar], target: &[EnvVar]) -> Vec<EnvChange> {
    let mut out = Vec::new();
    for t in target {
        let same = current.iter().any(|c| c.name.eq_ignore_ascii_case(&t.name) && c.value == t.value && c.expand == t.expand);
        if !same {
            out.push(EnvChange { name: t.name.clone(), value: Some(t.value.clone()), expand: t.expand });
        }
    }
    for c in current {
        if !target.iter().any(|t| t.name.eq_ignore_ascii_case(&c.name)) {
            out.push(EnvChange { name: c.name.clone(), value: None, expand: false });
        }
    }
    out
}

fn reg_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

/// A .reg file (text; caller encodes UTF-16LE + BOM) applying `changes` to `key` (full path incl.
/// hive name). Values are written as hex(1)/hex(2) so no quoting of the value itself is needed.
/// Fails when a name could not be written as one quoted .reg token (see `check_name`), whatever the caller validated.
fn build_reg(key: &str, changes: &[EnvChange]) -> Result<String, String> {
    let mut s = format!("Windows Registry Editor Version 5.00\r\n\r\n[{key}]\r\n");
    for c in changes {
        check_name(&c.name)?;
        let name = format!("\"{}\"", reg_escape(&c.name));
        match &c.value {
            None => s.push_str(&format!("{name}=-\r\n")),
            Some(v) => {
                let mut bytes: Vec<u8> = v.encode_utf16().chain(std::iter::once(0)).flat_map(|u| u.to_le_bytes()).collect();
                if bytes.is_empty() {
                    bytes = vec![0, 0];
                }
                let mut line = format!("{name}=hex({}):", if c.expand { 2 } else { 1 });
                for (i, b) in bytes.iter().enumerate() {
                    line.push_str(&format!("{b:02x}"));
                    if i + 1 < bytes.len() {
                        line.push(',');
                        if (i + 1) % 24 == 0 {
                            line.push_str("\\\r\n  ");
                        }
                    }
                }
                s.push_str(&line);
                s.push_str("\r\n");
            }
        }
    }
    Ok(s)
}

fn backup_id_ok(id: &str) -> bool {
    id.starts_with("env-") && id.ends_with(".json") && id[4..id.len() - 5].chars().all(|c| c.is_ascii_digit() || c == '-')
}

fn write_backup(dir: &Path, snap: &Snapshot) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not create the backup folder: {e}"))?;
    let mut id = format!("env-{}.json", snap.created_ms);
    let mut n = 1;
    while dir.join(&id).exists() {
        id = format!("env-{}-{n}.json", snap.created_ms);
        n += 1;
    }
    let txt = serde_json::to_string_pretty(snap).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(&id), txt).map_err(|e| format!("Could not write the backup, nothing was changed: {e}"))?;
    prune(dir);
    Ok(id)
}

fn list_backups_in(dir: &Path) -> Vec<BackupInfo> {
    let mut out: Vec<BackupInfo> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().to_string();
            if !backup_id_ok(&id) {
                return None;
            }
            let s: Snapshot = serde_json::from_str(&std::fs::read_to_string(e.path()).ok()?).ok()?;
            Some(BackupInfo { id, created_ms: s.created_ms, reason: s.reason, user_count: s.user.len(), system_count: s.system.len() })
        })
        .collect();
    out.sort_by(|a, b| b.created_ms.cmp(&a.created_ms).then(b.id.cmp(&a.id)));
    out
}

fn prune(dir: &Path) {
    for b in list_backups_in(dir).into_iter().skip(KEEP_BACKUPS) {
        let _ = std::fs::remove_file(dir.join(b.id));
    }
}

fn read_backup_in(dir: &Path, id: &str) -> Result<Snapshot, String> {
    if !backup_id_ok(id) {
        return Err("Unknown backup".into());
    }
    let t = std::fs::read_to_string(dir.join(id)).map_err(|_| "This backup no longer exists".to_string())?;
    serde_json::from_str(&t).map_err(|_| "This backup file is damaged".into())
}

// ------------------------------------------------------------------ Windows side

#[cfg(windows)]
mod imp {
    use super::*;
    use crate::system::{self, reg};
    use windows::Win32::System::Registry::{HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, REG_EXPAND_SZ, REG_SZ};

    pub struct Loc {
        pub user: (HKEY, String),
        pub system: (HKEY, String),
        /// full key name for a .reg file (only used for the real System key)
        pub system_reg: String,
        pub test: bool,
        pub backups: PathBuf,
    }

    pub fn loc(test_root: Option<String>) -> Result<Loc, String> {
        match test_root {
            None => Ok(Loc {
                user: (HKEY_CURRENT_USER, USER_KEY.into()),
                system: (HKEY_LOCAL_MACHINE, SYSTEM_KEY.into()),
                system_reg: format!(r"HKEY_LOCAL_MACHINE\{SYSTEM_KEY}"),
                test: false,
                backups: system::kit_data().join("env-backups"),
            }),
            #[cfg(debug_assertions)]
            Some(r) => {
                let r = r.trim_matches('\\').to_string();
                if !r.to_ascii_lowercase().starts_with(r"software\kit\selftest") {
                    return Err(r"Test root must be below HKCU\Software\Kit\SelfTest".into());
                }
                Ok(test_loc(&r, system::kit_data().join("env-backups-test")))
            }
            #[cfg(not(debug_assertions))]
            Some(_) => Err("Test mode is only available in development builds".into()),
        }
    }

    pub fn test_loc(root: &str, backups: PathBuf) -> Loc {
        Loc {
            user: (HKEY_CURRENT_USER, format!(r"{root}\User")),
            system: (HKEY_CURRENT_USER, format!(r"{root}\System")),
            system_reg: format!(r"HKEY_CURRENT_USER\{root}\System"),
            test: true,
            backups,
        }
    }

    pub fn read_scope(k: &(HKEY, String)) -> Vec<EnvVar> {
        let mut v: Vec<EnvVar> = reg::enum_values_typed(k.0, &k.1)
            .unwrap_or_default()
            .into_iter()
            .map(|(name, value, ty)| EnvVar { name, value, expand: ty == REG_EXPAND_SZ.0 })
            .collect();
        v.sort_by_key(|e| e.name.to_lowercase());
        v
    }

    pub fn state(l: &Loc) -> EnvState {
        EnvState {
            user: read_scope(&l.user),
            system: read_scope(&l.system),
            elevated: system::is_elevated_sync(),
            test: l.test,
            process: std::env::vars().collect(),
        }
    }

    pub fn snapshot(l: &Loc, reason: &str) -> Snapshot {
        Snapshot { version: 1, created_ms: system::now_ms(), reason: reason.into(), user: read_scope(&l.user), system: read_scope(&l.system) }
    }

    fn apply_direct(k: &(HKEY, String), changes: &[EnvChange]) -> Result<(), String> {
        for c in changes {
            match &c.value {
                Some(v) => reg::set_string_typed(k.0, &k.1, Some(&c.name), v, if c.expand { REG_EXPAND_SZ.0 } else { REG_SZ.0 })?,
                None => {
                    if reg::exists(k.0, &k.1) {
                        reg::delete_value(k.0, &k.1, &c.name)?
                    }
                }
            }
        }
        Ok(())
    }

    fn apply_elevated(key: &str, changes: &[EnvChange]) -> Result<(), String> {
        let text = build_reg(key, changes)?;
        let mut bytes = vec![0xFF, 0xFE];
        bytes.extend(text.encode_utf16().flat_map(|u| u.to_le_bytes()));
        // The file stays locked against writers until reg.exe is done (it is deleted when `staged` drops).
        let staged = system::StagedFile::new("env", "reg", &bytes).map_err(|e| format!("Could not prepare the change: {e}"))?;
        let r = system::run_elevated("reg.exe", &format!("import \"{}\"", staged.path().display()));
        drop(staged);
        match r {
            Ok(0) => Ok(()),
            Ok(code) => Err(format!("Windows could not write the system variables (reg.exe exit code {code})")),
            Err(e) if e == "cancelled" => Err("Administrator permission was declined — nothing was changed".into()),
            Err(e) => Err(e),
        }
    }

    pub fn broadcast() -> bool {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE};
        let s = system::wide("Environment");
        let mut res = 0usize;
        let r = unsafe { SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(0), LPARAM(s.as_ptr() as isize), SMTO_ABORTIFHUNG, 5000, Some(&mut res)) };
        r.0 != 0
    }

    pub fn save(l: &Loc, scope: &str, changes: &[EnvChange], reason: &str) -> Result<SaveResult, String> {
        validate(changes)?;
        let system_scope = match scope {
            "user" => false,
            "system" => true,
            _ => return Err("Unknown scope".into()),
        };
        let backup_id = write_backup(&l.backups, &snapshot(l, reason))?;
        let k = if system_scope { &l.system } else { &l.user };
        if !changes.is_empty() {
            if system_scope && !l.test && !system::is_elevated_sync() {
                apply_elevated(&l.system_reg, changes)?;
            } else {
                apply_direct(k, changes)?;
            }
        }
        let broadcast = !l.test && !changes.is_empty() && broadcast();
        let vars = read_scope(k);
        let mismatched = changes
            .iter()
            .filter(|c| {
                let got = vars.iter().find(|v| v.name.eq_ignore_ascii_case(&c.name));
                match (&c.value, got) {
                    (None, None) => false,
                    (Some(v), Some(g)) => g.value != *v || g.expand != c.expand,
                    _ => true,
                }
            })
            .map(|c| c.name.clone())
            .collect();
        Ok(SaveResult { backup_id, vars, mismatched, broadcast })
    }

    pub fn restore(l: &Loc, id: &str, scope: &str) -> Result<SaveResult, String> {
        let snap = read_backup_in(&l.backups, id)?;
        let (cur, target) = if scope == "system" { (read_scope(&l.system), snap.system) } else { (read_scope(&l.user), snap.user) };
        let changes = diff_changes(&cur, &target);
        save(l, scope, &changes, &format!("Before restoring {scope} variables from a backup"))
    }

    pub fn check(entries: Vec<String>) -> Vec<PathCheck> {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{GetFileAttributesW, FILE_ATTRIBUTE_DIRECTORY, INVALID_FILE_ATTRIBUTES};
        use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
        entries
            .into_iter()
            .map(|e| {
                let src = system::wide(&e);
                let n = unsafe { ExpandEnvironmentStringsW(PCWSTR(src.as_ptr()), None) };
                let expanded = if n == 0 {
                    e.clone()
                } else {
                    let mut buf = vec![0u16; n as usize];
                    let m = unsafe { ExpandEnvironmentStringsW(PCWSTR(src.as_ptr()), Some(&mut buf)) };
                    String::from_utf16_lossy(&buf[..(m as usize).saturating_sub(1).min(buf.len())])
                };
                let t = expanded.trim().trim_matches('"').to_string();
                if t.is_empty() || t.contains('%') {
                    return PathCheck { expanded, exists: false, is_dir: false };
                }
                let a = unsafe { GetFileAttributesW(PCWSTR(system::wide(&t).as_ptr())) };
                let exists = a != INVALID_FILE_ATTRIBUTES;
                PathCheck { expanded, exists, is_dir: exists && a & FILE_ATTRIBUTE_DIRECTORY.0 != 0 }
            })
            .collect()
    }

    pub fn backups_dir(l: &Loc) -> &Path {
        &l.backups
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub struct Loc;
    const NO: &str = "only on Windows";
    pub fn loc(_: Option<String>) -> Result<Loc, String> { Err(NO.into()) }
    pub fn state(_: &Loc) -> EnvState { unreachable!() }
    pub fn snapshot(_: &Loc, _: &str) -> Snapshot { unreachable!() }
    pub fn save(_: &Loc, _: &str, _: &[EnvChange], _: &str) -> Result<SaveResult, String> { Err(NO.into()) }
    pub fn restore(_: &Loc, _: &str, _: &str) -> Result<SaveResult, String> { Err(NO.into()) }
    pub fn check(e: Vec<String>) -> Vec<PathCheck> { e.into_iter().map(|expanded| PathCheck { expanded, exists: false, is_dir: false }).collect() }
    pub fn backups_dir(_: &Loc) -> &Path { Path::new(".") }
}

// ------------------------------------------------------------------ commands

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn env_read(test_root: Option<String>) -> Result<EnvState, String> {
    blocking(move || Ok(imp::state(&imp::loc(test_root)?))).await
}

#[tauri::command]
pub async fn env_save(scope: String, changes: Vec<EnvChange>, reason: Option<String>, test_root: Option<String>) -> Result<SaveResult, String> {
    blocking(move || {
        let l = imp::loc(test_root)?;
        imp::save(&l, &scope, &changes, reason.as_deref().unwrap_or("Before saving"))
    })
    .await
}

#[tauri::command]
pub async fn env_backups(test_root: Option<String>) -> Result<Vec<BackupInfo>, String> {
    blocking(move || Ok(list_backups_in(imp::backups_dir(&imp::loc(test_root)?)))).await
}

#[tauri::command]
pub async fn env_backup_read(id: String, test_root: Option<String>) -> Result<Snapshot, String> {
    blocking(move || read_backup_in(imp::backups_dir(&imp::loc(test_root)?), &id)).await
}

/// Restore one scope ("user" / "system") from a backup. A normal save: it takes its own backup first.
#[tauri::command]
pub async fn env_restore(id: String, scope: String, test_root: Option<String>) -> Result<SaveResult, String> {
    blocking(move || imp::restore(&imp::loc(test_root)?, &id, &scope)).await
}

/// Current snapshot of both scopes (for JSON export).
#[tauri::command]
pub async fn env_snapshot(test_root: Option<String>) -> Result<Snapshot, String> {
    blocking(move || Ok(imp::snapshot(&imp::loc(test_root)?, "Export"))).await
}

/// Expand each entry (`ExpandEnvironmentStringsW`, Kit's environment) and check whether it exists.
#[tauri::command]
pub async fn env_check_paths(entries: Vec<String>) -> Result<Vec<PathCheck>, String> {
    blocking(move || Ok(imp::check(entries))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reg_file_format() {
        let s = build_reg(r"HKEY_LOCAL_MACHINE\X", &[
            EnvChange { name: r#"A"b\c"#.into(), value: Some("%x%".into()), expand: true },
            EnvChange { name: "Gone".into(), value: None, expand: false },
        ]).unwrap();
        assert!(s.starts_with("Windows Registry Editor Version 5.00\r\n\r\n[HKEY_LOCAL_MACHINE\\X]\r\n"));
        assert!(s.contains(r#""A\"b\\c"=hex(2):25,00,78,00,25,00,00,00"#));
        assert!(s.contains("\"Gone\"=-\r\n"));
    }

    #[test]
    fn diff_and_validate() {
        let a = vec![EnvVar { name: "A".into(), value: "1".into(), expand: false }, EnvVar { name: "B".into(), value: "2".into(), expand: false }];
        let b = vec![EnvVar { name: "a".into(), value: "1".into(), expand: false }, EnvVar { name: "C".into(), value: "3".into(), expand: true }];
        let d = diff_changes(&a, &b);
        assert_eq!(d.len(), 2);
        assert!(d.iter().any(|c| c.name == "C" && c.value.as_deref() == Some("3") && c.expand));
        assert!(d.iter().any(|c| c.name == "B" && c.value.is_none()));
        assert!(validate(&[EnvChange { name: "a=b".into(), value: None, expand: false }]).is_err());
        assert!(validate(&[EnvChange { name: "X".into(), value: Some("y".repeat(MAX_VALUE + 1)), expand: false }]).is_err());
        assert!(backup_id_ok("env-123-1.json") && !backup_id_ok(r"env-..\x.json"));
    }

    #[cfg(windows)]
    #[test]
    fn write_backup_restore_on_selftest_key() {
        use crate::system::reg;
        use windows::Win32::System::Registry::HKEY_CURRENT_USER;
        // unique per process, so no other self-test can delete this tree
        let root = &format!(r"Software\Kit\SelfTest\EnvTest-{}", std::process::id());
        let dir = std::env::temp_dir().join(format!("kit-envtest-{}-{}", std::process::id(), crate::system::now_ms()));
        let l = imp::test_loc(root, dir.clone());
        let _ = reg::delete_tree(HKEY_CURRENT_USER, root);

        let long = "x".repeat(20_000);
        let r = imp::save(&l, "user", &[
            EnvChange { name: "KIT_A".into(), value: Some(r"%USERPROFILE%\bin;C:\x".into()), expand: true },
            EnvChange { name: "KIT_LONG".into(), value: Some(long.clone()), expand: false },
        ], "t1").unwrap();
        assert!(r.mismatched.is_empty() && !r.broadcast);
        let v = imp::read_scope(&l.user);
        assert!(v.iter().any(|e| e.name == "KIT_A" && e.expand && e.value == r"%USERPROFILE%\bin;C:\x"));
        assert!(v.iter().any(|e| e.name == "KIT_LONG" && !e.expand && e.value == long));
        imp::save(&l, "system", &[EnvChange { name: "KIT_S".into(), value: Some("s".into()), expand: false }], "t2").unwrap();

        // change + delete, then restore the backup taken before that save
        let r3 = imp::save(&l, "user", &[
            EnvChange { name: "KIT_A".into(), value: Some("changed".into()), expand: false },
            EnvChange { name: "KIT_LONG".into(), value: None, expand: false },
        ], "t3").unwrap();
        assert_eq!(imp::read_scope(&l.user).len(), 1);
        let snap = read_backup_in(&dir, &r3.backup_id).unwrap();
        assert_eq!(snap.user.len(), 2);
        assert_eq!(snap.system.len(), 1);
        let rr = imp::restore(&l, &r3.backup_id, "user").unwrap();
        assert!(rr.mismatched.is_empty());
        assert_eq!(imp::read_scope(&l.user), snap.user);
        assert_eq!(list_backups_in(&dir).len(), 4);

        reg::delete_tree(HKEY_CURRENT_USER, root).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(!reg::exists(HKEY_CURRENT_USER, root));
    }
}

#[cfg(test)]
mod audit_tests {
    use super::*;

    /// Audit AUD-005 (High): a line break in a variable name would start a new line in the .reg file that an
    /// elevated `reg import` applies. Names with control characters are refused by `validate` and by `build_reg`.
    #[test]
    fn a_variable_name_cannot_add_lines_to_the_reg_file() {
        for bad in ["A\r\n[HKEY_LOCAL_MACHINE\\SOFTWARE\\Evil]", "A\r\n", "\nA", "A\nB", "A\rB", "A\tB", "A\u{0085}B", "A\u{7f}B"] {
            let c = [EnvChange { name: bad.into(), value: Some("1".into()), expand: false }];
            assert!(build_reg(r"HKEY_LOCAL_MACHINE\X", &c).is_err(), "build_reg accepted {bad:?}");
            assert!(validate(&c).is_err(), "validate accepted {bad:?}");
            let del = [EnvChange { name: bad.into(), value: None, expand: false }];
            assert!(build_reg(r"HKEY_LOCAL_MACHINE\X", &del).is_err(), "build_reg accepted delete of {bad:?}");
        }
        let long = [EnvChange { name: "n".repeat(MAX_NAME + 1), value: None, expand: false }];
        assert!(validate(&long).is_err());
        let ok = [EnvChange { name: "n".repeat(MAX_NAME), value: Some("v".into()), expand: false }];
        assert!(validate(&ok).is_ok());
        let s = build_reg(r"HKEY_LOCAL_MACHINE\X", &[EnvChange { name: "Fine_Name 1".into(), value: Some("1".into()), expand: false }]).unwrap();
        assert_eq!(s.lines().filter(|l| l.starts_with('[')).count(), 1);
    }
}
