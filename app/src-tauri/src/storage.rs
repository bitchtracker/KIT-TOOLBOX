//! Storage Explorer (parallel folder scan), Disk Speed Test (unbuffered I/O) and drive/folder helpers.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

static CANCELS: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn cancels() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    &CANCELS
}

fn cancel_token(id: &str) -> Arc<AtomicBool> {
    let t = Arc::new(AtomicBool::new(false));
    cancels().lock().unwrap().insert(id.to_string(), t.clone());
    t
}

fn cancel_done(id: &str) {
    cancels().lock().unwrap().remove(id);
}

#[tauri::command]
pub fn storage_cancel(id: String) {
    if let Some(t) = cancels().lock().unwrap().get(&id) {
        t.store(true, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn disk_speed_cancel(id: String) {
    storage_cancel(id);
}

// ------------------------------------------------------------------ Storage Explorer

#[derive(Serialize, Clone)]
pub struct StorageNode {
    name: String,
    path: String,
    size: u64,
    dir: bool,
    /// stands for several entries that are not listed one by one ("N more items")
    other: bool,
    /// a folder whose contents are not part of this result (scan too large); its size is still right
    collapsed: bool,
    children: Vec<StorageNode>,
}

#[derive(Serialize, Clone)]
pub struct StorageResult {
    root: StorageNode,
    total_bytes: u64,
    file_count: u64,
    dir_count: u64,
    elapsed_ms: u64,
    cancelled: bool,
    errors: u64,
    /// the tree is cut off: some scanned entries are folded into "more items" nodes or hidden in collapsed folders
    truncated: bool,
    omitted_nodes: u64,
}

#[derive(Serialize, Clone)]
struct ScanProgress {
    scanned: u64,
    bytes: u64,
}

struct NodeRec {
    name: String,
    path: String,
    size: u64,
    dir: bool,
    parent: usize,
    children: Vec<usize>,
}

const MAX_RECORDS: usize = 2_000_000;

#[tauri::command]
pub async fn storage_scan(app: AppHandle, id: String, root: String, max_nodes: Option<usize>) -> Result<StorageResult, String> {
    let cancel = cancel_token(&id);
    let max_nodes = max_nodes.unwrap_or(60_000).clamp(100, 500_000);
    let r = tokio::task::spawn_blocking(move || scan_tree(&app, &root, cancel, max_nodes))
        .await
        .map_err(|e| e.to_string())?;
    cancel_done(&id);
    r
}

fn scan_tree(app: &AppHandle, root: &str, cancel: Arc<AtomicBool>, max_nodes: usize) -> Result<StorageResult, String> {
    let root_path = PathBuf::from(root);
    let meta = std::fs::metadata(&root_path).map_err(|e| format!("{root}: {e}"))?;
    if !meta.is_dir() {
        return Err(format!("{root} is not a folder"));
    }
    let root_name = root_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| root.to_string());
    let started = Instant::now();
    let nodes = Arc::new(Mutex::new(vec![NodeRec {
        name: root_name,
        path: root_path.to_string_lossy().to_string(),
        size: 0,
        dir: true,
        parent: usize::MAX,
        children: Vec::new(),
    }]));
    let queue: Arc<Mutex<VecDeque<usize>>> = Arc::new(Mutex::new(VecDeque::from([0usize])));
    let pending = AtomicUsize::new(1);
    let scanned = AtomicU64::new(0);
    let bytes = AtomicU64::new(0);
    let errors = AtomicU64::new(0);
    let files = AtomicU64::new(0);
    let dirs = AtomicU64::new(0);
    let last_emit = Mutex::new(Instant::now());
    let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);

    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| loop {
                if cancel.load(Ordering::SeqCst) {
                    break;
                }
                let idx = queue.lock().unwrap().pop_front();
                match idx {
                    Some(i) => {
                        process_dir(i, &nodes, &queue, &pending, &cancel, &scanned, &bytes, &files, &dirs, &errors, app, &last_emit);
                        if pending.fetch_sub(1, Ordering::SeqCst) == 1 {
                            break;
                        }
                    }
                    None => {
                        if pending.load(Ordering::SeqCst) == 0 {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(2));
                    }
                }
            });
        }
    });

    let cancelled = cancel.load(Ordering::SeqCst);
    let mut v = nodes.lock().unwrap();
    // Every parent was created before its children, so reverse order propagates sizes to the root.
    for i in (1..v.len()).rev() {
        let sz = v[i].size;
        let p = v[i].parent;
        v[p].size += sz;
    }
    let total_bytes = v[0].size;
    let (tree, omitted_nodes) = build_tree(&v, max_nodes);
    Ok(StorageResult {
        root: tree,
        total_bytes,
        file_count: files.load(Ordering::Relaxed),
        dir_count: dirs.load(Ordering::Relaxed),
        elapsed_ms: started.elapsed().as_millis() as u64,
        cancelled,
        errors: errors.load(Ordering::Relaxed),
        truncated: omitted_nodes > 0,
        omitted_nodes,
    })
}

