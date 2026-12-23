//! Spectrogram & Waveform backend. The bundled ffmpeg decodes one audio track (at most stereo, at most 96 kHz)
//! on a worker thread. While it streams, this module builds a multi-resolution min/max/RMS pyramid per lane
//! (left, right, mid, side; or mono), whole-file peak/RMS and clipping, and writes 16-bit PCM to a temp file in
//! `%TEMP%\kit-tools` for sample-level zoom and spectrogram frames. Only small, view-sized results go to the
//! webview. The temp file is deleted on close / when another file is opened, and stale ones are swept.

use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// Frames per entry of the finest summary level.
const BLOCK: u64 = 256;
/// Each coarser level merges this many entries of the level below.
const FANOUT: usize = 4;
/// A run of at least CLIP_RUN samples at |x| ≥ CLIP_LEVEL (or any sample over full scale) counts as clipping.
/// Keep in sync with CLIP_LEVEL / CLIP_RUN in src/lib/spectro.ts.
const CLIP_LEVEL: f32 = 0.999;
const CLIP_RUN: u32 = 3;
/// Clip positions kept for markers (the total is always counted).
const MAX_CLIPS: usize = 10_000;
const MAX_RATE: u32 = 96_000;
/// Largest raw read for one request (frames) and largest reply.
const MAX_RAW_FRAMES: u64 = 4 << 20;
const MAX_REPLY_BYTES: usize = 64 << 20;
const PCM_PREFIX: &str = "kit-audioviz-";
/// The decoded copy may not grow beyond this (about 5.8 h of 96 kHz stereo).
const MAX_PCM_BYTES: u64 = 8 << 30;
/// Decoding stops when the temp drive has less free space than this left.
const MIN_FREE_BYTES: u64 = 2 << 30;

/// Why decoding must stop now, if it must: the file got too big, or the temp drive is nearly full.
fn pcm_limit_error(written: u64, free: Option<u64>) -> Option<String> {
    if written > MAX_PCM_BYTES {
        return Some(format!("This audio is too long to analyse: the decoded copy would exceed {} GB.", MAX_PCM_BYTES >> 30));
    }
    match free {
        Some(f) if f < MIN_FREE_BYTES => Some("Not enough free disk space on the temp drive to decode this audio.".to_string()),
        _ => None,
    }
}

/// Free bytes on the drive that holds `dir` (None when unknown).
#[cfg(windows)]
fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let w: Vec<u16> = dir.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(PCWSTR(w.as_ptr()), Some(&mut free), None, None) }.ok()?;
    Some(free)
}

#[cfg(not(windows))]
fn free_bytes(_dir: &Path) -> Option<u64> {
    None
}

/// Note for the user when ffmpeg died part-way through but some audio was decoded.
fn decode_warning(code: i32, frames: u64, stderr: &str) -> Option<String> {
    if code == 0 || frames == 0 {
        return None;
    }
    let why = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("");
    Some(if why.is_empty() { format!("ffmpeg stopped with exit code {code}.") } else { format!("ffmpeg reported: {why}") })
}

/// `kit-audioviz-<pid>-<id>.pcm`: the pid tells other Kit instances whom the file belongs to.
fn pcm_file_name(pid: u32, id: &str) -> String {
    format!("{PCM_PREFIX}{pid}-{id}.pcm")
}

/// Split a temp file name into (owner pid, session id). Names from before the pid was added give `None` for the pid.
fn parse_pcm_name(name: &str) -> Option<(Option<u32>, &str)> {
    let rest = name.strip_prefix(PCM_PREFIX)?.strip_suffix(".pcm")?;
    if let Some((p, id)) = rest.split_once('-') {
        if !p.is_empty() && !id.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(pid) = p.parse() {
                return Some((Some(pid), id));
            }
        }
    }
    Some((None, rest))
}

/// Is a process with this id still running? (Unknown counts as running.)
#[cfg(windows)]
fn pid_alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, ERROR_INVALID_PARAMETER, STILL_ACTIVE};
    use windows::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            Ok(h) => {
                let mut code = 0u32;
                let alive = GetExitCodeProcess(h, &mut code).map_or(true, |_| code == STILL_ACTIVE.0 as u32);
                let _ = CloseHandle(h);
                alive
            }
            // no such process: it is gone; any other failure (access denied) means it exists
            Err(e) => e.code() != ERROR_INVALID_PARAMETER.to_hresult(),
        }
    }
}

