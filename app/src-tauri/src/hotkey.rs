//! Global hotkey (default Ctrl+Shift+Space) that brings Kit to the front with the command palette open.
//! Uses RegisterHotKey on a dedicated message-loop thread (no extra crates); Windows reports conflicts
//! through RegisterHotKey failing, which is passed back to Settings.

use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

enum Cmd {
    Set { accel: Option<String>, reply: Sender<Result<(), String>> },
}

pub struct Hotkey {
    tx: Mutex<Sender<Cmd>>,
}

pub fn spawn(app: AppHandle) -> Hotkey {
    let (tx, rx) = channel::<Cmd>();
    #[cfg(windows)]
    std::thread::spawn(move || windows_loop(app, rx));
    #[cfg(not(windows))]
    {
        let _ = (app, rx);
    }
    Hotkey { tx: Mutex::new(tx) }
}

#[tauri::command(async)]
pub fn hotkey_set(hotkey: State<'_, Hotkey>, accel: Option<String>) -> Result<(), String> {
    let (tx, rx) = channel();
    hotkey
        .tx
        .lock()
        .map_err(|_| "Global hotkey service is unavailable.".to_string())?
        .send(Cmd::Set { accel, reply: tx })
        .map_err(|_| "Global hotkey service is unavailable.".to_string())?;
    rx.recv().map_err(|_| "Global hotkey service stopped.".to_string())?
}

#[cfg(windows)]
fn show_palette(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    let _ = app.emit("kit-palette-open", ());
}

#[cfg(windows)]
fn windows_loop(app: AppHandle, rx: Receiver<Cmd>) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_NOREPEAT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE, WM_HOTKEY,
    };
    const HOTKEY_ID: i32 = 0x4B49;
    unsafe {
        // Make sure this thread has a message queue before RegisterHotKey posts WM_HOTKEY to it.
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE);
        let mut current: Option<(HOT_KEY_MODIFIERS, u32)> = None;
        loop {
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(Cmd::Set { accel, reply }) => {
                    let new = match accel {
                        None => None,
                        Some(s) => match parse_accel(&s) {
                            Ok(v) => Some(v),
                            Err(e) => {
                                let _ = reply.send(Err(e));
                                continue;
                            }
                        },
                    };
                    let old = current;
                    if old.is_some() {
                        let _ = UnregisterHotKey(None, HOTKEY_ID);
                    }
                    let result = match new {
                        None => {
                            current = None;
                            Ok(())
                        }
                        Some((mods, vk)) => match RegisterHotKey(None, HOTKEY_ID, mods | MOD_NOREPEAT, vk) {
                            Ok(()) => {
                                current = Some((mods, vk));
                                Ok(())
                            }
                            Err(e) => {
                                // Put the previous shortcut back so a failed change doesn't lose it.
                                current = old.filter(|(m, k)| {
                                    RegisterHotKey(None, HOTKEY_ID, *m | MOD_NOREPEAT, *k).is_ok()
                                });
                                // e.code() is an HRESULT (0x80070581), not the raw Win32 code 1409.
                                Err(if e.code() == windows::core::HRESULT::from_win32(1409) {
                                    "That key combination is already used by another program.".to_string()
                                } else {
                                    format!("Windows could not register this shortcut: {}", e.message())
                                })
                            }
                        },
                    };
                    let _ = reply.send(result);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            let mut m = MSG::default();
            while PeekMessageW(&mut m, None, 0, 0, PM_REMOVE).as_bool() {
                if m.message == WM_HOTKEY {
                    show_palette(&app);
                } else {
                    let _ = TranslateMessage(&m);
                    DispatchMessageW(&m);
                }
            }
        }
        if current.is_some() {
            let _ = UnregisterHotKey(None, HOTKEY_ID);
        }
    }
}

