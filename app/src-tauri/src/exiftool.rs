//! ExifTool (Phil Harvey, https://exiftool.org) integration for the metadata viewer/editor.
//!
//! The official Windows build is bundled in `bin/` (`exiftool.exe` + `exiftool_files/`, which holds the
//! Perl runtime). It runs fully offline. Arguments are never put on a command line or through a shell:
//! they are written one per line into a UTF-8 argument file (`-@`), together with `-charset filename=utf8`,
//! so paths with spaces, `&`, brackets, umlauts or any other Unicode characters reach ExifTool unchanged.
//! Arguments containing line breaks are rejected (they could otherwise smuggle extra options into the
//! argument file); the UI encodes multi-line values as HTML entities and passes `-E`.

use serde::Serialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::AppHandle;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
pub struct ExifResult {
    code: i32,
    stdout: String,
    stderr: String,
}

fn exiftool_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::bin_dir(app);
    let exe = dir.join("exiftool.exe");
    if !exe.exists() || !dir.join("exiftool_files").join("exiftool.pl").exists() {
        return Err(format!(
            "ExifTool is missing from {}. Reinstall Kit, or run scripts/fetch-engines.sh in a development checkout.",
            dir.display()
        ));
    }
    Ok(exe)
}

/// Removes the argument file however the call ends (success, error, timeout).
struct TempFile(PathBuf);
impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn kill_tree(pid: u32) {
    let mut cmd = std::process::Command::new("taskkill");
    cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = cmd.output();
}

/// Run ExifTool with `args` (one argument each, no shell). Returns its exit code and full UTF-8 output.
#[tauri::command]
pub async fn exiftool_run(app: AppHandle, args: Vec<String>, timeout_secs: Option<u64>) -> Result<ExifResult, String> {
    if let Some(bad) = args.iter().find(|a| a.contains('\n') || a.contains('\r') || a.contains('\0')) {
        return Err(format!("Invalid argument (contains a line break): {}", bad.chars().take(60).collect::<String>()));
    }
    let exe = exiftool_path(&app)?;
    let tmp = std::env::temp_dir().join("kit-tools");
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let name = format!(
        "kit-exiftool-{}-{}.args",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::SeqCst)
    );
    let argfile = TempFile(tmp.join(&name));
    let mut body = String::new();
    for a in &args {
        body.push_str(a);
        body.push('\n');
    }
    std::fs::write(&argfile.0, body.as_bytes()).map_err(|e| e.to_string())?;

    let mut cmd = Command::new(&exe);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    // The argument file is referenced by its (ASCII) name relative to the working directory, so even a
    // user profile path with non-ANSI characters can't break the command line.
    cmd.current_dir(&tmp)
        .args(["-charset", "filename=utf8", "-@", &name])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // not kill_on_drop: on a timeout the whole process tree (launcher + perl.exe) is ended explicitly
        .kill_on_drop(false);
    let child = cmd.spawn().map_err(|e| format!("Could not start ExifTool: {e}"))?;
    let pid = child.id().unwrap_or(0);
    let limit = Duration::from_secs(timeout_secs.unwrap_or(120).clamp(5, 900));
    match tokio::time::timeout(limit, child.wait_with_output()).await {
        Ok(Ok(out)) => Ok(ExifResult {
            code: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).to_string(),
            stderr: String::from_utf8_lossy(&out.stderr).to_string(),
        }),
        Ok(Err(e)) => Err(format!("ExifTool failed: {e}")),
        Err(_) => {
            // the launcher starts perl.exe as a child: end the whole tree
            if pid != 0 {
                kill_tree(pid);
            }
            Err(format!("ExifTool did not finish within {} s and was stopped.", limit.as_secs()))
        }
    }
}
