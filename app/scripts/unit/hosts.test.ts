import { formatEntry, isIpv4, isIpv6, newEntry, parseHosts, protectedSite, serializeHosts, validateHostname, validateHosts } from "../../src/lib/hosts.ts";

let pass = 0;
let fail = 0;
function ok(c: unknown, msg: string) {
  if (c) pass++;
  else {
    fail++;
    console.error("FAIL:", msg);
  }
}
const eq = (a: unknown, b: unknown, msg: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

const WIN = `# Copyright (c) 1993-2009 Microsoft Corp.
#
# For example:
#
#      102.54.94.97     rhino.acme.com          # source server
#       38.25.63.10     x.acme.com              # x client host

# localhost name resolution is handled within DNS itself.
#	127.0.0.1       localhost
#	::1             localhost
127.0.0.1   dev.local   api.dev.local   # my projects
  0.0.0.0	ads.example.com
`;

// lossless
const lines = parseHosts(WIN);
eq(serializeHosts(lines), WIN, "unchanged round trip is lossless");
eq(serializeHosts(parseHosts("")), "", "empty");
eq(serializeHosts(parseHosts("a\n\n\nb")), "a\n\n\nb", "blank lines kept");

// parsing
const entries = lines.filter((l) => l.kind === "entry");
eq(entries.length, 6, "entries incl. disabled");
const rhino = entries[0];
eq([rhino.enabled, rhino.ip, rhino.hosts, rhino.comment], [false, "102.54.94.97", ["rhino.acme.com"], "source server"], "disabled entry with comment");
const dev = entries.find((e) => e.ip === "127.0.0.1" && e.enabled)!;
eq(dev.hosts, ["dev.local", "api.dev.local"], "multiple hosts");
eq(dev.comment, "my projects", "inline comment");
ok(lines[0].kind === "other", "prose comment stays comment");
ok(parseHosts("# see 10.0.0.1 for details!")[0].kind === "other", "prose with IP not an entry");

// editing only rewrites changed lines
dev.enabled = false;
const out = serializeHosts(lines).split("\n");
eq(out[10], "# 127.0.0.1\tdev.local api.dev.local\t# my projects", "edited line reformatted");
eq(out[11], "  0.0.0.0\tads.example.com", "other lines untouched");
dev.enabled = true;
eq(serializeHosts(lines), WIN, "toggle back restores original raw");
lines.push(newEntry("10.0.0.2", "box.lan"));
ok(serializeHosts(lines).endsWith("\n10.0.0.2\tbox.lan"), "new entry appended");
eq(formatEntry({ enabled: true, ip: "::1", hosts: ["a"], comment: "" }), "::1\ta", "format");

// IP validation
for (const g of ["0.0.0.0", "127.0.0.1", "255.255.255.255"]) ok(isIpv4(g), `v4 ok ${g}`);
for (const b of ["256.1.1.1", "1.2.3", "01.2.3.4", "1.2.3.4.5", "a.b.c.d", ""]) ok(!isIpv4(b), `v4 bad ${b}`);
for (const g of ["::1", "::", "fe80::1%eth0", "2001:db8::8a2e:370:7334", "1:2:3:4:5:6:7:8", "::ffff:192.168.1.1", "1::"]) ok(isIpv6(g), `v6 ok ${g}`);
for (const b of ["1:2:3:4:5:6:7:8:9", "1::2::3", "12345::", ":1", "1:2:3:4:5:6:7", "::ffff:999.1.1.1", "g::1"]) ok(!isIpv6(b), `v6 bad ${b}`);

// hostname validation
for (const g of ["localhost", "a.b-c.com", "x1.example.org.", "a".repeat(63) + ".com"]) eq(validateHostname(g), null, `host ok ${g}`);
for (const b of ["*.ads.com", "a..b", "-a.com", "a-.com", "a_b.com", "a".repeat(64) + ".com", ("a".repeat(60) + ".").repeat(5), "1.2.3.4", ""]) ok(validateHostname(b) !== null, `host bad ${b}`);

// duplicates + warnings + errors
const v = parseHosts("127.0.0.1 a.test\n127.0.0.1 A.test\n10.0.0.1 a.test\n::1 a.test\n# 1.1.1.1 a.test\n0.0.0.0 www.google.com\n127.0.0.1 my.bank.example\n999.0.0.1 x.test\n1.2.3.4 bad_host");
const iss = validateHosts(v);
const msgs = (i: number) => iss.filter((x) => x.id === v[i].id);
eq(msgs(0).length, 0, "first is fine");
ok(msgs(1)[0]?.level === "warn" && /Duplicate/.test(msgs(1)[0].msg), "case-insensitive duplicate");
ok(/already mapped to 127.0.0.1/.test(msgs(2)[0]?.msg ?? ""), "conflicting mapping");
eq(msgs(3).length, 0, "IPv6 mapping of same host is fine");
eq(msgs(4).length, 0, "disabled entry not a duplicate");
ok(/Google/.test(msgs(5)[0]?.msg ?? ""), "google override warns");
ok(/bank-like/.test(msgs(6)[0]?.msg ?? ""), "bank-like warns");
ok(msgs(7)[0]?.level === "error", "bad IP error");
ok(msgs(8)[0]?.level === "error", "bad hostname error");
eq(protectedSite("windowsupdate.com"), "Windows Update", "exact");
eq(protectedSite("dev.local"), null, "unprotected");
ok(validateHosts([newEntry("127.0.0.1")]).some((i) => /at least one/.test(i.msg)), "no hostname error");

console.log(`hosts: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
