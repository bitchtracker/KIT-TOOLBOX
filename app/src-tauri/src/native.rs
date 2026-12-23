//! Native operations that don't need an external engine.

use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use tauri::{AppHandle, Emitter};

#[derive(Serialize)]
pub struct OcrResult {
    pub text: String,
    pub language: String,
    pub lines: usize,
}

#[derive(Serialize)]
pub struct OcrLang {
    pub tag: String,
    pub name: String,
}

#[cfg(windows)]
fn winrt_init() {
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }
}

#[cfg(windows)]
pub fn ocr_languages() -> Vec<OcrLang> {
    use windows::Media::Ocr::OcrEngine;
    winrt_init();
    let mut out = Vec::new();
    if let Ok(list) = OcrEngine::AvailableRecognizerLanguages() {
        for l in list {
            out.push(OcrLang {
                tag: l.LanguageTag().map(|s| s.to_string()).unwrap_or_default(),
                name: l.DisplayName().map(|s| s.to_string()).unwrap_or_default(),
            });
        }
    }
    out
}

/// Recognise text with the OCR engine built into Windows 10/11.
/// The caller must make sure the image is within `OcrEngine::MaxImageDimension`.
#[cfg(windows)]
pub fn ocr(path: &str, lang: Option<&str>) -> Result<OcrResult, String> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::{FileAccessMode, StorageFile};

    winrt_init();
    let e = |x: windows::core::Error| x.message().to_string();
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path)).map_err(e)?.get().map_err(e)?;
    let stream = file.OpenAsync(FileAccessMode::Read).map_err(e)?.get().map_err(e)?;
    let decoder = BitmapDecoder::CreateAsync(&stream).map_err(e)?.get().map_err(e)?;
    let bmp = decoder.GetSoftwareBitmapAsync().map_err(e)?.get().map_err(e)?;
    let bmp = SoftwareBitmap::ConvertWithAlpha(&bmp, BitmapPixelFormat::Bgra8, BitmapAlphaMode::Premultiplied).map_err(e)?;

    let engine = match lang {
        Some(tag) if !tag.is_empty() => {
            let l = Language::CreateLanguage(&HSTRING::from(tag)).map_err(e)?;
            OcrEngine::TryCreateFromLanguage(&l).map_err(e)?
        }
        _ => OcrEngine::TryCreateFromUserProfileLanguages().map_err(e)?,
    };
    let language = engine.RecognizerLanguage().and_then(|l| l.LanguageTag()).map(|s| s.to_string()).unwrap_or_default();
    let result = engine.RecognizeAsync(&bmp).map_err(e)?.get().map_err(e)?;
    let mut text = String::new();
    let mut lines = 0;
    for line in result.Lines().map_err(e)? {
        text.push_str(&line.Text().map_err(e)?.to_string());
        text.push('\n');
        lines += 1;
    }
    Ok(OcrResult { text, language, lines })
}

#[cfg(windows)]
pub fn ocr_max_dimension() -> u32 {
    windows::Media::Ocr::OcrEngine::MaxImageDimension().unwrap_or(2600)
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Open Explorer with `path` selected (folders are opened directly).
#[cfg(windows)]
pub fn reveal_in_explorer(path: &std::path::Path) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{ILFree, SHOpenFolderAndSelectItems, SHParseDisplayName};

    if path.is_dir() {
        return shell_open(&path.to_string_lossy());
    }
    let w = wide(&path.to_string_lossy());
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let mut pidl = std::ptr::null_mut();
        let r = SHParseDisplayName(PCWSTR(w.as_ptr()), None, &mut pidl, 0, None)
            .and_then(|_| SHOpenFolderAndSelectItems(pidl, None, 0));
        if !pidl.is_null() {
            ILFree(Some(pidl));
        }
        CoUninitialize();
        r.map_err(|e| e.message().to_string())
    }
}

