//! System Info Report (Phase 4C): read-only facts about this PC for support tickets.
//! WMI through COM (every section runs on its own MTA worker thread with a timeout, so a hung WMI provider
//! can't block the tool), plus Win32 APIs and the registry where they are faster or more accurate.
//! Nothing here changes system state. Formatting, privacy redaction and the report exports are pure TS
//! (src/lib/sysinfo.ts); this module returns raw values only.

use serde_json::Value;
use std::time::Duration;

/// Error text the UI recognises to offer "Restart as administrator" for just that section.
pub(crate) const NEEDS_ADMIN: &str = "needs administrator";

const SECTIONS: &[&str] = &["windows", "cpu", "gpu", "memory", "board", "tpm", "drives", "smart", "displays", "network", "runtimes"];

/// Debug-only hooks for UI tests: `hang_ms` delays the probe, `timeout_ms` shortens the section timeout.
/// Release builds ignore both.
#[derive(serde::Deserialize, Default)]
pub struct TestHook {
    hang_ms: Option<u64>,
    timeout_ms: Option<u64>,
}

fn default_timeout_ms(section: &str) -> u64 {
    match section {
        "smart" | "tpm" => 45_000,
        _ => 20_000,
    }
}

/// One section of the report as raw JSON. Sections are independent, so the UI asks for all of them at once
/// and shows each as soon as it arrives.
#[tauri::command]
pub async fn sysinfo_section(section: String, include_ips: Option<bool>, test: Option<TestHook>) -> Result<Value, String> {
    if !SECTIONS.contains(&section.as_str()) {
        return Err(format!("Unknown section: {section}"));
    }
    let test = test.unwrap_or_default();
    let (hang_ms, timeout_ms) = if cfg!(debug_assertions) {
        (test.hang_ms.unwrap_or(0), test.timeout_ms.unwrap_or_else(|| default_timeout_ms(&section)))
    } else {
        (0, default_timeout_ms(&section))
    };
    let ips = include_ips.unwrap_or(false);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let name = section.clone();
    std::thread::Builder::new()
        .name(format!("sysinfo-{section}"))
        .spawn(move || {
            if hang_ms > 0 {
                std::thread::sleep(Duration::from_millis(hang_ms));
            }
            let _ = tx.send(collect(&name, ips));
        })
        .map_err(|e| format!("Could not start the probe: {e}"))?;
    match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err("The probe stopped unexpectedly.".into()),
        Err(_) => Err(format!("Windows did not answer within {} seconds.", (timeout_ms / 1000).max(1))),
    }
}

#[cfg(windows)]
fn collect(section: &str, ips: bool) -> Result<Value, String> {
    let _com = win::Com::init();
    match section {
        "windows" => win::windows_info(),
        "cpu" => win::cpu(),
        "gpu" => win::gpu(),
        "memory" => win::memory(),
        "board" => win::board(),
        "tpm" => win::tpm(),
        "drives" => win::drives(),
        "smart" => win::smart(),
        "displays" => win::displays(),
        "network" => win::network(ips),
        "runtimes" => Ok(win::runtimes()),
        _ => Err(format!("Unknown section: {section}")),
    }
}

#[cfg(not(windows))]
fn collect(_section: &str, _ips: bool) -> Result<Value, String> {
    Err("System Info Report is only available on Windows.".into())
}

/// WMI CIM_DATETIME ("yyyymmddHHMMSS.mmmmmmsUUU", unused fields may be `*`) → ISO 8601
/// ("2024-01-15T08:30:00+01:00"; no offset when WMI gives none).
pub(crate) fn cim_to_iso(s: &str) -> Option<String> {
    let s = s.trim();
    let num = |a: usize, b: usize| -> Option<u32> {
        let p = s.get(a..b)?;
        if p.bytes().all(|c| c.is_ascii_digit()) { p.parse().ok() } else { None }
    };
    let (y, mo, d) = (num(0, 4)?, num(4, 6)?, num(6, 8)?);
    if y == 0 || !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
        return None;
    }
    let h = num(8, 10).unwrap_or(0);
    let mi = num(10, 12).unwrap_or(0);
    let se = num(12, 14).unwrap_or(0);
    if h > 23 || mi > 59 || se > 60 {
        return None;
    }
    let off = match (s.get(21..22), num(22, 25)) {
        (Some("+"), Some(m)) => Some(m as i32),
        (Some("-"), Some(m)) => Some(-(m as i32)),
        _ => None,
    };
    let date = format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{se:02}");
    Some(match off {
        Some(o) => {
            let sign = if o < 0 { '-' } else { '+' };
            let a = o.unsigned_abs();
            format!("{date}{sign}{:02}:{:02}", a / 60, a % 60)
        }
        None => date,
    })
}

#[cfg(windows)]
mod win {
    use super::{cim_to_iso, NEEDS_ADMIN};
    use crate::system::{is_elevated_sync, reg, wide};
    use serde_json::{json, Value};
    use std::collections::{BTreeSet, HashMap};
    use windows::core::{BSTR, HRESULT, PCWSTR, PWSTR};
    use windows::Win32::Foundation::E_ACCESSDENIED;
    use windows::Win32::System::Com::*;
    use windows::Win32::System::Ole::{SafeArrayGetElement, SafeArrayGetLBound, SafeArrayGetUBound};
    use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE as HKLM;
    use windows::Win32::System::Rpc::{RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE};
    use windows::Win32::System::Variant::*;
    use windows::Win32::System::Wmi::*;

