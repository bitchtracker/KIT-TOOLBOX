//! OCR with word bounding boxes (Windows.Media.Ocr), used by Make PDF Searchable.
//! The plain `ocr_image` command only returns text; this one returns every line with its words and their
//! pixel rectangles in the image that was recognised.

use serde::Serialize;

#[derive(Serialize)]
pub struct OcrWord {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Serialize)]
pub struct OcrLine {
    pub words: Vec<OcrWord>,
}

#[derive(Serialize)]
pub struct OcrWords {
    pub language: String,
    pub lines: Vec<OcrLine>,
}

#[cfg(windows)]
pub fn ocr_words(path: &str, lang: Option<&str>) -> Result<OcrWords, String> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::{FileAccessMode, StorageFile};
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }
    let e = |x: windows::core::Error| x.message().to_string();
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path)).map_err(e)?.get().map_err(e)?;
    let stream = file.OpenAsync(FileAccessMode::Read).map_err(e)?.get().map_err(e)?;
    let decoder = BitmapDecoder::CreateAsync(&stream).map_err(e)?.get().map_err(e)?;
    let bmp = decoder.GetSoftwareBitmapAsync().map_err(e)?.get().map_err(e)?;
    let bmp = SoftwareBitmap::ConvertWithAlpha(&bmp, BitmapPixelFormat::Bgra8, BitmapAlphaMode::Premultiplied).map_err(e)?;

    let engine = match lang {
        Some(tag) if !tag.is_empty() => {
            let l = Language::CreateLanguage(&HSTRING::from(tag)).map_err(e)?;
            OcrEngine::TryCreateFromLanguage(&l).map_err(|_| format!("The Windows OCR language \"{tag}\" is not installed"))?
        }
        _ => OcrEngine::TryCreateFromUserProfileLanguages().map_err(e)?,
    };
    let language = engine.RecognizerLanguage().and_then(|l| l.LanguageTag()).map(|s| s.to_string()).unwrap_or_default();
    let result = engine.RecognizeAsync(&bmp).map_err(e)?.get().map_err(e)?;
    let mut lines = Vec::new();
    for line in result.Lines().map_err(e)? {
        let mut words = Vec::new();
        for w in line.Words().map_err(e)? {
            let r = w.BoundingRect().map_err(e)?;
            words.push(OcrWord {
                text: w.Text().map_err(e)?.to_string(),
                x: r.X as f64,
                y: r.Y as f64,
                w: r.Width as f64,
                h: r.Height as f64,
            });
        }
        lines.push(OcrLine { words });
    }
    Ok(OcrWords { language, lines })
}

#[cfg(not(windows))]
pub fn ocr_words(_: &str, _: Option<&str>) -> Result<OcrWords, String> {
    Err("OCR is only available on Windows".into())
}

#[tauri::command]
pub async fn ocr_words_image(path: String, lang: Option<String>) -> Result<OcrWords, String> {
    tokio::task::spawn_blocking(move || ocr_words(&path, lang.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}