#[cfg(not(windows))]
fn pid_alive(_pid: u32) -> bool {
    true
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------------------------------------------------------------- pyramid

/// Running min / max / sum of squares for up to four lanes.
#[derive(Clone, Copy)]
struct Agg {
    min: [f32; 4],
    max: [f32; 4],
    sq: [f64; 4],
}

impl Agg {
    const EMPTY: Agg = Agg { min: [f32::INFINITY; 4], max: [f32::NEG_INFINITY; 4], sq: [0.0; 4] };
    fn add_entry(&mut self, e: &[f32]) {
        for (l, v) in e.chunks_exact(3).enumerate() {
            self.min[l] = self.min[l].min(v[0]);
            self.max[l] = self.max[l].max(v[1]);
            self.sq[l] += v[2] as f64;
        }
    }
    fn add_frame(&mut self, lanes: &[f32]) {
        for (l, &x) in lanes.iter().enumerate() {
            self.min[l] = self.min[l].min(x);
            self.max[l] = self.max[l].max(x);
            self.sq[l] += (x as f64) * (x as f64);
        }
    }
    fn is_empty(&self) -> bool {
        self.min[0] > self.max[0]
    }
}

/// One resolution level: `lanes * 3` floats (min, max, sum of squares) per entry of `span` frames.
struct Level {
    span: u64,
    data: Vec<f32>,
}

struct Pyramid {
    lanes: usize,
    levels: Vec<Level>,
    acc: Vec<f32>,
    acc_n: u64,
    frames: u64,
}

fn empty_entry(lanes: usize) -> Vec<f32> {
    (0..lanes).flat_map(|_| [f32::INFINITY, f32::NEG_INFINITY, 0.0]).collect()
}

impl Pyramid {
    fn new(lanes: usize) -> Self {
        Pyramid { lanes, levels: vec![Level { span: BLOCK, data: Vec::new() }], acc: empty_entry(lanes), acc_n: 0, frames: 0 }
    }

    fn push(&mut self, lanes: &[f32]) {
        for (l, &x) in lanes.iter().enumerate() {
            let a = &mut self.acc[l * 3..l * 3 + 3];
            a[0] = a[0].min(x);
            a[1] = a[1].max(x);
            a[2] += x * x;
        }
        self.acc_n += 1;
        self.frames += 1;
        if self.acc_n == BLOCK {
            self.commit();
        }
    }

    /// Close the current block (also a partial one at the end) and merge full groups upwards.
    fn commit(&mut self) {
        let stride = self.lanes * 3;
        let acc = std::mem::replace(&mut self.acc, empty_entry(self.lanes));
        self.levels[0].data.extend_from_slice(&acc);
        self.acc_n = 0;
        let mut k = 0;
        loop {
            let n = self.levels[k].data.len() / stride;
            if n % FANOUT != 0 {
                break;
            }
            let mut merged = empty_entry(self.lanes);
            for e in self.levels[k].data[(n - FANOUT) * stride..].chunks_exact(stride) {
                for (m, v) in merged.chunks_exact_mut(3).zip(e.chunks_exact(3)) {
                    m[0] = m[0].min(v[0]);
                    m[1] = m[1].max(v[1]);
                    m[2] += v[2];
                }
            }
            if self.levels.len() == k + 1 {
                let span = self.levels[k].span * FANOUT as u64;
                self.levels.push(Level { span, data: Vec::new() });
            }
            self.levels[k + 1].data.extend_from_slice(&merged);
            k += 1;
        }
    }

    fn finish(&mut self) {
        if self.acc_n > 0 {
            self.commit();
        }
    }

    /// Aggregate frames [from, to) using the coarsest entries that fit. On the finest level, blocks that only
    /// partly overlap are included whole (exact when `from`/`to` are block-aligned or `to` is the end).
    fn agg(&self, from: u64, to: u64, a: &mut Agg) {
        self.agg_level(self.levels.len() - 1, from, to.min(self.frames), a);
    }

    fn agg_level(&self, level: usize, from: u64, to: u64, a: &mut Agg) {
        if from >= to {
            return;
        }
        let stride = self.lanes * 3;
        let lv = &self.levels[level];
        let n = (lv.data.len() / stride) as u64;
        if level == 0 {
            let (i0, i1) = (from / BLOCK, to.div_ceil(BLOCK).min(n));
            for i in i0..i1 {
                a.add_entry(&lv.data[i as usize * stride..(i as usize + 1) * stride]);
            }
            return;
        }
        let (i0, i1) = (from.div_ceil(lv.span), (to / lv.span).min(n));
        if i0 >= i1 {
            return self.agg_level(level - 1, from, to, a);
        }
        for i in i0..i1 {
            a.add_entry(&lv.data[i as usize * stride..(i as usize + 1) * stride]);
        }
        self.agg_level(level - 1, from, i0 * lv.span, a);
        self.agg_level(level - 1, i1 * lv.span, to, a);
    }
}

// ---------------------------------------------------------------- clipping

#[derive(Default, Clone, Copy)]
struct ClipDetector {
    run: u32,
    start: u64,
    over: bool,
}

impl ClipDetector {
    fn push(&mut self, x: f32, frame: u64) -> Option<(u64, u32)> {
        let a = x.abs();
        if a >= CLIP_LEVEL {
            if self.run == 0 {
                self.start = frame;
            }
            self.run += 1;
            self.over |= a > 1.0;
            None
        } else {
            self.end()
        }
    }
    fn end(&mut self) -> Option<(u64, u32)> {
        let hit = (self.run >= CLIP_RUN || (self.run > 0 && self.over)).then_some((self.start, self.run));
        self.run = 0;
        self.over = false;
        hit
    }
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Clip {
    /// first clipped frame
    start: u64,
    len: u32,
    /// channel (0 = left / mono, 1 = right)
    ch: u8,
}

// ---------------------------------------------------------------- session

struct Session {
    channels: usize,
    lanes: usize,
    pyr: Pyramid,
    /// frames already flushed to the PCM file (safe to read)
    durable: u64,
    pcm: PathBuf,
    peak: [f32; 4],
    sumsq: [f64; 4],
    det: [ClipDetector; 2],
    clips: Vec<Clip>,
    clip_total: u64,
    done: bool,
}

/// Lane values of one frame: mono → [x]; stereo → [left, right, mid, side].
fn lanes_of(l: f32, r: f32, channels: usize) -> ([f32; 4], usize) {
    if channels == 1 {
        ([l, 0.0, 0.0, 0.0], 1)
    } else {
        ([l, r, (l + r) * 0.5, (l - r) * 0.5], 4)
    }
}

impl Session {
    fn new(channels: usize, pcm: PathBuf) -> Self {
        let lanes = if channels == 1 { 1 } else { 4 };
        Session {
            channels,
            lanes,
            pyr: Pyramid::new(lanes),
            durable: 0,
            pcm,
            peak: [0.0; 4],
            sumsq: [0.0; 4],
            det: [ClipDetector::default(); 2],
            clips: Vec::new(),
            clip_total: 0,
            done: false,
        }
    }

    fn record_clip(&mut self, hit: Option<(u64, u32)>, ch: usize) {
        if let Some((start, len)) = hit {
            self.clip_total += 1;
            if self.clips.len() < MAX_CLIPS {
                self.clips.push(Clip { start, len, ch: ch as u8 });
            }
        }
    }

    /// Consume whole interleaved f32le frames from `bytes` and append their 16-bit PCM to `pcm_out`.
    fn ingest(&mut self, bytes: &[u8], pcm_out: &mut Vec<u8>) {
        let fb = 4 * self.channels;
        for fr in bytes.chunks_exact(fb) {
            let frame = self.pyr.frames;
            let l = f32::from_le_bytes([fr[0], fr[1], fr[2], fr[3]]);
            let r = if self.channels == 2 { f32::from_le_bytes([fr[4], fr[5], fr[6], fr[7]]) } else { l };
            let (v, n) = lanes_of(l, r, self.channels);
            self.pyr.push(&v[..n]);
            for k in 0..n {
                self.peak[k] = self.peak[k].max(v[k].abs());
                self.sumsq[k] += (v[k] as f64) * (v[k] as f64);
            }
            for (c, x) in [l, r][..self.channels].iter().enumerate() {
                let hit = self.det[c].push(*x, frame);
                self.record_clip(hit, c);
                pcm_out.extend_from_slice(&to_i16(*x).to_le_bytes());
            }
        }
    }

    fn finish(&mut self) {
        for c in 0..self.channels {
            let hit = self.det[c].end();
            self.record_clip(hit, c);
        }
        self.pyr.finish();
        self.clips.sort_by_key(|c| c.start);
    }
}

fn to_i16(x: f32) -> i16 {
    (x.clamp(-1.0, 1.0) * 32767.0).round() as i16
}

struct Handle {
    sess: Mutex<Session>,
    cancel: AtomicBool,
    child: Mutex<Option<Child>>,
}

impl Handle {
    fn kill(&self) {
        if let Some(c) = lock(&self.child).as_mut() {
            let _ = c.kill();
        }
    }
}

/// Open sessions by id (the UI creates one per opened file and closes it on replace / tool exit).
static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<Handle>>>> = LazyLock::new(Default::default);

fn get(id: &str) -> Result<Arc<Handle>, String> {
    lock(&SESSIONS).get(id).cloned().ok_or_else(|| "This audio file is no longer open. Open it again.".to_string())
}

/// Read `count` interleaved frames starting at `from` (may be negative); frames outside [0, avail) are zero.
fn read_raw(f: &mut File, channels: usize, from: i64, count: usize, avail: u64) -> std::io::Result<Vec<i16>> {
    let mut out = vec![0i16; count * channels];
    let lo = from.max(0) as u64;
    let hi = ((from + count as i64).max(0) as u64).min(avail);
    if lo >= hi {
        return Ok(out);
    }
    let fb = 2 * channels as u64;
    f.seek(SeekFrom::Start(lo * fb))?;
    let mut bytes = vec![0u8; ((hi - lo) * fb) as usize];
    f.read_exact(&mut bytes)?;
    let off = (lo as i64 - from) as usize * channels;
    for (i, b) in bytes.chunks_exact(2).enumerate() {
        out[off + i] = i16::from_le_bytes([b[0], b[1]]);
    }
    Ok(out)
}

fn open_pcm(p: &Path) -> Result<File, String> {
    File::open(p).map_err(|e| format!("Could not read the decoded audio: {e}"))
}

// ---------------------------------------------------------------- decoding

#[derive(Serialize, Clone)]
struct Progress<'a> {
    id: &'a str,
    frames: u64,
    clips: u64,
}

/// Returns a warning when only part of the file could be decoded.
fn decode(app: &AppHandle, id: &str, h: &Handle, ffmpeg: &Path, path: &str, track: u32, rate: u32, channels: usize) -> Result<Option<String>, String> {
    let mut cmd = std::process::Command::new(ffmpeg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(crate::CREATE_NO_WINDOW);
    }
    let map = format!("0:a:{track}");
    let (ac, ar) = (channels.to_string(), rate.to_string());
    cmd.args(["-hide_banner", "-nostdin", "-v", "error", "-i", path, "-map", &map, "-vn", "-sn", "-dn", "-ac", &ac, "-ar", &ar, "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Could not start ffmpeg: {e}"))?;
    let mut out = child.stdout.take().ok_or("ffmpeg gave no output.")?;
    let mut err = child.stderr.take().ok_or("ffmpeg gave no output.")?;
    let err_thread = std::thread::spawn(move || {
        let mut v = Vec::new();
        let _ = err.read_to_end(&mut v);
        String::from_utf8_lossy(&v).into_owned()
    });
    *lock(&h.child) = Some(child);
    if h.cancel.load(Ordering::SeqCst) {
        h.kill();
    }
    let pcm_path = lock(&h.sess).pcm.clone();
    let file = File::create(&pcm_path).map_err(|e| format!("Could not create a temporary file: {e}"))?;
    let mut w = BufWriter::with_capacity(1 << 20, file);
    let fb = 4 * channels;
    let mut buf = vec![0u8; 256 * 1024];
    let mut fill = 0usize;
    let mut pcm = Vec::with_capacity(buf.len() / 2);
    let mut last = Instant::now();
    let mut written = 0u64;
    let pcm_dir = pcm_path.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut last_space = Instant::now();
    let mut io_err = pcm_limit_error(0, free_bytes(&pcm_dir));
    while io_err.is_none() {
        if h.cancel.load(Ordering::SeqCst) {
            break;
        }
        let n = match out.read(&mut buf[fill..]) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => {
                io_err = Some(format!("Could not read the decoded audio from ffmpeg: {e}"));
                break;
            }
        };
        fill += n;
        let whole = fill / fb * fb;
        pcm.clear();
        lock(&h.sess).ingest(&buf[..whole], &mut pcm);
        buf.copy_within(whole..fill, 0);
        fill -= whole;
        if let Err(e) = w.write_all(&pcm) {
            io_err = Some(format!("Could not write the temporary file (is the disk full?): {e}"));
            break;
        }
        written += pcm.len() as u64 * 2;
        let space = if last_space.elapsed() >= Duration::from_secs(1) {
            last_space = Instant::now();
            free_bytes(&pcm_dir)
        } else {
            None
        };
        if let Some(e) = pcm_limit_error(written, space) {
            io_err = Some(e);
            break;
        }
        if last.elapsed() >= Duration::from_millis(150) {
            last = Instant::now();
            if w.flush().is_ok() {
                let mut s = lock(&h.sess);
                s.durable = s.pyr.frames;
                let p = Progress { id, frames: s.pyr.frames, clips: s.clip_total };
                drop(s);
                let _ = app.emit("audioviz-progress", p);
            }
        }
    }
    let flushed = w.flush().is_ok();
    drop(w);
    let cancelled = h.cancel.load(Ordering::SeqCst);
    if cancelled || io_err.is_some() {
        h.kill();
    }
    let code = lock(&h.child).take().and_then(|mut c| c.wait().ok()).and_then(|s| s.code()).unwrap_or(-1);
    let stderr = err_thread.join().unwrap_or_default();
    if cancelled {
        return Err("cancelled".into());
    }
    if let Some(e) = io_err {
        return Err(e);
    }
    let mut s = lock(&h.sess);
    s.finish();
    if flushed {
        s.durable = s.pyr.frames;
    }
    s.done = true;
    if s.pyr.frames == 0 {
        let why = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("").to_string();
        return Err(if why.is_empty() {
            format!("ffmpeg could not decode the audio of this file (exit code {code}).")
        } else {
            format!("ffmpeg could not decode the audio of this file: {why}")
        });
    }
    let warning = decode_warning(code, s.pyr.frames, &stderr);
    let p = Progress { id, frames: s.pyr.frames, clips: s.clip_total };
    drop(s);
    let _ = app.emit("audioviz-progress", p);
    Ok(warning)
}

