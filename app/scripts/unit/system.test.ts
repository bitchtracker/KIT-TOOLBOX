// Unit tests for the Phase 3 system utility pure logic: Wi-Fi XML parsing and QR payloads, zone
// identifiers, treemap layout, leftover matching, startup sorting, formatting.
// Run: node scripts/unit/system.test.ts
import * as S from "../../src/lib/system.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// ---------- XML / Wi-Fi ----------
eq(S.decodeXml("A &amp; B &lt;c&gt; &#x41; &#66;"), "A & B <c> A B", "decodeXml entities and numeric refs");
eq(S.decodeXml("<![CDATA[raw & stuff]]>"), "raw & stuff", "decodeXml CDATA");
eq(S.xmlTag("<a><x> one </x></a>", "x"), "one", "xmlTag trims");

const WPA_XML = `<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>Café &amp; Bar</name>
  <SSIDConfig><SSID><hex>0043</hex><name></name></SSID><nonBroadcast>false</nonBroadcast></SSIDConfig>
  <connectionType>ESS</connectionType>
  <MSM><security>
    <authEncryption>
      <authentication>WPA2PSK</authentication>
      <encryption>AES</encryption>
      <useOneX>false</useOneX>
    </authEncryption>
    <sharedKey>
      <keyType>passPhrase</keyType>
      <protected>false</protected>
      <keyMaterial>s3cr;t,pass:wo"rd\\x</keyMaterial>
    </sharedKey>
  </security></MSM>
</WLANProfile>`;

{
  const p = S.parseWifiProfile("Café & Bar", WPA_XML);
  eq(p.ssid, "Café & Bar", "wifi ssid from profile name");
  eq(p.key, 's3cr;t,pass:wo"rd\\x', "wifi keyMaterial kept verbatim");
  eq(p.auth, "WPA", "WPA2PSK → WPA");
  ok(/WPA2PSK/.test(p.security) && /AES/.test(p.security), "security label");
  ok(!p.hidden, "not hidden");
  eq(S.wifiEscape('a;b,c:d"e\\f'), 'a\\;b\\,c\\:d\\"e\\\\f', "wifi escape rules");
  const qr = S.wifiQrString(p);
  eq(qr, 'WIFI:T:WPA;S:Café & Bar;P:s3cr\\;t\\,pass\\:wo\\"rd\\\\x;;', "WPA QR payload");
  ok(qr.startsWith("WIFI:") && qr.endsWith(";;"), "QR payload framing");
}

{
  const open = `<?xml version="1.0"?><WLANProfile><SSIDConfig><nonBroadcast>true</nonBroadcast></SSIDConfig>
    <MSM><security><authEncryption><authentication>open</authentication><encryption>none</encryption></authEncryption></security></MSM></WLANProfile>`;
  const p = S.parseWifiProfile("Free WiFi", open);
  eq(p.auth, "nopass", "open network → nopass");
  eq(p.key, "", "open network has no key");
  ok(p.hidden, "nonBroadcast → hidden");
  eq(S.wifiQrString(p), "WIFI:T:nopass;S:Free WiFi;H:true;;", "open hidden QR (no P field)");
}

{
  const wep = `<WLANProfile><MSM><security><authEncryption><authentication>WEP</authentication><encryption>WEP</encryption></authEncryption>
    <sharedKey><keyMaterial>abcde</keyMaterial></sharedKey></security></MSM></WLANProfile>`;
  const p = S.parseWifiProfile("Old", wep);
  eq(p.auth, "WEP", "WEP auth");
  eq(S.wifiQrString(p), "WIFI:T:WEP;S:Old;P:abcde;;", "WEP QR payload");
  eq(S.parseWifiProfile("Broken", "").auth, "nopass", "empty XML falls back to open");
}

// ---------- formatting ----------
eq(S.fmtClock(0), "0:00", "clock 0");
eq(S.fmtClock(59), "0:59", "clock seconds");
eq(S.fmtClock(60), "1:00", "clock minute");
eq(S.fmtClock(3661), "1:01:01", "clock hour");
eq(S.fmtClock(-5), "0:00", "clock negative");
eq(S.fmtMbps(0), "0 Mbps", "mbps 0");
eq(S.fmtMbps(8.25), "8.25 Mbps", "mbps < 10");
eq(S.fmtMbps(42.44), "42.4 Mbps", "mbps < 100");
eq(S.fmtMbps(123.6), "124 Mbps", "mbps >= 100");
eq(S.fmtRate(3.14159), "3.14 MB/s", "rate < 10");
eq(S.fmtRate(55.54), "55.5 MB/s", "rate >= 10");
eq(S.fmtRate(0), "0 MB/s", "rate 0");
eq(S.fmtRate(1234, "IOPS"), "1234 IOPS", "rate custom unit");

