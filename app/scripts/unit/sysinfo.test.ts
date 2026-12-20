// Unit tests for the System Info Report pure logic: formatters, privacy redaction, section and report builders.
// Run: node scripts/unit/sysinfo.test.ts
import * as S from "../../src/lib/sysinfo.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ---------- formatters ----------
eq(S.fmtBytes(17179869184), "16 GB", "16 GiB stick");
eq(S.fmtBytes(33408012288), "31.1 GB", "usable RAM keeps one decimal");
eq(S.fmtBytes(2000398934016), "1.8 TB", "2 TB SSD in binary units");
eq(S.fmtBytes(12878610432), "12 GB", "12 GB VRAM rounds");
eq(S.fmtBytes(512), "512 B", "bytes");
eq(S.fmtBytes(1536), "1.5 KB", "fractional KB");
eq(S.fmtBytes(250 * 1024 ** 3), "250 GB", "three digits drop decimals");
eq(S.fmtBytes(null), "", "null bytes");
eq(S.fmtBytes(-1), "", "negative bytes");
eq(S.fmtMHz(4201), "4.20 GHz", "GHz");
eq(S.fmtMHz(800), "800 MHz", "MHz");
eq(S.fmtMHz(0), "", "zero clock");
eq(S.fmtDuration(52678078), "14 h 37 min", "hours");
eq(S.fmtDuration(3 * 86400000 + 4 * 3600000 + 5 * 60000), "3 d 4 h 5 min", "days");
eq(S.fmtDuration(59000), "0 min", "under a minute");
eq(S.cimToIso("20240115083000.000000+060"), "2024-01-15T08:30:00+01:00", "CIM with offset");
eq(S.cimToIso("20221231235959.500000-300"), "2022-12-31T23:59:59-05:00", "CIM negative offset");
eq(S.cimToIso("20230505******.******+***"), "2023-05-05T00:00:00", "CIM with asterisks");
eq(S.cimToIso("20241315000000.000000+000"), null, "CIM invalid month");
eq(S.cimToIso("garbage"), null, "CIM garbage");
eq(S.fmtDate("20231016000000.000000-000"), "2023-10-16", "fmtDate from CIM");
eq(S.fmtDate("2026-02-06T00:00:00+00:00"), "2026-02-06", "fmtDate from ISO keeps the calendar date");
eq(S.fmtDate(null), "", "fmtDate null");
ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(S.fmtDateTime("2026-12-19T10:30:45+01:00")), "fmtDateTime shape");
eq(S.fmtLinkSpeed(1201000000), "1.2 Gbit/s", "Wi-Fi speed");
eq(S.fmtLinkSpeed(100000000), "100 Mbit/s", "100 Mbit");
eq(S.fmtLinkSpeed(9223372036854775807), "", "unplugged adapters report 2^63-1");
eq(S.driveKind(4, 17), "NVMe SSD", "NVMe");
eq(S.driveKind(4, 11), "SATA SSD", "SATA SSD");
eq(S.driveKind(3, 7), "USB HDD", "USB HDD");
eq(S.driveKind(0, 11), "SATA", "unknown media");
eq(S.driveKind(null, null), "Unknown type", "nothing known");
eq(S.healthName(0), "Healthy", "health");
eq(S.memoryTypeName(34), "DDR5", "DDR5");
eq(S.dotNetFrameworkVersion(534296), "4.8.1", ".NET 4.8.1");
eq(S.dotNetFrameworkVersion(528040), "4.8", ".NET 4.8 boundary");
eq(S.dotNetFrameworkVersion(461814), "4.7.2", ".NET 4.7.2");
eq(S.dotNetFrameworkVersion(100), "", "below 4.5");
ok(S.isPlaceholder("Default string") && S.isPlaceholder("To be filled by O.E.M.") && S.isPlaceholder("0") && S.isPlaceholder(" "), "placeholders");
ok(!S.isPlaceholder("1A2B3C4D") && !S.isPlaceholder("B650 GAMING X AX"), "real values are not placeholders");

// ---------- IP / MAC detection ----------
ok(S.isIPv6("fe80::7f8c:c314:49ef:7d84"), "link-local IPv6");
ok(S.isIPv6("2a04:9740:5c:be00:3cdc:767b:a007:833e"), "full IPv6");
ok(S.isIPv6("::1") && S.isIPv6("fe80::1%12"), "loopback and zone id");
ok(!S.isIPv6("12:30:45"), "a time is not IPv6");
ok(!S.isIPv6("1::2::3"), "two :: are invalid");
ok(!S.isIPv6("00:11:22:33:44:55"), "a MAC is not IPv6");

