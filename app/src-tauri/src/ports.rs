//! Ports & Processes: which process owns which TCP/UDP endpoint (IP Helper tables, not netstat),
//! plus graceful close / terminate for a PID the user picked.

use serde::Serialize;
use std::future::Future;

#[derive(Serialize, Clone, Debug)]
pub struct PortRow {
    /// "TCP" | "TCPv6" | "UDP" | "UDPv6"
    pub proto: String,
    pub local_addr: String,
    pub local_port: u16,
    pub remote_addr: String,
    pub remote_port: u16,
    /// e.g. "LISTEN", "ESTABLISHED"; empty for UDP
    pub state: String,
    pub pid: u32,
    pub name: String,
    pub path: String,
    pub user: String,
    /// "ServiceName (Display name)" for services hosted in this PID
    pub services: Vec<String>,
}

/// Port fields in the IP Helper rows hold the port in network byte order in the low 16 bits.
pub(crate) fn port_from_dw(dw: u32) -> u16 {
    u16::from_be((dw & 0xffff) as u16)
}

/// IPv4 address fields are stored in network byte order, i.e. the in-memory bytes are a.b.c.d.
pub(crate) fn ipv4_from_dw(dw: u32) -> std::net::Ipv4Addr {
    std::net::Ipv4Addr::from(dw.to_ne_bytes())
}

pub(crate) fn ipv6_fmt(bytes: [u8; 16], scope: u32) -> String {
    let a = std::net::Ipv6Addr::from(bytes);
    if scope != 0 && a.segments()[0] & 0xffc0 == 0xfe80 {
        format!("{a}%{scope}")
    } else {
        a.to_string()
    }
}

/// MIB_TCP_STATE values (1..=12) → names.
pub(crate) fn tcp_state_name(s: i32) -> &'static str {
    #[cfg(windows)]
    {
        use windows::Win32::NetworkManagement::IpHelper::*;
        let m = [
            (MIB_TCP_STATE_CLOSED, "CLOSED"),
            (MIB_TCP_STATE_LISTEN, "LISTEN"),
            (MIB_TCP_STATE_SYN_SENT, "SYN_SENT"),
            (MIB_TCP_STATE_SYN_RCVD, "SYN_RECEIVED"),
            (MIB_TCP_STATE_ESTAB, "ESTABLISHED"),
            (MIB_TCP_STATE_FIN_WAIT1, "FIN_WAIT_1"),
            (MIB_TCP_STATE_FIN_WAIT2, "FIN_WAIT_2"),
            (MIB_TCP_STATE_CLOSE_WAIT, "CLOSE_WAIT"),
            (MIB_TCP_STATE_CLOSING, "CLOSING"),
            (MIB_TCP_STATE_LAST_ACK, "LAST_ACK"),
            (MIB_TCP_STATE_TIME_WAIT, "TIME_WAIT"),
            (MIB_TCP_STATE_DELETE_TCB, "DELETE_TCB"),
        ];
        for (k, v) in m {
            if k.0 == s {
                return v;
            }
        }
    }
    let _ = s;
    "UNKNOWN"
}

/// Names (lower-case, without .exe) of processes Kit never offers to kill. Mirrors src/lib/ports.ts.
pub(crate) const CRITICAL: &[&str] = &[
    "system", "idle", "system idle process", "svchost", "csrss", "lsass", "wininit", "winlogon", "services", "smss",
    "registry", "msmpeng", "dwm", "fontdrvhost", "memory compression", "secure system", "lsaiso",
];

