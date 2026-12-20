// System Info Report: pure logic (no Tauri imports), unit-tested in scripts/unit/sysinfo.test.ts.
// Raw section data comes from src-tauri/src/sysinfo.rs; here it is turned into labelled fields,
// redacted for privacy and rendered as compact Markdown, TXT, Markdown, JSON and standalone HTML.

export type SectionId = "windows" | "cpu" | "gpu" | "memory" | "board" | "tpm" | "drives" | "smart" | "displays" | "network" | "runtimes";

export interface SectionDef { id: SectionId; title: string; slow?: boolean; optional?: boolean }
export const SECTIONS: SectionDef[] = [
  { id: "windows", title: "Windows" },
  { id: "cpu", title: "Processor" },
  { id: "gpu", title: "Graphics" },
  { id: "memory", title: "Memory" },
  { id: "board", title: "Motherboard & firmware" },
  { id: "tpm", title: "TPM", slow: true },
  { id: "drives", title: "Drives" },
  { id: "smart", title: "Drive health (SMART)", slow: true },
  { id: "displays", title: "Displays" },
  { id: "network", title: "Network adapters" },
  { id: "runtimes", title: ".NET & Visual C++ runtimes", optional: true },
];

/** Error text the backend uses when a probe needs administrator rights. */
export const NEEDS_ADMIN = "needs administrator";

// ---------------------------------------------------------------- raw shapes (from Rust)
type N = number | null;
type S = string | null;
export interface RawWindows {
  caption: S; edition_id: S; display_version: S; version: S; build: S; ubr: N; arch: S; install_date: S; last_boot: S;
  uptime_ms: N; computer_name: S; user_name: S; product_id: S; manufacturer: S; model: S; system_type: S; wmi_error: S;
}
export interface RawCpu { processors: { name: S; manufacturer: S; cores: N; threads: N; base_mhz: N; current_mhz: N; l2_kb: N; l3_kb: N; socket: S; virtualization: boolean | null }[] }
export interface RawGpu { adapters: { name: S; vendor: S; driver_version: S; driver_date: S; vram: N; adapter_ram: N; processor: S }[] }
export interface RawStick { capacity: N; speed: N; configured_speed: N; bank: S; slot: S; manufacturer: S; part_number: S; serial: S; memory_type: N; form_factor: N }
export interface RawMemory { total: N; available: N; load_percent: N; slots: N; max_capacity_kb: N; sticks: RawStick[]; sticks_error: S }
export interface RawBoard {
  board_manufacturer: S; board_product: S; board_version: S; board_serial: S; bios_vendor: S; bios_version: S; bios_date: S; bios_serial: S;
  smbios: S; firmware: "uefi" | "bios" | null; secure_boot: boolean | null; wmi_error: S;
}
export interface RawTpm {
  present: boolean; version: N; interface: N; enabled: boolean | null; activated: boolean | null; owned: boolean | null;
  manufacturer: S; manufacturer_version: S; spec_version: S; details_error: S;
}
export interface RawVolume { letter: string; label: S; fs: S; total: N; free: N }
export interface RawDisk { number: number; name: S; model: S; media_type: N; bus_type: N; size: N; health: N; serial: S; firmware: S; spindle_rpm: N; volumes: RawVolume[] }
export interface RawDrives { disks: RawDisk[] }
export interface RawSmart { disks: { number: number; name: S; temperature: N; temperature_max: N; wear: N; read_errors: N; write_errors: N; power_on_hours: N; start_stop: N }[] }
export interface RawDisplays {
  displays: { device: string; adapter: S; primary: boolean; monitor: S; monitor_maker: S; width: number; height: number; refresh_hz: number; max_refresh_hz: number; max_width: number; max_height: number; bits_per_pixel: number }[];
}
export interface RawNetwork {
  adapters: { name: S; connection: S; mac: S; speed: N; status: N; enabled: boolean | null; manufacturer: S; ips: string[] | null; gateways: string[] | null }[];
  ips_included: boolean;
}
export interface RawRuntimes {
  framework4_release: N; framework4_version: S; framework35: boolean;
  dotnet: { name: string; version: string; arch: string }[];
  vcpp: { name: string; version: string }[];
}

// ---------------------------------------------------------------- generic report model

/** What kind of private value a field holds; all of them are hidden when privacy is on. */
export type Priv = "serial" | "computer" | "user" | "mac" | "ip";
/** `plain`: a version number or similar; skip the IP/MAC pattern sweep so "1.2.3.4"-style versions survive. */
export interface Field { label: string; value: string; priv?: Priv; plain?: boolean }
export interface Group { title: string; fields: Field[] }
export interface Section { id: SectionId; title: string; summary: string; fields: Field[]; groups: Group[]; notes: string[] }
/** A section slot in the report: loaded (`section`), failed (`error`) or still loading (neither). */
export interface Entry { id: SectionId; title: string; section?: Section; error?: string }
export interface ReportMeta { generated: string; privacy: boolean; app?: string }