    /// Per-thread COM (MTA); uninitialised on drop only if this thread initialised it.
    pub struct Com(bool);
    impl Com {
        pub fn init() -> Com {
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            Com(hr.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    static SECURITY: std::sync::Once = std::sync::Once::new();
    fn init_security() {
        // Process-wide and once only; RPC_E_TOO_LATE (COM security already set up by the app) is fine,
        // CoSetProxyBlanket below sets what WMI needs on our own proxy anyway.
        SECURITY.call_once(|| unsafe {
            let _ = CoInitializeSecurity(None, -1, None, None, RPC_C_AUTHN_LEVEL_DEFAULT, RPC_C_IMP_LEVEL_IMPERSONATE, None, EOAC_NONE, None);
        });
    }

    #[derive(Clone, Debug)]
    pub enum V {
        Null,
        S(String),
        I(i64),
        U(u64),
        B(bool),
        F(f64),
        A(Vec<V>),
    }
    impl V {
        pub fn s(&self) -> Option<String> {
            match self {
                V::S(s) => {
                    let t = s.trim();
                    if t.is_empty() { None } else { Some(t.to_string()) }
                }
                V::I(i) => Some(i.to_string()),
                V::U(u) => Some(u.to_string()),
                V::F(f) => Some(f.to_string()),
                V::B(b) => Some(b.to_string()),
                _ => None,
            }
        }
        pub fn i(&self) -> Option<i64> {
            match self {
                V::I(i) => Some(*i),
                V::U(u) => i64::try_from(*u).ok(),
                V::S(s) => s.trim().parse().ok(),
                V::B(b) => Some(*b as i64),
                V::F(f) => Some(*f as i64),
                _ => None,
            }
        }
        pub fn u(&self) -> Option<u64> {
            match self {
                V::U(u) => Some(*u),
                V::I(i) => u64::try_from(*i).ok(),
                V::S(s) => s.trim().parse().ok(),
                V::F(f) if *f >= 0.0 => Some(*f as u64),
                _ => None,
            }
        }
        pub fn b(&self) -> Option<bool> {
            match self {
                V::B(b) => Some(*b),
                V::I(i) => Some(*i != 0),
                _ => None,
            }
        }
        pub fn strs(&self) -> Vec<String> {
            match self {
                V::A(v) => v.iter().filter_map(V::s).collect(),
                other => other.s().into_iter().collect(),
            }
        }
        /// uint16/uint8 arrays holding text (WmiMonitorID names).
        pub fn chars(&self) -> Option<String> {
            let V::A(v) = self else { return None };
            let s: String = v.iter().filter_map(V::i).take_while(|&c| c != 0).filter_map(|c| char::from_u32(c as u32)).collect();
            let t = s.trim();
            if t.is_empty() { None } else { Some(t.to_string()) }
        }
    }

    pub struct Row(HashMap<String, V>);
    impl Row {
        fn v(&self, k: &str) -> &V {
            self.0.get(k).unwrap_or(&V::Null)
        }
        pub fn s(&self, k: &str) -> Option<String> {
            self.v(k).s()
        }
        pub fn i(&self, k: &str) -> Option<i64> {
            self.v(k).i()
        }
        pub fn u(&self, k: &str) -> Option<u64> {
            self.v(k).u()
        }
        pub fn b(&self, k: &str) -> Option<bool> {
            self.v(k).b()
        }
        pub fn date(&self, k: &str) -> Option<String> {
            self.s(k).and_then(|s| cim_to_iso(&s))
        }
    }

    fn wmi_err(what: &str, e: &windows::core::Error) -> String {
        let c = e.code();
        if c == HRESULT(WBEM_E_ACCESS_DENIED.0) || c == E_ACCESSDENIED {
            NEEDS_ADMIN.into()
        } else if c == HRESULT(WBEM_E_INVALID_NAMESPACE.0) || c == HRESULT(WBEM_E_INVALID_CLASS.0) {
            "Not available on this version of Windows.".into()
        } else {
            format!("Windows Management (WMI) could not {what} (error {:#010x}).", c.0 as u32)
        }
    }

    /// Per-call wait for the next WMI row; a provider that stops answering ends the query with an error.
    const NEXT_TIMEOUT_MS: i32 = 10_000;

    pub struct Wmi(IWbemServices);
    impl Wmi {
        pub fn connect(namespace: &str) -> Result<Wmi, String> {
            init_security();
            unsafe {
                let loc: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER).map_err(|e| wmi_err("start", &e))?;
                let svc = loc
                    .ConnectServer(&BSTR::from(namespace), &BSTR::new(), &BSTR::new(), &BSTR::new(), WBEM_FLAG_CONNECT_USE_MAX_WAIT.0, &BSTR::new(), None)
                    .map_err(|e| wmi_err("connect", &e))?;
                CoSetProxyBlanket(&svc, RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE, PCWSTR::null(), RPC_C_AUTHN_LEVEL_CALL, RPC_C_IMP_LEVEL_IMPERSONATE, None, EOAC_NONE)
                    .map_err(|e| wmi_err("connect", &e))?;
                Ok(Wmi(svc))
            }
        }

        /// Runs a WQL query and reads the listed properties of every row.
        pub fn query(&self, wql: &str, props: &[&str]) -> Result<Vec<Row>, String> {
            unsafe {
                let en = self
                    .0
                    .ExecQuery(&BSTR::from("WQL"), &BSTR::from(wql), WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY, None)
                    .map_err(|e| wmi_err("run a query", &e))?;
                let mut rows = Vec::new();
                loop {
                    let mut objs: [Option<IWbemClassObject>; 1] = [None];
                    let mut n = 0u32;
                    let hr = en.Next(NEXT_TIMEOUT_MS, &mut objs, &mut n);
                    if hr == HRESULT(WBEM_S_TIMEDOUT.0) {
                        return Err("Windows Management (WMI) did not answer in time.".into());
                    }
                    if let Err(e) = hr.ok() {
                        return Err(wmi_err("read results", &e));
                    }
                    let Some(obj) = (if n == 0 { None } else { objs[0].take() }) else { break };
                    let mut row = HashMap::with_capacity(props.len());
                    for p in props {
                        row.insert((*p).to_string(), get_prop(&obj, p));
                    }
                    rows.push(Row(row));
                }
                Ok(rows)
            }
        }
    }

    unsafe fn get_prop(obj: &IWbemClassObject, name: &str) -> V {
        let w = wide(name);
        let mut var = VARIANT::default();
        if unsafe { obj.Get(PCWSTR(w.as_ptr()), 0, &mut var, None, None) }.is_err() {
            return V::Null;
        }
        let v = unsafe { from_variant(&var) };
        let _ = unsafe { VariantClear(&mut var) };
        v
    }

    unsafe fn from_variant(v: &VARIANT) -> V {
        unsafe {
            let inner = &v.Anonymous.Anonymous;
            let vt = inner.vt;
            let a = &inner.Anonymous;
            if vt.0 & VT_ARRAY.0 != 0 {
                return array(a.parray, VARENUM(vt.0 & !VT_ARRAY.0));
            }
            match vt {
                VT_BSTR => V::S(a.bstrVal.to_string()),
                VT_I1 => V::I(a.cVal as i8 as i64),
                VT_UI1 => V::I(a.bVal as i64),
                VT_I2 => V::I(a.iVal as i64),
                VT_UI2 => V::I(a.uiVal as i64),
                VT_I4 => V::I(a.lVal as i64),
                VT_UI4 => V::I(a.ulVal as i64),
                VT_I8 => V::I(a.llVal),
                VT_UI8 => V::U(a.ullVal),
                VT_BOOL => V::B(a.boolVal.0 != 0),
                VT_R4 => V::F(a.fltVal as f64),
                VT_R8 => V::F(a.dblVal),
                _ => V::Null,
            }
        }
    }

    unsafe fn array(psa: *mut SAFEARRAY, elem: VARENUM) -> V {
        if psa.is_null() {
            return V::Null;
        }
        let (Ok(lb), Ok(ub)) = (unsafe { SafeArrayGetLBound(psa, 1) }, unsafe { SafeArrayGetUBound(psa, 1) }) else { return V::Null };
        let mut out = Vec::new();
        for i in lb..=ub {
            let item = unsafe {
                match elem {
                    VT_BSTR => {
                        let mut b = BSTR::new();
                        SafeArrayGetElement(psa, &i, &mut b as *mut BSTR as *mut _).ok().map(|_| V::S(b.to_string()))
                    }
                    VT_I4 | VT_UI4 => {
                        let mut x = 0i32;
                        SafeArrayGetElement(psa, &i, &mut x as *mut i32 as *mut _).ok().map(|_| V::I(x as i64))
                    }
                    VT_I2 | VT_UI2 => {
                        let mut x = 0u16;
                        SafeArrayGetElement(psa, &i, &mut x as *mut u16 as *mut _).ok().map(|_| V::I(x as i64))
                    }
                    VT_UI1 | VT_I1 => {
                        let mut x = 0u8;
                        SafeArrayGetElement(psa, &i, &mut x as *mut u8 as *mut _).ok().map(|_| V::I(x as i64))
                    }
                    _ => None,
                }
            };
            out.extend(item);
        }
        V::A(out)
    }

    fn cimv2() -> Result<Wmi, String> {
        Wmi::connect(r"ROOT\CIMV2")
    }

    fn first(rows: Result<Vec<Row>, String>) -> Option<Row> {
        rows.ok().and_then(|r| r.into_iter().next())
    }

    fn reg_s(path: &str, name: &str) -> Option<String> {
        reg::get_string(HKLM, path, Some(name)).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
    }

    // ---------------------------------------------------------------- Windows

    fn computer_name() -> Option<String> {
        use windows::Win32::System::SystemInformation::{ComputerNamePhysicalDnsHostname, GetComputerNameExW};
        unsafe {
            let mut n = 0u32;
            let _ = GetComputerNameExW(ComputerNamePhysicalDnsHostname, None, &mut n);
            let mut buf = vec![0u16; n as usize + 1];
            let mut len = buf.len() as u32;
            GetComputerNameExW(ComputerNamePhysicalDnsHostname, Some(PWSTR(buf.as_mut_ptr())), &mut len).ok()?;
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        }
        .or_else(|| std::env::var("COMPUTERNAME").ok())
    }

    pub fn windows_info() -> Result<Value, String> {
        use windows::Win32::System::SystemInformation::GetTickCount64;
        const CV: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
        let wmi = cimv2();
        let os = wmi.as_ref().ok().and_then(|w| {
            first(w.query(
                "SELECT Caption, Version, BuildNumber, OSArchitecture, InstallDate, LastBootUpTime, SerialNumber FROM Win32_OperatingSystem",
                &["Caption", "Version", "BuildNumber", "OSArchitecture", "InstallDate", "LastBootUpTime", "SerialNumber"],
            ))
        });
        let cs = wmi
            .as_ref()
            .ok()
            .and_then(|w| first(w.query("SELECT Manufacturer, Model, SystemType FROM Win32_ComputerSystem", &["Manufacturer", "Model", "SystemType"])));
        let g = |k: &str| os.as_ref().and_then(|r| r.s(k));
        let install = reg::get_dword(HKLM, CV, Some("InstallDate"))
            .and_then(|secs| chrono::DateTime::from_timestamp(secs as i64, 0))
            .map(|d| d.to_rfc3339())
            .or_else(|| os.as_ref().and_then(|r| r.date("InstallDate")));
        Ok(json!({
            "caption": g("Caption").or_else(|| reg_s(CV, "ProductName")),
            "edition_id": reg_s(CV, "EditionID"),
            "display_version": reg_s(CV, "DisplayVersion").or_else(|| reg_s(CV, "ReleaseId")),
            "version": g("Version"),
            "build": reg_s(CV, "CurrentBuild").or_else(|| g("BuildNumber")),
            "ubr": reg::get_dword(HKLM, CV, Some("UBR")),
            "arch": g("OSArchitecture"),
            "install_date": install,
            "last_boot": os.as_ref().and_then(|r| r.date("LastBootUpTime")),
            "uptime_ms": unsafe { GetTickCount64() },
            "computer_name": computer_name(),
            "user_name": std::env::var("USERNAME").ok(),
            "product_id": g("SerialNumber"),
            "manufacturer": cs.as_ref().and_then(|r| r.s("Manufacturer")),
            "model": cs.as_ref().and_then(|r| r.s("Model")),
            "system_type": cs.as_ref().and_then(|r| r.s("SystemType")),
            "wmi_error": wmi.err(),
        }))
    }

    // ---------------------------------------------------------------- CPU

    pub fn cpu() -> Result<Value, String> {
        let props = [
            "Name",
            "Manufacturer",
            "NumberOfCores",
            "NumberOfLogicalProcessors",
            "MaxClockSpeed",
            "CurrentClockSpeed",
            "L2CacheSize",
            "L3CacheSize",
            "SocketDesignation",
            "VirtualizationFirmwareEnabled",
        ];
        let rows = cimv2()?.query(&format!("SELECT {} FROM Win32_Processor", props.join(", ")), &props)?;
        let list: Vec<Value> = rows
            .iter()
            .map(|r| {
                json!({
                    "name": r.s("Name"),
                    "manufacturer": r.s("Manufacturer"),
                    "cores": r.i("NumberOfCores"),
                    "threads": r.i("NumberOfLogicalProcessors"),
                    "base_mhz": r.i("MaxClockSpeed"),
                    "current_mhz": r.i("CurrentClockSpeed"),
                    "l2_kb": r.i("L2CacheSize"),
                    "l3_kb": r.i("L3CacheSize"),
                    "socket": r.s("SocketDesignation"),
                    "virtualization": r.b("VirtualizationFirmwareEnabled"),
                })
            })
            .collect();
        Ok(json!({ "processors": list }))
    }

    // ---------------------------------------------------------------- GPU

    const DISPLAY_CLASS: &str = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";

    /// Dedicated video memory from the driver's class key; Win32_VideoController.AdapterRAM is a uint32 and
    /// stops at 4 GB.
    fn gpu_vram(pnp: Option<&str>, name: Option<&str>) -> Option<u64> {
        let by_pnp = pnp
            .and_then(|p| reg_s(&format!(r"SYSTEM\CurrentControlSet\Enum\{p}"), "Driver"))
            .map(|d| format!(r"SYSTEM\CurrentControlSet\Control\Class\{d}"));
        let key = by_pnp.or_else(|| {
            let name = name?;
            reg::enum_subkeys(HKLM, DISPLAY_CLASS)
                .into_iter()
                .map(|k| format!(r"{DISPLAY_CLASS}\{k}"))
                .find(|k| reg_s(k, "DriverDesc").as_deref() == Some(name))
        })?;
        let read = |value: &str| -> Option<u64> {
            let (_, b) = reg::get_raw(HKLM, &key, Some(value))?;
            match b.len() {
                n if n >= 8 => Some(u64::from_le_bytes(b[..8].try_into().ok()?)),
                n if n >= 4 => Some(u32::from_le_bytes(b[..4].try_into().ok()?) as u64),
                _ => None,
            }
        };
        read("HardwareInformation.qwMemorySize").or_else(|| read("HardwareInformation.MemorySize")).filter(|&v| v > 0)
    }

    pub fn gpu() -> Result<Value, String> {
        let props = ["Name", "AdapterCompatibility", "DriverVersion", "DriverDate", "AdapterRAM", "PNPDeviceID", "VideoProcessor", "Status"];
        let rows = cimv2()?.query(&format!("SELECT {} FROM Win32_VideoController", props.join(", ")), &props)?;
        let list: Vec<Value> = rows
            .iter()
            .map(|r| {
                let name = r.s("Name");
                let pnp = r.s("PNPDeviceID");
                json!({
                    "name": name,
                    "vendor": r.s("AdapterCompatibility"),
                    "driver_version": r.s("DriverVersion"),
                    "driver_date": r.date("DriverDate"),
                    "vram": gpu_vram(pnp.as_deref(), name.as_deref()),
                    "adapter_ram": r.u("AdapterRAM"),
                    "processor": r.s("VideoProcessor"),
                })
            })
            .collect();
        Ok(json!({ "adapters": list }))
    }

    // ---------------------------------------------------------------- RAM

    pub fn memory() -> Result<Value, String> {
        use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut ms = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
        let have = unsafe { GlobalMemoryStatusEx(&mut ms) }.is_ok();
        let props = [
            "Capacity",
            "Speed",
            "ConfiguredClockSpeed",
            "BankLabel",
            "DeviceLocator",
            "Manufacturer",
            "PartNumber",
            "SerialNumber",
            "SMBIOSMemoryType",
            "FormFactor",
        ];
        let wmi = cimv2();
        let sticks = wmi.as_ref().map_err(|e| e.clone()).and_then(|w| w.query(&format!("SELECT {} FROM Win32_PhysicalMemory", props.join(", ")), &props));
        let arr = wmi.as_ref().ok().and_then(|w| {
            first(w.query("SELECT MemoryDevices, MaxCapacityEx FROM Win32_PhysicalMemoryArray WHERE Use = 3", &["MemoryDevices", "MaxCapacityEx"]))
        });
        let (list, err) = match sticks {
            Ok(rows) => (
                rows.iter()
                    .map(|r| {
                        json!({
                            "capacity": r.u("Capacity"),
                            "speed": r.i("Speed"),
                            "configured_speed": r.i("ConfiguredClockSpeed"),
                            "bank": r.s("BankLabel"),
                            "slot": r.s("DeviceLocator"),
                            "manufacturer": r.s("Manufacturer"),
                            "part_number": r.s("PartNumber"),
                            "serial": r.s("SerialNumber"),
                            "memory_type": r.i("SMBIOSMemoryType"),
                            "form_factor": r.i("FormFactor"),
                        })
                    })
                    .collect::<Vec<_>>(),
                None,
            ),
            Err(e) => (Vec::new(), Some(e)),
        };
        if !have && err.is_some() {
            return Err(err.unwrap_or_default());
        }
        Ok(json!({
            "total": have.then_some(ms.ullTotalPhys),
            "available": have.then_some(ms.ullAvailPhys),
            "load_percent": have.then_some(ms.dwMemoryLoad),
            "slots": arr.as_ref().and_then(|r| r.i("MemoryDevices")),
            "max_capacity_kb": arr.as_ref().and_then(|r| r.u("MaxCapacityEx")),
            "sticks": list,
            "sticks_error": err,
        }))
    }

    // ---------------------------------------------------------------- motherboard / BIOS / Secure Boot

    pub fn board() -> Result<Value, String> {
        use windows::Win32::System::SystemInformation::{FirmwareTypeBios, FirmwareTypeUefi, GetFirmwareType, FIRMWARE_TYPE};
        let wmi = cimv2();
        let bb = wmi.as_ref().ok().and_then(|w| {
            first(w.query("SELECT Manufacturer, Product, Version, SerialNumber FROM Win32_BaseBoard", &["Manufacturer", "Product", "Version", "SerialNumber"]))
        });
        let bios_props = ["Manufacturer", "SMBIOSBIOSVersion", "ReleaseDate", "SerialNumber", "SMBIOSMajorVersion", "SMBIOSMinorVersion"];
        let bios = wmi.as_ref().ok().and_then(|w| first(w.query(&format!("SELECT {} FROM Win32_BIOS", bios_props.join(", ")), &bios_props)));
        let mut ft = FIRMWARE_TYPE::default();
        let firmware = if unsafe { GetFirmwareType(&mut ft) }.is_ok() {
            if ft == FirmwareTypeUefi {
                Some("uefi")
            } else if ft == FirmwareTypeBios {
                Some("bios")
            } else {
                None
            }
        } else {
            None
        };
        // Missing key = firmware without Secure Boot support (or legacy BIOS boot).
        let secure_boot = reg::get_dword(HKLM, r"SYSTEM\CurrentControlSet\Control\SecureBoot\State", Some("UEFISecureBootEnabled")).map(|v| v != 0);
        let b = |k: &str| bb.as_ref().and_then(|r| r.s(k));
        let bi = |k: &str| bios.as_ref().and_then(|r| r.s(k));
        Ok(json!({
            "board_manufacturer": b("Manufacturer"),
            "board_product": b("Product"),
            "board_version": b("Version"),
            "board_serial": b("SerialNumber"),
            "bios_vendor": bi("Manufacturer"),
            "bios_version": bi("SMBIOSBIOSVersion"),
            "bios_date": bios.as_ref().and_then(|r| r.date("ReleaseDate")),
            "bios_serial": bi("SerialNumber"),
            "smbios": match (bios.as_ref().and_then(|r| r.i("SMBIOSMajorVersion")), bios.as_ref().and_then(|r| r.i("SMBIOSMinorVersion"))) {
                (Some(a), Some(b)) => Some(format!("{a}.{b}")),
                _ => None,
            },
            "firmware": firmware,
            "secure_boot": secure_boot,
            "wmi_error": wmi.err(),
        }))
    }

    // ---------------------------------------------------------------- TPM (slow)

    pub fn tpm() -> Result<Value, String> {
        use windows::Win32::System::TpmBaseServices::{Tbsi_GetDeviceInfo, TBS_SUCCESS, TPM_DEVICE_INFO};
        let mut info = TPM_DEVICE_INFO::default();
        let r = unsafe { Tbsi_GetDeviceInfo(std::mem::size_of::<TPM_DEVICE_INFO>() as u32, &mut info as *mut _ as *mut _) };
        let tbs = (r == TBS_SUCCESS).then_some(info);
        let props = ["IsEnabled_InitialValue", "IsActivated_InitialValue", "IsOwned_InitialValue", "ManufacturerIdTxt", "ManufacturerVersion", "SpecVersion"];
        let details = Wmi::connect(r"ROOT\CIMV2\Security\MicrosoftTpm").and_then(|w| w.query(&format!("SELECT {} FROM Win32_Tpm", props.join(", ")), &props));
        let (row, err) = match details {
            Ok(rows) => match rows.into_iter().next() {
                Some(r) => (Some(r), None),
                None if !is_elevated_sync() && tbs.is_some() => (None, Some(NEEDS_ADMIN.to_string())),
                None => (None, None),
            },
            Err(e) => (None, Some(e)),
        };
        let d = |k: &str| row.as_ref().and_then(|r| r.s(k));
        let db = |k: &str| row.as_ref().and_then(|r| r.b(k));
        Ok(json!({
            "present": tbs.is_some() || row.is_some(),
            "version": tbs.map(|i| i.tpmVersion),
            "interface": tbs.map(|i| i.tpmInterfaceType),
            "enabled": db("IsEnabled_InitialValue"),
            "activated": db("IsActivated_InitialValue"),
            "owned": db("IsOwned_InitialValue"),
            "manufacturer": d("ManufacturerIdTxt"),
            "manufacturer_version": d("ManufacturerVersion"),
            "spec_version": d("SpecVersion"),
            "details_error": err,
        }))
    }

    // ---------------------------------------------------------------- drives

    fn storage() -> Result<Wmi, String> {
        Wmi::connect(r"ROOT\Microsoft\Windows\Storage")
    }

    fn volume(letter: char) -> Value {
        use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetVolumeInformationW};
        let root = wide(&format!("{letter}:\\"));
        let mut label = [0u16; 261];
        let mut fs = [0u16; 32];
        let ok = unsafe { GetVolumeInformationW(PCWSTR(root.as_ptr()), Some(&mut label), None, None, None, Some(&mut fs)) }.is_ok();
        let (mut free, mut total) = (0u64, 0u64);
        let sized = unsafe { GetDiskFreeSpaceExW(PCWSTR(root.as_ptr()), None, Some(&mut total), Some(&mut free)) }.is_ok();
        let text = |b: &[u16]| {
            let n = b.iter().position(|&c| c == 0).unwrap_or(b.len());
            String::from_utf16_lossy(&b[..n])
        };
        json!({
            "letter": letter.to_string(),
            "label": ok.then(|| text(&label)),
            "fs": ok.then(|| text(&fs)),
            "total": sized.then_some(total),
            "free": sized.then_some(free),
        })
    }