pub(crate) fn is_critical(pid: u32, name: &str) -> bool {
    if pid == 0 || pid == 4 {
        return true;
    }
    let n = name.trim().to_ascii_lowercase();
    let n = n.strip_suffix(".exe").unwrap_or(&n);
    CRITICAL.contains(&n)
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::collections::HashMap;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::*;
    use windows::Win32::NetworkManagement::IpHelper::*;
    use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6};
    use windows::Win32::Security::*;
    use windows::Win32::System::Diagnostics::ToolHelp::*;
    use windows::Win32::System::Services::*;
    use windows::Win32::System::Threading::*;
    use windows::Win32::UI::WindowsAndMessaging::*;

    fn table(tcp: bool, af: u32) -> Result<Vec<u8>, String> {
        let mut size = 0u32;
        for _ in 0..5 {
            let mut buf = vec![0u8; size.max(4) as usize];
            let r = unsafe {
                if tcp {
                    GetExtendedTcpTable(Some(buf.as_mut_ptr() as _), &mut size, false, af, TCP_TABLE_OWNER_PID_ALL, 0)
                } else {
                    GetExtendedUdpTable(Some(buf.as_mut_ptr() as _), &mut size, false, af, UDP_TABLE_OWNER_PID, 0)
                }
            };
            if r == NO_ERROR.0 {
                return Ok(buf);
            }
            if r != ERROR_INSUFFICIENT_BUFFER.0 {
                return Err(format!("Windows could not list the network connections (error {r})"));
            }
            size += 1024;
        }
        Err("The connection list kept changing; try again".into())
    }

    unsafe fn rows<T: Copy>(buf: &[u8]) -> Vec<T> {
        // every MIB_*TABLE_OWNER_PID starts with dwNumEntries followed by the row array (aligned to 4)
        let n = *(buf.as_ptr() as *const u32) as usize;
        let p = buf.as_ptr().add(4) as *const T;
        (0..n).map(|i| std::ptr::read_unaligned(p.add(i))).collect()
    }

    pub fn endpoints() -> Result<Vec<PortRow>, String> {
        let mut out = Vec::new();
        let base = |proto: &str, la: String, lp, ra: String, rp, st: &str, pid| PortRow {
            proto: proto.into(),
            local_addr: la,
            local_port: lp,
            remote_addr: ra,
            remote_port: rp,
            state: st.into(),
            pid,
            name: String::new(),
            path: String::new(),
            user: String::new(),
            services: vec![],
        };
        unsafe {
            let b = table(true, AF_INET.0 as u32)?;
            for r in rows::<MIB_TCPROW_OWNER_PID>(&b) {
                let listen = r.dwState == MIB_TCP_STATE_LISTEN.0 as u32;
                out.push(base(
                    "TCP",
                    ipv4_from_dw(r.dwLocalAddr).to_string(),
                    port_from_dw(r.dwLocalPort),
                    ipv4_from_dw(r.dwRemoteAddr).to_string(),
                    if listen { 0 } else { port_from_dw(r.dwRemotePort) },
                    tcp_state_name(r.dwState as i32),
                    r.dwOwningPid,
                ));
            }
            let b = table(true, AF_INET6.0 as u32)?;
            for r in rows::<MIB_TCP6ROW_OWNER_PID>(&b) {
                let listen = r.dwState == MIB_TCP_STATE_LISTEN.0 as u32;
                out.push(base(
                    "TCPv6",
                    ipv6_fmt(r.ucLocalAddr, r.dwLocalScopeId),
                    port_from_dw(r.dwLocalPort),
                    ipv6_fmt(r.ucRemoteAddr, r.dwRemoteScopeId),
                    if listen { 0 } else { port_from_dw(r.dwRemotePort) },
                    tcp_state_name(r.dwState as i32),
                    r.dwOwningPid,
                ));
            }
            let b = table(false, AF_INET.0 as u32)?;
            for r in rows::<MIB_UDPROW_OWNER_PID>(&b) {
                out.push(base("UDP", ipv4_from_dw(r.dwLocalAddr).to_string(), port_from_dw(r.dwLocalPort), "*".into(), 0, "", r.dwOwningPid));
            }
            let b = table(false, AF_INET6.0 as u32)?;
            for r in rows::<MIB_UDP6ROW_OWNER_PID>(&b) {
                out.push(base("UDPv6", ipv6_fmt(r.ucLocalAddr, r.dwLocalScopeId), port_from_dw(r.dwLocalPort), "*".into(), 0, "", r.dwOwningPid));
            }
        }
        let names = process_names();
        let services = services_by_pid();
        let mut info: HashMap<u32, (String, String)> = HashMap::new();
        for r in &mut out {
            let (path, user) = info.entry(r.pid).or_insert_with(|| (image_path(r.pid), process_user(r.pid))).clone();
            r.name = match r.pid {
                0 => "System Idle Process".into(),
                4 => "System".into(),
                p => names.get(&p).cloned().unwrap_or_else(|| path.rsplit('\\').next().unwrap_or("").to_string()),
            };
            r.path = path;
            r.user = user;
            r.services = services.get(&r.pid).cloned().unwrap_or_default();
        }
        Ok(out)
    }

    fn process_names() -> HashMap<u32, String> {
        let mut m = HashMap::new();
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return m };
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut ok = Process32FirstW(snap, &mut e).is_ok();
            while ok {
                let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                m.insert(e.th32ProcessID, String::from_utf16_lossy(&e.szExeFile[..len]));
                ok = Process32NextW(snap, &mut e).is_ok();
            }
            let _ = CloseHandle(snap);
        }
        m
    }

    pub fn process_name(pid: u32) -> String {
        process_names().remove(&pid).unwrap_or_default()
    }

    pub fn image_path(pid: u32) -> String {
        if pid == 0 || pid == 4 {
            return String::new();
        }
        unsafe {
            let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let r = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
            let _ = CloseHandle(h);
            if r.is_ok() { String::from_utf16_lossy(&buf[..len as usize]) } else { String::new() }
        }
    }

    fn process_user(pid: u32) -> String {
        if pid == 0 || pid == 4 {
            return "SYSTEM".into();
        }
        unsafe {
            let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return "access denied".into() };
            let mut tok = HANDLE::default();
            let opened = OpenProcessToken(h, TOKEN_QUERY, &mut tok).is_ok();
            let _ = CloseHandle(h);
            if !opened {
                return "access denied".into();
            }
            let mut need = 0u32;
            let _ = GetTokenInformation(tok, TokenUser, None, 0, &mut need);
            let mut buf = vec![0u8; need.max(1) as usize];
            let got = GetTokenInformation(tok, TokenUser, Some(buf.as_mut_ptr() as _), need, &mut need).is_ok();
            let _ = CloseHandle(tok);
            if !got {
                return "—".into();
            }
            let tu = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut name = [0u16; 256];
            let mut dom = [0u16; 256];
            let (mut nl, mut dl) = (name.len() as u32, dom.len() as u32);
            let mut use_ = SID_NAME_USE::default();
            if LookupAccountSidW(PCWSTR::null(), tu.User.Sid, Some(PWSTR(name.as_mut_ptr())), &mut nl, Some(PWSTR(dom.as_mut_ptr())), &mut dl, &mut use_).is_err() {
                return "—".into();
            }
            let n = String::from_utf16_lossy(&name[..nl as usize]);
            let d = String::from_utf16_lossy(&dom[..dl as usize]);
            if d.is_empty() { n } else { format!("{d}\\{n}") }
        }
    }

    fn services_by_pid() -> HashMap<u32, Vec<String>> {
        let mut m: HashMap<u32, Vec<String>> = HashMap::new();
        unsafe {
            let Ok(scm) = OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_ENUMERATE_SERVICE) else { return m };
            let mut need = 0u32;
            let mut count = 0u32;
            let mut resume = 0u32;
            let _ = EnumServicesStatusExW(scm, SC_ENUM_PROCESS_INFO, SERVICE_WIN32, SERVICE_ACTIVE, None, &mut need, &mut count, Some(&mut resume), PCWSTR::null());
            let mut buf = vec![0u8; need as usize + 4096];
            resume = 0;
            if EnumServicesStatusExW(scm, SC_ENUM_PROCESS_INFO, SERVICE_WIN32, SERVICE_ACTIVE, Some(&mut buf), &mut need, &mut count, Some(&mut resume), PCWSTR::null()).is_ok() {
                let p = buf.as_ptr() as *const ENUM_SERVICE_STATUS_PROCESSW;
                for i in 0..count as usize {
                    let s = &*p.add(i);
                    let pid = s.ServiceStatusProcess.dwProcessId;
                    if pid == 0 {
                        continue;
                    }
                    let n = s.lpServiceName.to_string().unwrap_or_default();
                    let d = s.lpDisplayName.to_string().unwrap_or_default();
                    m.entry(pid).or_default().push(if d.is_empty() || d == n { n } else { format!("{n} ({d})") });
                }
            }
            let _ = CloseServiceHandle(scm);
        }
        m
    }

    pub fn alive(pid: u32) -> bool {
        unsafe {
            match OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
                Ok(h) => {
                    let w = WaitForSingleObject(h, 0);
                    let _ = CloseHandle(h);
                    w == WAIT_TIMEOUT
                }
                // the PID no longer exists → ERROR_INVALID_PARAMETER; anything else (access denied) = still there
                Err(e) => e.code() != ERROR_INVALID_PARAMETER.to_hresult(),
            }
        }
    }

    struct Ctx {
        pid: u32,
        n: u32,
    }
    unsafe extern "system" fn post_close(hwnd: HWND, lp: LPARAM) -> windows::core::BOOL {
        let ctx = &mut *(lp.0 as *mut Ctx);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == ctx.pid && GetWindow(hwnd, GW_OWNER).map(|o| o.is_invalid()).unwrap_or(true) {
            if PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok() {
                ctx.n += 1;
            }
        }
        windows::core::BOOL(1)
    }

    /// Posts WM_CLOSE to the process's top-level windows; returns how many got the message.
    pub fn close(pid: u32) -> u32 {
        let mut ctx = Ctx { pid, n: 0 };
        unsafe {
            let _ = EnumWindows(Some(post_close), LPARAM(&mut ctx as *mut Ctx as isize));
        }
        ctx.n
    }

    pub fn terminate(pid: u32) -> Result<(), String> {
        unsafe {
            let h = OpenProcess(PROCESS_TERMINATE, false, pid).map_err(|e| {
                if e.code() == ERROR_ACCESS_DENIED.to_hresult() { "access denied".to_string() } else { "The process is no longer running".to_string() }
            })?;
            let r = TerminateProcess(h, 1);
            let _ = CloseHandle(h);
            r.map_err(|e| if e.code() == ERROR_ACCESS_DENIED.to_hresult() { "access denied".to_string() } else { format!("Windows could not end the process: {}", e.message()) })
        }
    }
}