#[allow(clippy::too_many_arguments)]
fn process_dir(
    idx: usize,
    nodes: &Mutex<Vec<NodeRec>>,
    queue: &Mutex<VecDeque<usize>>,
    pending: &AtomicUsize,
    cancel: &AtomicBool,
    scanned: &AtomicU64,
    bytes: &AtomicU64,
    files: &AtomicU64,
    dirs: &AtomicU64,
    errors: &AtomicU64,
    app: &AppHandle,
    last_emit: &Mutex<Instant>,
) {
    let path = match nodes.lock().unwrap().get(idx) {
        Some(n) => n.path.clone(),
        None => return,
    };
    let rd = match std::fs::read_dir(&path) {
        Ok(r) => r,
        Err(_) => {
            errors.fetch_add(1, Ordering::Relaxed);
            return;
        }
    };
    struct Entry {
        name: String,
        path: String,
        size: u64,
        dir: bool,
        descend: bool,
    }
    let mut entries: Vec<Entry> = Vec::new();
    for e in rd.flatten() {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        let name = e.file_name().to_string_lossy().to_string();
        let Ok(m) = e.metadata() else {
            errors.fetch_add(1, Ordering::Relaxed);
            continue;
        };
        let attrs = {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                m.file_attributes()
            }
            #[cfg(not(windows))]
            {
                0u32
            }
        };
        let dir = m.is_dir();
        // Reparse points (junctions, symlinks) are not followed: they can loop or double-count.
        let reparse = attrs & 0x400 != 0;
        let size = if dir { 0 } else { m.len() };
        entries.push(Entry {
            name,
            path: e.path().to_string_lossy().to_string(),
            size,
            dir,
            descend: dir && !reparse,
        });
    }
    let n = entries.len();
    let mut new_dirs: Vec<usize> = Vec::new();
    {
        let mut v = nodes.lock().unwrap();
        let base = v.len();
        if base + n > MAX_RECORDS {
            drop(v);
            errors.fetch_add(1, Ordering::Relaxed);
            return;
        }
        for e in entries {
            let child = v.len();
            v.push(NodeRec {
                name: e.name,
                path: e.path,
                size: e.size,
                dir: e.dir,
                parent: idx,
                children: Vec::new(),
            });
            if e.descend {
                new_dirs.push(child);
                dirs.fetch_add(1, Ordering::Relaxed);
            } else if e.dir {
                dirs.fetch_add(1, Ordering::Relaxed);
            } else {
                files.fetch_add(1, Ordering::Relaxed);
                bytes.fetch_add(e.size, Ordering::Relaxed);
                scanned.fetch_add(1, Ordering::Relaxed);
            }
        }
        v[idx].children.extend(base..base + n);
        if !new_dirs.is_empty() {
            pending.fetch_add(new_dirs.len(), Ordering::SeqCst);
        }
    }
    {
        let mut q = queue.lock().unwrap();
        for d in new_dirs {
            q.push_back(d);
        }
    }
    if let Ok(mut t) = last_emit.try_lock() {
        if t.elapsed() > Duration::from_millis(150) {
            *t = Instant::now();
            let _ = app.emit(
                "sys-storage",
                ScanProgress { scanned: scanned.load(Ordering::Relaxed), bytes: bytes.load(Ordering::Relaxed) },
            );
        }
    }
}

/// Children shown per folder; the rest of a huge folder is folded into one "more items" node.
const MAX_CHILDREN: usize = 5_000;
const MAX_DEPTH: usize = 128;

struct Slot {
    rec: usize,
    kids: Vec<usize>,
    /// everything a folder holds that is not listed individually (kept so the sizes add up)
    other: Option<StorageNode>,
    collapsed: bool,
}

