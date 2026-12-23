// Phase 3 system utilities: typed wrappers for the Rust commands and pure helper logic
// (unit-tested in scripts/unit/system.test.ts).
import { invoke } from "@tauri-apps/api/core";

// ---- Rust command types ----
export interface KeepStatus {
  active: boolean;
  forever: boolean;
  remaining_secs: number | null;
  display: boolean;
  presentation: boolean;
}
export interface PresentationStatus { on: boolean; icons_hidden: boolean; notifications_muted: boolean; keep_awake: boolean }
export interface KeyboardLockStatus { active: boolean; remaining_ms: number }
export interface WifiProfile { name: string; interface: string; connected: boolean; xml: string }
export interface TweakInfo { id: string; name: string; desc: string; state: boolean; needs_explorer: boolean; changed: boolean }
export interface MouseInfo { speed: number; accel: boolean; scroll_lines: number; swap: boolean }
export interface VcpInfo { current: number; max: number }
export interface DdcMonitor { index: number; device: string; name: string; brightness: VcpInfo | null; contrast: VcpInfo | null }
export interface ZoneItem { path: string; dir: boolean; raw: string | null }
export interface ZoneResult { checked: number; removed: number; failed: string[] }
export interface ExtDrive { letter: string; label: string; fs: string; total: number; free: number; drive_type: string; bus: string; disk: number | null; system: boolean }
export interface InstalledApp { id: string; name: string; version: string; publisher: string; install_location: string; uninstall_string: string; size_kb: number; hive: string; key: string }
export interface LeftoverFolder { root: string; name: string; path: string }
export interface StartupItem { id: string; name: string; command: string; location: string; kind: "registry" | "folder" | "task"; scope: "user" | "machine"; enabled: boolean }
export interface StorageNode { name: string; path: string; size: number; dir: boolean; other: boolean; collapsed: boolean; children: StorageNode[] }
export interface StorageResult { root: StorageNode; total_bytes: number; file_count: number; dir_count: number; elapsed_ms: number; cancelled: boolean; errors: number; truncated: boolean; omitted_nodes: number }
export interface DiskInfo { letter: string; root: string; label: string; fs: string; total: number; free: number; kind: string }
export interface DiskSpeedResult { dir: string; write_mb_s: number; read_mb_s: number; rand_write_iops: number; rand_read_iops: number; size_mb: number; block_kb: number; rand_kb: number; cancelled: boolean }
export interface PingResult { samples_ms: number[]; min_ms: number; avg_ms: number; jitter_ms: number }
export interface TransferResult { bytes: number; ms: number; mbps: number }
export interface ClipEntry { id: string; kind: "text" | "image"; text: string | null; image: string | null; time: number; pinned: boolean; source: string | null }

// ---- Keep Awake / Presentation ----
export const keepAwakeSet = (on: boolean, minutes: number | null, display: boolean) =>
  invoke<KeepStatus>("keep_awake_set", { on, minutes, display });
export const keepAwakeStatus = () => invoke<KeepStatus>("keep_awake_status");
export const presentationSet = (on: boolean) => invoke<PresentationStatus>("presentation_set", { on });
export const presentationStatus = () => invoke<PresentationStatus>("presentation_status");

// ---- Clean Keyboard ----
export const keyboardLockStart = (durationMs: number) => invoke<void>("keyboard_lock_start", { durationMs });
export const keyboardLockStop = () => invoke<void>("keyboard_lock_stop");
export const keyboardLockStatus = () => invoke<KeyboardLockStatus>("keyboard_lock_status");

// ---- Dead Pixel Test ----
export const pixelTestOpen = (monitor: number | null) => invoke<void>("pixel_test_open", { monitor });
export const pixelTestClose = () => invoke<void>("pixel_test_close");

// ---- Wi-Fi ----
export const wifiProfiles = () => invoke<WifiProfile[]>("wifi_profiles");

// ---- Tweaks / Explorer / Mouse ----
export const tweaksList = () => invoke<TweakInfo[]>("tweaks_list");
export const tweaksSet = (id: string, on: boolean) => invoke<TweakInfo[]>("tweaks_set", { id, on });
export const tweaksUndo = (id: string) => invoke<TweakInfo[]>("tweaks_undo", { id });
export const explorerRestart = () => invoke<void>("explorer_restart");
export const desktopIconsShow = (show: boolean) => invoke<void>("desktop_icons_show", { show });
export const mouseGet = () => invoke<MouseInfo>("mouse_get");
export const mouseSet = (o: { speed?: number; accel?: boolean; scroll_lines?: number; swap?: boolean }) =>
  invoke<MouseInfo>("mouse_set", { speed: o.speed ?? null, accel: o.accel ?? null, scrollLines: o.scroll_lines ?? null, swap: o.swap ?? null });