fn pcm_dir() -> Result<PathBuf, String> {
    let d = std::env::temp_dir().join("kit-tools");
    std::fs::create_dir_all(&d).map_err(|e| format!("Could not create the temporary folder: {e}"))?;
    Ok(d)
}

/// Delete PCM files whose owner is gone: this process's files without a live session, and files of other Kit
/// instances whose process has exited. Files of running instances are never touched. Files from before the pid was
/// part of the name are removed once they are a day old.
fn sweep_stale(dir: &Path, live: &HashMap<String, Arc<Handle>>, own_pid: u32, alive: &dyn Fn(u32) -> bool) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let stale = match parse_pcm_name(&name) {
            None => false,
            Some((Some(pid), id)) if pid == own_pid => !live.contains_key(id),
            Some((Some(pid), _)) => !alive(pid),
            Some((None, _)) => e
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > Duration::from_secs(24 * 3600)),
        };
        if stale {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

#[derive(Serialize)]
pub struct OpenInfo {
    frames: u64,
    rate: u32,
    channels: usize,
    /// 1 (mono) or 4 (left, right, mid, side)
    lanes: usize,
    peak: Vec<f32>,
    rms: Vec<f32>,
    clips: Vec<Clip>,
    clip_total: u64,
    /// Set when ffmpeg failed part-way: only the first `frames` frames are analysed.
    warning: Option<String>,
}

/// Decode track `track` (0-based among the audio streams) of `path` at `rate` Hz with 1 or 2 channels.
/// Emits `audioviz-progress` {id, frames, clips} while it runs; resolves when the whole file is decoded.
/// The session stays open for audioviz_peaks / _frames / _stats until audioviz_close.
#[tauri::command]
pub async fn audioviz_open(app: AppHandle, id: String, path: String, track: u32, rate: u32, channels: u32) -> Result<OpenInfo, String> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Invalid session id.".into());
    }
    let ffmpeg = crate::resolve_program(&app, "ffmpeg")?;
    let channels = if channels == 1 { 1 } else { 2 };
    let rate = rate.clamp(8000, MAX_RATE);
    let dir = pcm_dir()?;
    let h = Arc::new(Handle {
        sess: Mutex::new(Session::new(channels, dir.join(pcm_file_name(std::process::id(), &id)))),
        cancel: AtomicBool::new(false),
        child: Mutex::new(None),
    });
    {
        let mut m = lock(&SESSIONS);
        if m.contains_key(&id) {
            return Err("This session is already open.".into());
        }
        sweep_stale(&dir, &m, std::process::id(), &pid_alive);
        m.insert(id.clone(), h.clone());
    }
    let (h2, id2) = (h.clone(), id.clone());
    let res = tokio::task::spawn_blocking(move || decode(&app, &id2, &h2, &ffmpeg, &path, track, rate, channels))
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
    let warning = match res {
        Ok(w) => w,
        Err(e) => {
            let mut m = lock(&SESSIONS);
            if m.get(&id).is_some_and(|x| Arc::ptr_eq(x, &h)) {
                m.remove(&id);
            }
            drop(m);
            let _ = std::fs::remove_file(&lock(&h.sess).pcm);
            return Err(e);
        }
    };
    let s = lock(&h.sess);
    let n = s.pyr.frames.max(1) as f64;
    Ok(OpenInfo {
        frames: s.pyr.frames,
        rate,
        channels,
        lanes: s.lanes,
        peak: s.peak[..s.lanes].to_vec(),
        rms: s.sumsq[..s.lanes].iter().map(|q| (q / n).sqrt() as f32).collect(),
        clips: s.clips.clone(),
        clip_total: s.clip_total,
        warning,
    })
}