/// ShellExecute "open": the default program for a file, or Explorer for a folder.
#[cfg(windows)]
pub fn shell_open(path: &str) -> Result<(), String> {
    use windows::core::{w, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let p = wide(path);
    let h = unsafe { ShellExecuteW(None, w!("open"), PCWSTR(p.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
    if h.0 as isize > 32 {
        Ok(())
    } else {
        Err(format!("Windows could not open {path} (code {})", h.0 as isize))
    }
}

#[cfg(not(windows))]
pub fn reveal_in_explorer(_: &std::path::Path) -> Result<(), String> {
    Err("not supported".into())
}
#[cfg(not(windows))]
pub fn shell_open(_: &str) -> Result<(), String> {
    Err("not supported".into())
}

#[cfg(windows)]
pub fn poke_awake() {
    use windows::Win32::System::Power::{SetThreadExecutionState, ES_SYSTEM_REQUIRED};
    unsafe {
        SetThreadExecutionState(ES_SYSTEM_REQUIRED);
    }
}

#[cfg(not(windows))]
pub fn poke_awake() {}
#[cfg(not(windows))]
pub fn ocr_languages() -> Vec<OcrLang> {
    vec![]
}
#[cfg(not(windows))]
pub fn ocr(_: &str, _: Option<&str>) -> Result<OcrResult, String> {
    Err("OCR is only available on Windows".into())
}
#[cfg(not(windows))]
pub fn ocr_max_dimension() -> u32 {
    2600
}

/// Read the EXIF orientation (tag 0x0112) from raw TIFF-structured EXIF data.
fn exif_orientation(tiff: &[u8]) -> Option<u16> {
    let t = tiff.strip_prefix(b"Exif\0\0").unwrap_or(tiff);
    if t.len() < 8 {
        return None;
    }
    let le = &t[0..2] == b"II";
    let u16_at = |o: usize| -> Option<u16> {
        let b = t.get(o..o + 2)?;
        Some(if le { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) })
    };
    let u32_at = |o: usize| -> Option<u32> {
        let b = t.get(o..o + 4)?;
        Some(if le { u32::from_le_bytes([b[0], b[1], b[2], b[3]]) } else { u32::from_be_bytes([b[0], b[1], b[2], b[3]]) })
    };
    let ifd = u32_at(4)? as usize;
    let n = u16_at(ifd)? as usize;
    for i in 0..n.min(200) {
        let e = ifd + 2 + i * 12;
        if u16_at(e)? == 0x0112 {
            return u16_at(e + 8);
        }
    }
    None
}

/// A minimal little-endian EXIF block that contains only the orientation tag.
fn orientation_only_exif(o: u16) -> Vec<u8> {
    let mut v = vec![0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00];
    v.extend_from_slice(&[0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00]);
    v.extend_from_slice(&o.to_le_bytes());
    v.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    v
}

/// Remove EXIF/XMP/IPTC/comments without re-encoding the image.
/// The rotation flag is kept so photos still display the right way up.
/// Returns a short description of what was removed.
pub fn strip_metadata(input: &str, output: &str) -> Result<String, String> {
    use img_parts::{jpeg::Jpeg, png::Png, webp::WebP, Bytes, ImageEXIF, ImageICC};
    crate::fsops::reject_same(input, output)?;
    let data = std::fs::read(input).map_err(|e| e.to_string())?;
    let lower = input.to_lowercase();
    let bytes = Bytes::from(data);
    let out: Vec<u8>;
    let mut removed = Vec::new();
    let keep_orientation = |exif: Option<Bytes>| -> Option<Bytes> {
        exif.and_then(|e| exif_orientation(&e)).filter(|&o| o > 1 && o <= 8).map(|o| Bytes::from(orientation_only_exif(o)))
    };
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") || lower.ends_with(".jfif") {
        let mut j = Jpeg::from_bytes(bytes).map_err(|e| e.to_string())?;
        if j.exif().is_some() {
            removed.push("EXIF (location, camera, dates)");
        }
        let orient = keep_orientation(j.exif());
        j.set_exif(None);
        // Keep the colour profile (ICC, APP2) so colours don't change; drop XMP (APP1), IPTC (APP13),
        // comments and other vendor segments (APP3..APP15 except Adobe APP14).
        let before = j.segments().len();
        j.segments_mut().retain(|s| {
            let m = s.marker();
            !(m == 0xE1 || m == 0xED || m == 0xFE || ((0xE3..=0xEF).contains(&m) && m != 0xEE))
        });
        if j.segments().len() < before {
            removed.push("XMP/IPTC/comments");
        }
        if orient.is_some() {
            j.set_exif(orient);
        }
        let mut v = Vec::new();
        j.encoder().write_to(&mut v).map_err(|e| e.to_string())?;
        out = v;
    } else if lower.ends_with(".png") {
        let mut p = Png::from_bytes(bytes).map_err(|e| e.to_string())?;
        if p.exif().is_some() {
            removed.push("EXIF");
        }
        p.set_exif(None);
        let before = p.chunks().len();
        p.chunks_mut().retain(|c| {
            let k = c.kind();
            !(&k == b"tEXt" || &k == b"zTXt" || &k == b"iTXt" || &k == b"tIME")
        });
        if p.chunks().len() < before {
            removed.push("text chunks");
        }
        let mut v = Vec::new();
        p.encoder().write_to(&mut v).map_err(|e| e.to_string())?;
        out = v;
    } else if lower.ends_with(".webp") {
        let mut w = WebP::from_bytes(bytes).map_err(|e| e.to_string())?;
        if w.exif().is_some() {
            removed.push("EXIF");
        }
        let orient = keep_orientation(w.exif());
        w.set_exif(None);
        let keep_icc = w.icc_profile();
        w.chunks_mut().retain(|c| &c.id() != b"XMP ");
        w.set_icc_profile(keep_icc);
        if orient.is_some() {
            w.set_exif(orient);
        }
        let mut v = Vec::new();
        w.encoder().write_to(&mut v).map_err(|e| e.to_string())?;
        out = v;
    } else {
        return Err("unsupported format for lossless stripping".into());
    }
    crate::fsops::write_atomic(std::path::Path::new(output), &out)?;
    Ok(if removed.is_empty() { "no metadata found".into() } else { format!("removed {}", removed.join(", ")) })
}

/// Lossless PNG optimisation (oxipng).
pub fn optimize_png(input: &str, output: &str, level: u8, strip: bool) -> Result<(), String> {
    crate::fsops::reject_same(input, output)?;
    let mut opts = oxipng::Options::from_preset(level.min(6));
    if strip {
        opts.strip = oxipng::StripChunks::Safe;
    }
    // written next to the target under a temporary name, then renamed: a failure never leaves a half-written PNG
    let target = std::path::Path::new(output);
    let tmp = crate::fsops::tmp_for(target);
    let inp = oxipng::InFile::Path(input.into());
    let out = oxipng::OutFile::Path { path: Some(tmp.clone()), preserve_attrs: false };
    if let Err(e) = oxipng::optimize(&inp, &out, &opts) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    crate::fsops::commit(&tmp, target)
}

#[derive(Serialize, Clone)]
struct HashProgress {
    id: String,
    done: u64,
    total: u64,
}

/// Stream a file through the requested hash algorithms.
pub fn hash_file(app: &AppHandle, id: &str, path: &str, algos: &[String]) -> Result<HashMap<String, String>, String> {
    use md5::Md5;
    use sha1::Sha1;
    use sha2::{Digest, Sha256, Sha512};
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let total = f.metadata().map(|m| m.len()).unwrap_or(0);
    let want = |a: &str| algos.iter().any(|x| x.eq_ignore_ascii_case(a));
    let mut md5 = want("md5").then(Md5::new);
    let mut sha1 = want("sha1").then(Sha1::new);
    let mut sha256 = want("sha256").then(Sha256::new);
    let mut sha512 = want("sha512").then(Sha512::new);
    let mut crc = want("crc32").then(crc32fast::Hasher::new);
    let mut buf = vec![0u8; 1 << 20];
    let mut done = 0u64;
    let mut last_emit = 0u64;
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        let chunk = &buf[..n];
        if let Some(h) = md5.as_mut() { h.update(chunk); }
        if let Some(h) = sha1.as_mut() { h.update(chunk); }
        if let Some(h) = sha256.as_mut() { h.update(chunk); }
        if let Some(h) = sha512.as_mut() { h.update(chunk); }
        if let Some(h) = crc.as_mut() { h.update(chunk); }
        done += n as u64;
        if done - last_emit > 32 << 20 {
            last_emit = done;
            let _ = app.emit("hash-progress", HashProgress { id: id.to_string(), done, total });
        }
    }
    let mut out = HashMap::new();
    if let Some(h) = md5 { out.insert("MD5".into(), hex::encode(h.finalize())); }
    if let Some(h) = sha1 { out.insert("SHA-1".into(), hex::encode(h.finalize())); }
    if let Some(h) = sha256 { out.insert("SHA-256".into(), hex::encode(h.finalize())); }
    if let Some(h) = sha512 { out.insert("SHA-512".into(), hex::encode(h.finalize())); }
    if let Some(h) = crc { out.insert("CRC32".into(), format!("{:08x}", h.finalize())); }
    Ok(out)
}

/// Windows 10 without the WebView2 runtime would show nothing but an empty window (or an error nobody can read):
/// say what is missing and offer the download page, then stop. Windows 11 always has it.
#[cfg(windows)]
pub fn ensure_webview2() {
    use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
    use windows::core::w;
    use windows_core::{PCWSTR, PWSTR};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_ICONWARNING, MB_YESNO};
    let mut ver = PWSTR::null();
    let found = unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut ver as *mut PWSTR) }.is_ok() && !ver.is_null();
    if found {
        return;
    }
    let pick = unsafe {
        MessageBoxW(
            None,
            w!("Kit needs the Microsoft Edge WebView2 Runtime, which is not installed on this PC.\n\nOpen the download page now?\n(https://developer.microsoft.com/microsoft-edge/webview2/)"),
            w!("Kit"),
            MB_YESNO | MB_ICONWARNING,
        )
    };
    if pick == IDYES {
        let _ = shell_open("https://developer.microsoft.com/microsoft-edge/webview2/");
    }
    std::process::exit(1);
}

#[cfg(not(windows))]
pub fn ensure_webview2() {}

/// A named mutex that exists while Kit runs: `kit-mcp.exe` looks for it to know whether to start Kit (and not start a second one).
#[cfg(windows)]
pub fn announce_running() {
    use windows::core::w;
    use windows::Win32::System::Threading::CreateMutexW;
    if let Ok(h) = unsafe { CreateMutexW(None, false, w!("Local\\Kit.Running")) } {
        let _ = h; // never closed: the mutex lives as long as the process
    }
}

#[cfg(not(windows))]
pub fn announce_running() {}