// ---- Display / DDC ----
export const monitorsList = () => invoke<DdcMonitor[]>("monitors_list");
export const monitorSet = (index: number, code: number, value: number) => invoke<DdcMonitor>("monitor_set", { index, code, value });

// ---- Unblock ----
export const zoneList = (paths: string[]) => invoke<ZoneItem[]>("zone_list", { paths });
export const zoneUnblock = (paths: string[]) => invoke<ZoneResult>("zone_unblock", { paths });

// ---- Drives / Uninstall / Startup ----
export const ejectList = () => invoke<ExtDrive[]>("eject_list");
export const ejectDrive = (letter: string) => invoke<void>("eject_drive", { letter });
export const installedApps = () => invoke<InstalledApp[]>("installed_apps");
export const uninstallLaunch = (hive: string, key: string) => invoke<void>("uninstall_launch", { hive, key });
export const leftoverFolders = () => invoke<LeftoverFolder[]>("leftover_folders");
export const startupList = () => invoke<StartupItem[]>("startup_list");
export const startupSet = (id: string, on: boolean) => invoke<void>("startup_set", { id, on });

// ---- Storage / Disk speed ----
export const storageScan = (id: string, root: string, maxNodes?: number) => invoke<StorageResult>("storage_scan", { id, root, maxNodes: maxNodes ?? null });
export const storageCancel = (id: string) => invoke<void>("storage_cancel", { id });
export const diskList = () => invoke<DiskInfo[]>("disk_list");
export const dirSize = (path: string) => invoke<number>("dir_size", { path });
export const diskSpeedTest = (id: string, dir: string, opts: { size_mb?: number; block_kb?: number; rand_ops?: number }) =>
  invoke<DiskSpeedResult>("disk_speed_test", { id, dir, opts: { size_mb: opts.size_mb ?? null, block_kb: opts.block_kb ?? null, rand_ops: opts.rand_ops ?? null } });
export const diskSpeedCancel = (id: string) => invoke<void>("disk_speed_cancel", { id });

// ---- Network speed (online) ----
export interface NetTestHook { base?: string; timeout_ms?: number }
export const netspeedPing = (id: string, test?: NetTestHook) => invoke<PingResult>("netspeed_ping", { id, test: test ?? null });
export const netspeedDownload = (id: string, bytes: number, test?: NetTestHook) => invoke<TransferResult>("netspeed_download", { id, bytes, test: test ?? null });
export const netspeedUpload = (id: string, bytes: number, test?: NetTestHook) => invoke<TransferResult>("netspeed_upload", { id, bytes, test: test ?? null });
export const netspeedCancel = (id: string) => invoke<void>("netspeed_cancel", { id });

// ---- Clipboard history ----
export const clipboardEnable = (on: boolean) => invoke<boolean>("clipboard_enable", { on });
export const clipboardStatus = () => invoke<boolean>("clipboard_status");
export const clipboardList = () => invoke<ClipEntry[]>("clipboard_list");
export const clipboardCopy = (id: string) => invoke<void>("clipboard_copy", { id });
export const clipboardCopyText = (text: string) => invoke<void>("clipboard_copy_text", { text });
export const clipboardCopySecret = (text: string) => invoke<void>("clipboard_copy_secret", { text });
export const clipboardImage = (id: string) => invoke<ArrayBuffer>("clipboard_image", { id });
export const clipboardPin = (id: string, pinned: boolean) => invoke<void>("clipboard_pin", { id, pinned });
export const clipboardDelete = (id: string) => invoke<void>("clipboard_delete", { id });
export const clipboardClear = () => invoke<void>("clipboard_clear");

// ---- Phase 4C: shared elevation ----
export const isElevated = () => invoke<boolean>("is_elevated");
export const restartAsAdmin = () => invoke<void>("restart_as_admin");

// ---- Phase 4C: Ports & Processes ----
export interface PortRow {
  proto: string; local_addr: string; local_port: number; remote_addr: string; remote_port: number;
  state: string; pid: number; name: string; path: string; user: string; services: string[];
}
export const portsList = () => invoke<PortRow[]>("ports_list");
export const portsAlive = (pid: number) => invoke<boolean>("ports_alive", { pid });
/** Posts WM_CLOSE to the process's top-level windows; resolves to how many windows were asked. */
export const portsClose = (pid: number, name?: string) => invoke<number>("ports_close", { pid, name });
/** Rejects with exactly "access denied" when only an elevated retry can help. */
export const portsTerminate = (pid: number, name?: string) => invoke<void>("ports_terminate", { pid, name });
/** taskkill /PID n /F via one UAC prompt; rejects with "cancelled" if declined. */
export const portsTerminateElevated = (pid: number, name?: string) => invoke<void>("ports_terminate_elevated", { pid, name });