/// Build the display tree breadth-first within a budget of `max_nodes` nodes (the root is free). A folder that is
/// expanded always shows all its children, or its biggest ones plus one "N more items" node with the rest of the
/// size; folders the budget does not reach keep their size but have no children (`collapsed`). So the children of
/// a node always add up to its size. Returns the tree and the number of scanned entries that are not shown.
fn build_tree(v: &[NodeRec], max_nodes: usize) -> (StorageNode, u64) {
    let mut slots = vec![Slot { rec: 0, kids: Vec::new(), other: None, collapsed: false }];
    let mut queue: VecDeque<(usize, usize)> = VecDeque::from([(0, 0)]);
    let mut budget = max_nodes;
    while let Some((s, depth)) = queue.pop_front() {
        let rec = slots[s].rec;
        if !v[rec].dir || v[rec].children.is_empty() {
            continue;
        }
        let limit = budget.min(MAX_CHILDREN);
        if depth >= MAX_DEPTH || limit == 0 {
            slots[s].collapsed = true;
            continue;
        }
        let mut ids: Vec<usize> = v[rec].children.clone();
        ids.sort_by(|a, b| v[*b].size.cmp(&v[*a].size).then_with(|| v[*a].name.cmp(&v[*b].name)));
        let take = if ids.len() <= limit { ids.len() } else { limit - 1 };
        budget -= take;
        if take < ids.len() {
            budget -= 1;
            let rest = &ids[take..];
            slots[s].other = Some(StorageNode {
                name: format!("{} more items", rest.len()),
                path: v[rec].path.clone(),
                size: rest.iter().map(|i| v[*i].size).sum(),
                dir: false,
                other: true,
                collapsed: false,
                children: Vec::new(),
            });
        }
        for &c in &ids[..take] {
            let k = slots.len();
            slots.push(Slot { rec: c, kids: Vec::new(), other: None, collapsed: false });
            slots[s].kids.push(k);
            queue.push_back((k, depth + 1));
        }
    }
    let shown = slots.len() as u64 - 1;
    let omitted = (v.len() as u64 - 1).saturating_sub(shown);
    // children always sit after their parent, so building back to front needs no recursion
    let mut built: Vec<Option<StorageNode>> = (0..slots.len()).map(|_| None).collect();
    for i in (0..slots.len()).rev() {
        let sl = std::mem::replace(&mut slots[i], Slot { rec: 0, kids: Vec::new(), other: None, collapsed: false });
        let r = &v[sl.rec];
        let mut children: Vec<StorageNode> = sl.kids.iter().filter_map(|k| built[*k].take()).collect();
        children.extend(sl.other);
        built[i] = Some(StorageNode { name: r.name.clone(), path: r.path.clone(), size: r.size, dir: r.dir, other: false, collapsed: sl.collapsed, children });
    }
    (built[0].take().unwrap(), omitted)
}

/// Total size of a folder (recursive, skips reparse points). Missing folders are 0.
#[tauri::command]
pub async fn dir_size(path: String) -> u64 {
    tokio::task::spawn_blocking(move || dir_size_sync(&path)).await.unwrap_or(0)
}

fn dir_size_sync(path: &str) -> u64 {
    fn sum(p: &Path) -> u64 {
        let Ok(rd) = std::fs::read_dir(p) else { return 0 };
        let mut total = 0u64;
        for e in rd.flatten() {
            let Ok(m) = e.metadata() else { continue };
            #[cfg(windows)]
            let reparse = {
                use std::os::windows::fs::MetadataExt;
                m.file_attributes() & 0x400 != 0
            };
            #[cfg(not(windows))]
            let reparse = false;
            if m.is_dir() {
                if !reparse {
                    total += sum(&e.path());
                }
            } else {
                total += m.len();
            }
        }
        total
    }
    sum(Path::new(path))
}

// ------------------------------------------------------------------ drives

