//! Clipboard History (local only, opt-in): watches the clipboard while enabled, keeps recent text and
//! images (as PNG files) in the app's data folder, and can put an entry back on the clipboard.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

static ENABLED: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Deserialize, Clone)]
pub struct ClipEntry {
    pub id: String,
    pub kind: String, // "text" | "image"
    pub text: Option<String>,
    pub image: Option<String>,
    pub time: u64,
    pub pinned: bool,
    pub source: Option<String>,
}

struct Store {
    entries: Vec<ClipEntry>,
    loaded: bool,
    seq: u32,
    skip_next: bool,
    counter: u64,
}

static STORE: LazyLock<Mutex<Store>> = LazyLock::new(|| {
    Mutex::new(Store { entries: Vec::new(), loaded: false, seq: u32::MAX, skip_next: false, counter: 0 })
});

const MAX_UNPINNED: usize = 100;

fn data_dir() -> PathBuf {
    let d = crate::paths::kit_data().join("clipboard");
    let _ = std::fs::create_dir_all(&d);
    d
}

fn history_path() -> PathBuf {
    data_dir().join("history.json")
}

fn load(store: &mut Store) {
    if store.loaded {
        return;
    }
    store.loaded = true;
    if let Ok(s) = std::fs::read_to_string(history_path()) {
        if let Ok(v) = serde_json::from_str::<Vec<ClipEntry>>(&s) {
            store.entries = v;
        }
    }
}

fn save(store: &Store) {
    let json = match serde_json::to_string(&store.entries) {
        Ok(j) => j,
        Err(_) => return,
    };
    let path = history_path();
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, json).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