// ---------- treemap ----------
{
  const items = [50, 25, 15, 10].map((value, i) => ({ value, id: i }));
  const rects = S.squarify(items, 0, 0, 100, 50);
  eq(rects.length, 4, "all items laid out");
  const area = rects.reduce((s, r) => s + r.w * r.h, 0);
  ok(Math.abs(area - 5000) < 1e-6, `areas cover the box (${area})`);
  for (const r of rects) {
    ok(r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.w <= 100 + 1e-6 && r.y + r.h <= 50 + 1e-6, `rect stays inside (${JSON.stringify(r)})`);
    ok(r.w >= 0 && r.h >= 0, "no negative sizes");
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6;
      ok(!overlap, `rects ${i} and ${j} don't overlap`);
    }
  }
  const byId = new Map(rects.map((r) => [r.id, r]));
  ok(byId.get(0)!.w * byId.get(0)!.h > byId.get(1)!.w * byId.get(1)!.h * 1.9, "bigger value gets bigger area");
  ok(byId.get(0)!.w * byId.get(0)!.h > byId.get(2)!.w * byId.get(2)!.h, "sorted by size");
  eq(S.squarify([{ value: 10 }], 0, 0, 40, 20).length, 1, "single item");
  const one = S.squarify([{ value: 10 }], 5, 5, 40, 20)[0];
  eq([one.x, one.y, one.w, one.h], [5, 5, 40, 20], "single item fills the box");
  eq(S.squarify([], 0, 0, 10, 10), [], "empty list");
  eq(S.squarify([{ value: 0 }], 0, 0, 10, 10), [], "zero value ignored");
  const wide = S.squarify([{ value: 1 }, { value: 1 }, { value: 1 }, { value: 1 }, { value: 1 }], 0, 0, 300, 50);
  ok(wide.every((r) => r.w > 0 && r.h > 0), "wide box produces positive rects");
}

// ---------- zone identifier ----------
{
  const z = S.parseZone("[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/download/file.zip\r\nReferrerUrl=https://example.com/page\r\n");
  eq(z.zoneId, 3, "zone id");
  eq(z.zoneName, "Internet", "zone name");
  eq(z.hostUrl, "https://example.com/download/file.zip", "host url");
  eq(z.referrerUrl, "https://example.com/page", "referrer url");
  const blank = S.parseZone("");
  eq([blank.zoneId, blank.zoneName, blank.hostUrl], [null, "", ""], "empty zone stream");
  eq(S.parseZone("ZoneId=99").zoneName, "Zone 99", "unknown zone name");
  eq(S.parseZone("zoneid = 1").zoneId, 1, "case-insensitive key, spaces allowed");
}

// ---------- uninstall leftovers ----------
{
  eq(S.compactName("Visual Studio Code"), "visualstudiocode", "compact name");
  const tokens = S.appNameTokens("7-Zip 23.01 (x64)");
  ok(tokens.includes("zip") && !tokens.includes("x64") && !tokens.includes("23") && !tokens.includes("01"), `7-Zip tokens: ${tokens}`);
  const folders = [
    { root: "AppData\\Roaming", name: "Code", path: "r\\Code" },
    { root: "AppData\\Local", name: "VisualStudio", path: "l\\VisualStudio" },
    { root: "AppData\\Local", name: "Temp", path: "l\\Temp" },
    { root: "ProgramData", name: "Microsoft", path: "p\\Microsoft" },
    { root: "AppData\\Local", name: "7-Zip", path: "l\\7-Zip" },
    { root: "AppData\\Roaming", name: "OtherApp", path: "r\\OtherApp" },
  ];
  const m1 = S.findLeftoverCandidates("7-Zip", folders);
  eq(m1.map((m) => m.name), ["7-Zip"], "7-Zip matches only its own folder");
  const m2 = S.findLeftoverCandidates("Visual Studio Code", folders);
  ok(m2.some((m) => m.name === "VisualStudio") && m2.some((m) => m.name === "Code"), `VS Code matches: ${m2.map((x) => x.name)}`);
  ok(!m2.some((m) => m.name === "Temp" || m.name === "Microsoft" || m.name === "OtherApp"), "no unrelated folders");
  eq(S.findLeftoverCandidates("Abc", [{ root: "r", name: "Abc Player", path: "p" }]).length, 0, "3-letter names don't match loosely");
  eq(S.findLeftoverCandidates("Acme", [{ root: "r", name: "Acme Player", path: "p" }, { root: "r", name: "Unrelated", path: "q" }]).map((m) => m.path), ["p"], "short distinctive word matches by prefix only");
  const m3 = S.findLeftoverCandidates("Acme Player", [{ root: "r", name: "Acme Player", path: "p1" }, { root: "r", name: "acmeplayer-data", path: "p2" }]);
  eq(m3.map((m) => m.path), ["p1", "p2"], "exact name beats contains; both found");
  eq(m3.find((x) => x.path === "p1")?.score, 3, "exact match scores 3");
  eq(m3.find((x) => x.path === "p2")?.score, 2, "partial match scores 2");
}