export const HIDDEN = "[hidden]";

// ---------------------------------------------------------------- formatting

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];
/** Binary sizes with Windows-style labels: 17179869184 → "16 GB", 2000398934016 → "1.8 TB". */
export function fmtBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n) || n < 0) return "";
  let i = 0;
  let v = n;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  const s = i === 0 || v >= 100 ? Math.round(v).toString() : v.toFixed(1).replace(/\.0$/, "");
  return `${s} ${UNITS[i]}`;
}

/** 4201 → "4.20 GHz", 800 → "800 MHz". */
export function fmtMHz(mhz: number | null | undefined): string {
  if (mhz == null || !Number.isFinite(mhz) || mhz <= 0) return "";
  return mhz >= 1000 ? `${(mhz / 1000).toFixed(2)} GHz` : `${Math.round(mhz)} MHz`;
}

/** 52678078 → "14 h 37 min"; days when longer than a day. */
export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "";
  const min = Math.floor(ms / 60000);
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d > 0) return `${d} d ${h} h ${m} min`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

/** WMI CIM_DATETIME ("yyyymmddHHMMSS.mmmmmmsUUU", `*` for unused fields) → ISO 8601, or null. Mirrors Rust's cim_to_iso. */
export function cimToIso(s: string | null | undefined): string | null {
  const m = /^\s*(\d{4})(\d{2})(\d{2})([\d*]{2})?([\d*]{2})?([\d*]{2})?(?:\.[\d*]{6}([+-])([\d*]{3}))?/.exec(s ?? "");
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y === 0 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const part = (x: string | undefined) => (x && /^\d+$/.test(x) ? Number(x) : 0);
  const [h, mi, se] = [part(m[4]), part(m[5]), part(m[6])];
  if (h > 23 || mi > 59 || se > 60) return null;
  const p2 = (x: number) => String(x).padStart(2, "0");
  let out = `${m[1]}-${m[2]}-${m[3]}T${p2(h)}:${p2(mi)}:${p2(se)}`;
  if (m[7] && m[8] && /^\d{3}$/.test(m[8])) {
    const off = Number(m[8]);
    out += `${m[7]}${p2(Math.floor(off / 60))}:${p2(off % 60)}`;
  }
  return out;
}

/** Calendar date ("2026-02-06") of an ISO or CIM timestamp, as written (no time-zone shift: driver/BIOS dates are dates). */
export function fmtDate(s: string | null | undefined): string {
  if (!s) return "";
  const iso = /^\d{8}/.test(s) ? cimToIso(s) : s;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso ?? "");
  return m ? m[1] : "";
}

