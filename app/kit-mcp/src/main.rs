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
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, OPEN_EXISTING, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT};
use windows_sys::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};
use windows_sys::Win32::System::Pipes::{GetNamedPipeServerProcessId, WaitNamedPipeW};
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{EqualSid, GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows_sys::Win32::System::Threading::{CreateEventW, GetCurrentProcess, OpenMutexW, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};
use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;

/// The TOKEN_USER of a token, in an 8-byte aligned buffer (the SID it holds points into that buffer).
fn token_user(tok: HANDLE) -> Option<Vec<u64>> {
    unsafe {
        let mut len = 0u32;
        GetTokenInformation(tok, TokenUser, std::ptr::null_mut(), 0, &mut len);
        let mut buf = vec![0u64; (len as usize).div_ceil(8).max(1)];
        if GetTokenInformation(tok, TokenUser, buf.as_mut_ptr() as *mut _, len, &mut len) == 0 {
            return None;
        }
        Some(buf)
    }
}

/// The TOKEN_USER of this process.
fn own_user() -> Option<Vec<u64>> {
    unsafe {
        let mut tok: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok) == 0 {
            return None;
        }
        let r = token_user(tok);
        CloseHandle(tok);
        r
    }
}

/// Does process `pid` run as the same Windows user as this program? Anything that cannot be checked counts as "no".
fn pid_is_current_user(pid: u32) -> bool {
    unsafe {
        let Some(mine) = own_user() else { return false };
        let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if p.is_null() {
            return false;
        }
        let mut tok: HANDLE = std::ptr::null_mut();
        let opened = OpenProcessToken(p, TOKEN_QUERY, &mut tok);
        CloseHandle(p);
        if opened == 0 {
            return false;
        }
        let theirs = token_user(tok);
        CloseHandle(tok);
        let Some(theirs) = theirs else { return false };
        let (a, b) = (&*(mine.as_ptr() as *const TOKEN_USER), &*(theirs.as_ptr() as *const TOKEN_USER));
        EqualSid(a.User.Sid, b.User.Sid) != 0
    }
}

fn user_sid() -> Option<String> {
    unsafe {
        let buf = own_user()?;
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
            // SECURITY_IDENTIFICATION: the server may learn who we are but cannot act as us (no impersonation)
            let h = CreateFileW(wide.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, std::ptr::null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, std::ptr::null_mut());
            if h == INVALID_HANDLE_VALUE {
                if GetLastError() == ERROR_PIPE_BUSY {
                    WaitNamedPipeW(wide.as_ptr(), 200);
                }
                return None;
            }
            // pipe names are global: only talk to a server that runs as this user (a squatter would see every request)
            let mut pid = 0u32;
            if GetNamedPipeServerProcessId(h, &mut pid) == 0 || !pid_is_current_user(pid) {
                CloseHandle(h);
                eprintln!("kit-mcp: the MCP pipe is served by a program of another Windows user, not by Kit. Not connecting.");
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

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::Pipes::{CreateNamedPipeW, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT};

    #[test]
    fn only_a_process_of_the_same_user_is_trusted() {
        assert!(pid_is_current_user(std::process::id()));
        // the System process (PID 4) cannot be opened by a normal user: unknown counts as untrusted
        assert!(!pid_is_current_user(4));
    }

    #[test]
    fn connects_to_a_pipe_served_by_the_same_user_with_identification_only() {
        let name = format!(r"\\.\pipe\kit-mcp-test-{}", std::process::id());
        let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
        let server = unsafe { CreateNamedPipeW(wide.as_ptr(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_TYPE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, 1, 4096, 4096, 0, std::ptr::null()) };
        assert!(server != INVALID_HANDLE_VALUE);
        let client = Pipe::open(&name);
        assert!(client.is_some(), "a pipe served by this very process (same user) must be accepted");
        drop(client);
        unsafe { CloseHandle(server) };
    }
}
