//! ExifTool (Phil Harvey, https://exiftool.org) integration for the metadata viewer/editor.
//!
//! The official Windows build is bundled in `bin/` (`exiftool.exe` + `exiftool_files/`, which holds the
//! Perl runtime). It runs fully offline. Arguments are never put on a command line or through a shell:
//! they are written one per line into a UTF-8 argument file (`-@`), together with `-charset filename=utf8`,
//! so paths with spaces, `&`, brackets, umlauts or any other Unicode characters reach ExifTool unchanged.
//! Arguments containing line breaks are rejected (they could otherwise smuggle extra options into the
//! argument file); the UI encodes multi-line values as HTML entities and passes `-E`.
//!
//! `ai_tags` loads a fixed, built-in config file that declares the PNG text keywords AI image generators use
//! but ExifTool doesn't define (ComfyUI `prompt`/`workflow`, InvokeAI, NovelAI, …), so they can be deleted
//! one by one (Bulk Remove Metadata → AI Only). The config text is a constant here; the webview can't pass
//! its own (ExifTool configs are Perl code). `id` registers the process so `cancel_process` can stop it.

use serde::Serialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, State};
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
static SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
pub struct ExifResult {
    code: i32,
    stdout: String,
    stderr: String,
    cancelled: bool,
}

/// PNG tEXt/iTXt/zTXt keywords written by AI image generators that ExifTool 13.69 doesn't define itself
/// (it already knows `parameters`, `AestheticScore`, `Comment`, `Description`, `Software`, `Source`, …).
const AI_CONFIG: &str = r#"%Image::ExifTool::UserDefined = (
    'Image::ExifTool::PNG::TextualData' => {
        'prompt' => { Name => 'Prompt' },
        'workflow' => { Name => 'Workflow' },
        'Dream' => { Name => 'Dream' },
        'sd-metadata' => { Name => 'SdMetadata' },
        'invokeai_metadata' => { Name => 'InvokeaiMetadata' },
        'invokeai_graph' => { Name => 'InvokeaiGraph' },
        'generation_data' => { Name => 'GenerationData' },
        'Generation time' => { Name => 'GenerationTime' },
        'fooocus_scheme' => { Name => 'FooocusScheme' },
        'negative_prompt' => { Name => 'NegativePrompt' },
        'Negative prompt' => { Name => 'NegativePromptText' },
        'sd_metadata' => { Name => 'SdMetadata2' },
        'lora' => { Name => 'Lora' },
        'seed' => { Name => 'Seed' },
        'sampler' => { Name => 'Sampler' },
        'cfg_scale' => { Name => 'CfgScale' },
        'model_hash' => { Name => 'ModelHash' },
    },
);
1;
"#;

fn exiftool_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::engines::engine_dir(app, "exiftool");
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
pub async fn exiftool_run(
    app: AppHandle,
    procs: State<'_, Arc<crate::Procs>>,
    args: Vec<String>,
    timeout_secs: Option<u64>,
    id: Option<String>,
    ai_tags: Option<bool>,
) -> Result<ExifResult, String> {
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
    let mut cfg_guard: Option<TempFile> = None;

    let mut cmd = Command::new(&exe);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    if ai_tags == Some(true) {
        // -config must be the very first argument
        let cfg = name.replace(".args", ".config");
        std::fs::write(tmp.join(&cfg), AI_CONFIG.as_bytes()).map_err(|e| e.to_string())?;
        cmd.args(["-config", &cfg]);
        cfg_guard = Some(TempFile(tmp.join(&cfg)));
    }
    // The argument file is referenced by its (ASCII) name relative to the working directory, so even a
    // user profile path with non-ANSI characters can't break the command line.
    cmd.current_dir(&tmp)
        .args(["-charset", "filename=utf8", "-@", &name])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // not kill_on_drop: on a timeout the whole process tree (launcher + perl.exe) is ended explicitly
        .kill_on_drop(false);
    let _running = crate::ProgramGuard::new(&procs, "exiftool"); // an engine switch waits for this run
    let child = cmd.spawn().map_err(|e| format!("Could not start ExifTool: {e}"))?;
    let pid = child.id().unwrap_or(0);
    if let Some(id) = &id {
        procs.pids.lock().unwrap().insert(id.clone(), pid);
    }
    let limit = Duration::from_secs(timeout_secs.unwrap_or(120).clamp(5, 900));
    let res = tokio::time::timeout(limit, child.wait_with_output()).await;
    let cancelled = match &id {
        Some(id) => {
            procs.pids.lock().unwrap().remove(id);
            procs.cancelled.lock().unwrap().remove(id).unwrap_or(false)
        }
        None => false,
    };
    drop(cfg_guard);
    match res {
        Ok(Ok(out)) => Ok(ExifResult {
            code: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).to_string(),
            stderr: String::from_utf8_lossy(&out.stderr).to_string(),
            cancelled,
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