/// Decides whether `pid` may be closed or ended. `path_name` is the file name of the image path (empty when
/// it cannot be read, as for protected processes) and `snap_name` the process-list name. Fails closed: when
/// neither name is known the process cannot be judged. `expected` is the name the user saw; a different
/// process under the same PID (PID reuse) is refused.
fn check_target(pid: u32, path_name: &str, snap_name: &str, expected: Option<&str>, own_pid: u32) -> Result<(), String> {
    if pid == 0 || pid == 4 || is_critical(pid, path_name) || is_critical(pid, snap_name) {
        return Err("This is a Windows system process; ending it would crash or destabilise Windows".into());
    }
    let actual = if snap_name.trim().is_empty() { path_name } else { snap_name };
    if actual.trim().is_empty() {
        return Err("Kit could not identify this process, so it will not end it".into());
    }
    if pid == own_pid {
        return Err("That's Kit itself".into());
    }
    if let Some(e) = expected {
        if !e.trim().is_empty() && !e.trim().eq_ignore_ascii_case(actual.trim()) {
            return Err("That PID now belongs to a different process; refresh the list".into());
        }
    }
    Ok(())
}

fn guard(pid: u32, expected: Option<&str>) -> Result<(), String> {
    #[cfg(windows)]
    {
        let p = win::image_path(pid);
        let path_name = p.rsplit('\\').next().unwrap_or("");
        let snap = win::process_name(pid);
        check_target(pid, path_name, &snap, expected, std::process::id())?;
    }
    #[cfg(not(windows))]
    let _ = (pid, expected);
    Ok(())
}

fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> impl Future<Output = Result<T, String>> {
    async move { tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())? }
}

#[tauri::command]
pub async fn ports_list() -> Result<Vec<PortRow>, String> {
    #[cfg(windows)]
    return blocking(win::endpoints).await;
    #[cfg(not(windows))]
    Err("Windows only".into())
}

#[tauri::command]
pub async fn ports_alive(pid: u32) -> Result<bool, String> {
    #[cfg(windows)]
    return blocking(move || Ok(win::alive(pid))).await;
    #[cfg(not(windows))]
    Ok(false)
}

/// Graceful close: WM_CLOSE to every top-level window of `pid`. Returns the number of windows asked.
#[tauri::command]
pub async fn ports_close(pid: u32, name: Option<String>) -> Result<u32, String> {
    guard(pid, name.as_deref())?;
    #[cfg(windows)]
    return blocking(move || Ok(win::close(pid))).await;
    #[cfg(not(windows))]
    Ok(0)
}

/// Hard stop. Fails with exactly "access denied" when an elevated retry could help.
#[tauri::command]
pub async fn ports_terminate(pid: u32, name: Option<String>) -> Result<(), String> {
    guard(pid, name.as_deref())?;
    #[cfg(windows)]
    return blocking(move || win::terminate(pid)).await;
    #[cfg(not(windows))]
    Ok(())
}