/** Local date and time ("2026-12-19 10:30") of an ISO timestamp. */
export function fmtDateTime(s: string | null | undefined): string {
  if (!s) return "";
  const t = Date.parse(s);
  if (Number.isNaN(t)) return fmtDate(s);
  const d = new Date(t);
  const p2 = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/** Link speed in bit/s → "1.2 Gbit/s". Windows reports 2^63-1 for unplugged adapters. */
export function fmtLinkSpeed(bps: number | null | undefined): string {
  if (bps == null || !Number.isFinite(bps) || bps <= 0 || bps >= 1e13) return "";
  if (bps >= 1e9) return `${+(bps / 1e9).toFixed(1)} Gbit/s`;
  if (bps >= 1e6) return `${+(bps / 1e6).toFixed(1)} Mbit/s`;
  return `${Math.round(bps / 1e3)} kbit/s`;
}

const MEDIA: Record<number, string> = { 3: "HDD", 4: "SSD", 5: "SCM" };
const BUS: Record<number, string> = {
  1: "SCSI", 2: "ATAPI", 3: "ATA", 4: "FireWire", 5: "SSA", 6: "Fibre Channel", 7: "USB", 8: "RAID", 9: "iSCSI", 10: "SAS",
  11: "SATA", 12: "SD", 13: "MMC", 15: "Virtual", 16: "Storage Spaces", 17: "NVMe", 18: "SCM", 19: "UFS",
};
const HEALTH: Record<number, string> = { 0: "Healthy", 1: "Warning", 2: "Unhealthy", 5: "Unknown" };
const MEMTYPE: Record<number, string> = { 18: "DDR", 19: "DDR2", 20: "DDR", 21: "DDR2", 24: "DDR3", 26: "DDR4", 27: "LPDDR", 28: "LPDDR2", 29: "LPDDR3", 30: "LPDDR4", 34: "DDR5", 35: "LPDDR5" };
const FORM: Record<number, string> = { 8: "DIMM", 12: "SODIMM", 13: "SRIMM" };
const NETSTATUS: Record<number, string> = {
  0: "Disconnected", 1: "Connecting", 2: "Connected", 3: "Disconnecting", 4: "Hardware not present", 5: "Hardware disabled",
  6: "Hardware malfunction", 7: "Cable unplugged / not connected", 8: "Authenticating", 9: "Connected", 10: "Authentication failed",
  11: "Invalid address", 12: "Credentials required",
};
const TPM_IF: Record<number, string> = { 1: "TPM 1.2 interface", 2: "TrustZone (firmware)", 3: "Hardware or firmware TPM", 4: "Emulator", 5: "SPB" };

export const busName = (b: number | null | undefined) => (b == null ? "" : BUS[b] ?? "");
export const healthName = (h: number | null | undefined) => (h == null ? "" : HEALTH[h] ?? "Unknown");
export const memoryTypeName = (t: number | null | undefined) => (t == null ? "" : MEMTYPE[t] ?? "");
export const netStatusName = (s: number | null | undefined) => (s == null ? "" : NETSTATUS[s] ?? "");

/** "NVMe SSD", "SATA SSD", "USB HDD", "SSD", … */
export function driveKind(media: number | null | undefined, bus: number | null | undefined): string {
  const m = media == null ? "" : MEDIA[media] ?? "";
  const b = busName(bus);
  if (b === "NVMe") return "NVMe SSD";
  return [b, m].filter(Boolean).join(" ") || "Unknown type";
}

/** .NET Framework 4.x "Release" DWORD → product version (Microsoft's documented minimum values). */
export function dotNetFrameworkVersion(release: number | null | undefined): string {
  if (release == null) return "";
  const table: [number, string][] = [
    [533320, "4.8.1"], [528040, "4.8"], [461808, "4.7.2"], [461308, "4.7.1"], [460798, "4.7"], [394802, "4.6.2"],
    [394254, "4.6.1"], [393295, "4.6"], [379893, "4.5.2"], [378675, "4.5.1"], [378389, "4.5"],
  ];
  return table.find(([min]) => release >= min)?.[1] ?? "";
}

const PLACEHOLDERS = /^(default string|to be filled by o\.?e\.?m\.?|system (serial number|product name|manufacturer|version)|not specified|not applicable|n\/a|none|unknown|o\.?e\.?m\.?|x+|0+|f+|1234567890|123456789)$/i;
/** Firmware filler values that say nothing ("Default string", "To be filled by O.E.M.", "0"). */
export const isPlaceholder = (s: string | null | undefined) => !s?.trim() || PLACEHOLDERS.test(s.trim().replace(/\.$/, ""));

// ---------------------------------------------------------------- section builders

const f = (label: string, value: unknown, extra: Partial<Field> = {}): Field | null => {
  if (value == null) return null;
  const v = String(value).trim();
  return v ? { label, value: v, ...extra } : null;
};
const fields = (...xs: (Field | null)[]) => xs.filter((x): x is Field => x !== null);
/** Like `f`, but drops firmware filler values. */
const fr = (label: string, value: string | null | undefined, extra: Partial<Field> = {}) => (isPlaceholder(value) ? null : f(label, value, extra));
const yesNo = (b: boolean | null | undefined, yes = "Yes", no = "No") => (b == null ? null : b ? yes : no);
const join = (xs: (string | null | undefined | false)[], sep = ", ") => xs.filter(Boolean).join(sep);
const make = (id: SectionId, summary: string, flds: Field[], groups: Group[] = [], notes: string[] = []): Section => ({
  id, title: SECTIONS.find((s) => s.id === id)?.title ?? id, summary, fields: flds, groups, notes,
});

function buildWindows(r: RawWindows): Section {
  const name = (r.caption ?? "").replace(/^Microsoft\s+/, "");
  const build = r.build ? (r.ubr != null ? `${r.build}.${r.ubr}` : r.build) : "";
  const device = join([r.manufacturer, r.model].filter((x) => !isPlaceholder(x)), " ");
  return make(
    "windows",
    join([join([name, r.display_version], " "), build && `build ${build}`, r.arch, r.uptime_ms != null && `up ${fmtDuration(r.uptime_ms)}`]),
    fields(
      f("Edition", name),
      f("Version", r.display_version),
      f("Build", build, { plain: true }),
      f("Architecture", r.arch),
      f("Installed", fmtDate(r.install_date)),
      f("Last boot", fmtDateTime(r.last_boot)),
      f("Uptime", fmtDuration(r.uptime_ms)),
      f("Computer name", r.computer_name, { priv: "computer" }),
      f("User name", r.user_name, { priv: "user" }),
      f("Device", device),
      f("Product ID", r.product_id, { priv: "serial" }),
    ),
    [],
    r.wmi_error ? [`Some details are missing: ${r.wmi_error}`] : [],
  );
}

function cpuFields(p: RawCpu["processors"][number]): Field[] {
  return fields(
    f("Model", p.name),
    f("Cores", p.cores),
    f("Threads", p.threads),
    f("Base clock", fmtMHz(p.base_mhz)),
    f("Current clock", fmtMHz(p.current_mhz)),
    f("L2 cache", p.l2_kb ? fmtBytes(p.l2_kb * 1024) : null),
    f("L3 cache", p.l3_kb ? fmtBytes(p.l3_kb * 1024) : null),
    fr("Socket", p.socket),
    f("Virtualization", yesNo(p.virtualization, "Enabled in firmware", "Disabled in firmware")),
  );
}

function buildCpu(r: RawCpu): Section {
  const ps = r.processors ?? [];
  const summary = ps.map((p) => join([p.name, p.cores != null && `${p.cores} cores / ${p.threads ?? "?"} threads`, fmtMHz(p.base_mhz)], " · ")).join("; ");
  if (ps.length === 1) return make("cpu", summary, cpuFields(ps[0]));
  return make("cpu", summary, [], ps.map((p, i) => ({ title: `Processor ${i + 1}`, fields: cpuFields(p) })));
}

function buildGpu(r: RawGpu): Section {
  const as = r.adapters ?? [];
  const vram = (a: RawGpu["adapters"][number]) => fmtBytes(a.vram ?? a.adapter_ram);
  return make(
    "gpu",
    as
      .map((a) => {
        const extra = join([vram(a), a.driver_version && `driver ${a.driver_version}`]);
        return `${a.name ?? "Unknown"}${extra ? ` (${extra})` : ""}`;
      })
      .join("; "),
    [],
    as.map((a) => ({
      title: a.name ?? "Graphics adapter",
      fields: fields(f("Vendor", a.vendor), f("Video memory", vram(a)), f("Driver version", a.driver_version, { plain: true }), f("Driver date", fmtDate(a.driver_date))),
    })),
  );
}

function buildMemory(r: RawMemory): Section {
  const sticks = r.sticks ?? [];
  const installed = sticks.reduce((s, x) => s + (x.capacity ?? 0), 0);
  const types = [...new Set(sticks.map((s) => memoryTypeName(s.memory_type)).filter(Boolean))].join("/");
  const speeds = [...new Set(sticks.map((s) => s.configured_speed || s.speed).filter((x): x is number => !!x))];
  const sizes = [...new Set(sticks.map((s) => fmtBytes(s.capacity)))];
  const layout = sticks.length ? (sizes.length === 1 ? `${sticks.length} × ${sizes[0]}` : sizes.join(" + ")) : "";
  const summary = join([
    join([fmtBytes(installed || r.total), types], " "),
    layout && `${layout}${speeds.length ? `, ${speeds.join("/")} MT/s` : ""}`,
  ]);
  return make(
    "memory",
    summary,
    fields(
      f("Installed", installed ? fmtBytes(installed) : null),
      f("Usable", fmtBytes(r.total)),
      f("In use", r.load_percent != null ? `${r.load_percent} %` : null),
      f("Slots used", sticks.length && r.slots ? `${sticks.length} of ${r.slots}` : null),
      f("Max supported", r.max_capacity_kb ? fmtBytes(r.max_capacity_kb * 1024) : null),
    ),
    sticks.map((s, i) => ({
      title: join([s.slot, s.bank && s.bank !== s.slot ? `(${s.bank})` : ""], " ") || `Module ${i + 1}`,
      fields: fields(
        f("Size", fmtBytes(s.capacity)),
        f("Type", join([memoryTypeName(s.memory_type), s.form_factor != null ? FORM[s.form_factor] : ""], " ")),
        f("Speed", s.configured_speed || s.speed ? `${s.configured_speed || s.speed} MT/s${s.speed && s.configured_speed && s.speed !== s.configured_speed ? ` (rated ${s.speed})` : ""}` : null),
        fr("Manufacturer", s.manufacturer),
        fr("Part number", s.part_number, { plain: true }),
        f("Serial number", s.serial, { priv: "serial" }),
      ),
    })),
    r.sticks_error ? [`Module details unavailable: ${r.sticks_error}`] : [],
  );
}

function buildBoard(r: RawBoard): Section {
  const board = join([r.board_manufacturer, r.board_product].filter((x) => !isPlaceholder(x)), " ");
  const fw = r.firmware === "uefi" ? "UEFI" : r.firmware === "bios" ? "Legacy BIOS" : "";
  const sb = r.secure_boot == null ? (r.firmware === "bios" ? "Not supported (legacy BIOS)" : "Not available") : r.secure_boot ? "On" : "Off";
  return make(
    "board",
    join([board, r.bios_version && `BIOS ${r.bios_version}${r.bios_date ? ` (${fmtDate(r.bios_date)})` : ""}`, fw, `Secure Boot ${sb.toLowerCase()}`]),
    fields(
      f("Motherboard", board),
      fr("Board revision", r.board_version, { plain: true }),
      f("Board serial", r.board_serial, { priv: "serial" }),
      fr("BIOS vendor", r.bios_vendor),
      f("BIOS version", r.bios_version, { plain: true }),
      f("BIOS date", fmtDate(r.bios_date)),
      f("BIOS serial", r.bios_serial, { priv: "serial" }),
      f("SMBIOS", r.smbios, { plain: true }),
      f("Firmware", fw),
      f("Secure Boot", sb),
    ),
    [],
    r.wmi_error ? [`Some details are missing: ${r.wmi_error}`] : [],
  );
}

function buildTpm(r: RawTpm): Section {
  const ver = r.version === 2 ? "2.0" : r.version === 1 ? "1.2" : r.spec_version?.split(",")[0]?.trim() ?? "";
  const notes: string[] = [];
  if (r.details_error === NEEDS_ADMIN) notes.push("Manufacturer and status details need administrator rights.");
  else if (r.details_error) notes.push(`Details unavailable: ${r.details_error}`);
  return make(
    "tpm",
    r.present ? join([`TPM ${ver}`.trim(), r.enabled === false ? "disabled" : r.activated === false ? "not activated" : ""]) : "No TPM found",
    fields(
      f("Present", r.present ? "Yes" : "No"),
      f("Version", ver, { plain: true }),
      f("Type", r.interface != null ? TPM_IF[r.interface] : null),
      f("Enabled", yesNo(r.enabled)),
      f("Activated", yesNo(r.activated)),
      f("Owned", yesNo(r.owned)),
      f("Manufacturer", r.manufacturer),
      f("Firmware version", r.manufacturer_version, { plain: true }),
      f("Spec version", r.spec_version, { plain: true }),
    ),
    [],
    notes,
  );
}

const volLine = (v: RawVolume) =>
  join([`${v.letter}:`, v.label ? `“${v.label}”` : "", v.free != null && v.total != null ? `${fmtBytes(v.free)} free of ${fmtBytes(v.total)}` : "", v.fs ? `(${v.fs})` : ""], " ");

function buildDrives(r: RawDrives): Section {
  const ds = r.disks ?? [];
  return make(
    "drives",
    ds.map((d) => `${d.name ?? "Disk"} (${join([driveKind(d.media_type, d.bus_type), fmtBytes(d.size), healthName(d.health)])})`).join("; "),
    [],
    ds.map((d) => ({
      title: `Disk ${d.number}: ${d.name ?? d.model ?? "Unknown"}`,
      fields: fields(
        f("Type", driveKind(d.media_type, d.bus_type)),
        f("Capacity", fmtBytes(d.size)),
        f("Health", healthName(d.health)),
        f("Spindle speed", d.spindle_rpm ? `${d.spindle_rpm} rpm` : null),
        f("Firmware", d.firmware, { plain: true }),
        f("Serial number", d.serial, { priv: "serial" }),
        f("Volumes", d.volumes.map(volLine).join("; ")),
      ),
    })),
  );
}

function buildSmart(r: RawSmart): Section {
  const ds = r.disks ?? [];
  return make(
    "smart",
    ds.length ? ds.map((d) => `Disk ${d.number}: ${join([d.temperature ? `${d.temperature} °C` : "", d.wear != null && `wear ${d.wear} %`]) || "no counters reported"}`).join("; ") : "No reliability counters reported",
    [],
    ds.map((d) => ({
      title: `Disk ${d.number}${d.name ? `: ${d.name}` : ""}`,
      fields: fields(
        f("Temperature", d.temperature ? `${d.temperature} °C${d.temperature_max ? ` (max ${d.temperature_max} °C)` : ""}` : null),
        f("Wear", d.wear != null ? `${d.wear} %` : null),
        f("Power-on hours", d.power_on_hours),
        f("Start/stop cycles", d.start_stop),
        f("Read errors", d.read_errors),
        f("Write errors", d.write_errors),
      ),
    })),
    ds.length ? [] : ["These drives don't report reliability counters to Windows."],
  );
}

function buildDisplays(r: RawDisplays): Section {
  const ds = r.displays ?? [];
  const res = (d: RawDisplays["displays"][number]) => `${d.width} × ${d.height} @ ${d.refresh_hz} Hz`;
  return make(
    "displays",
    ds.map((d) => `${d.monitor ?? "Display"} ${res(d)}`).join("; "),
    [],
    ds.map((d, i) => ({
      title: `${d.monitor ?? `Display ${i + 1}`}${d.primary ? " (primary)" : ""}`,
      fields: fields(
        f("Manufacturer", d.monitor_maker),
        f("Resolution", res(d)),
        f("Highest refresh at this resolution", d.max_refresh_hz && d.max_refresh_hz !== d.refresh_hz ? `${d.max_refresh_hz} Hz` : null),
        f("Largest resolution", d.max_width && (d.max_width !== d.width || d.max_height !== d.height) ? `${d.max_width} × ${d.max_height}` : null),
        f("Color depth", d.bits_per_pixel ? `${d.bits_per_pixel}-bit` : null),
        f("Graphics adapter", d.adapter),
      ),
    })),
  );
}

function buildNetwork(r: RawNetwork): Section {
  const as = r.adapters ?? [];
  const connected = as.filter((a) => a.status === 2 || a.status === 9);
  return make(
    "network",
    (connected.length ? connected : as).map((a) => `${a.name ?? "Adapter"} (${join([netStatusName(a.status), fmtLinkSpeed(a.speed)])})`).join("; "),
    [],
    as.map((a) => ({
      title: a.name ?? "Network adapter",
      fields: fields(
        f("Connection", a.connection),
        f("Status", netStatusName(a.status)),
        f("Link speed", fmtLinkSpeed(a.speed)),
        f("Manufacturer", a.manufacturer),
        f("MAC address", a.mac, { priv: "mac" }),
        f("IP addresses", a.ips?.length ? a.ips.join(", ") : null, { priv: "ip" }),
        f("Gateway", a.gateways?.length ? a.gateways.join(", ") : null, { priv: "ip" }),
      ),
    })),
  );
}

function buildRuntimes(r: RawRuntimes): Section {
  const fw = dotNetFrameworkVersion(r.framework4_release);
  const byName = new Map<string, string[]>();
  for (const d of r.dotnet ?? []) {
    const k = `${d.name} (${d.arch})`;
    byName.set(k, [...(byName.get(k) ?? []), d.version]);
  }
  const cmpVer = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true });
  const core = [...new Set((r.dotnet ?? []).filter((d) => d.name === "Microsoft.NETCore.App").map((d) => d.version))].sort(cmpVer);
  const groups: Group[] = [];
  if (byName.size) groups.push({ title: ".NET", fields: [...byName].map(([k, v]) => ({ label: k, value: v.sort(cmpVer).join(", "), plain: true })) });
  if (r.vcpp?.length) groups.push({ title: "Visual C++ Redistributables", fields: r.vcpp.map((v) => ({ label: v.name, value: v.version || "—", plain: true })) });
  return make(
    "runtimes",
    join([fw && `.NET Framework ${fw}`, core.length ? `.NET ${core.join(", ")}` : "", r.vcpp?.length ? `${r.vcpp.length} Visual C++ runtimes` : ""], " · "),
    fields(
      f(".NET Framework 4", fw ? `${fw}${r.framework4_version ? ` (${r.framework4_version})` : ""}` : r.framework4_version, { plain: true }),
      f(".NET Framework 3.5", r.framework35 ? "Installed" : "Not installed"),
    ),
    groups,
  );
}

