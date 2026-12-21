//! Where Kit keeps what it writes (Phase 6D). One place, so portable mode is a single switch.
//!
//! * **Installed** (default): settings backups, models, caches, clipboard history … under `%APPDATA%\Kit`, engine updates
//!   under `%LOCALAPPDATA%\Kit\engines`, temp files in the Windows temp folder, the webview's storage in WebView2's default
//!   folder.
//! * **Portable**: a file named `portable.txt` next to the exe turns it on. Then everything lives in `data\` next to the exe:
//!   `data\` (what `%APPDATA%\Kit` held), `data\engines`, `data\webview` (settings, favourites, … are kept in the webview's
//!   localStorage), and `data\temp` (the process's TEMP/TMP, so Kit and every program it starts write temp files there).
//!   Credential Manager is per Windows user and cannot travel with the folder: API keys stay in the PC's Credential Manager.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const MARKER: &str = "portable.txt";

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(Path::to_path_buf)
}

/// `data\` next to the exe when the marker file is there.
fn portable_root() -> Option<&'static PathBuf> {
    static ROOT: OnceLock<Option<PathBuf>> = OnceLock::new();
    ROOT.get_or_init(|| exe_dir().filter(|d| d.join(MARKER).is_file()).map(|d| d.join("data"))).as_ref()
}

pub fn is_portable() -> bool {
    portable_root().is_some()
}

/// Called first thing at startup: in portable mode creates `data\` and points TEMP/TMP and WebView2's user data folder into it.
/// (Must run before the webview is created and before any other thread reads the environment.)
pub fn init() {
    let Some(root) = portable_root() else { return };
    for sub in ["temp", "webview", "engines"] {
        let _ = std::fs::create_dir_all(root.join(sub));
    }
    std::env::set_var("TEMP", root.join("temp"));
    std::env::set_var("TMP", root.join("temp"));
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", root.join("webview"));
}

/// `%APPDATA%\Kit` (portable: `data\`). Created on demand.
pub fn kit_data() -> PathBuf {
    let d = portable_root().cloned().unwrap_or_else(|| dirs::data_dir().unwrap_or_else(std::env::temp_dir).join("Kit"));
    let _ = std::fs::create_dir_all(&d);
    d
}

/// `%LOCALAPPDATA%\Kit` (portable: `data\`). Not created.
pub fn kit_local() -> PathBuf {
    portable_root().cloned().unwrap_or_else(|| dirs::data_local_dir().unwrap_or_else(std::env::temp_dir).join("Kit"))
}

#[derive(serde::Serialize)]
pub struct DataInfo {
    portable: bool,
    /// the folder "Open data folder" shows
    dir: String,
}

#[tauri::command]
pub fn data_info() -> DataInfo {
    DataInfo { portable: is_portable(), dir: kit_data().to_string_lossy().to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installed_mode_uses_the_user_profile() {
        // the test exe has no portable.txt next to it
        assert!(!is_portable());
        assert!(kit_data().ends_with("Kit"));
        assert!(kit_local().ends_with("Kit"));
    }
}
