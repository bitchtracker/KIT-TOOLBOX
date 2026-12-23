//! Text to Speech with the voices built into Windows (`Windows.Media.SpeechSynthesis`): list them and synthesize
//! one piece of text into a WAV file. No download, no network. Piper (the other engine) runs through `ai_exec`.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::Notify;

#[derive(Serialize, Clone)]
pub struct WinVoice {
    pub id: String,
    pub name: String,
    /// BCP-47 tag, e.g. "en-US"
    pub language: String,
    pub female: bool,
}

fn cancels() -> &'static Mutex<HashMap<String, Arc<Notify>>> {
    static C: OnceLock<Mutex<HashMap<String, Arc<Notify>>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

#[cfg(windows)]
fn winrt_init() {
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }
}

#[cfg(windows)]
fn voices() -> Result<Vec<WinVoice>, String> {
    use windows::Media::SpeechSynthesis::{SpeechSynthesizer, VoiceGender};
    winrt_init();
    let e = |x: windows::core::Error| x.message().to_string();
    let all = SpeechSynthesizer::AllVoices().map_err(e)?;
    let mut out = Vec::new();
    for v in all {
        out.push(WinVoice {
            id: v.Id().map_err(e)?.to_string(),
            name: v.DisplayName().map_err(e)?.to_string(),
            language: v.Language().map_err(e)?.to_string(),
            female: v.Gender().map_err(e)? == VoiceGender::Female,
        });
    }
    Ok(out)
}

#[cfg(not(windows))]
fn voices() -> Result<Vec<WinVoice>, String> {
    Err("Windows voices are only available on Windows.".into())
}

/// The installed Windows speech voices (Settings → Time & language → Speech adds more).
#[tauri::command]
pub async fn tts_win_voices() -> Result<Vec<WinVoice>, String> {
    tokio::task::spawn_blocking(voices).await.map_err(|e| e.to_string())?
}

#[cfg(windows)]
macro_rules! start {
    ($voice:expr, $rate:expr, $text:expr) => {{ (|| -> Result<_, String> {
    let (voice, rate, text): (&str, f64, &str) = ($voice, $rate, $text);
    use windows::core::HSTRING;
    use windows::Media::SpeechSynthesis::SpeechSynthesizer;
    winrt_init();
    let e = |x: windows::core::Error| x.message().to_string();
    let synth = SpeechSynthesizer::new().map_err(e)?;
    let all = SpeechSynthesizer::AllVoices().map_err(e)?;
    let mut chosen = None;
    for v in all {
        if v.Id().map_err(e)?.to_string() == voice {
            chosen = Some(v);
            break;
        }
    }
    synth.SetVoice(&chosen.ok_or_else(|| "That Windows voice is not installed.".to_string())?).map_err(e)?;
    synth.Options().and_then(|o| o.SetSpeakingRate(rate)).map_err(e)?;
    synth.SynthesizeTextToStreamAsync(&HSTRING::from(text)).map_err(e)
    })() }};
}

#[cfg(windows)]
fn read_stream(stream: &windows::Media::SpeechSynthesis::SpeechSynthesisStream) -> Result<Vec<u8>, String> {
    use windows::Storage::Streams::DataReader;
    let e = |x: windows::core::Error| x.message().to_string();
    let size = stream.Size().map_err(e)? as u32;
    let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).map_err(e)?).map_err(e)?;
    reader.LoadAsync(size).map_err(e)?.get().map_err(e)?;
    let mut buf = vec![0u8; size as usize];
    reader.ReadBytes(&mut buf).map_err(e)?;
    Ok(buf)
}

/// Synthesize `text` with a Windows voice into the WAV file `out`. `rate` is the speaking rate (0.5–6, 1 = normal).
/// Returns the file size. `tts_cancel(id)` stops it with a "cancelled" error.
#[tauri::command]
#[cfg(windows)]
pub async fn tts_win_synth(id: String, voice: String, rate: f64, text: String, out: String) -> Result<u64, String> {
    let notify = Arc::new(Notify::new());
    cancels().lock().unwrap().insert(id.clone(), notify.clone());
    let res = async {
        let (op, handle) = tokio::task::spawn_blocking(move || start!(&voice, rate.clamp(0.5, 6.0), &text).map(|op| (op.clone(), op)))
            .await
            .map_err(|e| e.to_string())??;
        let mut task = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
            let stream = op.get().map_err(|x| x.message().to_string())?;
            read_stream(&stream)
        });
        let bytes = tokio::select! {
            r = &mut task => r.map_err(|e| e.to_string())??,
            _ = notify.notified() => { let _ = handle.Cancel(); return Err("cancelled: Cancelled.".to_string()); }
        };
        let len = bytes.len() as u64;
        let target = out.clone();
        tokio::task::spawn_blocking(move || crate::fsops::write_atomic(std::path::Path::new(&target), &bytes))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("Could not write {out}: {e}"))?;
        Ok(len)
    }
    .await;
    cancels().lock().unwrap().remove(&id);
    res
}

#[tauri::command]
#[cfg(not(windows))]
pub async fn tts_win_synth(_id: String, _voice: String, _rate: f64, _text: String, _out: String) -> Result<u64, String> {
    Err("Windows voices are only available on Windows.".into())
}

#[tauri::command]
pub fn tts_cancel(id: String) {
    if let Some(n) = cancels().lock().unwrap().get(&id) {
        n.notify_one();
    }
}
