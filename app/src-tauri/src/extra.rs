//! Small file utilities: read a file's first bytes (type detection), split a file into parts and
//! join parts back together (streaming, so multi-GB files never sit in memory).

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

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
/// Never replaces files: if any part name is already taken nothing is written.
#[tauri::command]
pub async fn split_file(path: String, out_dir: String, part_size: u64) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || split_sync(&path, &out_dir, part_size))
        .await
        .map_err(|e| e.to_string())?
}

fn split_sync(path: &str, out_dir: &str, part_size: u64) -> Result<Vec<String>, String> {
    if part_size < 1024 {
        return Err("Part size must be at least 1 KB.".to_string());
    }
    let name = Path::new(path).file_name().ok_or("bad path")?.to_string_lossy().to_string();
    let total = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    let parts = total.div_ceil(part_size).max(1);
    if parts > 9999 {
        return Err(format!("That would make {parts} parts. Choose a bigger part size."));
    }
    let digits = if parts > 999 { 4 } else { 3 };
    let targets: Vec<_> = (1..=parts).map(|i| Path::new(out_dir).join(format!("{name}.{i:0digits$}"))).collect();
    if let Some(taken) = targets.iter().find(|t| t.exists()) {
        return Err(format!("{} already exists. Choose an empty folder so earlier parts are not replaced.", taken.display()));
    }
    std::fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let mut r = BufReader::with_capacity(1 << 20, File::open(path).map_err(|e| e.to_string())?);
    let mut made: Vec<PathBuf> = vec![];
    let result = (|| {
        let mut buf = vec![0u8; 1 << 20];
        for p in &targets {
            let tmp = crate::fsops::tmp_for(p);
            let mut w = BufWriter::with_capacity(1 << 20, File::create(&tmp).map_err(|e| e.to_string())?);
            let mut left = part_size;
            let step = (|| {
                while left > 0 {
                    let want = (left as usize).min(buf.len());
                    let k = r.read(&mut buf[..want]).map_err(|e| e.to_string())?;
                    if k == 0 {
                        break;
                    }
                    w.write_all(&buf[..k]).map_err(|e| e.to_string())?;
                    left -= k as u64;
                }
                w.flush().map_err(|e| e.to_string())
            })();
            drop(w);
            if let Err(e) = step {
                let _ = std::fs::remove_file(&tmp);
                return Err(e);
            }
            crate::fsops::commit(&tmp, p)?;
            made.push(p.clone());
        }
        Ok(())
    })();
    if let Err(e) = result {
        for p in &made {
            let _ = std::fs::remove_file(p);
        }
        return Err(e);
    }
    Ok(targets.iter().map(|p| p.to_string_lossy().to_string()).collect())
}

/// Concatenate `parts` (in the given order) into `out`. Every part is opened before anything is written,
/// and the result appears under its name only when it is complete.
#[tauri::command]
pub async fn join_files(parts: Vec<String>, out: String) -> Result<u64, String> {
    tokio::task::spawn_blocking(move || join_sync(&parts, &out))
        .await
        .map_err(|e| e.to_string())?
}

fn join_sync(parts: &[String], out: &str) -> Result<u64, String> {
    let mut readers = Vec::with_capacity(parts.len());
    for p in parts {
        crate::fsops::reject_same(p, out)?;
        readers.push(File::open(p).map_err(|e| format!("{p}: {e}"))?);
    }
    let out_path = Path::new(out);
    let tmp = crate::fsops::tmp_for(out_path);
    let mut total = 0u64;
    let written = (|| {
        let mut w = BufWriter::with_capacity(1 << 20, File::create(&tmp).map_err(|e| format!("{out}: {e}"))?);
        for r in readers.iter_mut() {
            total += std::io::copy(r, &mut w).map_err(|e| e.to_string())?;
        }
        w.flush().map_err(|e| e.to_string())
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    crate::fsops::commit(&tmp, out_path)?;
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("kit-extra-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// AUD-021: a second split into the same folder must not replace the first run's parts.
    #[test]
    fn split_refuses_to_replace_earlier_parts() {
        let d = scratch("split");
        let src = d.join("big.bin");
        std::fs::write(&src, vec![7u8; 5000]).unwrap();
        let out = d.join("parts");
        let parts = split_sync(&src.to_string_lossy(), &out.to_string_lossy(), 2048).unwrap();
        assert_eq!(parts.len(), 3);
        let before = std::fs::read(&parts[0]).unwrap();
        let err = split_sync(&src.to_string_lossy(), &out.to_string_lossy(), 1024).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert_eq!(std::fs::read(&parts[0]).unwrap(), before);
        assert_eq!(std::fs::read_dir(&out).unwrap().count(), 3, "no temp files or extra parts");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// AUD-021: a missing part must not destroy an existing output file.
    #[test]
    fn join_with_a_missing_part_keeps_the_existing_output() {
        let d = scratch("join");
        let out = d.join("joined.bin");
        std::fs::write(&out, b"precious").unwrap();
        let a = d.join("a.001");
        std::fs::write(&a, b"aa").unwrap();
        let err = join_sync(&[a.to_string_lossy().to_string(), d.join("nope.002").to_string_lossy().to_string()], &out.to_string_lossy()).unwrap_err();
        assert!(err.contains("nope.002"), "{err}");
        assert_eq!(std::fs::read(&out).unwrap(), b"precious");
        // output equal to one of the parts is refused too
        assert!(join_sync(&[a.to_string_lossy().to_string()], &a.to_string_lossy()).is_err());
        assert_eq!(std::fs::read(&a).unwrap(), b"aa");
        // happy path
        let b = d.join("b.002");
        std::fs::write(&b, b"bb").unwrap();
        let n = join_sync(&[a.to_string_lossy().to_string(), b.to_string_lossy().to_string()], &d.join("ok.bin").to_string_lossy()).unwrap();
        assert_eq!(n, 4);
        assert_eq!(std::fs::read(d.join("ok.bin")).unwrap(), b"aabb");
        let _ = std::fs::remove_dir_all(&d);
    }
}