/// Stop decoding (if running), forget the session and delete its temp file.
#[tauri::command(async)]
pub fn audioviz_close(id: String) {
    let h = lock(&SESSIONS).remove(&id);
    if let Some(h) = h {
        h.cancel.store(true, Ordering::SeqCst);
        h.kill();
        let _ = std::fs::remove_file(&lock(&h.sess).pcm);
    }
}

/// Lanes to return for a waveform: mono, left+right, or mid+side.
fn lane_pick(lanes: usize, ms: bool) -> &'static [usize] {
    if lanes == 1 {
        &[0]
    } else if ms {
        &[2, 3]
    } else {
        &[0, 1]
    }
}

fn f32_bytes(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

/// Waveform columns for frames [start, end): f32 LE, per column and lane (min, max, rms); rms < 0 = no data yet.
fn peaks(h: &Handle, start: f64, end: f64, cols: usize, ms: bool) -> Result<Vec<u8>, String> {
    let cols = cols.clamp(1, 16384);
    let spp = ((end - start) / cols as f64).max(1e-9);
    let (lanes, channels, durable, frames, pcm) = {
        let s = lock(&h.sess);
        (s.lanes, s.channels, s.durable, s.pyr.frames, s.pcm.clone())
    };
    let pick = lane_pick(lanes, ms);
    let nl = pick.len();
    let mut out = vec![0f32; cols * nl * 3];
    for c in 0..cols {
        out[c * nl * 3 + 2] = -1.0;
    }
    let mut put = |c: usize, a: &Agg, n: u64| {
        if a.is_empty() || n == 0 {
            return;
        }
        for (k, &l) in pick.iter().enumerate() {
            let o = (c * nl + k) * 3;
            out[o] = a.min[l];
            out[o + 1] = a.max[l];
            out[o + 2] = (a.sq[l] / n as f64).sqrt() as f32;
        }
    };
    if spp >= BLOCK as f64 {
        let s = lock(&h.sess);
        for c in 0..cols {
            let from = (start + c as f64 * spp).max(0.0) as u64;
            let to = ((start + (c + 1) as f64 * spp).max(0.0) as u64).min(frames);
            if from >= to {
                continue;
            }
            let mut a = Agg::EMPTY;
            s.pyr.agg(from, to, &mut a);
            // whole blocks are summed, so divide by the frames they cover
            let (b0, b1) = (from / BLOCK * BLOCK, (to.div_ceil(BLOCK) * BLOCK).min(frames));
            put(c, &a, b1 - b0);
        }
    } else {
        let from = start.floor().max(0.0) as u64;
        let to = (end.ceil().max(0.0) as u64).min(durable).min(from + MAX_RAW_FRAMES);
        if from < to {
            let mut f = open_pcm(&pcm)?;
            let raw = read_raw(&mut f, channels, from as i64, (to - from) as usize, durable).map_err(|e| e.to_string())?;
            for c in 0..cols {
                let f0 = start + c as f64 * spp;
                let i0 = f0.floor().max(from as f64) as u64;
                let i1 = ((f0 + spp).floor() as u64).max(i0 + 1).min(to);
                let mut a = Agg::EMPTY;
                for i in i0..i1 {
                    let k = (i - from) as usize * channels;
                    let l = raw[k] as f32 / 32767.0;
                    let r = if channels == 2 { raw[k + 1] as f32 / 32767.0 } else { l };
                    let (v, n) = lanes_of(l, r, channels);
                    a.add_frame(&v[..n]);
                }
                put(c, &a, i1.saturating_sub(i0));
            }
        }
    }
    Ok(f32_bytes(&out))
}

#[tauri::command]
pub async fn audioviz_peaks(id: String, start: f64, end: f64, cols: u32, ms: bool) -> Result<tauri::ipc::Response, String> {
    let h = get(&id)?;
    let bytes = tokio::task::spawn_blocking(move || peaks(&h, start, end, cols as usize, ms)).await.map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Raw interleaved 16-bit frames [start, start+count) (zeros outside the decoded part).
#[tauri::command]
pub async fn audioviz_raw(id: String, start: i64, count: u32) -> Result<tauri::ipc::Response, String> {
    let h = get(&id)?;
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let (channels, durable, pcm) = {
            let s = lock(&h.sess);
            (s.channels, s.durable, s.pcm.clone())
        };
        let count = (count as u64).min(MAX_RAW_FRAMES) as usize;
        let mut f = open_pcm(&pcm)?;
        let raw = read_raw(&mut f, channels, start, count, durable).map_err(|e| e.to_string())?;
        Ok(raw.iter().flat_map(|x| x.to_le_bytes()).collect())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Analysis frames for the spectrogram: `count` windows of `size` interleaved 16-bit frames, window k centred
/// on frame `start + k * step`. Zeros outside the decoded part.
fn frames(h: &Handle, start: f64, step: f64, count: usize, size: usize) -> Result<Vec<u8>, String> {
    let (channels, durable, pcm) = {
        let s = lock(&h.sess);
        (s.channels, s.durable, s.pcm.clone())
    };
    if count == 0 || !(512..=16384).contains(&size) || count * size * channels * 2 > MAX_REPLY_BYTES {
        return Err("Invalid spectrogram request.".into());
    }
    let half = (size / 2) as i64;
    let first = (start.round() as i64) - half;
    let last = ((start + (count - 1) as f64 * step).round() as i64) + half;
    let mut f = open_pcm(&pcm)?;
    let mut out = Vec::with_capacity(count * size * channels * 2);
    let span = (last - first) as u64;
    if span <= MAX_RAW_FRAMES {
        let raw = read_raw(&mut f, channels, first, span as usize, durable).map_err(|e| e.to_string())?;
        for k in 0..count {
            let s0 = ((start + k as f64 * step).round() as i64 - half - first) as usize * channels;
            for x in &raw[s0..s0 + size * channels] {
                out.extend_from_slice(&x.to_le_bytes());
            }
        }
    } else {
        for k in 0..count {
            let s0 = (start + k as f64 * step).round() as i64 - half;
            let raw = read_raw(&mut f, channels, s0, size, durable).map_err(|e| e.to_string())?;
            for x in raw {
                out.extend_from_slice(&x.to_le_bytes());
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn audioviz_frames(id: String, start: f64, step: f64, count: u32, size: u32) -> Result<tauri::ipc::Response, String> {
    let h = get(&id)?;
    let bytes = tokio::task::spawn_blocking(move || frames(&h, start, step, count as usize, size as usize)).await.map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(Serialize, Debug)]
pub struct RangeStats {
    frames: u64,
    /// per lane (mono, or left, right, mid, side)
    peak: Vec<f32>,
    rms: Vec<f32>,
    /// clipped places that start in the range
    clips: u64,
}

/// Exact peak/RMS for frames [start, end): whole blocks from the pyramid, the partial edges from the PCM file.
fn range_stats(h: &Handle, start: u64, end: u64) -> Result<RangeStats, String> {
    let s = lock(&h.sess);
    let end = end.min(s.durable).min(s.pyr.frames);
    let start = start.min(end);
    let total = s.pyr.frames;
    let (a, b) = (start.div_ceil(BLOCK) * BLOCK, if end == total { end } else { end / BLOCK * BLOCK });
    let mut agg = Agg::EMPTY;
    let mut edges: Vec<(u64, u64)> = Vec::new();
    if a < b {
        s.pyr.agg(a, b, &mut agg);
        edges.push((start, a));
        edges.push((b, end));
    } else {
        edges.push((start, end));
    }
    let (channels, lanes, pcm) = (s.channels, s.lanes, s.pcm.clone());
    let clips = s.clips.iter().filter(|c| c.start >= start && c.start < end).count() as u64;
    drop(s);
    let mut f: Option<File> = None;
    for (x, y) in edges {
        if x >= y {
            continue;
        }
        if f.is_none() {
            f = Some(open_pcm(&pcm)?);
        }
        let raw = read_raw(f.as_mut().unwrap(), channels, x as i64, (y - x) as usize, end).map_err(|e| e.to_string())?;
        for fr in raw.chunks_exact(channels) {
            let l = fr[0] as f32 / 32767.0;
            let r = if channels == 2 { fr[1] as f32 / 32767.0 } else { l };
            let (v, n) = lanes_of(l, r, channels);
            agg.add_frame(&v[..n]);
        }
    }
    let n = (end - start).max(1) as f64;
    Ok(RangeStats {
        frames: end - start,
        peak: (0..lanes).map(|l| if agg.is_empty() { 0.0 } else { agg.min[l].abs().max(agg.max[l].abs()) }).collect(),
        rms: (0..lanes).map(|l| (agg.sq[l] / n).sqrt() as f32).collect(),
        clips,
    })
}

#[tauri::command]
pub async fn audioviz_stats(id: String, start: u64, end: u64) -> Result<RangeStats, String> {
    let h = get(&id)?;
    tokio::task::spawn_blocking(move || range_stats(&h, start, end)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signal(n: usize) -> Vec<(f32, f32)> {
        // deterministic, exactly representable in 16 bits (k / 32767)
        let mut seed = 7u32;
        (0..n)
            .map(|_| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                let a = ((seed >> 8) % 65_535) as i32 - 32_767;
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                let b = ((seed >> 8) % 65_535) as i32 - 32_767;
                (a as f32 / 32767.0, b as f32 / 32767.0)
            })
            .collect()
    }

    fn session_from(sig: &[(f32, f32)], channels: usize, name: &str) -> Handle {
        let pcm = std::env::temp_dir().join(format!("kit-audioviz-test-{name}-{}.pcm", std::process::id()));
        let mut s = Session::new(channels, pcm.clone());
        let bytes: Vec<u8> = sig
            .iter()
            .flat_map(|&(l, r)| if channels == 2 { [l.to_le_bytes(), r.to_le_bytes()].concat() } else { l.to_le_bytes().to_vec() })
            .collect();
        let mut out = Vec::new();
        // feed in odd-sized chunks like the pipe would
        for chunk in bytes.chunks(4 * channels * 1000) {
            s.ingest(chunk, &mut out);
        }
        s.finish();
        s.durable = s.pyr.frames;
        s.done = true;
        std::fs::write(&pcm, out).unwrap();
        Handle { sess: Mutex::new(s), cancel: AtomicBool::new(false), child: Mutex::new(None) }
    }

    fn brute(sig: &[(f32, f32)], from: usize, to: usize) -> ([f32; 4], [f64; 4]) {
        let mut peak = [0f32; 4];
        let mut sq = [0f64; 4];
        for &(l, r) in &sig[from..to] {
            let (v, _) = lanes_of(l, r, 2);
            for k in 0..4 {
                peak[k] = peak[k].max(v[k].abs());
                sq[k] += (v[k] as f64).powi(2);
            }
        }
        (peak, sq)
    }

    #[test]
    fn pyramid_matches_brute_force() {
        let n = 50_000;
        let sig = signal(n);
        let mut p = Pyramid::new(4);
        for &(l, r) in &sig {
            p.push(&lanes_of(l, r, 2).0);
        }
        p.finish();
        assert!(p.levels.len() >= 4, "coarser levels were built");
        for &(from, to) in &[(0usize, n), (256, 256 * 40), (1024, 4096 * 3), (256 * 7, n), (0, 256)] {
            let mut a = Agg::EMPTY;
            p.agg(from as u64, to as u64, &mut a);
            let (peak, sq) = brute(&sig, from, to);
            for k in 0..4 {
                assert_eq!(a.min[k].abs().max(a.max[k].abs()), peak[k], "peak lane {k} {from}..{to}");
                assert!((a.sq[k] - sq[k]).abs() < 1e-2 * sq[k].max(1.0), "sumsq lane {k} {from}..{to}");
            }
        }
    }

    #[test]
    fn stats_are_exact_on_unaligned_ranges() {
        let n = 30_001;
        let sig = signal(n);
        let h = session_from(&sig, 2, "stats");
        for &(from, to) in &[(0usize, n), (13, 29_000), (300, 400), (5, 6), (1000, n)] {
            let st = range_stats(&h, from as u64, to as u64).unwrap();
            let (peak, sq) = brute(&sig, from, to);
            assert_eq!(st.frames, (to - from) as u64);
            for k in 0..4 {
                assert!((st.peak[k] - peak[k]).abs() < 1e-6, "peak lane {k} {from}..{to}: {} vs {}", st.peak[k], peak[k]);
                let rms = (sq[k] / (to - from) as f64).sqrt() as f32;
                assert!((st.rms[k] - rms).abs() < 1e-4, "rms lane {k} {from}..{to}");
            }
        }
        let _ = std::fs::remove_file(&lock(&h.sess).pcm);
    }

    #[test]
    fn sine_rms_and_peaks_from_session() {
        let n = 48_000;
        let sig: Vec<(f32, f32)> = (0..n).map(|i| ((i as f32 * 2.0 * std::f32::consts::PI * 1000.0 / 48_000.0).sin() * 0.5, 0.0)).collect();
        let h = session_from(&sig, 2, "sine");
        let st = range_stats(&h, 0, n as u64).unwrap();
        assert!((st.rms[0] - 0.5 / 2f32.sqrt()).abs() < 1e-3, "sine RMS = A/√2");
        assert!((st.rms[2] - 0.25 / 2f32.sqrt()).abs() < 1e-3, "mid of L-only = half");
        assert!((st.peak[3] - 0.25).abs() < 1e-3, "side peak");
        // waveform columns: zoomed out uses the pyramid, zoomed in reads raw frames; both see the same peaks
        let a = peaks(&h, 0.0, n as f64, 10, false).unwrap();
        let b = peaks(&h, 0.0, 1000.0, 1000, false).unwrap();
        let fa: Vec<f32> = a.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        let fb: Vec<f32> = b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        assert!((fa[1] - 0.5).abs() < 1e-3 && (fa[0] + 0.5).abs() < 1e-3, "column min/max");
        assert!(fa[5] < 0.0 || fa[5] == 0.0, "right lane is silent");
        assert!(fb.chunks_exact(6).all(|c| c[2] >= 0.0), "raw columns all have data");
        let _ = std::fs::remove_file(&lock(&h.sess).pcm);
    }

    #[test]
    fn clipping_runs_and_overs() {
        let s = [0.0, 0.5, 1.0, 1.0, 1.0, 0.2, 1.0, 1.0, 0.0, -1.0, -1.0, -1.0, -1.0, 0.3, 1.2, 0.0];
        let mut d = ClipDetector::default();
        let mut hits = Vec::new();
        for (i, &x) in s.iter().enumerate() {
            hits.extend(d.push(x, i as u64));
        }
        hits.extend(d.end());
        assert_eq!(hits, vec![(2, 3), (9, 4), (14, 1)]);
        let mut d = ClipDetector::default();
        assert!([0.9f32, 0.95, 0.99].iter().enumerate().all(|(i, &x)| d.push(x, i as u64).is_none()) && d.end().is_none());
    }

    #[test]
    fn session_records_clip_channels() {
        let mut sig = vec![(0.0f32, 0.0f32); 100];
        for x in &mut sig[10..15] {
            x.1 = 1.0;
        }
        sig[50].0 = -1.0; // a single full-scale sample is not clipping
        let h = session_from(&sig, 2, "clips");
        let s = lock(&h.sess);
        assert_eq!(s.clips, vec![Clip { start: 10, len: 5, ch: 1 }]);
        assert_eq!(s.clip_total, 1);
        let pcm = s.pcm.clone();
        drop(s);
        assert_eq!(range_stats(&h, 0, 10).unwrap().clips, 0);
        assert_eq!(range_stats(&h, 10, 11).unwrap().clips, 1);
        let _ = std::fs::remove_file(pcm);
    }

    #[test]
    fn raw_reads_zero_fill_outside() {
        let sig: Vec<(f32, f32)> = (0..10).map(|i| (i as f32 / 32767.0, -(i as f32) / 32767.0)).collect();
        let h = session_from(&sig, 2, "raw");
        let pcm = lock(&h.sess).pcm.clone();
        let mut f = File::open(&pcm).unwrap();
        let r = read_raw(&mut f, 2, -2, 5, 10).unwrap();
        assert_eq!(r, vec![0, 0, 0, 0, 0, 0, 1, -1, 2, -2]);
        let r = read_raw(&mut f, 2, 8, 4, 10).unwrap();
        assert_eq!(r, vec![8, -8, 9, -9, 0, 0, 0, 0]);
        // spectrogram frames: two windows of 512 centred on frames 0 and 5
        let fr = frames(&h, 0.0, 5.0, 2, 512).unwrap();
        let v: Vec<i16> = fr.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        assert_eq!(v.len(), 2 * 512 * 2);
        assert_eq!(&v[512..516], &[0, 0, 1, -1], "window 0 starts 256 frames before frame 0");
        assert_eq!(&v[1024 + 502..1024 + 506], &[0, 0, 1, -1], "window 1 is shifted by 5 frames");
        drop(f);
        let _ = std::fs::remove_file(pcm);
    }

    #[test]
    fn mono_has_one_lane() {
        let sig: Vec<(f32, f32)> = (0..1000).map(|i| (if i % 2 == 0 { 0.25 } else { -0.25 }, 0.0)).collect();
        let h = session_from(&sig, 1, "mono");
        let st = range_stats(&h, 0, 1000).unwrap();
        assert_eq!(st.peak.len(), 1);
        assert!((st.rms[0] - 0.25).abs() < 1e-4);
        let _ = std::fs::remove_file(&lock(&h.sess).pcm);
    }
    #[test]
    fn partial_decode_is_reported() {
        assert_eq!(decode_warning(0, 100, "x"), None);
        assert_eq!(decode_warning(1, 0, "x"), None, "no frames is a hard error elsewhere");
        let w = decode_warning(1, 100, "noise\n  Invalid data found \n\n").unwrap();
        assert!(w.contains("Invalid data found"));
        assert!(decode_warning(-1, 5, "").unwrap().contains("-1"));
    }

    #[cfg(windows)]
    #[test]
    fn own_process_is_alive_and_exited_one_is_not() {
        assert!(pid_alive(std::process::id()));
        let mut c = std::process::Command::new("cmd").args(["/C", "exit 0"]).spawn().unwrap();
        let pid = c.id();
        c.wait().unwrap();
        assert!(!pid_alive(pid));
    }

    #[test]
    fn pcm_limits() {
        assert_eq!(pcm_limit_error(1000, Some(MIN_FREE_BYTES)), None);
        assert_eq!(pcm_limit_error(1000, None), None);
        assert!(pcm_limit_error(MAX_PCM_BYTES + 1, None).unwrap().contains("too long"));
        assert!(pcm_limit_error(0, Some(MIN_FREE_BYTES - 1)).unwrap().contains("free disk space"));
    }

    #[test]
    fn pcm_names_carry_the_owner_pid() {
        let n = pcm_file_name(4242, "v1abc-2");
        assert_eq!(parse_pcm_name(&n), Some((Some(4242), "v1abc-2")));
        assert_eq!(parse_pcm_name("kit-audioviz-v1abc2.pcm"), Some((None, "v1abc2")));
        assert_eq!(parse_pcm_name("other.pcm"), None);
    }

    #[test]
    fn sweep_leaves_files_of_running_instances() {
        let dir = std::env::temp_dir().join(format!("kit-audioviz-sweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let own = 100;
        let mk = |name: String| {
            std::fs::write(dir.join(&name), b"x").unwrap();
            name
        };
        let mine_live = mk(pcm_file_name(own, "live"));
        let mine_dead = mk(pcm_file_name(own, "gone"));
        let other_running = mk(pcm_file_name(200, "a"));
        let other_dead = mk(pcm_file_name(300, "a"));
        let legacy_new = mk(format!("{PCM_PREFIX}vlegacy.pcm"));
        let unrelated = mk("notes.txt".to_string());
        let mut live = HashMap::new();
        live.insert(
            "live".to_string(),
            Arc::new(Handle { sess: Mutex::new(Session::new(2, dir.join(&mine_live))), cancel: AtomicBool::new(false), child: Mutex::new(None) }),
        );
        sweep_stale(&dir, &live, own, &|pid| pid == 200);
        let there = |n: &str| dir.join(n).exists();
        assert!(there(&mine_live));
        assert!(!there(&mine_dead));
        assert!(there(&other_running), "another running Kit instance's file must survive");
        assert!(!there(&other_dead));
        assert!(there(&legacy_new), "fresh files without a pid are left alone");
        assert!(there(&unrelated));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