#[derive(Serialize, Clone)]
pub struct DiskInfo {
    letter: String,
    root: String,
    label: String,
    fs: String,
    total: u64,
    free: u64,
    kind: String,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn drive_info(letter: u8) -> Option<DiskInfo> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetVolumeInformationW};
    let root = format!("{}:\\", letter as char);
    let w = wide(&root);
    let ty = unsafe { GetDriveTypeW(PCWSTR(w.as_ptr())) };
    let kind = match ty {
        2 => "removable",
        3 => "fixed",
        4 => "network",
        5 => "cdrom",
        6 => "ram",
        _ => return None,
    };
    let mut label = [0u16; 261];
    let mut fsname = [0u16; 32];
    let ok = unsafe { GetVolumeInformationW(PCWSTR(w.as_ptr()), Some(&mut label), None, None, None, Some(&mut fsname)) };
    if ok.is_err() && kind == "cdrom" {
        return None; // empty optical drive
    }
    let mut free = 0u64;
    let mut total = 0u64;
    let _ = unsafe { GetDiskFreeSpaceExW(PCWSTR(w.as_ptr()), None, Some(&mut total), Some(&mut free)) };
    let to_s = |b: &[u16]| String::from_utf16_lossy(b).trim_end_matches('\0').to_string();
    Some(DiskInfo {
        letter: (letter as char).to_string(),
        root,
        label: to_s(&label),
        fs: to_s(&fsname),
        total,
        free,
        kind: kind.to_string(),
    })
}

#[cfg(not(windows))]
fn drive_info(_letter: u8) -> Option<DiskInfo> {
    None
}

#[tauri::command]
pub async fn disk_list() -> Vec<DiskInfo> {
    // probing a disconnected network drive can take many seconds
    tokio::task::spawn_blocking(|| (b'A'..=b'Z').filter_map(drive_info).collect()).await.unwrap_or_default()
}

// ------------------------------------------------------------------ Disk Speed Test

#[derive(Serialize, Clone)]
pub struct DiskSpeedResult {
    dir: String,
    write_mb_s: f64,
    read_mb_s: f64,
    rand_write_iops: f64,
    rand_read_iops: f64,
    size_mb: u64,
    block_kb: u64,
    rand_kb: u64,
    cancelled: bool,
}

#[derive(Serialize, Clone)]
struct SpeedProgress {
    phase: String,
    frac: f64,
    mb_s: f64,
}

const NO_BUFFERING: u32 = 0x2000_0000;
const WRITE_THROUGH: u32 = 0x8000_0000;

struct AlignedBuf {
    ptr: *mut u8,
    len: usize,
}

impl AlignedBuf {
    fn new(len: usize) -> Result<Self, String> {
        #[cfg(windows)]
        {
            use windows::Win32::System::Memory::{VirtualAlloc, MEM_COMMIT, MEM_RESERVE, PAGE_READWRITE};
            let ptr = unsafe { VirtualAlloc(None, len, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE) } as *mut u8;
            if ptr.is_null() {
                return Err("could not allocate the test buffer".into());
            }
            Ok(Self { ptr, len })
        }
        #[cfg(not(windows))]
        {
            let _ = len;
            Err("only on Windows".into())
        }
    }
    fn slice(&mut self) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.ptr, self.len) }
    }
}

impl Drop for AlignedBuf {
    fn drop(&mut self) {
        #[cfg(windows)]
        unsafe {
            use windows::Win32::System::Memory::{VirtualFree, MEM_RELEASE};
            let _ = VirtualFree(self.ptr as *mut core::ffi::c_void, 0, MEM_RELEASE);
        }
    }
}

struct TempFile(PathBuf);
impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[derive(Deserialize, Default)]
pub struct DiskSpeedOpts {
    size_mb: Option<u64>,
    block_kb: Option<u64>,
    rand_ops: Option<u32>,
}

fn fill_pattern(buf: &mut [u8], seed: u64) {
    let mut s = seed | 1;
    for (i, b) in buf.iter_mut().enumerate() {
        if i % 8 == 0 {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
        }
        *b = (s >> ((i % 8) * 8)) as u8;
    }
}

#[tauri::command]
pub async fn disk_speed_test(
    app: AppHandle,
    id: String,
    dir: String,
    opts: Option<DiskSpeedOpts>,
) -> Result<DiskSpeedResult, String> {
    let cancel = cancel_token(&id);
    let opts = opts.unwrap_or_default();
    let r = tokio::task::spawn_blocking(move || run_disk_test(&app, &dir, &opts, cancel)).await.map_err(|e| e.to_string())?;
    cancel_done(&id);
    r
}

