// Unit tests for batch A logic modules. Run: node scripts/unit/batch-a.test.ts
import assert from "node:assert/strict";
import { processLines, defaultOptions, sortLines, dedupeLines, shuffleLines, unescapeSep } from "../../src/lib/textlines.ts";
import { extract, groupsToCsv, luhn, maskCard, isIPv6, KINDS } from "../../src/lib/extractor.ts";
import type { Kind } from "../../src/lib/extractor.ts";
import { parseBig, toBase, twosComplement, bitLength, groupBinary, textToHex, hexToText, toRoman, fromRoman } from "../../src/lib/numbase.ts";
import { parseCron, nextRuns, describeValues } from "../../src/lib/cron.ts";
import { parseCidr, netInfo, splitByPrefix, splitIntoN, contains, formatIPv6, parseIPv6, expandIPv6 } from "../../src/lib/cidr.ts";

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    pass++;
    console.log(`PASS ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL ${name}\n     ${e instanceof Error ? e.message.split("\n").join("\n     ") : String(e)}`);
  }
}
const opts = (o: Partial<ReturnType<typeof defaultOptions>>) => ({ ...defaultOptions(), ...o });

// ---------- text lines ----------
check("lines: empty input", () => {
  const r = processLines("", defaultOptions());
  assert.equal(r.output, "");
  assert.equal(r.linesIn, 0);
});
check("lines: trim + remove empty", () => {
  const r = processLines("  a \n\n b\n   \nc", opts({ trim: true, removeEmpty: true }));
  assert.equal(r.output, "a\nb\nc");
  assert.equal(r.linesIn, 5);
  assert.equal(r.linesOut, 3);
});
check("lines: CRLF normalised", () => assert.equal(processLines("a\r\nb", defaultOptions()).output, "a\nb"));
check("lines: dedupe keeps first, counts", () => {
  const r = processLines("b\na\nb\nA\na", opts({ dedupe: true }));
  assert.equal(r.output, "b\na\nA");
  assert.equal(r.duplicates, 2);
});
check("lines: dedupe case-insensitive", () => assert.deepEqual(dedupeLines(["Foo", "foo", "FOO", "bar"], true), [["Foo", "bar"], 2]));
check("lines: natural sort", () => assert.deepEqual(sortLines(["file10", "file2", "file1"], "natural"), ["file1", "file2", "file10"]));
check("lines: sort Z-A and length", () => {
  assert.deepEqual(sortLines(["a", "c", "b"], "za"), ["c", "b", "a"]);
  assert.deepEqual(sortLines(["ccc", "a", "bb"], "length"), ["a", "bb", "ccc"]);
});
check("lines: reverse + number + prefix/suffix", () => {
  const r = processLines("x\ny", opts({ reverse: true, number: true, prefix: "<", suffix: ">" }));
  assert.equal(r.output, "1. <y>\n2. <x>");
});
check("lines: shuffle with injected rng is a permutation", () => {
  const a = ["1", "2", "3", "4", "5"];
  const s = shuffleLines(a, () => 0);
  assert.deepEqual([...s].sort(), a);
  assert.notDeepEqual(s, a);
});
check("lines: join and split with \\n escapes", () => {
  assert.equal(processLines("a\nb\nc", opts({ join: true, joinSep: ", " })).output, "a, b, c");
  assert.equal(processLines("a,b;c,d", opts({ split: true, splitSep: "," })).output, "a\nb;c\nd");
  assert.equal(unescapeSep("\\t"), "\t");
});
check("lines: plain find/replace escapes regex chars and $", () => {
  assert.equal(processLines("a.b.c", opts({ find: ".", replace: "$1" })).output, "a$1b$1c");
});
check("lines: regex find/replace with groups", () => {
  assert.equal(processLines("john smith", opts({ find: "(\\w+) (\\w+)", replace: "$2, $1", regex: true })).output, "smith, john");
});
check("lines: invalid regex gives error, no throw", () => {
  const r = processLines("abc", opts({ find: "(", regex: true }));
  assert.ok(r.error.length > 0);
  assert.equal(r.output, "abc");
});
check("lines: keep/remove containing", () => {
  assert.equal(processLines("apple\nBanana\ncherry", opts({ filterMode: "keep", filterText: "an" })).output, "Banana");
  assert.equal(processLines("apple\nBanana\ncherry", opts({ filterMode: "remove", filterText: "A" })).output, "cherry");
});