const H = S.HIDDEN;
eq(S.redactText("WLAN 00:11:22:33:44:55 and A8-41-F4-2A-24-E1.", []), `WLAN ${H} and ${H}.`, "MACs with colons and dashes");
eq(S.redactText("ip 192.168.178.178, gw 192.168.178.1.", []), `ip ${H}, gw ${H}.`, "IPv4 incl. at sentence end");
eq(S.redactText("addr fe80::7f8c:c314:49ef:7d84%12 / 2a04:9740:5c:be00:3cdc:767b:a007:833e", []), `addr ${H} / ${H}`, "IPv6 compressed, zone and full");
eq(S.redactText("Windows 10.0.26300 build 26300.10248 at 12:30:45", []), "Windows 10.0.26300 build 26300.10248 at 12:30:45", "versions, builds and times survive");
eq(S.redactText("256.1.1.1 is no address", []), "256.1.1.1 is no address", "out-of-range octets survive");
eq(S.redactText("1.2.3.4", [], false), "1.2.3.4", "pattern sweep can be skipped for version fields");
eq(S.redactText(`C:\\Users\\jdoe\\Desktop on TEST-PC (test-pc)`, ["TEST-PC", "jdoe"]), `C:\\Users\\${H}\\Desktop on ${H} (${H})`, "names inside other strings, case-insensitive");
eq(S.redactText("Alexander and alexa stay", ["jdoe"]), "Alexander and alexa stay", "names only as whole tokens");
eq(S.redactText("price $5 (a+b)", ["$5 (a+b)"]), `price ${H}`, "regex characters in secrets are escaped");

// ---------- fixtures (shaped like real backend output) ----------
const RAW: Record<S.SectionId, unknown> = {
  windows: {
    caption: "Microsoft Windows 11 Pro", edition_id: "Professional", display_version: "26H2", version: "10.0.26300", build: "26300", ubr: 10248,
    arch: "64-Bit", install_date: "2026-10-02T22:06:56+00:00", last_boot: "2026-12-19T10:30:45+01:00", uptime_ms: 52678078,
    computer_name: "TEST-PC", user_name: "jdoe", product_id: "00000-00000-00000-AA000", manufacturer: "Gigabyte Technology Co., Ltd.",
    model: "B650 GAMING X AX", system_type: "x64-based PC", wmi_error: null,
  },
  cpu: { processors: [{ name: "AMD Ryzen 7 7800X3D 8-Core Processor", manufacturer: "AuthenticAMD", cores: 8, threads: 16, base_mhz: 4201, current_mhz: 4201, l2_kb: 8192, l3_kb: 98304, socket: "AM5", virtualization: true }] },
  gpu: {
    adapters: [
      { name: "NVIDIA GeForce RTX 4070 SUPER", vendor: "NVIDIA", driver_version: "32.0.16.1714", driver_date: "2026-09-17T00:00:00+00:00", vram: 12878610432, adapter_ram: null, processor: "x" },
      { name: "AMD Radeon(TM) Graphics", vendor: "Advanced Micro Devices, Inc.", driver_version: "1.2.3.4", driver_date: null, vram: null, adapter_ram: 536870912, processor: "y" },
    ],
  },
  memory: {
    total: 33408012288, available: 20470374400, load_percent: 38, slots: 4, max_capacity_kb: 134217728, sticks_error: null,
    sticks: [
      { capacity: 17179869184, speed: 6000, configured_speed: 4800, bank: "P0 CHANNEL A", slot: "DIMM 1", manufacturer: "G.SKILL", part_number: "F5-6000J3038F16G", serial: "1A2B3C4D", memory_type: 34, form_factor: 8 },
      { capacity: 17179869184, speed: 6000, configured_speed: 4800, bank: "P0 CHANNEL B", slot: "DIMM 2", manufacturer: "G.SKILL", part_number: "F5-6000J3038F16G", serial: "5E6F7A8B", memory_type: 34, form_factor: 8 },
    ],
  },
  board: {
    board_manufacturer: "Gigabyte Technology Co., Ltd.", board_product: "B650 GAMING X AX", board_version: "Default string", board_serial: "MB-SERIAL-77731",
    bios_vendor: "American Megatrends International, LLC.", bios_version: "F40", bios_date: "2026-02-06T00:00:00+00:00", bios_serial: "Default string",
    smbios: "3.8", firmware: "uefi", secure_boot: true, wmi_error: null,
  },
  tpm: { present: true, version: 2, interface: 3, enabled: null, activated: null, owned: null, manufacturer: null, manufacturer_version: null, spec_version: null, details_error: "needs administrator" },
  drives: {
    disks: [{
      number: 0, name: "Samsung SSD 980 PRO 2TB", model: "Samsung SSD 980 PRO 2TB", media_type: 4, bus_type: 17, size: 2000398934016, health: 0,
      serial: "0000_1111_2222_3333.", firmware: "5B2QGXA7", spindle_rpm: null,
      volumes: [{ letter: "C", label: "TEST-PC system", fs: "NTFS", total: 1999133208576, free: 1188502499328 }],
    }],
  },
  smart: { disks: [{ number: 0, name: "Samsung SSD 980 PRO 2TB", temperature: 38, temperature_max: 70, wear: 3, read_errors: 0, write_errors: 0, power_on_hours: 4211, start_stop: 900 }] },
  displays: { displays: [{ device: "\\\\.\\DISPLAY1", adapter: "NVIDIA GeForce RTX 4070 SUPER", primary: true, monitor: "Q27G2WG4", monitor_maker: "AOC", width: 2560, height: 1440, refresh_hz: 120, max_refresh_hz: 144, max_width: 2560, max_height: 1440, bits_per_pixel: 32 }] },
  network: {
    ips_included: true,
    adapters: [
      { name: "Realtek 8852CE WiFi 6E PCI-E NIC", connection: "jdoe's WLAN", mac: "00:11:22:33:44:55", speed: 1201000000, status: 2, enabled: true, manufacturer: "Realtek",
        ips: ["192.168.178.178", "fe80::7f8c:c314:49ef:7d84", "2a04:9740:5c:be00:3cdc:767b:a007:833e"], gateways: ["192.168.178.1"] },
      { name: "Realtek Gaming 2.5GbE Family Controller", connection: "Ethernet", mac: "74-56-3C-B6-A8-FD", speed: 9223372036854775807, status: 7, enabled: false, manufacturer: "Realtek", ips: null, gateways: null },
    ],
  },
  runtimes: {
    framework4_release: 534296, framework4_version: "4.8.10008", framework35: true,
    dotnet: [{ name: "Microsoft.NETCore.App", version: "9.0.23", arch: "x64" }, { name: "Microsoft.NETCore.App", version: "10.0.12", arch: "x64" }],
    vcpp: [{ name: "Microsoft Visual C++ v14 Redistributable (x64) - 14.51.36247", version: "14.51.36247.0" }],
  },
};