    pub fn drives() -> Result<Value, String> {
        let wmi = storage()?;
        let props = ["DeviceId", "FriendlyName", "Model", "MediaType", "BusType", "Size", "HealthStatus", "SerialNumber", "FirmwareVersion", "SpindleSpeed"];
        let disks = wmi.query(&format!("SELECT {} FROM MSFT_PhysicalDisk", props.join(", ")), &props)?;
        let parts = wmi.query("SELECT DiskNumber, DriveLetter FROM MSFT_Partition", &["DiskNumber", "DriveLetter"]).unwrap_or_default();
        let mut letters: HashMap<i64, Vec<char>> = HashMap::new();
        for p in &parts {
            let (Some(disk), Some(code)) = (p.i("DiskNumber"), p.i("DriveLetter")) else { continue };
            if let Some(c) = char::from_u32(code as u32).filter(|c| c.is_ascii_alphabetic()) {
                letters.entry(disk).or_default().push(c.to_ascii_uppercase());
            }
        }
        let mut list: Vec<(i64, Value)> = disks
            .iter()
            .map(|d| {
                let id = d.i("DeviceId").unwrap_or(-1);
                let mut ls = letters.get(&id).cloned().unwrap_or_default();
                ls.sort();
                ls.dedup();
                (
                    id,
                    json!({
                        "number": id,
                        "name": d.s("FriendlyName").or_else(|| d.s("Model")),
                        "model": d.s("Model"),
                        "media_type": d.i("MediaType"),
                        "bus_type": d.i("BusType"),
                        "size": d.u("Size"),
                        "health": d.i("HealthStatus"),
                        "serial": d.s("SerialNumber"),
                        "firmware": d.s("FirmwareVersion"),
                        "spindle_rpm": d.u("SpindleSpeed").filter(|&s| s > 0 && s < 100_000),
                        "volumes": ls.into_iter().map(volume).collect::<Vec<_>>(),
                    }),
                )
            })
            .collect();
        list.sort_by_key(|(id, _)| *id);
        Ok(json!({ "disks": list.into_iter().map(|(_, v)| v).collect::<Vec<_>>() }))
    }