/** Raw backend JSON for one section → labelled report section. */
export function buildSection(id: SectionId, raw: unknown): Section {
  switch (id) {
    case "windows": return buildWindows(raw as RawWindows);
    case "cpu": return buildCpu(raw as RawCpu);
    case "gpu": return buildGpu(raw as RawGpu);
    case "memory": return buildMemory(raw as RawMemory);
    case "board": return buildBoard(raw as RawBoard);
    case "tpm": return buildTpm(raw as RawTpm);
    case "drives": return buildDrives(raw as RawDrives);
    case "smart": return buildSmart(raw as RawSmart);
    case "displays": return buildDisplays(raw as RawDisplays);
    case "network": return buildNetwork(raw as RawNetwork);
    case "runtimes": return buildRuntimes(raw as RawRuntimes);
  }
}

// ---------------------------------------------------------------- privacy

const MAC_RE = /(?<![0-9A-Fa-f:-])(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}(?![0-9A-Fa-f:-])/g;
const IPV4_RE = /(?<!\d|\d\.)(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?!\d|\.\d)/g;
const IPV6_CANDIDATE_RE = /(?<![0-9A-Za-z:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?:%[0-9A-Za-z]+)?(?![0-9A-Za-z:])/g;

export function isIPv6(s: string): boolean {
  const a = s.replace(/%[0-9A-Za-z]+$/, "");
  if (!/[0-9A-Fa-f]/.test(a)) return false;
  const halves = a.split("::");
  if (halves.length > 2) return false;
  const groups = halves.map((h) => (h === "" ? [] : h.split(":")));
  if (groups.some((g) => g.some((x) => !/^[0-9A-Fa-f]{1,4}$/.test(x)))) return false;
  const n = groups.reduce((s, g) => s + g.length, 0);
  return halves.length === 2 ? n <= 7 : n === 8;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Private values worth sweeping out of every other string: the computer and user name, serials, MACs and IPs. */
export function collectSecrets(sections: Section[]): string[] {
  const out = new Set<string>();
  const add = (v: string) => {
    const t = v.trim();
    if (t.length >= 3 && !isPlaceholder(t)) out.add(t);
  };
  for (const s of sections)
    for (const fl of [...s.fields, ...s.groups.flatMap((g) => g.fields)])
      if (fl.priv) {
        if (fl.priv === "ip") fl.value.split(/,\s*/).forEach(add);
        else add(fl.value);
      }
  // longest first, so "DESKTOP-AB12" wins over a shorter user name inside it
  return [...out].sort((a, b) => b.length - a.length);
}

/** Hides the given secrets (as whole tokens, case-insensitive) and every MAC / IPv4 / IPv6 address in a string. */
export function redactText(s: string, secrets: string[], patterns = true): string {
  let out = s;
  for (const sec of secrets) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRe(sec)}(?![A-Za-z0-9])`, "gi"), HIDDEN);
  if (patterns) {
    out = out.replace(MAC_RE, HIDDEN);
    out = out.replace(IPV6_CANDIDATE_RE, (m) => (isIPv6(m) ? HIDDEN : m));
    out = out.replace(IPV4_RE, HIDDEN);
  }
  return out;
}

/** Privacy on: private fields become "[hidden]" and their values (plus any MAC/IP) are swept from all other text. */
export function redactSections(sections: Section[], on: boolean): Section[] {
  if (!on) return sections;
  const secrets = collectSecrets(sections);
  const field = (fl: Field): Field => (fl.priv ? { ...fl, value: HIDDEN } : { ...fl, label: redactText(fl.label, secrets), value: redactText(fl.value, secrets, !fl.plain) });
  return sections.map((s) => ({
    ...s,
    summary: redactText(s.summary, secrets),
    fields: s.fields.map(field),
    groups: s.groups.map((g) => ({ title: redactText(g.title, secrets), fields: g.fields.map(field) })),
    notes: s.notes.map((n) => redactText(n, secrets)),
  }));
}

/** Entries with their loaded sections redacted together (secrets from one section are hidden in all others). */
export function redactEntries(entries: Entry[], on: boolean): Entry[] {
  if (!on) return entries;
  const loaded = entries.filter((e) => e.section).map((e) => e.section!);
  const red = redactSections(loaded, true);
  const secrets = collectSecrets(loaded);
  let i = 0;
  return entries.map((e) => (e.section ? { ...e, section: red[i++] } : e.error ? { ...e, error: redactText(e.error, secrets) } : e));
}

// ---------------------------------------------------------------- reports

const errorText = (e: string) => (e === NEEDS_ADMIN ? "needs administrator rights" : e);
const done = (entries: Entry[]) => entries.filter((e) => e.section || e.error);
const footer = (m: ReportMeta) => `${m.app ?? "Kit"} System Info Report · ${m.generated}${m.privacy ? " · private details hidden" : ""}`;

/** Short Markdown for a support ticket or forum post: one line per section. */
export function reportSupport(entries: Entry[], meta: ReportMeta): string {
  const lines = ["**System information**", ""];
  for (const e of done(entries)) lines.push(`- **${e.title}:** ${e.section ? e.section.summary || "—" : `_not available (${errorText(e.error!)})_`}`);
  lines.push("", `<sub>${footer(meta)}</sub>`);
  return lines.join("\n");
}

export function reportText(entries: Entry[], meta: ReportMeta): string {
  const out: string[] = ["SYSTEM INFORMATION", footer(meta), ""];
  const block = (fl: Field[], indent: string) => {
    const w = Math.min(28, Math.max(0, ...fl.map((x) => x.label.length)));
    for (const x of fl) out.push(`${indent}${(x.label + ":").padEnd(w + 2)}${x.value}`);
  };
  for (const e of done(entries)) {
    out.push(e.title.toUpperCase(), "-".repeat(e.title.length));
    if (!e.section) {
      out.push(`Not available: ${errorText(e.error!)}`, "");
      continue;
    }
    block(e.section.fields, "");
    for (const g of e.section.groups) {
      out.push("", g.title);
      block(g.fields, "  ");
    }
    for (const n of e.section.notes) out.push(`Note: ${n}`);
    out.push("");
  }
  return out.join("\n");
}

const mdCell = (s: string) => s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const mdTable = (fl: Field[]) => (fl.length ? ["| Item | Value |", "| --- | --- |", ...fl.map((x) => `| ${mdCell(x.label)} | ${mdCell(x.value)} |`)] : []);

export function reportMarkdown(entries: Entry[], meta: ReportMeta): string {
  const out: string[] = ["# System information", "", `_${footer(meta)}_`, ""];
  for (const e of done(entries)) {
    out.push(`## ${e.title}`, "");
    if (!e.section) {
      out.push(`_Not available: ${errorText(e.error!)}_`, "");
      continue;
    }
    if (e.section.fields.length) out.push(...mdTable(e.section.fields), "");
    for (const g of e.section.groups) out.push(`### ${g.title}`, "", ...mdTable(g.fields), "");
    for (const n of e.section.notes) out.push(`> ${n}`, "");
  }
  return out.join("\n");
}