fn run_disk_test(app: &AppHandle, dir: &str, opts: &DiskSpeedOpts, cancel: Arc<AtomicBool>) -> Result<DiskSpeedResult, String> {
    #[cfg(not(windows))]
    {
        let _ = (app, dir, opts, cancel);
        return Err("only on Windows".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;

        let size_mb = opts.size_mb.unwrap_or(128).clamp(1, 4096);
        let block_kb = opts.block_kb.unwrap_or(1024).clamp(64, 8192);
        let rand_ops = opts.rand_ops.unwrap_or(2000).clamp(1, 200_000);
        let block_bytes = (block_kb as usize) * 1024;
        let size_bytes = (size_mb as usize) * 1024 * 1024;
        let blocks = size_bytes / block_bytes;
        if blocks == 0 {
            return Err("test size must be at least one block".into());
        }
        // The file is exactly blocks * block_bytes long; random offsets must stay inside it.
        let file_bytes = blocks * block_bytes;
        let base = Path::new(dir);
        if !base.is_dir() {
            return Err(format!("{dir} is not a folder"));
        }
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos() as u64;
        let file_path = base.join(format!("kit-diskspeed-{}-{stamp}.tmp", std::process::id()));
        let _temp = TempFile(file_path.clone());
        let mut buf = AlignedBuf::new(block_bytes)?;
        let data = buf.slice();
        fill_pattern(data, stamp as u64);
        let mut out = DiskSpeedResult {
            dir: dir.to_string(),
            write_mb_s: 0.0,
            read_mb_s: 0.0,
            rand_write_iops: 0.0,
            rand_read_iops: 0.0,
            size_mb,
            block_kb,
            rand_kb: 4,
            cancelled: false,
        };
        let mb = (blocks * block_bytes) as f64 / (1024.0 * 1024.0);
        let mut file = match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .custom_flags(NO_BUFFERING | WRITE_THROUGH)
            .open(&file_path)
        {
            Ok(f) => f,
            Err(e) => return Err(format!("{dir}: {e} (needs write access and a little free space)")),
        };

        // sequential write
        let t = Instant::now();
        for i in 0..blocks {
            if cancel.load(Ordering::SeqCst) {
                out.cancelled = true;
                break;
            }
            file.write_all(data).map_err(|e| format!("write failed: {e}"))?;
            if i % 16 == 0 {
                let secs = t.elapsed().as_secs_f64().max(1e-6);
                let done = (i + 1) as f64 * block_bytes as f64 / (1024.0 * 1024.0);
                let _ = app.emit("sys-diskspeed", SpeedProgress { phase: "write".into(), frac: (i + 1) as f64 / blocks as f64, mb_s: done / secs });
            }
        }
        let wsecs = t.elapsed().as_secs_f64().max(1e-6);
        out.write_mb_s = mb / wsecs;
        if out.cancelled {
            return Ok(out);
        }
        file.flush().ok();

        // sequential read
        file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        let t = Instant::now();
        for i in 0..blocks {
            if cancel.load(Ordering::SeqCst) {
                out.cancelled = true;
                break;
            }
            file.read_exact(data).map_err(|e| format!("read failed: {e}"))?;
            if i % 16 == 0 {
                let secs = t.elapsed().as_secs_f64().max(1e-6);
                let done = (i + 1) as f64 * block_bytes as f64 / (1024.0 * 1024.0);
                let _ = app.emit("sys-diskspeed", SpeedProgress { phase: "read".into(), frac: (i + 1) as f64 / blocks as f64, mb_s: done / secs });
            }
        }
        let rsecs = t.elapsed().as_secs_f64().max(1e-6);
        out.read_mb_s = mb / rsecs;
        if out.cancelled {
            return Ok(out);
        }

        // random 4K write + read
        const R: usize = 4096;
        let slots = file_bytes / R;
        let mut s: u64 = stamp | 1;
        let mut next = || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            (s % slots as u64) as u64 * R as u64
        };
        let t = Instant::now();
        for i in 0..rand_ops {
            if cancel.load(Ordering::SeqCst) {
                out.cancelled = true;
                break;
            }
            let off = next();
            file.seek(SeekFrom::Start(off)).map_err(|e| e.to_string())?;
            file.write_all(&data[..R]).map_err(|e| format!("random write failed: {e}"))?;
            if i % 64 == 0 {
                let secs = t.elapsed().as_secs_f64().max(1e-6);
                let _ = app.emit("sys-diskspeed", SpeedProgress { phase: "random write".into(), frac: i as f64 / rand_ops as f64, mb_s: (i + 1) as f64 / secs });
            }
        }
        let qw = t.elapsed().as_secs_f64().max(1e-6);
        out.rand_write_iops = rand_ops as f64 / qw;
        if out.cancelled {
            return Ok(out);
        }
        let mut s: u64 = stamp.wrapping_mul(31) | 1;
        let mut next = || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            (s % slots as u64) as u64 * R as u64
        };
        let t = Instant::now();
        for i in 0..rand_ops {
            if cancel.load(Ordering::SeqCst) {
                out.cancelled = true;
                break;
            }
            let off = next();
            file.seek(SeekFrom::Start(off)).map_err(|e| e.to_string())?;
            file.read_exact(&mut data[..R]).map_err(|e| format!("random read failed: {e}"))?;
            if i % 64 == 0 {
                let secs = t.elapsed().as_secs_f64().max(1e-6);
                let _ = app.emit("sys-diskspeed", SpeedProgress { phase: "random read".into(), frac: i as f64 / rand_ops as f64, mb_s: (i + 1) as f64 / secs });
            }
        }
        let qr = t.elapsed().as_secs_f64().max(1e-6);
        out.rand_read_iops = rand_ops as f64 / qr;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(name: &str, size: u64, dir: bool, parent: usize, children: Vec<usize>) -> NodeRec {
        NodeRec { name: name.into(), path: name.into(), size, dir, parent, children }
    }

    fn sample() -> Vec<NodeRec> {
        // root -> a(10) -> a1(4), a2(6); b file 8; c file 1
        vec![
            rec("r", 19, true, usize::MAX, vec![1, 2, 3]),
            rec("a", 10, true, 0, vec![4, 5]),
            rec("b", 8, false, 0, vec![]),
            rec("c", 1, false, 0, vec![]),
            rec("a1", 4, false, 1, vec![]),
            rec("a2", 6, false, 1, vec![]),
        ]
    }

    #[test]
    fn tree_sizes_and_order() {
        let (t, omitted) = build_tree(&sample(), 100);
        assert_eq!(omitted, 0);
        assert_eq!(t.children.len(), 3);
        assert_eq!(t.children[0].name, "a");
        assert_eq!(t.children[1].name, "b");
        assert_eq!(t.children[0].children.len(), 2);
    }

    /// AUD-010: a small budget must not drop siblings of the biggest folder; every level is complete first.
    #[test]
    fn small_budget_keeps_all_siblings_and_sizes_add_up() {
        let (t, omitted) = build_tree(&sample(), 3);
        assert_eq!(t.children.len(), 3, "all root children are shown before anything is expanded deeper");
        assert_eq!(t.children.iter().map(|c| c.size).sum::<u64>(), t.size);
        let a = &t.children[0];
        assert!(a.collapsed && a.children.is_empty() && a.size == 10, "the folder the budget did not reach keeps its size");
        assert_eq!(omitted, 2);
    }

    #[test]
    fn overflow_is_folded_into_a_more_items_node() {
        let v: Vec<NodeRec> = vec![
            rec("r", 30, true, usize::MAX, vec![1, 2, 3, 4]),
            rec("x1", 10, false, 0, vec![]),
            rec("x2", 9, false, 0, vec![]),
            rec("x3", 6, false, 0, vec![]),
            rec("x4", 5, false, 0, vec![]),
        ];
        let (t2, omitted2) = build_tree(&v, 3);
        assert_eq!(t2.children.len(), 3);
        assert_eq!(t2.children[0].name, "x1");
        assert_eq!(t2.children[1].name, "x2");
        let other = &t2.children[2];
        assert!(other.other && other.size == 11 && other.name == "2 more items");
        assert_eq!(t2.children.iter().map(|c| c.size).sum::<u64>(), 30);
        assert_eq!(omitted2, 2);
    }

    #[test]
    fn pattern_is_deterministic() {
        let mut a = [0u8; 64];
        let mut b = [0u8; 64];
        fill_pattern(&mut a, 42);
        fill_pattern(&mut b, 42);
        assert_eq!(a, b);
        fill_pattern(&mut b, 44);
        assert_ne!(a, b);
    }
}