const sections = S.SECTIONS.map((d) => S.buildSection(d.id, RAW[d.id]));
const byId = (id: S.SectionId) => sections.find((s) => s.id === id)!;
const val = (s: S.Section, label: string) => [...s.fields, ...s.groups.flatMap((g) => g.fields)].find((x) => x.label === label)?.value;

// ---------- section builders ----------
eq(byId("windows").summary, "Windows 11 Pro 26H2, build 26300.10248, 64-Bit, up 14 h 37 min", "windows summary");
eq(val(byId("windows"), "Installed"), "2026-10-02", "install date");
eq(byId("cpu").summary, "AMD Ryzen 7 7800X3D 8-Core Processor · 8 cores / 16 threads · 4.20 GHz", "cpu summary");
eq(val(byId("cpu"), "L3 cache"), "96 MB", "L3 cache size");
eq(byId("gpu").groups.map((g) => val({ ...byId("gpu"), fields: g.fields, groups: [] }, "Video memory")), ["12 GB", "512 MB"], "VRAM from registry, then AdapterRAM");
eq(byId("memory").summary, "32 GB DDR5, 2 × 16 GB, 4800 MT/s", "memory summary");
eq(val(byId("memory"), "Speed"), "4800 MT/s (rated 6000)", "configured vs rated speed");
eq(val(byId("memory"), "Slots used"), "2 of 4", "slots");
eq(val(byId("board"), "Board revision"), undefined, "placeholder board revision dropped");
eq(val(byId("board"), "Secure Boot"), "On", "secure boot");
ok(byId("board").summary.includes("BIOS F40 (2026-02-06)") && byId("board").summary.includes("UEFI"), "board summary");
eq(byId("tpm").summary, "TPM 2.0", "tpm summary");
ok(byId("tpm").notes[0].includes("administrator"), "tpm admin note");
eq(byId("drives").summary, "Samsung SSD 980 PRO 2TB (NVMe SSD, 1.8 TB, Healthy)", "drives summary");
eq(byId("smart").summary, "Disk 0: 38 °C, wear 3 %", "smart summary");
eq(val(byId("displays"), "Resolution"), "2560 × 1440 @ 120 Hz", "display resolution");
eq(val(byId("displays"), "Highest refresh at this resolution"), "144 Hz", "max refresh");
eq(byId("network").summary, "Realtek 8852CE WiFi 6E PCI-E NIC (Connected, 1.2 Gbit/s)", "network summary lists connected adapters");
eq(val(byId("network"), "Link speed"), "1.2 Gbit/s", "link speed");
eq(byId("runtimes").summary, ".NET Framework 4.8.1 · .NET 10.0.12, 9.0.23 · 1 Visual C++ runtimes", "runtimes summary sorts versions");
eq(S.buildSection("cpu", { processors: [] }).summary, "", "empty sections build");
eq(S.buildSection("smart", { disks: [] }).summary, "No reliability counters reported", "no smart data");