export function reportJson(entries: Entry[], meta: ReportMeta): string {
  const obj = (fl: Field[]) => Object.fromEntries(fl.map((x) => [x.label, x.value]));
  return JSON.stringify(
    {
      generated: meta.generated,
      generator: `${meta.app ?? "Kit"} System Info Report`,
      privacy: meta.privacy,
      sections: done(entries).map((e) =>
        e.section
          ? { id: e.id, title: e.title, summary: e.section.summary, fields: obj(e.section.fields), groups: e.section.groups.map((g) => ({ title: g.title, fields: obj(g.fields) })), notes: e.section.notes }
          : { id: e.id, title: e.title, error: errorText(e.error!) },
      ),
    },
    null,
    2,
  );
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Standalone, printable HTML (dark text on white), also the source for the PDF export. */
export function reportHtml(entries: Entry[], meta: ReportMeta): string {
  const table = (fl: Field[]) => (fl.length ? `<table>${fl.map((x) => `<tr><th>${esc(x.label)}</th><td>${esc(x.value)}</td></tr>`).join("")}</table>` : "");
  const body = done(entries)
    .map((e) => {
      if (!e.section) return `<section><h2>${esc(e.title)}</h2><p class="na">Not available: ${esc(errorText(e.error!))}</p></section>`;
      const s = e.section;
      return `<section><h2>${esc(e.title)}</h2>${table(s.fields)}${s.groups.map((g) => `<h3>${esc(g.title)}</h3>${table(g.fields)}`).join("")}${s.notes.map((n) => `<p class="note">${esc(n)}</p>`).join("")}</section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>System information</title>
<style>
body { font: 14px/1.45 "Segoe UI", system-ui, sans-serif; color: #1b1b1d; background: #fff; margin: 32px auto; max-width: 880px; padding: 0 24px; }
h1 { font-size: 24px; margin: 0 0 4px; }
.meta { color: #666; margin: 0 0 24px; }
section { break-inside: avoid-page; margin-bottom: 22px; }
h2 { font-size: 17px; border-bottom: 2px solid #1b1b1d; padding-bottom: 3px; margin: 0 0 8px; }
h3 { font-size: 14px; margin: 12px 0 4px; color: #333; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: 3px 8px 3px 0; border-bottom: 1px solid #e3e3e3; overflow-wrap: anywhere; }
th { font-weight: 500; color: #555; width: 34%; }
.note, .na { color: #555; font-style: italic; margin: 6px 0 0; }
@media print { body { margin: 0; max-width: none; } }
</style></head>
<body>
<h1>System information</h1>
<p class="meta">${esc(footer(meta))}</p>
${body}
</body></html>
`;
}

export type ExportFormat = "txt" | "md" | "json" | "html";
export function buildReport(fmt: ExportFormat, entries: Entry[], meta: ReportMeta): string {
  switch (fmt) {
    case "txt": return reportText(entries, meta);
    case "md": return reportMarkdown(entries, meta);
    case "json": return reportJson(entries, meta);
    case "html": return reportHtml(entries, meta);
  }
}
