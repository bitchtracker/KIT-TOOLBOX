//! `kit-mcp.exe`: what an MCP client (Claude Desktop, Cursor, VS Code, Hermes Agent, …) starts for the "stdio" transport.
//!
//! It does nothing but carry newline-delimited JSON-RPC between its stdin/stdout and the running Kit, over a named pipe that
//! only the current Windows user can open (`\\.\pipe\kit-mcp-<user SID>`). If Kit is not running it starts Kit minimised
//! (`kit.exe --background`, found next to this program or one folder up) and waits for it. If Kit runs but its MCP server is
//! off, every request is answered with an error that says where to switch it on, instead of silence.

use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, GetLastError, HANDLE, INVALID_HANDLE_VALUE, LocalFree, ERROR_IO_PENDING, ERROR_PIPE_BUSY};
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, OPEN_EXISTING};
use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Pipes::WaitNamedPipeW;
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows_sys::Win32::System::Threading::{CreateEventW, GetCurrentProcess, OpenMutexW, OpenProcessToken};
use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;

fn user_sid() -> Option<String> {
    unsafe {
        let mut tok: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok) == 0 {
            return None;
        }
        let mut len = 0u32;
        GetTokenInformation(tok, TokenUser, std::ptr::null_mut(), 0, &mut len);
        let mut buf = vec![0u8; len as usize];
        let ok = GetTokenInformation(tok, TokenUser, buf.as_mut_ptr() as *mut _, len, &mut len);
        CloseHandle(tok);
        if ok == 0 {
            return None;
        }
        let tu = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut s: *mut u16 = std::ptr::null_mut();
        if ConvertSidToStringSidW(tu.User.Sid, &mut s) == 0 {
            return None;
        }
        let mut n = 0;
        while *s.add(n) != 0 {
            n += 1;
        }
        let out = String::from_utf16_lossy(std::slice::from_raw_parts(s, n));
        LocalFree(s as *mut _);
        Some(out)
    }
}

fn kit_running() -> bool {
    let name: Vec<u16> = "Local\\Kit.Running\0".encode_utf16().collect();
    unsafe {
        let h = OpenMutexW(SYNCHRONIZE, 0, name.as_ptr());
        if h.is_null() {
            return false;
        }
        CloseHandle(h);
        true
    }
}

fn start_kit() {
    let Ok(me) = std::env::current_exe() else { return };
    let Some(dir) = me.parent() else { return };
    for cand in [dir.join("kit.exe"), dir.parent().map(|p| p.join("kit.exe")).unwrap_or_default()] {
        if cand.is_file() {
            let _ = std::process::Command::new(cand).arg("--background").spawn();
            return;
        }
    }
}

type Out = std::sync::Arc<std::sync::Mutex<std::io::Stdout>>;

fn say(out: &Out, line: &str) {
    let mut o = out.lock().unwrap();
    let _ = writeln!(o, "{line}");
    let _ = o.flush();
}

/// One end of the pipe, opened for overlapped I/O: a synchronous handle would make a blocked read hold up every write on
/// the same handle (Windows serialises them), and the client's requests must go through while we wait for an answer.
struct Pipe(HANDLE);
unsafe impl Send for Pipe {}
unsafe impl Sync for Pipe {}

impl Pipe {
    fn open(name: &str) -> Option<Pipe> {
        let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        unsafe {
            let h = CreateFileW(wide.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, std::ptr::null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED, std::ptr::null_mut());
            if h == INVALID_HANDLE_VALUE {
                if GetLastError() == ERROR_PIPE_BUSY {
                    WaitNamedPipeW(wide.as_ptr(), 200);
                }
                return None;
            }
            Some(Pipe(h))
        }
    }

    /// Run one overlapped call to the end. `Err` = the pipe is gone.
    fn wait(&self, started: bool, ov: &mut OVERLAPPED) -> Result<u32, ()> {
        let mut n = 0u32;
        unsafe {
            if !started && GetLastError() != ERROR_IO_PENDING {
                return Err(());
            }
            if GetOverlappedResult(self.0, ov, &mut n, 1) == 0 {
                return Err(());
            }
        }
        Ok(n)
    }