// ---- Phase 4C: Hosts File Editor ----
export type HostsEncoding = "utf8" | "utf8bom" | "utf16le" | "ansi";
export interface HostsFile { path: string; text: string; encoding: HostsEncoding; eol: string; elevated: boolean; test: boolean }
export interface HostsBackup { name: string; ts_ms: number; size: number }
export interface HostsSaveResult { backup: string; elevated_helper: boolean }
/** Debug builds only: run against a temp file/backup folder instead of the real hosts file. */
export interface HostsTest { path?: string; backup_dir?: string }
export const hostsRead = (test?: HostsTest) => invoke<HostsFile>("hosts_read", { test });
export const hostsSave = (text: string, encoding: HostsEncoding, eol: string, test?: HostsTest) =>
  invoke<HostsSaveResult>("hosts_save", { text, encoding, eol, test });
export const hostsBackups = (test?: HostsTest) => invoke<HostsBackup[]>("hosts_backups", { test });
export const hostsRestore = (name: string, test?: HostsTest) => invoke<HostsSaveResult>("hosts_restore", { name, test });
export const hostsBackupText = (name: string, test?: HostsTest) => invoke<string>("hosts_backup_text", { name, test });
export const hostsFlushDns = () => invoke<string>("hosts_flush_dns");

// ---- Phase 4C: Environment Variables ----
import type { EnvChange as EnvChangeT, EnvSnapshot as EnvSnapshotT, EnvVar as EnvVarT, Scope as EnvScopeT } from "./envvars.ts";
export interface EnvState { user: EnvVarT[]; system: EnvVarT[]; elevated: boolean; test: boolean; process: Record<string, string> }
export interface EnvSaveResult { backup_id: string; vars: EnvVarT[]; mismatched: string[]; broadcast: boolean }
export interface EnvBackupInfo { id: string; created_ms: number; reason: string; user_count: number; system_count: number }
export interface EnvPathCheck { expanded: string; exists: boolean; is_dir: boolean }
/** `testRoot` (debug builds only): an HKCU path below Software\Kit\SelfTest used instead of the real keys. */
export const envRead = (testRoot?: string) => invoke<EnvState>("env_read", { testRoot });
export const envSave = (scope: EnvScopeT, changes: EnvChangeT[], reason?: string, testRoot?: string) => invoke<EnvSaveResult>("env_save", { scope, changes, reason, testRoot });
export const envBackups = (testRoot?: string) => invoke<EnvBackupInfo[]>("env_backups", { testRoot });
export const envBackupRead = (id: string, testRoot?: string) => invoke<EnvSnapshotT>("env_backup_read", { id, testRoot });
export const envRestore = (id: string, scope: EnvScopeT, testRoot?: string) => invoke<EnvSaveResult>("env_restore", { id, scope, testRoot });
export const envSnapshot = (testRoot?: string) => invoke<EnvSnapshotT>("env_snapshot", { testRoot });
export const envCheckPaths = (entries: string[]) => invoke<EnvPathCheck[]>("env_check_paths", { entries });

// ---- Phase 4C: System Info Report ----
/** Debug builds only: `hang_ms` delays a probe, `timeout_ms` shortens its timeout (UI tests for spinners/timeouts). */
export interface SysInfoTestHook { hang_ms?: number; timeout_ms?: number }
/** Raw JSON of one System Info section (shapes: Raw* in src/lib/sysinfo.ts). IPs are only read when asked for. */
export const sysinfoSection = (section: string, includeIps = false, test?: SysInfoTestHook) =>
  invoke<unknown>("sysinfo_section", { section, includeIps, test: test ?? null });

// ====================================================================== pure helpers

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ENTITIES[n]);
}

/** First `<tag>` text inside xml, decoded; "" when missing. */
export function xmlTag(xml: string, tag: string): string {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decodeXml(m[1]).trim() : "";
}

export interface ParsedWifi {
  ssid: string;
  key: string;
  auth: "WPA" | "WEP" | "nopass";
  security: string;
  hidden: boolean;
}