// ---------- extractor ----------
const allKinds = KINDS.map((k) => k.id);
const get = (text: string, kind: Kind, unique = true) => extract(text, [kind], { unique, sort: false, maskCards: true })[0].values;
check("extract: emails", () => assert.deepEqual(get("mail anna@example.com, Bob.X+tag@sub.mail.co.uk.", "email"), ["anna@example.com", "Bob.X+tag@sub.mail.co.uk"]));
check("extract: urls trim punctuation and parens", () => {
  assert.deepEqual(get("see https://a.com/x?y=1. and (www.b.org/path) ftp://f.net/file", "url"), ["https://a.com/x?y=1", "www.b.org/path", "ftp://f.net/file"]);
  assert.deepEqual(get("https://en.wikipedia.org/wiki/Foo_(bar)", "url"), ["https://en.wikipedia.org/wiki/Foo_(bar)"]);
});
check("extract: ipv4 rejects 999 and versions", () => assert.deepEqual(get("10.0.0.1 and 999.1.1.1 and 1.2.3.4.5 and 192.168.1.255", "ipv4"), ["10.0.0.1", "192.168.1.255"]));
check("extract: ipv6", () => {
  assert.deepEqual(get("addr 2001:db8::1 and fe80::1%eth0 and ::1, time 12:30:45", "ipv6"), ["2001:db8::1", "fe80::1", "::1"]);
  assert.ok(isIPv6("::ffff:192.168.1.1"));
  assert.ok(!isIPv6("00:1A:2B:3C:4D:5E"));
});
check("extract: phones", () => {
  const p = get("Call +49 30 1234567 or (555) 123-4567 or 0176 12345678. Year 2024, id 12345678901234567890", "phone");
  assert.deepEqual(p, ["+49 30 1234567", "(555) 123-4567", "0176 12345678"]);
});
check("extract: phones skip dates and IPs", () => assert.deepEqual(get("2024-01-15 and 15.01.2024 and 192.168.1.1", "phone"), []));
check("extract: hashtags, mentions, colors", () => {
  const t = "Hi @anna_b and @x.y! #summer2024 #fff color #FF00AA a@b.com";
  assert.deepEqual(get(t, "mention"), ["@anna_b", "@x.y"]);
  assert.deepEqual(get(t, "color"), ["#fff", "#FF00AA"]);
  // hex-looking tags yield to the colour kind when it's on, and stay hashtags when it's off
  assert.deepEqual(extract(t, ["hashtag", "color"], { unique: true, sort: false, maskCards: true }).map((g) => g.values), [["#summer2024"], ["#fff", "#FF00AA"]]);
  assert.deepEqual(get(t, "hashtag"), ["#summer2024", "#fff", "#FF00AA"]);
});
check("extract: numbers", () => assert.deepEqual(get("x 42, -3.5 and 1,234.56 and 1e3 abc12", "number"), ["42", "-3.5", "1,234.56", "1e3"]));
check("extract: dates (valid only)", () => assert.deepEqual(get("2024-02-29 2023-02-29 31.12.2024 12/31/2024 13/01/2024 2024-01-15T10:00:00Z", "date"), ["2024-02-29", "31.12.2024", "12/31/2024", "2024-01-15T10:00:00Z"]));
check("extract: MAC", () => assert.deepEqual(get("00:1A:2B:3C:4D:5E 00-1a-2b-3c-4d-5e 001a.2b3c.4d5e 00:1A:2B", "mac"), ["00:1A:2B:3C:4D:5E", "00-1a-2b-3c-4d-5e", "001a.2b3c.4d5e"]));
check("extract: cards via Luhn, masked", () => {
  assert.ok(luhn("4111111111111111"));
  assert.ok(!luhn("4111111111111112"));
  assert.deepEqual(get("card 4111 1111 1111 1111 bad 4111 1111 1111 1112", "card"), [maskCard("4111111111111111")]);
  assert.equal(maskCard("4111111111111111"), "•••• •••• •••• 1111");
});
check("extract: unique + sort + csv", () => {
  const g = extract("b@x.com a@x.com B@x.com", ["email"], { unique: true, sort: true, maskCards: true });
  assert.deepEqual(g[0].values, ["a@x.com", "b@x.com"]);
  assert.equal(groupsToCsv(g), "kind,value\r\nemail,a@x.com\r\nemail,b@x.com");
});
check("extract: empty input and all kinds no throw", () => {
  assert.deepEqual(extract("", allKinds, { unique: true, sort: true, maskCards: true }), []);
  const g = extract("((([[[ ### @@@ ::: ... 0000000000000000", allKinds, { unique: true, sort: true, maskCards: true });
  assert.equal(g.length, allKinds.length);
});