// ------------------------------------------------------------------ Win32 clipboard access

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::{HANDLE, HGLOBAL};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardOwner, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
        OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};

    pub fn sequence() -> u32 {
        unsafe { GetClipboardSequenceNumber() }
    }

    fn open() -> bool {
        for _ in 0..10 {
            if unsafe { OpenClipboard(None) }.is_ok() {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        false
    }

    fn format_id(name: &str) -> u32 {
        let w: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe { RegisterClipboardFormatW(windows::core::PCWSTR(w.as_ptr())) }
    }

    /// DWORD payload of a registered format on the (already open) clipboard.
    unsafe fn dword_of(format: u32) -> Option<u32> {
        let h = GetClipboardData(format).ok()?;
        if GlobalSize(HGLOBAL(h.0)) < 4 {
            return None;
        }
        let ptr = GlobalLock(HGLOBAL(h.0)) as *const u32;
        if ptr.is_null() {
            return None;
        }
        let v = ptr.read_unaligned();
        let _ = GlobalUnlock(HGLOBAL(h.0));
        Some(v)
    }

    /// The opt-out markers the current clipboard content carries (set by password managers).
    pub fn current_opt_out() -> super::OptOut {
        if !open() {
            // can't inspect it: treat as private rather than risk storing a secret
            return super::OptOut { exclude_present: true, ..Default::default() };
        }
        let out = unsafe {
            let avail = |n: &str| IsClipboardFormatAvailable(format_id(n)).is_ok();
            super::OptOut {
                exclude_present: avail(super::FMT_EXCLUDE) || avail(super::FMT_VIEWER_IGNORE),
                can_include_history: if avail(super::FMT_CAN_INCLUDE) { dword_of(format_id(super::FMT_CAN_INCLUDE)) } else { None },
                can_upload_cloud: if avail(super::FMT_CAN_UPLOAD) { dword_of(format_id(super::FMT_CAN_UPLOAD)) } else { None },
            }
        };
        unsafe {
            let _ = CloseClipboard();
        }
        out
    }

    pub fn read_text() -> Option<String> {
        if !open() {
            return None;
        }
        let out = (|| unsafe {
            let h = GetClipboardData(13).ok()?; // CF_UNICODETEXT
            let ptr = GlobalLock(HGLOBAL(h.0)) as *const u16;
            if ptr.is_null() {
                return None;
            }
            // Another program owns this block: never read past what it allocated, NUL-terminated or not.
            let units = (GlobalSize(HGLOBAL(h.0)) / 2).min(super::MAX_TEXT_UNITS);
            let s = super::utf16_text(std::slice::from_raw_parts(ptr, units));
            let _ = GlobalUnlock(HGLOBAL(h.0));
            Some(s)
        })();
        unsafe {
            let _ = CloseClipboard();
        }
        out
    }

    pub fn read_dib() -> Option<Vec<u8>> {
        if !open() {
            return None;
        }
        let out = (|| unsafe {
            let h = GetClipboardData(8).ok()?; // CF_DIB
            let size = GlobalSize(HGLOBAL(h.0));
            if size < 40 || size > 64 * 1024 * 1024 {
                return None;
            }
            let ptr = GlobalLock(HGLOBAL(h.0)) as *const u8;
            if ptr.is_null() {
                return None;
            }
            let v = std::slice::from_raw_parts(ptr, size).to_vec();
            let _ = GlobalUnlock(HGLOBAL(h.0));
            Some(v)
        })();
        unsafe {
            let _ = CloseClipboard();
        }
        out
    }

    pub fn owner_exe() -> Option<String> {
        unsafe {
            let owner = match GetClipboardOwner() {
                Ok(o) => o,
                Err(_) => return None,
            };
            if owner.0.is_null() {
                return None;
            }
            let mut pid = 0u32;
            windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(owner, Some(&mut pid));
            if pid == 0 {
                return None;
            }
            use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION};
            let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(p, PROCESS_NAME_FORMAT(0), windows::core::PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = windows::Win32::Foundation::CloseHandle(p);
            if !ok || len == 0 {
                return None;
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            Some(path.rsplit(['\\', '/']).next().unwrap_or(&path).trim_end_matches(".exe").to_string())
        }
    }

    unsafe fn set_data(format: u32, bytes: &[u8]) -> bool {
        let Ok(h) = GlobalAlloc(GMEM_MOVEABLE, bytes.len()) else { return false };
        let ptr = GlobalLock(HGLOBAL(h.0)) as *mut u8;
        if ptr.is_null() {
            return false;
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
        let _ = GlobalUnlock(HGLOBAL(h.0));
        SetClipboardData(format, Some(HANDLE(h.0))).is_ok()
    }

    /// `private` also sets the Windows opt-out formats so neither Kit's history nor Windows
    /// clipboard history / cloud sync keeps the text.
    pub fn write_text(text: &str, private: bool) -> Result<(), String> {
        let mut w: Vec<u16> = text.encode_utf16().collect();
        w.push(0);
        let bytes = unsafe { std::slice::from_raw_parts(w.as_ptr() as *const u8, w.len() * 2) };
        if !open() {
            return Err("The clipboard is busy. Try again.".into());
        }
        let ok = unsafe {
            let mut ok = EmptyClipboard().is_ok() && set_data(13, bytes);
            if ok && private {
                ok = set_data(format_id(super::FMT_EXCLUDE), &1u32.to_le_bytes())
                    && set_data(format_id(super::FMT_CAN_INCLUDE), &0u32.to_le_bytes())
                    && set_data(format_id(super::FMT_CAN_UPLOAD), &0u32.to_le_bytes());
            }
            ok
        };
        unsafe {
            let _ = CloseClipboard();
        }
        if ok { Ok(()) } else { Err("Could not write to the clipboard.".into()) }
    }

    pub fn write_dib(dib: &[u8]) -> Result<(), String> {
        if !open() {
            return Err("The clipboard is busy. Try again.".into());
        }
        let ok = unsafe { EmptyClipboard().is_ok() && set_data(8, dib) };
        unsafe {
            let _ = CloseClipboard();
        }
        if ok { Ok(()) } else { Err("Could not write to the clipboard.".into()) }
    }
}

// Registered clipboard formats that apps (password managers, Kit's own secret copies) use to opt out.
const FMT_EXCLUDE: &str = "ExcludeClipboardContentFromMonitorProcessing";
const FMT_VIEWER_IGNORE: &str = "Clipboard Viewer Ignore";
const FMT_CAN_INCLUDE: &str = "CanIncludeInClipboardHistory";
const FMT_CAN_UPLOAD: &str = "CanUploadToCloudClipboard";

/// Opt-out markers found on a clipboard snapshot.
#[derive(Default, Clone, Copy, Debug)]
struct OptOut {
    /// `ExcludeClipboardContentFromMonitorProcessing` or `Clipboard Viewer Ignore` is present (any value).
    exclude_present: bool,
    /// `CanIncludeInClipboardHistory` DWORD, when present (0 = do not record).
    can_include_history: Option<u32>,
    /// `CanUploadToCloudClipboard` DWORD, when present (0 = do not sync).
    can_upload_cloud: Option<u32>,
}

impl OptOut {
    /// Whether Kit's history must not record this content.
    fn must_skip(&self) -> bool {
        self.exclude_present || self.can_include_history == Some(0) || self.can_upload_cloud == Some(0)
    }
}

/// Convert a clipboard DIB (BITMAPINFOHEADER + pixels) into a standalone BMP file for decoding.
fn dib_to_png(dib: &[u8]) -> Option<Vec<u8>> {
    let offset = dib_pixel_offset(dib)?;
    let mut bmp = Vec::with_capacity(14 + dib.len());
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&((14 + dib.len()) as u32).to_le_bytes());
    bmp.extend_from_slice(&0u32.to_le_bytes());
    bmp.extend_from_slice(&(offset as u32).to_le_bytes());
    bmp.extend_from_slice(dib);
    let img = image::load_from_memory_with_format(&bmp, image::ImageFormat::Bmp).ok()?;
    let rgba = img.to_rgba8();
    if rgba.width() as u64 * rgba.height() as u64 > 40_000_000 {
        return None;
    }
    let mut out = Vec::new();
    let mut cur = std::io::Cursor::new(&mut out);
    rgba.write_to(&mut cur, image::ImageFormat::Png).ok()?;
    Some(out)
}

/// Most UTF-16 units of clipboard text Kit reads (and records).
const MAX_TEXT_UNITS: usize = 4_000_000;

/// Text of a clipboard block: up to the first NUL, or the whole block when the owner left it out.
fn utf16_text(units: &[u16]) -> String {
    let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
    String::from_utf16_lossy(&units[..end])
}

/// Where the pixels start inside a clipboard DIB (as an offset into the synthetic BMP file, i.e. including the 14-byte file header).
/// A 40-byte header with `BI_BITFIELDS` (3) or `BI_ALPHABITFIELDS` (6) is followed by 3 or 4 colour masks before the pixels;
/// the larger V2/V3/V4/V5 headers carry the masks inside the header.
fn dib_pixel_offset(dib: &[u8]) -> Option<usize> {
    if dib.len() < 40 {
        return None;
    }
    let header_size = u32::from_le_bytes(dib[0..4].try_into().ok()?) as usize;
    let bpp = u16::from_le_bytes(dib[14..16].try_into().ok()?) as usize;
    let compression = u32::from_le_bytes(dib[16..20].try_into().ok()?);
    let clr_used = u32::from_le_bytes(dib[32..36].try_into().ok()?) as usize;
    let palette = if bpp <= 8 { (if clr_used > 0 { clr_used } else { 1 << bpp }) * 4 } else { 0 };
    let masks = if header_size == 40 {
        match compression {
            3 => 12,
            6 => 16,
            _ => 0,
        }
    } else {
        0
    };
    let offset = 14 + header_size + masks + palette;
    if offset > 4096 || offset - 14 + 4 > dib.len() {
        return None;
    }
    Some(offset)
}

/// RGBA image → CF_DIB (32-bit BGRA, top-down).
fn rgba_to_dib(img: &image::RgbaImage) -> Vec<u8> {
    let (w, h) = (img.width(), img.height());
    let mut out = Vec::with_capacity(40 + (w * h * 4) as usize);
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(w as i32).to_le_bytes());
    out.extend_from_slice(&(-(h as i32)).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(w * h * 4).to_le_bytes());
    out.extend_from_slice(&[0u8; 16]);
    for px in img.pixels() {
        let [r, g, b, a] = px.0;
        out.extend_from_slice(&[b, g, r, a]);
    }
    out
}

fn capture() {
    #[cfg(windows)]
    {
        if win::current_opt_out().must_skip() {
            return;
        }
        let (text, dib, source) = (win::read_text(), win::read_dib(), win::owner_exe());
        let mut store = STORE.lock().unwrap();
        load(&mut store);
        store.counter += 1;
        let id = format!("{}-{}", now_ms(), store.counter);
        if let Some(t) = text {
            if !t.is_empty() && t.len() <= 4_000_000 {
                if let Some(pos) = store.entries.iter().position(|e| e.kind == "text" && e.text.as_deref() == Some(t.as_str())) {
                    let mut e = store.entries.remove(pos);
                    e.time = now_ms();
                    store.entries.insert(0, e);
                } else {
                    store.entries.insert(0, ClipEntry { id, kind: "text".into(), text: Some(t), image: None, time: now_ms(), pinned: false, source });
                }
                trim(&mut store);
                save(&store);
                return;
            }
        }
        if let Some(dib) = dib {
            if let Some(png) = dib_to_png(&dib) {
                let file = format!("{id}.png");
                if std::fs::write(data_dir().join(&file), &png).is_ok() {
                    store.entries.insert(0, ClipEntry { id, kind: "image".into(), text: None, image: Some(file), time: now_ms(), pinned: false, source });
                    trim(&mut store);
                    save(&store);
                }
            }
        }
    }
}

fn trim(store: &mut Store) {
    // Drop the oldest unpinned entries beyond the limit, and any entry whose image file is gone.
    let mut unpinned = 0usize;
    let mut keep = Vec::with_capacity(store.entries.len());
    for e in store.entries.drain(..) {
        if !e.pinned {
            unpinned += 1;
            if unpinned > MAX_UNPINNED {
                if let Some(f) = &e.image {
                    let _ = std::fs::remove_file(data_dir().join(f));
                }
                continue;
            }
        }
        keep.push(e);
    }
    store.entries = keep;
}

/// Polling loop started once at app start; captures only while the user switched history on.
pub fn spawn_watcher() {
    std::thread::spawn(|| {
        let mut last_check = Instant::now();
        loop {
            std::thread::sleep(Duration::from_millis(400));
            if last_check.elapsed() < Duration::from_millis(300) {
                continue;
            }
            last_check = Instant::now();
            if !ENABLED.load(Ordering::SeqCst) {
                continue;
            }
            #[cfg(windows)]
            {
                let seq = win::sequence();
                let changed = {
                    let mut s = STORE.lock().unwrap();
                    if s.skip_next {
                        s.skip_next = false;
                        s.seq = seq;
                        false
                    } else if seq != s.seq {
                        s.seq = seq;
                        true
                    } else {
                        false
                    }
                };
                if changed {
                    capture();
                }
            }
        }
    });
}

#[tauri::command]
pub fn clipboard_enable(on: bool) -> bool {
    if on && !ENABLED.load(Ordering::SeqCst) {
        if let Ok(mut s) = STORE.lock() {
            load(&mut s);
            #[cfg(windows)]
            {
                s.seq = win::sequence().wrapping_sub(1); // capture what is on the clipboard right now
            }
            s.skip_next = false;
        }
    }
    ENABLED.store(on, Ordering::SeqCst);
    on
}

#[tauri::command]
pub fn clipboard_status() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

#[tauri::command]
pub fn clipboard_list() -> Vec<ClipEntry> {
    let mut s = STORE.lock().unwrap();
    load(&mut s);
    s.entries.retain(|e| e.text.is_some() || e.image.as_ref().is_some_and(|f| data_dir().join(f).exists()));
    s.entries.clone()
}

fn mark_own_write() {
  let mut s = STORE.lock().unwrap();
  s.skip_next = true;
  #[cfg(windows)]
  {
    s.seq = win::sequence();
  }
}

/// The clipboard write didn't happen, so the next real copy must not be skipped.
fn abort_own_write() {
  if let Ok(mut s) = STORE.lock() {
    s.skip_next = false;
  }
}

#[tauri::command(async)]
pub fn clipboard_copy_text(text: String) -> Result<(), String> {
    copy_text(text, false)
}

/// Copy a secret (API token, config containing one): not recorded by Kit's history, Windows
/// clipboard history or cloud clipboard.
#[tauri::command(async)]
pub fn clipboard_copy_secret(text: String) -> Result<(), String> {
    copy_text(text, true)
}

fn copy_text(text: String, private: bool) -> Result<(), String> {
    mark_own_write();
    #[cfg(windows)]
    {
        if let Err(e) = win::write_text(&text, private) {
            abort_own_write();
            return Err(e);
        }
        let seq = win::sequence();
        let mut s = STORE.lock().unwrap();
        s.seq = seq;
        return Ok(());
    }
    #[cfg(not(windows))]
    Err("only on Windows".into())
}

#[tauri::command(async)]
pub fn clipboard_copy(id: String) -> Result<(), String> {
    let entry = {
        let mut s = STORE.lock().unwrap();
        load(&mut s);
        s.entries.iter().find(|e| e.id == id).cloned()
    };
    let Some(e) = entry else { return Err("That entry is no longer in the history.".into()) };
    #[cfg(windows)]
    match e.kind.as_str() {
        "text" => copy_text(e.text.unwrap_or_default(), false),
        "image" => {
            let path = data_dir().join(e.image.unwrap_or_default());
            let img = image::open(&path).map_err(|err| format!("The image file is gone: {err}"))?.to_rgba8();
            let dib = rgba_to_dib(&img);
            mark_own_write();
            if let Err(e) = win::write_dib(&dib) {
                abort_own_write();
                return Err(e);
            }
            let seq = win::sequence();
            STORE.lock().unwrap().seq = seq;
            Ok(())
        }
        _ => Err("Unknown entry".into()),
    }
    #[cfg(not(windows))]
    Err("only on Windows".into())
}

#[tauri::command]
pub fn clipboard_image(id: String) -> Result<tauri::ipc::Response, String> {
    let (file, pinned) = {
        let mut s = STORE.lock().unwrap();
        load(&mut s);
        let e = s.entries.iter().find(|e| e.id == id).ok_or("entry not found")?;
        (e.image.clone().unwrap_or_default(), e.pinned)
    };
    let _ = pinned;
    let bytes = std::fs::read(data_dir().join(file)).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn clipboard_pin(id: String, pinned: bool) {
    let mut s = STORE.lock().unwrap();
    load(&mut s);
    if let Some(e) = s.entries.iter_mut().find(|e| e.id == id) {
        e.pinned = pinned;
    }
    trim(&mut s);
    save(&s);
}

#[tauri::command]
pub fn clipboard_delete(id: String) {
    let mut s = STORE.lock().unwrap();
    load(&mut s);
    if let Some(pos) = s.entries.iter().position(|e| e.id == id) {
        let e = s.entries.remove(pos);
        if let Some(f) = e.image {
            let _ = std::fs::remove_file(data_dir().join(f));
        }
    }
    save(&s);
}

#[tauri::command]
pub fn clipboard_clear() {
    let mut s = STORE.lock().unwrap();
    load(&mut s);
    let mut keep = Vec::new();
    for e in s.entries.drain(..) {
        if e.pinned {
            keep.push(e);
        } else if let Some(f) = e.image {
            let _ = std::fs::remove_file(data_dir().join(&f));
        }
    }
    s.entries = keep;
    save(&s);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opt_out_markers_are_honoured() {
        assert!(!OptOut::default().must_skip());
        assert!(OptOut { exclude_present: true, ..Default::default() }.must_skip());
        assert!(OptOut { can_include_history: Some(0), ..Default::default() }.must_skip());
        assert!(OptOut { can_upload_cloud: Some(0), ..Default::default() }.must_skip());
        assert!(!OptOut { can_include_history: Some(1), can_upload_cloud: Some(1), ..Default::default() }.must_skip());
    }

    #[cfg(windows)]
    #[test]
    fn private_write_sets_opt_out_formats_and_plain_write_does_not() {
        // Touches the real clipboard; serialised via a lock.
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        win::write_text("kit-test-secret", true).unwrap();
        assert!(win::current_opt_out().must_skip());
        win::write_text("kit-test-plain", false).unwrap();
        assert!(!win::current_opt_out().must_skip());
        win::write_text("", false).unwrap();
    }

    #[test]
    fn dib_to_png_rejects_garbage() {
        assert!(dib_to_png(&[]).is_none());
        assert!(dib_to_png(&[0u8; 64]).is_none());
    }

    /// AUD-025: a 32-bit BI_BITFIELDS screenshot (masks between header and pixels) decodes to the right colours.
    #[test]
    fn bitfields_dib_decodes_with_the_masks_skipped() {
        let mut dib = Vec::new();
        dib.extend_from_slice(&40u32.to_le_bytes());
        dib.extend_from_slice(&2i32.to_le_bytes());
        dib.extend_from_slice(&(-2i32).to_le_bytes()); // top-down
        dib.extend_from_slice(&1u16.to_le_bytes());
        dib.extend_from_slice(&32u16.to_le_bytes());
        dib.extend_from_slice(&3u32.to_le_bytes()); // BI_BITFIELDS
        dib.extend_from_slice(&16u32.to_le_bytes());
        dib.extend_from_slice(&[0u8; 16]);
        for m in [0x00FF_0000u32, 0x0000_FF00, 0x0000_00FF] {
            dib.extend_from_slice(&m.to_le_bytes());
        }
        for _ in 0..4 {
            dib.extend_from_slice(&[0x30, 0x20, 0x10, 0x00]); // B, G, R, unused
        }
        assert_eq!(dib_pixel_offset(&dib), Some(14 + 40 + 12));
        let png = dib_to_png(&dib).expect("decodes");
        let img = image::load_from_memory(&png).unwrap().to_rgba8();
        assert_eq!((img.width(), img.height()), (2, 2));
        assert_eq!(&img.get_pixel(1, 1).0[..3], &[0x10, 0x20, 0x30]);
        // BI_ALPHABITFIELDS carries a fourth mask
        dib[16..20].copy_from_slice(&6u32.to_le_bytes());
        assert_eq!(dib_pixel_offset(&dib), Some(14 + 40 + 16));
    }

    /// AUD-024: a text block without a terminating NUL is read to its end, never beyond.
    #[test]
    fn clipboard_text_stops_at_nul_or_block_end() {
        let block: Vec<u16> = "ab".encode_utf16().collect(); // no NUL
        assert_eq!(utf16_text(&block), "ab");
        let with_nul: Vec<u16> = "ab\0cd".encode_utf16().collect();
        assert_eq!(utf16_text(&with_nul), "ab");
        assert_eq!(utf16_text(&[]), "");
    }

    #[test]
    fn rgba_to_dib_header() {
        let img = image::RgbaImage::from_pixel(2, 2, image::Rgba([10, 20, 30, 255]));
        let dib = rgba_to_dib(&img);
        assert_eq!(dib.len(), 40 + 2 * 2 * 4);
        assert_eq!(i32::from_le_bytes(dib[4..8].try_into().unwrap()), 2); // width
        assert_eq!(i32::from_le_bytes(dib[8..12].try_into().unwrap()), -2); // top-down height
        assert_eq!(&dib[40..44], &[30, 20, 10, 255]); // BGRA
    }
}
