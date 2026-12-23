//! Small file utilities: read a file's first bytes (type detection), split a file into parts and
//! join parts back together (streaming, so multi-GB files never sit in memory).

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;

#[tauri::command(async)]
pub fn read_head(path: String, len: usize) -> Result<tauri::ipc::Response, String> {
    let mut f = File::open(&path).map_err(|e| format!("{path}: {e}"))?;
    let mut buf = vec![0u8; len.min(1 << 20)];
    let mut n = 0;
    while n < buf.len() {
        match f.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) => return Err(e.to_string()),
        }
    }
    buf.truncate(n);
    Ok(tauri::ipc::Response::new(buf))
}

/// Split `path` into `<out_dir>/<name>.001, .002, …` of `part_size` bytes (7-Zip/HJSplit compatible).
#[tauri::command]
pub async fn split_file(path: String, out_dir: String, part_size: u64) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || {
        if part_size < 1024 {
            return Err("Part size must be at least 1 KB.".to_string());
        }
        let name = Path::new(&path).file_name().ok_or("bad path")?.to_string_lossy().to_string();
        let total = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
        let parts = total.div_ceil(part_size).max(1);
        if parts > 9999 {
            return Err(format!("That would make {parts} parts. Choose a bigger part size."));
        }
        std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
        let digits = if parts > 999 { 4 } else { 3 };
        let mut r = BufReader::with_capacity(1 << 20, File::open(&path).map_err(|e| e.to_string())?);
        let mut out = vec![];
        let mut buf = vec![0u8; 1 << 20];
        for i in 1..=parts {
            let p = Path::new(&out_dir).join(format!("{name}.{i:0digits$}"));
            let mut w = BufWriter::with_capacity(1 << 20, File::create(&p).map_err(|e| e.to_string())?);
            let mut left = part_size;
            while left > 0 {
                let want = (left as usize).min(buf.len());
                let k = r.read(&mut buf[..want]).map_err(|e| e.to_string())?;
                if k == 0 {
                    break;
                }
                w.write_all(&buf[..k]).map_err(|e| e.to_string())?;
                left -= k as u64;
            }
            w.flush().map_err(|e| e.to_string())?;
            out.push(p.to_string_lossy().to_string());
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Concatenate `parts` (in the given order) into `out`.
#[tauri::command]
pub async fn join_files(parts: Vec<String>, out: String) -> Result<u64, String> {
    tokio::task::spawn_blocking(move || {
        let mut w = BufWriter::with_capacity(1 << 20, File::create(&out).map_err(|e| e.to_string())?);
        let mut total = 0u64;
        for p in &parts {
            let mut r = File::open(p).map_err(|e| format!("{p}: {e}"))?;
            total += std::io::copy(&mut r, &mut w).map_err(|e| e.to_string())?;
        }
        w.flush().map_err(|e| e.to_string())?;
        Ok(total)
    })
    .await
    .map_err(|e| e.to_string())?
}