    fn read(&self, buf: &mut [u8]) -> Result<usize, ()> {
        unsafe {
            let mut ov: OVERLAPPED = std::mem::zeroed();
            ov.hEvent = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
            let started = ReadFile(self.0, buf.as_mut_ptr() as *mut _, buf.len() as u32, std::ptr::null_mut(), &mut ov) != 0;
            let r = self.wait(started, &mut ov);
            CloseHandle(ov.hEvent);
            r.map(|n| n as usize)
        }
    }

    fn write_all(&self, mut data: &[u8]) -> Result<(), ()> {
        while !data.is_empty() {
            unsafe {
                let mut ov: OVERLAPPED = std::mem::zeroed();
                ov.hEvent = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
                let started = WriteFile(self.0, data.as_ptr() as *const _, data.len() as u32, std::ptr::null_mut(), &mut ov) != 0;
                let r = self.wait(started, &mut ov);
                CloseHandle(ov.hEvent);
                data = &data[r? as usize..];
            }
        }
        Ok(())
    }
}

fn connect(name: &str, wait: Duration) -> Option<Pipe> {
    let end = Instant::now() + wait;
    loop {
        if let Some(p) = Pipe::open(name) {
            return Some(p);
        }
        if Instant::now() >= end {
            return None;
        }
        thread::sleep(Duration::from_millis(250));
    }
}

/// Start copying what Kit sends to stdout (one JSON message per line). When Kit closes the pipe (MCP switched off, Kit
/// ended) the program ends, and the client starts it again when it needs it.
fn attach(p: Pipe, out: &Out) -> std::sync::Arc<Pipe> {
    let p = std::sync::Arc::new(p);
    let (rd, out) = (p.clone(), out.clone());
    thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        let mut line: Vec<u8> = Vec::new();
        while let Ok(n) = rd.read(&mut buf) {
            if n == 0 {
                break;
            }
            line.extend_from_slice(&buf[..n]);
            while let Some(i) = line.iter().position(|&b| b == b'\n') {
                let l: Vec<u8> = line.drain(..=i).collect();
                say(&out, String::from_utf8_lossy(&l).trim_end());
            }
        }
        std::process::exit(0);
    });
    p
}

const OFF: &str = "Kit's MCP server is not available. Open Kit, go to Settings → MCP server and switch it on (Kit must be running).";

fn main() {
    let Some(sid) = user_sid() else {
        eprintln!("kit-mcp: could not read the Windows user.");
        std::process::exit(1);
    };
    let name = format!(r"\\.\pipe\kit-mcp-{sid}");
    let (tx, rx) = mpsc::channel::<String>();
    thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            match line {
                Ok(l) if !l.trim().is_empty() => {
                    if tx.send(l).is_err() {
                        break;
                    }
                }
                Ok(_) => {}
                Err(_) => break,
            }
        }
    });
    let out: Out = std::sync::Arc::new(std::sync::Mutex::new(std::io::stdout()));

    // first connection: start Kit if it is not running and give it time; if it runs but MCP is off, do not wait long
    let first = Pipe::open(&name).or_else(|| {
        let wait = if kit_running() {
            Duration::from_secs(8)
        } else {
            start_kit();
            Duration::from_secs(45)
        };
        connect(&name, wait)
    });
    let mut writer = first.map(|p| attach(p, &out));

    while let Ok(line) = rx.recv() {
        if writer.is_none() {
            // maybe the user switched MCP on in the meantime
            writer = Pipe::open(&name).map(|p| attach(p, &out));
        }
        match writer.as_ref() {
            Some(w) => {
                if w.write_all(format!("{line}\n").as_bytes()).is_err() {
                    break;
                }
            }
            None => {
                // not connected: a request gets an answer that says why, a notification is dropped
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                    if let (Some(_), Some(id)) = (v.get("method"), v.get("id")) {
                        say(&out, &serde_json::json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32603, "message": OFF } }).to_string());
                    }
                }
            }
        }
    }
}