    /// SMART-style reliability counters. Windows only hands them to administrators.
    pub fn smart() -> Result<Value, String> {
        let wmi = storage()?;
        let names: HashMap<i64, String> = wmi
            .query("SELECT DeviceId, FriendlyName FROM MSFT_PhysicalDisk", &["DeviceId", "FriendlyName"])
            .unwrap_or_default()
            .iter()
            .filter_map(|r| Some((r.i("DeviceId")?, r.s("FriendlyName")?)))
            .collect();
        let props = [
            "DeviceId",
            "Temperature",
            "TemperatureMax",
            "Wear",
            "ReadErrorsTotal",
            "WriteErrorsTotal",
            "PowerOnHours",
            "StartStopCycleCount",
        ];
        let rows = wmi.query(&format!("SELECT {} FROM MSFT_StorageReliabilityCounter", props.join(", ")), &props)?;
        let elevated = is_elevated_sync();
        let empty = rows.iter().all(|r| props[1..].iter().all(|p| matches!(r.v(p), V::Null)));
        if empty && !elevated {
            return Err(NEEDS_ADMIN.into());
        }
        let mut list: Vec<(i64, Value)> = rows
            .iter()
            .map(|r| {
                let id = r.i("DeviceId").unwrap_or(-1);
                (
                    id,
                    json!({
                        "number": id,
                        "name": names.get(&id),
                        "temperature": r.i("Temperature").filter(|&t| t > 0),
                        "temperature_max": r.i("TemperatureMax").filter(|&t| t > 0),
                        "wear": r.i("Wear"),
                        "read_errors": r.u("ReadErrorsTotal"),
                        "write_errors": r.u("WriteErrorsTotal"),
                        "power_on_hours": r.u("PowerOnHours"),
                        "start_stop": r.u("StartStopCycleCount"),
                    }),
                )
            })
            .collect();
        list.sort_by_key(|(id, _)| *id);
        Ok(json!({ "disks": list.into_iter().map(|(_, v)| v).collect::<Vec<_>>() }))
    }