// ---------- startup items ----------
{
  const items: S.StartupItem[] = [
    { id: "task|\\Foo", name: "Foo", command: "\\Foo", location: "Task Scheduler", kind: "task", scope: "machine", enabled: true },
    { id: "reg|hklm|x|B", name: "Bravo", command: '"C:\\Program Files\\B\\b.exe" -x', location: "Registry (all users)", kind: "registry", scope: "machine", enabled: true },
    { id: "folder|user|a.lnk", name: "a.lnk", command: "c", location: "Startup folder (user)", kind: "folder", scope: "user", enabled: false },
    { id: "reg|hku|x|Zed", name: "Zed", command: "C:\\Zed\\zed.exe", location: "Registry (current user)", kind: "registry", scope: "user", enabled: true },
  ];
  const sorted = S.sortStartup(items);
  eq(sorted.map((i) => i.id), ["reg|hku|x|Zed", "reg|hklm|x|B", "folder|user|a.lnk", "task|\\Foo"], "sort: user registry, machine registry, folder, task");
  const g = S.groupStartup(items);
  eq(g.map((x) => x.location), ["Registry (current user)", "Registry (all users)", "Startup folder (user)", "Task Scheduler"], "group order");
  eq(g.map((x) => x.items.length), [1, 1, 1, 1], "group sizes");
  eq(S.commandExe('"C:\\Program Files\\App\\app.exe" --minimized'), "app", "quoted exe name");
  eq(S.commandExe("rundll32.exe foo.dll,Bar"), "rundll32", "unquoted exe name");
  eq(S.commandExe('\\\\?\\C:\\Tools\\thing.exe /x'), "thing", "verbatim prefix stripped");
}

// ---------- storage path ----------
eq(S.storagePathParts("C:\\Users\\jdoe\\Downloads\\"), ["C:", "Users", "jdoe", "Downloads"], "storage path parts");
eq(S.storagePathParts("C:\\"), ["C:"], "drive root parts");

// ---------- review regressions ----------
{
  const wepOpen = `<WLANProfile><MSM><security><authEncryption><authentication>open</authentication><encryption>WEP</encryption></authEncryption>
    <sharedKey><keyMaterial>abc123</keyMaterial></sharedKey></security></MSM></WLANProfile>`;
  const p = S.parseWifiProfile("Old", wepOpen);
  eq(p.auth, "WEP", "open-auth WEP is still WEP");
  eq(S.wifiQrString(p), "WIFI:T:WEP;S:Old;P:abc123;;", "open-auth WEP QR includes the password");
}
{
  const items: S.StartupItem[] = [
    { id: "a", name: "Alpha", command: "a", location: "Registry (all users, 32-bit)", kind: "registry", scope: "machine", enabled: true },
    { id: "b", name: "Zulu", command: "z", location: "Registry (all users)", kind: "registry", scope: "machine", enabled: true },
    { id: "c", name: "Mike", command: "m", location: "Registry (all users, 32-bit)", kind: "registry", scope: "machine", enabled: true },
    { id: "d", name: "Bravo", command: "b", location: "Registry (all users)", kind: "registry", scope: "machine", enabled: true },
  ];
  const g = S.groupStartup(items);
  eq(g.map((x) => x.location), ["Registry (all users)", "Registry (all users, 32-bit)"], "machine registry sections stay together");
  eq(g.map((x) => x.items.map((i) => i.name)), [["Bravo", "Zulu"], ["Alpha", "Mike"]], "sorted within each section");
}

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