// ---------- privacy ----------
const SECRETS = [
  "TEST-PC", "jdoe", "00000-00000-00000-AA000", "1A2B3C4D", "5E6F7A8B", "MB-SERIAL-77731", "0000_1111_2222_3333",
  "00:11:22:33:44:55", "74-56-3C-B6-A8-FD", "192.168.178.178", "192.168.178.1", "fe80::7f8c:c314:49ef:7d84", "2a04:9740:5c:be00:3cdc:767b:a007:833e",
];
const entries: S.Entry[] = S.SECTIONS.map((d) => ({ id: d.id, title: d.title, section: byId(d.id) }));
entries.push({ id: "runtimes", title: "Failed one", error: "Probe failed on TEST-PC" });
const meta = (privacy: boolean): S.ReportMeta => ({ generated: "2026-12-20 12:00", privacy, app: "Kit 0.11.0" });

const red = S.redactEntries(entries, true);
const formats: [string, string][] = [
  ["support", S.reportSupport(red, meta(true))],
  ...(["txt", "md", "json", "html"] as S.ExportFormat[]).map((fmt): [string, string] => [fmt, S.buildReport(fmt, red, meta(true))]),
];
for (const [fmt, text] of formats) {
  const low = text.toLowerCase();
  const leaked = SECRETS.filter((s) => low.includes(s.toLowerCase()));
  eq(leaked, [], `privacy on: nothing private in ${fmt}`);
  ok(text.includes(H), `privacy on: ${fmt} shows the hidden marker`);
}
const redWin = red.find((e) => e.id === "windows")!.section!;
eq(val(redWin, "Computer name"), H, "computer name hidden");
eq(val(redWin, "Build"), "26300.10248", "build survives redaction");
eq(red.find((e) => e.id === "gpu")!.section!.groups[1].fields.find((x) => x.label === "Driver version")?.value, "1.2.3.4", "IPv4-looking driver version survives (plain field)");
eq(val(red.find((e) => e.id === "drives")!.section!, "Volumes"), `C: “${H} system” 1.1 TB free of 1.8 TB (NTFS)`, "computer name swept from a volume label");
eq(red.find((e) => e.title === "Failed one")!.error, `Probe failed on ${H}`, "errors are swept too");
eq(val(red.find((e) => e.id === "board")!.section!, "BIOS serial"), H, "placeholder serial fields are hidden too");
eq(val(red.find((e) => e.id === "network")!.section!, "Connection"), `${H}'s WLAN`, "user name swept from a connection name");
ok(S.redactEntries(entries, false) === entries, "privacy off returns the input unchanged");
const open = S.reportJson(entries, meta(false));
ok(SECRETS.every((s) => open.toLowerCase().includes(s.toLowerCase())), "privacy off: details present in JSON");

// ---------- report formats ----------
const json = JSON.parse(S.reportJson(red, meta(true)));
eq(json.privacy, true, "json privacy flag");
eq(json.sections[0].fields.Edition, "Windows 11 Pro", "json fields keyed by label");
eq(json.sections.at(-1).error, `Probe failed on ${H}`, "json error entry");
const md = S.reportMarkdown(red, meta(true));
ok(md.startsWith("# System information") && md.includes("## Processor") && md.includes("| Cores | 8 |"), "markdown tables");
ok(md.includes("### DIMM 1 (P0 CHANNEL A)"), "markdown group headings");
const support = S.reportSupport(red, meta(true));
ok(support.includes("- **Processor:** AMD Ryzen 7 7800X3D") && support.split("\n").length < 20, "support markdown is compact");
ok(support.includes("_not available (Probe failed on"), "support lists failures");
const txt = S.reportText(red, meta(true));
ok(txt.includes("PROCESSOR\n---------") && /Cores:\s+8/.test(txt), "text layout");
const loading: S.Entry[] = [{ id: "cpu", title: "Processor" }];
eq(S.reportText(loading, meta(true)).includes("PROCESSOR"), false, "sections still loading are left out");

const evil = S.buildSection("cpu", { processors: [{ name: "<script>alert(1)</script> | pipe", cores: 1, threads: 1 }] });
const evilEntries: S.Entry[] = [{ id: "cpu", title: "Processor", section: evil }];
const html = S.reportHtml(evilEntries, meta(true));
ok(!html.includes("<script>") && html.includes("&lt;script&gt;"), "html escapes values");
ok(html.startsWith("<!doctype html>") && html.includes("<style>") && !/<link|src=/.test(html), "html is standalone");
ok(S.reportMarkdown(evilEntries, meta(true)).includes("\\| pipe"), "markdown escapes pipes in tables");

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