/// Ends just this PID through an elevated `taskkill` (one UAC prompt). Err("cancelled") if declined.
#[tauri::command]
pub async fn ports_terminate_elevated(pid: u32, name: Option<String>) -> Result<(), String> {
    guard(pid, name.as_deref())?;
    blocking(move || {
        let code = crate::system::run_elevated("taskkill.exe", &format!("/PID {pid} /F"))?;
        if code == 0 { Ok(()) } else { Err(format!("taskkill could not end the process (exit code {code})")) }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_byte_order() {
        // port 3000 = 0x0BB8, stored big-endian in the low word → bytes B8 0B on little-endian reads as 0xB80B
        let dw = u32::from(u16::to_be(3000));
        assert_eq!(port_from_dw(dw), 3000);
        assert_eq!(port_from_dw(dw | 0xABCD_0000), 3000);
    }

    #[test]
    fn ipv4_order() {
        let dw = u32::from_ne_bytes([127, 0, 0, 1]);
        assert_eq!(ipv4_from_dw(dw).to_string(), "127.0.0.1");
    }

    #[test]
    fn ipv6_scope() {
        let mut b = [0u8; 16];
        b[15] = 1;
        assert_eq!(ipv6_fmt(b, 0), "::1");
        b[0] = 0xfe;
        b[1] = 0x80;
        assert_eq!(ipv6_fmt(b, 7), "fe80::1%7");
    }

    #[test]
    fn states() {
        assert_eq!(tcp_state_name(2), "LISTEN");
        assert_eq!(tcp_state_name(5), "ESTABLISHED");
        assert_eq!(tcp_state_name(11), "TIME_WAIT");
        assert_eq!(tcp_state_name(99), "UNKNOWN");
    }

    #[test]
    fn critical() {
        assert!(is_critical(4, "anything"));
        assert!(is_critical(0, ""));
        assert!(is_critical(1234, "svchost.exe"));
        assert!(is_critical(1234, "LSASS.EXE"));
        assert!(!is_critical(1234, "node.exe"));
    }

    /// AUD-032: an unreadable image path must not let a critical process through, and an unknown process
    /// is refused rather than passed; a recycled PID is refused.
    #[test]
    fn guard_fails_closed() {
        let me = 999_999;
        assert!(check_target(600, "", "csrss.exe", None, me).is_err(), "critical by process-list name");
        assert!(check_target(600, "", "", None, me).is_err(), "unknown process");
        assert!(check_target(600, "node.exe", "csrss.exe", None, me).is_err());
        assert!(check_target(me, "kit.exe", "kit.exe", None, me).is_err());
        assert!(check_target(600, "", "node.exe", Some("node.exe"), me).is_ok());
        assert!(check_target(600, "node.exe", "node.exe", Some("NODE.EXE"), me).is_ok());
        assert!(check_target(600, "node.exe", "node.exe", Some("notepad.exe"), me).is_err(), "PID reused");
        assert!(check_target(600, "node.exe", "", None, me).is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn lists_a_real_listener() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let rows = win::endpoints().unwrap();
        let me = rows.iter().find(|r| r.proto == "TCP" && r.local_port == port && r.state == "LISTEN").expect("own listener listed");
        assert_eq!(me.pid, std::process::id());
        assert_eq!(me.local_addr, "127.0.0.1");
        assert!(me.path.to_ascii_lowercase().ends_with(".exe"));
        assert!(win::alive(me.pid));
    }
}