/** Parse the XML from WlanGetProfile (with WLAN_PROFILE_GET_PLAINTEXT_KEY). */
export function parseWifiProfile(name: string, xml: string): ParsedWifi {
  const key = xmlTag(xml, "keyMaterial");
  const auth = xmlTag(xml, "authentication").toUpperCase();
  const enc = xmlTag(xml, "encryption").toLowerCase();
  const nonBroadcast = /<nonBroadcast>\s*true\s*<\/nonBroadcast>/i.test(xml);
  let kind: ParsedWifi["auth"] = "WPA";
  // Windows stores WEP profiles with authentication "open" or "shared" plus encryption WEP
  if (enc === "wep" || auth.startsWith("WEP") || auth === "SHARED") kind = "WEP";
  else if (auth === "OPEN" || auth === "" || enc === "none") kind = "nopass";
  const security = kind === "nopass" ? "Open (no password)" : `${auth || kind}${enc ? " · " + enc.toUpperCase() : ""}`;
  return { ssid: name, key, auth: kind, security, hidden: nonBroadcast };
}

/** Escape a field for the WIFI: QR payload (ZXing rules). */
export function wifiEscape(s: string): string {
  return s.replace(/([\\;,:"])/g, "\\$1");
}

/** `WIFI:T:WPA;S:<ssid>;P:<password>;H:true;;` */
export function wifiQrString(p: ParsedWifi): string {
  const parts = [`T:${p.auth}`, `S:${wifiEscape(p.ssid)}`];
  if (p.auth !== "nopass") parts.push(`P:${wifiEscape(p.key)}`);
  if (p.hidden) parts.push("H:true");
  return `WIFI:${parts.join(";")};;`;
}

/** mm:ss or h:mm:ss from seconds. */
export function fmtClock(totalSecs: number): string {
  const s = Math.max(0, Math.round(totalSecs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function fmtRate(n: number, unit = "MB/s"): string {
  if (!Number.isFinite(n) || n <= 0) return `0 ${unit}`;
  if (unit === "MB/s") return n >= 100 ? `${n.toFixed(0)} ${unit}` : n >= 10 ? `${n.toFixed(1)} ${unit}` : `${n.toFixed(2)} ${unit}`;
  return `${n.toFixed(0)} ${unit}`;
}

export function fmtMbps(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 Mbps";
  return n >= 100 ? `${n.toFixed(0)} Mbps` : n >= 10 ? `${n.toFixed(1)} Mbps` : `${n.toFixed(2)} Mbps`;
}

// ---- treemap (squarified) ----
export interface Rect { x: number; y: number; w: number; h: number }

function rowWorst(areas: number[], rowArea: number, side: number): number {
  if (!areas.length || rowArea <= 0 || side <= 0) return Infinity;
  let max = 0;
  let min = Infinity;
  for (const a of areas) {
    if (a > max) max = a;
    if (a < min) min = a;
  }
  const s2 = side * side;
  return Math.max((s2 * max) / (rowArea * rowArea), (rowArea * rowArea) / (s2 * min));
}

/** Squarified treemap: lays items with positive `value` into the box (x, y, w, h), largest first. */
export function squarify<T extends { value: number }>(items: T[], x0: number, y0: number, width: number, height: number): (T & Rect)[] {
  const out: (T & Rect)[] = [];
  const total = items.reduce((s, i) => s + (i.value > 0 ? i.value : 0), 0);
  if (total <= 0 || width <= 0 || height <= 0) return out;
  const scale = (width * height) / total;
  const sorted = items
    .filter((i) => i.value > 0)
    .map((item) => ({ item, area: item.value * scale }))
    .sort((a, b) => b.area - a.area);
  let x = x0;
  let y = y0;
  let w = width;
  let h = height;
  let idx = 0;
  while (idx < sorted.length) {
    const side = Math.min(w, h);
    const row: { item: T; area: number }[] = [];
    let rowArea = 0;
    while (idx < sorted.length) {
      const next = sorted[idx];
      if (row.length === 0) {
        row.push(next);
        rowArea = next.area;
        idx++;
        continue;
      }
      const withNext = rowWorst([...row.map((r) => r.area), next.area], rowArea + next.area, side);
      const current = rowWorst(row.map((r) => r.area), rowArea, side);
      if (withNext <= current) {
        row.push(next);
        rowArea += next.area;
        idx++;
      } else {
        break;
      }
    }
    if (w >= h) {
      const rw = rowArea / h;
      let cy = y;
      for (const r of row) {
        const rh = r.area / rw;
        out.push({ ...r.item, x, y: cy, w: rw, h: rh });
        cy += rh;
      }
      x += rw;
      w -= rw;
    } else {
      const rh = rowArea / w;
      let cx = x;
      for (const r of row) {
        const rw = r.area / rh;
        out.push({ ...r.item, x: cx, y, w: rw, h: rh });
        cx += rw;
      }
      y += rh;
      h -= rh;
    }
  }
  return out;
}

// ---- Unblock ----
export interface ZoneInfo { zoneId: number | null; zoneName: string; hostUrl: string; referrerUrl: string }

const ZONE_NAMES: Record<number, string> = { 0: "Local computer", 1: "Local intranet", 2: "Trusted sites", 3: "Internet", 4: "Restricted sites" };

/** Parse the contents of a :Zone.Identifier stream (INI syntax). */
export function parseZone(raw: string): ZoneInfo {
  const get = (k: string) => {
    const m = new RegExp(`^\\s*${k}\\s*=\\s*(.*)$`, "im").exec(raw);
    return m ? m[1].trim() : "";
  };
  const zid = get("ZoneId");
  const zoneId = /^\d+$/.test(zid) ? Number(zid) : null;
  return {
    zoneId,
    zoneName: zoneId != null ? (ZONE_NAMES[zoneId] ?? `Zone ${zoneId}`) : "",
    hostUrl: get("HostUrl"),
    referrerUrl: get("ReferrerUrl"),
  };
}

// ---- Uninstall leftovers ----
const GENERIC_TOKENS = new Set(
  "microsoft corporation inc ltd llc gmbh software studio studios app application applications desktop the of for version x64 x86 32-bit 64-bit pro free client player runtime update updater setup tool tools suite kit engine driver drivers program programs win windows pc sdk team platform services service system co".split(" "),
);

/** Lowercase alphanumeric-compact form of an app or folder name. */
export function compactName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Distinctive words of an app name (generic software words removed). */
export function appNameTokens(appName: string): string[] {
  const words = appName
    .toLowerCase()
    .replace(/\(x86\)|\(x64\)/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !GENERIC_TOKENS.has(w));
  return [...new Set(words)];
}

export interface LeftoverMatch extends LeftoverFolder { score: number }

/** Folders in the Apps/Program Data roots whose name looks like the uninstalled app. */
export function findLeftoverCandidates(appName: string, folders: LeftoverFolder[]): LeftoverMatch[] {
  const tokens = appNameTokens(appName).filter((t) => t.length >= 4);
  const full = compactName(appName);
  const out: LeftoverMatch[] = [];
  for (const f of folders) {
    const fc = compactName(f.name);
    if (fc.length < 3) continue;
    let score = 0;
    if (full.length >= 4 && fc === full) score = 3;
    for (const t of tokens) {
      if (fc === compactName(t)) score = Math.max(score, 3);
      else if (fc.startsWith(compactName(t))) score = Math.max(score, 2);
      else if (fc.length >= 4 && fc.includes(compactName(t))) score = Math.max(score, 1);
    }
    if (score === 0 && full.length >= 4 && fc.includes(full)) score = 3;
    if (score > 0) out.push({ ...f, score });
  }
  return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

// ---- Startup items ----
const KIND_ORDER: Record<string, number> = { registry: 0, folder: 1, task: 2 };

/** Order of the sections: user registry, machine registry, machine 32-bit, user folder, all-users folder, tasks. */
function locationRank(it: StartupItem): number {
  if (it.kind === "registry") return it.scope === "user" ? 0 : /32-bit/.test(it.location) ? 2 : 1;
  if (it.kind === "folder") return it.scope === "user" ? 3 : 4;
  return 5;
}

export function sortStartup(items: StartupItem[]): StartupItem[] {
  return [...items].sort((a, b) => {
    const k = (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9);
    if (k) return k;
    const r = locationRank(a) - locationRank(b);
    if (r) return r;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
}

export interface StartupGroup { location: string; items: StartupItem[] }

export function groupStartup(items: StartupItem[]): StartupGroup[] {
  const sorted = sortStartup(items);
  const groups: StartupGroup[] = [];
  const byLocation = new Map<string, StartupGroup>();
  for (const it of sorted) {
    let g = byLocation.get(it.location);
    if (!g) {
      g = { location: it.location, items: [] };
      byLocation.set(it.location, g);
      groups.push(g);
    }
    g.items.push(it);
  }
  return groups;
}

/** Extract the executable name from a Windows command line (for a friendlier list). */
export function commandExe(cmd: string): string {
  const m = /^"([^"]+)"|^(\S+)/.exec(cmd.trim());
  const p = (m?.[1] ?? m?.[2] ?? "").replace(/^\\\?\\/, "");
  const b = p.split(/[\\/]/).pop() ?? p;
  return b.replace(/\.exe$/i, "");
}

/** Folder name/path for the Storage Explorer breadcrumbs. */
export function storagePathParts(path: string): string[] {
  const p = path.replace(/\\+$/, "");
  return p.split(/\\/).filter(Boolean);
}