#[cfg(windows)]
fn parse_accel(s: &str) -> Result<(windows::Win32::UI::Input::KeyboardAndMouse::HOT_KEY_MODIFIERS, u32), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN,
    };
    let parts: Vec<&str> = s.split('+').map(|p| p.trim()).filter(|p| !p.is_empty()).collect();
    if parts.len() < 2 {
        return Err("Use a modifier plus a key, like Ctrl+Shift+Space.".to_string());
    }
    let mut mods = HOT_KEY_MODIFIERS(0);
    for p in &parts[..parts.len() - 1] {
        match p.to_lowercase().as_str() {
            "ctrl" | "control" => mods |= MOD_CONTROL,
            "shift" => mods |= MOD_SHIFT,
            "alt" => mods |= MOD_ALT,
            "win" | "meta" | "super" => mods |= MOD_WIN,
            other => return Err(format!("Unknown modifier “{other}”.")),
        }
    }
    if mods.0 == 0 {
        return Err("Include at least one modifier (Ctrl, Shift, Alt or Win).".to_string());
    }
    Ok((mods, key_code(parts[parts.len() - 1])?))
}

#[cfg(windows)]
fn key_code(k: &str) -> Result<u32, String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    let l = k.to_lowercase();
    let chars: Vec<char> = l.chars().collect();
    if chars.len() == 1 {
        let c = chars[0];
        if c.is_ascii_lowercase() {
            return Ok(VK_A.0 as u32 + (c as u32 - 'a' as u32));
        }
        if c.is_ascii_digit() {
            return Ok(VK_0.0 as u32 + (c as u32 - '0' as u32));
        }
    }
    let fkeys = [VK_F1, VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_F10, VK_F11, VK_F12];
    if let Some(n) = l.strip_prefix('f').and_then(|n| n.parse::<usize>().ok()) {
        if (1..=12).contains(&n) {
            return Ok(fkeys[n - 1].0 as u32);
        }
    }
    let vk = match l.as_str() {
        "space" => VK_SPACE,
        "enter" | "return" => VK_RETURN,
        "tab" => VK_TAB,
        "esc" | "escape" => VK_ESCAPE,
        "backspace" => VK_BACK,
        "delete" | "del" => VK_DELETE,
        "insert" | "ins" => VK_INSERT,
        "home" => VK_HOME,
        "end" => VK_END,
        "pageup" | "pgup" => VK_PRIOR,
        "pagedown" | "pgdn" => VK_NEXT,
        "up" => VK_UP,
        "down" => VK_DOWN,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        _ => return Err(format!("Unknown key “{k}”.")),
    };
    Ok(vk.0 as u32)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MOD_ALT, MOD_CONTROL, MOD_SHIFT, MOD_WIN, VK_A, VK_F5, VK_0, VK_SPACE,
    };

    #[test]
    fn parses_default_accel() {
        let (mods, vk) = parse_accel("Ctrl+Shift+Space").unwrap();
        assert_eq!(mods, MOD_CONTROL | MOD_SHIFT);
        assert_eq!(vk, VK_SPACE.0 as u32);
    }

    #[test]
    fn parses_modifiers_and_keys() {
        let (mods, vk) = parse_accel("alt+win+a").unwrap();
        assert_eq!(mods, MOD_ALT | MOD_WIN);
        assert_eq!(vk, VK_A.0 as u32);
        let (_, d) = parse_accel("Ctrl+0").unwrap();
        assert_eq!(d, VK_0.0 as u32);
        let (_, f) = parse_accel("Ctrl+Shift+F5").unwrap();
        assert_eq!(f, VK_F5.0 as u32);
    }

    #[test]
    fn rejects_bad_combos() {
        assert!(parse_accel("Space").is_err(), "no modifier");
        assert!(parse_accel("Ctrl+Shift").is_err(), "no key");
        assert!(parse_accel("Ctrl+NotAKey").is_err(), "unknown key");
        assert!(parse_accel("Hyper+Space").is_err(), "unknown modifier");
    }
}