    // ---------------------------------------------------------------- displays

    fn utf16z(b: &[u16]) -> String {
        let n = b.iter().position(|&c| c == 0).unwrap_or(b.len());
        String::from_utf16_lossy(&b[..n])
    }

    /// Hardware id ("AOC2702") from "MONITOR\AOC2702\{…}\0001" or "DISPLAY\AOC2702\5&…_0".
    fn monitor_hwid(id: &str) -> Option<String> {
        id.split('\\').nth(1).map(|s| s.to_ascii_uppercase()).filter(|s| !s.is_empty())
    }

    pub fn displays() -> Result<Value, String> {
        use windows::Win32::Graphics::Gdi::*;
        // Friendly monitor names (EDID) from WMI; best effort, EnumDisplayDevices only knows "Generic PnP Monitor".
        let friendly: HashMap<String, (Option<String>, Option<String>)> = Wmi::connect(r"ROOT\WMI")
            .and_then(|w| w.query("SELECT InstanceName, UserFriendlyName, ManufacturerName FROM WmiMonitorID", &["InstanceName", "UserFriendlyName", "ManufacturerName"]))
            .unwrap_or_default()
            .iter()
            .filter_map(|r| Some((monitor_hwid(&r.s("InstanceName")?)?, (r.v("UserFriendlyName").chars(), r.v("ManufacturerName").chars()))))
            .collect();
        let mut out = Vec::new();
        let mut i = 0u32;
        loop {
            let mut dd = DISPLAY_DEVICEW { cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
            if !unsafe { EnumDisplayDevicesW(PCWSTR::null(), i, &mut dd, 0) }.as_bool() {
                break;
            }
            i += 1;
            if dd.StateFlags.0 & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP.0 == 0 {
                continue;
            }
            let dev = PCWSTR(dd.DeviceName.as_ptr());
            let mut dm = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
            if !unsafe { EnumDisplaySettingsW(dev, ENUM_CURRENT_SETTINGS, &mut dm) }.as_bool() {
                continue;
            }
            let (w, h) = (dm.dmPelsWidth, dm.dmPelsHeight);
            // Highest refresh rate at the current resolution, and the largest resolution offered.
            let (mut max_hz, mut max_w, mut max_h) = (dm.dmDisplayFrequency, w, h);
            let mut k = 0u32;
            loop {
                let mut m = DEVMODEW { dmSize: std::mem::size_of::<DEVMODEW>() as u16, ..Default::default() };
                if !unsafe { EnumDisplaySettingsW(dev, ENUM_DISPLAY_SETTINGS_MODE(k), &mut m) }.as_bool() || k > 4000 {
                    break;
                }
                k += 1;
                if m.dmPelsWidth == w && m.dmPelsHeight == h {
                    max_hz = max_hz.max(m.dmDisplayFrequency);
                }
                if (m.dmPelsWidth as u64) * (m.dmPelsHeight as u64) > (max_w as u64) * (max_h as u64) {
                    (max_w, max_h) = (m.dmPelsWidth, m.dmPelsHeight);
                }
            }
            let mut mon = DISPLAY_DEVICEW { cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32, ..Default::default() };
            let has_mon = unsafe { EnumDisplayDevicesW(dev, 0, &mut mon, 0) }.as_bool();
            let mon_id = has_mon.then(|| utf16z(&mon.DeviceID));
            let fr = mon_id.as_deref().and_then(monitor_hwid).and_then(|h| friendly.get(&h).cloned());
            out.push(json!({
                "device": utf16z(&dd.DeviceName),
                "adapter": utf16z(&dd.DeviceString),
                "primary": dd.StateFlags.0 & DISPLAY_DEVICE_PRIMARY_DEVICE.0 != 0,
                "monitor": fr.as_ref().and_then(|f| f.0.clone()).or_else(|| has_mon.then(|| utf16z(&mon.DeviceString))),
                "monitor_maker": fr.and_then(|f| f.1),
                "width": w,
                "height": h,
                "refresh_hz": dm.dmDisplayFrequency,
                "max_refresh_hz": max_hz,
                "max_width": max_w,
                "max_height": max_h,
                "bits_per_pixel": dm.dmBitsPerPel,
            }));
        }
        Ok(json!({ "displays": out }))
    }

    // ---------------------------------------------------------------- network

    pub fn network(include_ips: bool) -> Result<Value, String> {
        let wmi = cimv2()?;
        let props = ["Index", "Name", "NetConnectionID", "MACAddress", "Speed", "NetConnectionStatus", "NetEnabled", "Manufacturer", "PNPDeviceID"];
        let rows = wmi.query(&format!("SELECT {} FROM Win32_NetworkAdapter WHERE PhysicalAdapter = TRUE", props.join(", ")), &props)?;
        let ips: HashMap<i64, (Vec<String>, Vec<String>)> = if include_ips {
            wmi.query("SELECT Index, IPAddress, DefaultIPGateway FROM Win32_NetworkAdapterConfiguration WHERE IPEnabled = TRUE", &["Index", "IPAddress", "DefaultIPGateway"])
                .unwrap_or_default()
                .iter()
                .filter_map(|r| Some((r.i("Index")?, (r.v("IPAddress").strs(), r.v("DefaultIPGateway").strs()))))
                .collect()
        } else {
            HashMap::new()
        };
        let list: Vec<Value> = rows
            .iter()
            // software adapters (VPN, Hyper-V switches…) enumerate under ROOT\
            .filter(|r| !r.s("PNPDeviceID").is_some_and(|p| p.to_ascii_uppercase().starts_with("ROOT\\")))
            .map(|r| {
                let ip = r.i("Index").and_then(|i| ips.get(&i));
                json!({
                    "name": r.s("Name"),
                    "connection": r.s("NetConnectionID"),
                    "mac": r.s("MACAddress"),
                    "speed": r.u("Speed"),
                    "status": r.i("NetConnectionStatus"),
                    "enabled": r.b("NetEnabled"),
                    "manufacturer": r.s("Manufacturer"),
                    "ips": ip.map(|x| x.0.clone()),
                    "gateways": ip.map(|x| x.1.clone()),
                })
            })
            .collect();
        Ok(json!({ "adapters": list, "ips_included": include_ips }))
    }

    // ---------------------------------------------------------------- runtimes (.NET / VC++)

    /// Names of all values of a key, whatever their type (the dotnet keys use DWORD values named by version).
    fn value_names(path: &str) -> Vec<String> {
        use windows::Win32::Foundation::ERROR_SUCCESS;
        use windows::Win32::System::Registry::{RegCloseKey, RegEnumValueW, RegOpenKeyExW, HKEY, KEY_READ};
        let mut out = Vec::new();
        let pw = wide(path);
        let mut h = HKEY::default();
        if unsafe { RegOpenKeyExW(HKLM, PCWSTR(pw.as_ptr()), Some(0), KEY_READ, &mut h) } != ERROR_SUCCESS {
            return out;
        }
        let mut idx = 0u32;
        loop {
            let mut name = [0u16; 512];
            let mut len = name.len() as u32;
            if unsafe { RegEnumValueW(h, idx, Some(PWSTR(name.as_mut_ptr())), &mut len, None, None, None, None) } != ERROR_SUCCESS {
                break;
            }
            idx += 1;
            out.push(String::from_utf16_lossy(&name[..len as usize]));
        }
        unsafe {
            let _ = RegCloseKey(h);
        }
        out
    }

    pub fn runtimes() -> Value {
        const NDP: &str = r"SOFTWARE\Microsoft\NET Framework Setup\NDP";
        let fw4_release = reg::get_dword(HKLM, &format!(r"{NDP}\v4\Full"), Some("Release"));
        let fw4_version = reg_s(&format!(r"{NDP}\v4\Full"), "Version");
        let fw35 = reg::get_dword(HKLM, &format!(r"{NDP}\v3.5"), Some("Install")) == Some(1);

        // .NET (Core / 5+): the installer registers shared frameworks in the 32-bit registry view, per architecture.
        let mut fx: BTreeSet<(String, String, String)> = BTreeSet::new();
        for base in [r"SOFTWARE\WOW6432Node\dotnet\Setup\InstalledVersions", r"SOFTWARE\dotnet\Setup\InstalledVersions"] {
            for arch in reg::enum_subkeys(HKLM, base) {
                let arch_key = format!(r"{base}\{arch}");
                for name in reg::enum_subkeys(HKLM, &format!(r"{arch_key}\sharedfx")) {
                    for ver in value_names(&format!(r"{arch_key}\sharedfx\{name}")) {
                        fx.insert((name.clone(), ver, arch.clone()));
                    }
                }
                // and the folders next to dotnet.exe, which also cover installs the registry missed
                if let Some(loc) = reg_s(&arch_key, "InstallLocation") {
                    if let Ok(names) = std::fs::read_dir(std::path::Path::new(&loc).join("shared")) {
                        for n in names.flatten().filter(|e| e.path().is_dir()) {
                            let fname = n.file_name().to_string_lossy().to_string();
                            if let Ok(vers) = std::fs::read_dir(n.path()) {
                                for v in vers.flatten().filter(|e| e.path().is_dir()) {
                                    fx.insert((fname.clone(), v.file_name().to_string_lossy().to_string(), arch.clone()));
                                }
                            }
                        }
                    }
                }
            }
        }
        let dotnet: Vec<Value> = fx.into_iter().map(|(name, version, arch)| json!({ "name": name, "version": version, "arch": arch })).collect();

        let mut vc: BTreeSet<(String, String)> = BTreeSet::new();
        for root in [r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"] {
            for k in reg::enum_subkeys(HKLM, root) {
                let key = format!(r"{root}\{k}");
                let Some(name) = reg_s(&key, "DisplayName") else { continue };
                if !name.contains("Microsoft Visual C++") || reg::get_dword(HKLM, &key, Some("SystemComponent")) == Some(1) {
                    continue;
                }
                vc.insert((name, reg_s(&key, "DisplayVersion").unwrap_or_default()));
            }
        }
        let vcpp: Vec<Value> = vc.into_iter().map(|(name, version)| json!({ "name": name, "version": version })).collect();
        json!({
            "framework4_release": fw4_release,
            "framework4_version": fw4_version,
            "framework35": fw35,
            "dotnet": dotnet,
            "vcpp": vcpp,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn wmi_returns_os_caption() {
            let _com = Com::init();
            let rows = cimv2().unwrap().query("SELECT Caption FROM Win32_OperatingSystem", &["Caption"]).unwrap();
            let caption = rows.first().and_then(|r| r.s("Caption")).unwrap_or_default();
            assert!(caption.contains("Windows"), "caption: {caption}");
        }

        #[test]
        fn monitor_hardware_ids_match() {
            assert_eq!(monitor_hwid(r"MONITOR\AOC2702\{4d36e96e-e325-11ce-bfc1-08002be10318}\0001").as_deref(), Some("AOC2702"));
            assert_eq!(monitor_hwid(r"DISPLAY\aoc2702\5&13dfb81&0&UID4357_0").as_deref(), Some("AOC2702"));
            assert_eq!(monitor_hwid("nothing"), None);
        }

        #[test]
        fn char_arrays_become_text() {
            let v = V::A("DELL U2720Q".chars().map(|c| V::I(c as i64)).chain([V::I(0), V::I(0)]).collect());
            assert_eq!(v.chars().as_deref(), Some("DELL U2720Q"));
            assert_eq!(V::A(vec![V::I(0)]).chars(), None);
        }

        #[test]
        fn wmi_values_convert() {
            assert_eq!(V::S(" 17179869184 ".into()).u(), Some(17179869184));
            assert_eq!(V::I(-1).u(), None);
            assert_eq!(V::S("   ".into()).s(), None);
            assert_eq!(V::A(vec![V::S("10.0.0.2".into()), V::Null]).strs(), vec!["10.0.0.2".to_string()]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::cim_to_iso;

    #[test]
    fn cim_datetime_parses() {
        assert_eq!(cim_to_iso("20240115083000.000000+060").as_deref(), Some("2024-01-15T08:30:00+01:00"));
        assert_eq!(cim_to_iso("20231016000000.000000-000").as_deref(), Some("2023-10-16T00:00:00+00:00"));
        assert_eq!(cim_to_iso("20221231235959.500000-300").as_deref(), Some("2022-12-31T23:59:59-05:00"));
        // unused fields are asterisks
        assert_eq!(cim_to_iso("20230505******.******+***").as_deref(), Some("2023-05-05T00:00:00"));
        assert_eq!(cim_to_iso("  20200101000000.000000+000 ").as_deref(), Some("2020-01-01T00:00:00+00:00"));
    }

    #[test]
    fn cim_datetime_rejects_garbage() {
        assert_eq!(cim_to_iso(""), None);
        assert_eq!(cim_to_iso("2024"), None);
        assert_eq!(cim_to_iso("****0115000000.000000+000"), None);
        assert_eq!(cim_to_iso("20241315000000.000000+000"), None);
        assert_eq!(cim_to_iso("20240115250000.000000+000"), None);
        assert_eq!(cim_to_iso("not a date"), None);
    }
}