// ---------- number base ----------
const big = (s: string, b: number) => {
  const r = parseBig(s, b);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
check("num: prefixes and separators", () => {
  assert.equal(big("0xFF", 16), 255n);
  assert.equal(big("0xff", 10), 255n);
  assert.equal(big("0b1010_1010", 2), 170n);
  assert.equal(big("0o777", 8), 511n);
  assert.equal(big("1 000 000", 10), 1000000n);
  assert.equal(big("-42", 10), -42n);
});
check("num: invalid digit error", () => {
  const r = parseBig("102", 2);
  assert.equal(r.ok, false);
  assert.equal(parseBig("", 10).ok, false);
  assert.equal(parseBig("0x", 16).ok, false);
});
check("num: big values round-trip", () => {
  const n = 2n ** 200n + 12345n;
  assert.equal(big(toBase(n, 36), 36), n);
  assert.equal(toBase(255n, 16, true), "FF");
});
check("num: two's complement", () => {
  assert.deepEqual(twosComplement(-1n, 8), { bin: "11111111", hex: "FF" });
  assert.equal(twosComplement(-129n, 8), null);
  assert.equal(twosComplement(256n, 8), null);
  assert.equal(twosComplement(-2n, 16)?.hex, "FFFE");
  assert.equal(twosComplement(-1n, 64)?.hex, "FFFFFFFFFFFFFFFF");
});
check("num: bit length + byte grouping", () => {
  assert.equal(bitLength(0n), 0);
  assert.equal(bitLength(255n), 8);
  assert.equal(bitLength(-256n), 9);
  assert.equal(groupBinary(256n), "00000001 00000000");
});
check("num: text <-> hex utf-8", () => {
  assert.equal(textToHex("Hi €"), "48 69 20 E2 82 AC");
  const r = hexToText("48 69 20 e2 82 ac");
  assert.ok(r.ok && r.text === "Hi €");
  assert.equal(hexToText("ff").ok, false);
  assert.equal(hexToText("abc").ok, false);
});
check("num: roman numerals", () => {
  assert.equal(toRoman(1994), "MCMXCIV");
  assert.equal(toRoman(3999), "MMMCMXCIX");
  assert.equal(toRoman(0), null);
  assert.equal(fromRoman("mcmxciv"), 1994);
  assert.equal(fromRoman("IIII"), null);
  assert.equal(fromRoman(""), null);
});

// ---------- cron ----------
const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
const runs = (expr: string, from: Date, n = 3) => nextRuns(parseCron(expr), from, n).map(fmt);
const FROM = new Date(2026, 0, 1, 10, 7, 30); // Thu 1 Jan 2026 10:07:30 local
check("cron: every 5 minutes", () => assert.deepEqual(runs("*/5 * * * *", FROM), ["2026-01-01 10:10:00", "2026-01-01 10:15:00", "2026-01-01 10:20:00"]));
check("cron: weekdays 08:30 (Jan 1 2026 is Thu)", () => assert.deepEqual(runs("30 8 * * MON-FRI", FROM), ["2026-01-02 08:30:00", "2026-01-05 08:30:00", "2026-01-06 08:30:00"]));
check("cron: 7 = Sunday", () => assert.deepEqual(runs("0 0 * * 7", FROM, 1), ["2026-01-04 00:00:00"]));
check("cron: dom/dow OR semantics", () => assert.deepEqual(runs("0 12 15 * FRI", FROM, 3), ["2026-01-02 12:00:00", "2026-01-09 12:00:00", "2026-01-15 12:00:00"]));
check("cron: month names, lists, ranges, steps", () => assert.deepEqual(runs("0 0-6/3 1 jan,MAR *", FROM, 4), ["2026-03-01 00:00:00", "2026-03-01 03:00:00", "2026-03-01 06:00:00", "2027-01-01 00:00:00"]));
check("cron: 6 fields with seconds", () => assert.deepEqual(runs("*/20 * * * * *", FROM, 3), ["2026-01-01 10:07:40", "2026-01-01 10:08:00", "2026-01-01 10:08:20"]));
check("cron: macros", () => {
  assert.deepEqual(runs("@daily", FROM, 1), ["2026-01-02 00:00:00"]);
  assert.deepEqual(runs("@yearly", FROM, 1), ["2027-01-01 00:00:00"]);
  const r = parseCron("@reboot");
  assert.ok(r.ok && r.reboot);
});
check("cron: Feb 29 and never", () => {
  assert.deepEqual(runs("0 0 29 2 *", FROM, 1), ["2028-02-29 00:00:00"]);
  assert.deepEqual(runs("0 0 30 2 *", FROM, 1), []);
});
check("cron: errors", () => {
  for (const bad of ["", "* * *", "60 * * * *", "* * * 13 *", "5-1 * * * *", "*/0 * * * *", "@foo", "a b c d e"]) {
    const r = parseCron(bad);
    assert.equal(r.ok, false, bad);
  }
});
check("cron: describeValues", () => {
  const r = parseCron("0,15,30,45 * * * 1-5");
  assert.ok(r.ok && !r.reboot);
  if (r.ok && !r.reboot) {
    assert.equal(describeValues(r.fields[1]), "0, 15, 30, 45");
    assert.equal(describeValues(r.fields[5]), "Mon–Fri");
    assert.equal(describeValues(r.fields[2]), "every");
  }
});

// ---------- cidr ----------
const net = (s: string) => {
  const r = parseCidr(s);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
check("cidr: /24 basics", () => {
  const i = netInfo(net("192.168.1.10/24"));
  assert.equal(i.network, "192.168.1.0");
  assert.equal(i.broadcast, "192.168.1.255");
  assert.equal(i.netmask, "255.255.255.0");
  assert.equal(i.wildcard, "0.0.0.255");
  assert.equal(i.firstHost, "192.168.1.1");
  assert.equal(i.lastHost, "192.168.1.254");
  assert.equal(i.total, 256n);
  assert.equal(i.usable, 254n);
  assert.equal(i.type, "Private (RFC 1918)");
  assert.equal(i.ipClass, "C");
  assert.equal(i.binary?.netmask, "11111111.11111111.11111111.00000000");
});
check("cidr: mask notation and wildcard", () => {
  assert.equal(net("10.1.2.3 255.255.0.0").prefix, 16);
  assert.equal(net("10.1.2.3/255.255.255.252").prefix, 30);
  assert.equal(net("10.1.2.3 0.0.0.255").prefix, 24);
  assert.equal(parseCidr("10.1.2.3/255.0.255.0").ok, false);
});
check("cidr: /31 /32 /0", () => {
  const a = netInfo(net("10.0.0.1/31"));
  assert.equal(a.usable, 2n);
  assert.equal(a.firstHost, "10.0.0.0");
  const b = netInfo(net("8.8.8.8"));
  assert.equal(b.total, 1n);
  assert.equal(b.type, "Public");
  assert.equal(netInfo(net("0.0.0.0/0")).total, 4294967296n);
});
check("cidr: special ranges", () => {
  assert.equal(netInfo(net("100.64.1.1/32")).type, "Carrier-grade NAT (RFC 6598)");
  assert.equal(netInfo(net("127.0.0.1")).type, "Loopback");
  assert.equal(netInfo(net("169.254.3.3")).type, "Link-local");
  assert.equal(netInfo(net("224.0.0.1")).type, "Multicast");
  assert.equal(netInfo(net("fd12:3456::1/64")).type, "Unique local (ULA, private)");
  assert.equal(netInfo(net("2001:db8::/48")).type, "Documentation");
});
check("cidr: IPv6 /48", () => {
  const i = netInfo(net("2001:db8:abcd:12::1/48"));
  assert.equal(i.network, "2001:db8:abcd::");
  assert.equal(i.lastAddress, "2001:db8:abcd:ffff:ffff:ffff:ffff:ffff");
  assert.equal(i.total, 2n ** 80n);
  assert.equal(i.broadcast, null);
});
check("cidr: IPv6 compression RFC 5952", () => {
  const c = (s: string) => formatIPv6(parseIPv6(s)!);
  assert.equal(c("2001:0db8:0000:0000:0000:0000:0000:0001"), "2001:db8::1");
  assert.equal(c("2001:db8:0:1:0:0:0:1"), "2001:db8:0:1::1");
  assert.equal(c("2001:db8:0:0:1:0:0:1"), "2001:db8::1:0:0:1");
  assert.equal(c("2001:db8:1:1:1:1:0:1"), "2001:db8:1:1:1:1:0:1");
  assert.equal(c("::"), "::");
  assert.equal(c("::ffff:1.2.3.4"), "::ffff:102:304");
  assert.equal(expandIPv6(parseIPv6("::1")!), "0000:0000:0000:0000:0000:0000:0000:0001");
  assert.equal(parseIPv6("1::2::3"), null);
  assert.equal(parseIPv6("1:2:3:4:5:6:7:8:9"), null);
});
check("cidr: split by prefix and into N", () => {
  const s = splitByPrefix(net("192.168.0.0/24"), 26);
  assert.ok(s.ok);
  if (s.ok) {
    assert.equal(s.value.total, 4n);
    assert.deepEqual(s.value.rows.map((r) => r.cidr), ["192.168.0.0/26", "192.168.0.64/26", "192.168.0.128/26", "192.168.0.192/26"]);
    assert.equal(s.value.rows[1].last, "192.168.0.126");
  }
  const n = splitIntoN(net("10.0.0.0/8"), 5);
  assert.ok(n.ok && n.value.prefix === 11 && n.value.rows.length === 8);
  const big = splitByPrefix(net("2001:db8::/32"), 64);
  assert.ok(big.ok && big.value.rows.length === 256 && big.value.total === 2n ** 32n);
  assert.equal(splitByPrefix(net("10.0.0.0/24"), 20).ok, false);
});
check("cidr: contains", () => {
  const n = net("10.0.0.0/8");
  assert.deepEqual(contains(n, "10.255.1.1"), { ok: true, value: true });
  assert.deepEqual(contains(n, "11.0.0.1"), { ok: true, value: false });
  assert.deepEqual(contains(n, "::1"), { ok: true, value: false });
  assert.equal(contains(n, "nope").ok, false);
});
check("cidr: invalid input friendly errors", () => {
  for (const bad of ["", "300.1.1.1/24", "10.0.0.1/33", "2001:db8::/129", "hello", "01.2.3.4"]) assert.equal(parseCidr(bad).ok, false, bad);
});

// ---------- review regressions ----------
check("extractor: csv cells that look like formulas are neutralised", () => {
  const gs = extract("Call +49 30 1234567", ["phone"], { unique: true, sort: false, maskCards: false });
  assert.equal(groupsToCsv(gs), "kind,value\r\nphone,'+49 30 1234567");
});
check("lines: trailing newline does not add an empty line", () => {
  const r = processLines("a\nb\n", defaultOptions());
  assert.equal(r.linesIn, 2);
  assert.equal(r.output, "a\nb");
  assert.equal(processLines("a\n", defaultOptions()).linesOut, 1);
});
check("lines: regex without unicode-only escapes", () => {
  const r = processLines("a-b#c", opts({ find: "\\-", replace: "+", regex: true }));
  assert.equal(r.error, "");
  assert.equal(r.output, "a+b#c");
});
check("cron: day-of-week 7 with a step", () => {
  assert.equal(parseCron("0 0 * * 7/1").ok, true);
  assert.deepEqual(runs("0 0 * * 7/1", FROM, 1), ["2026-01-04 00:00:00"]);
});

// ---------- review regressions (35-39) ----------
check("extract: 15-digit cards mask with a space before the last four", () => assert.equal(maskCard("378282246310005"), "•••• •••• ••• 0005"));
check("extract: hex-looking hashtags stay hashtags when the colour kind is off", () => {
  const t = "tags #cafe #face #decade and colour #ff00aa";
  assert.deepEqual(get(t, "hashtag"), ["#cafe", "#face", "#decade", "#ff00aa"]);
  const both = extract(t, ["hashtag", "color"], { unique: true, sort: false, maskCards: false });
  assert.deepEqual(both.map((g) => g.values), [[], ["#cafe", "#face", "#decade", "#ff00aa"]]);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
