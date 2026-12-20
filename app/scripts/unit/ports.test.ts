import { endpoint, filterRows, isCritical, isSystemProcess, parseQuery, remoteText, rowText, sortRows, type PortRowLike } from "../../src/lib/ports.ts";

let pass = 0, fail = 0;
function eq(a: unknown, b: unknown, msg: string) {
  if (JSON.stringify(a) === JSON.stringify(b)) pass++;
  else { fail++; console.error(`FAIL ${msg}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); }
}

const row = (o: Partial<PortRowLike>): PortRowLike => ({
  proto: "TCP", local_addr: "0.0.0.0", local_port: 3000, remote_addr: "0.0.0.0", remote_port: 0, state: "LISTEN",
  pid: 1234, name: "node.exe", path: "C:\\Program Files\\nodejs\\node.exe", user: "PC\\jdoe", services: [], ...o,
});

eq(parseQuery(""), { kind: "all" }, "empty");
eq(parseQuery(" 3000 "), { kind: "number", n: 3000 }, "number");
eq(parseQuery(":443"), { kind: "port", port: 443 }, "colon port");
eq(parseQuery("port 80"), { kind: "port", port: 80 }, "port word");
eq(parseQuery("PID 42"), { kind: "pid", pid: 42 }, "pid word");
eq(parseQuery("pid:42"), { kind: "pid", pid: 42 }, "pid colon");
eq(parseQuery("Node"), { kind: "text", text: "node" }, "text");

eq(isCritical(4, "x"), true, "pid 4");
eq(isCritical(0, ""), true, "pid 0");
eq(isCritical(9, "svchost.exe"), true, "svchost");
eq(isCritical(9, "Memory Compression"), true, "memcomp");
eq(isCritical(9, "MsMpEng.exe"), true, "defender");
eq(isCritical(9, "node.exe"), false, "node");
eq(isSystemProcess({ pid: 9, name: "spoolsv.exe", path: "C:\\Windows\\System32\\spoolsv.exe" }), true, "windows dir");
eq(isSystemProcess({ pid: 9, name: "node.exe", path: "C:\\tools\\node.exe" }), false, "user app");

const rows = [
  row({}),
  row({ local_port: 52000, remote_addr: "1.2.3.4", remote_port: 3000, state: "ESTABLISHED", pid: 77, name: "chrome.exe" }),
  row({ proto: "UDP", local_port: 53, remote_addr: "*", state: "", pid: 900, name: "svchost.exe", path: "C:\\Windows\\System32\\svchost.exe", services: ["Dnscache (DNS Client)"] }),
  row({ proto: "TCPv6", local_addr: "::", local_port: 135, pid: 900, name: "svchost.exe", path: "C:\\Windows\\System32\\svchost.exe" }),
];
const all = { listeningOnly: false, proto: "all" as const, hideSystem: false };
eq(filterRows(rows, "3000", all).length, 2, "port matches local + remote");
eq(filterRows(rows, ":3000", { ...all, listeningOnly: true }).map((r) => r.pid), [1234], "listening only");
eq(filterRows(rows, "1234", all).length, 1, "pid by number");
eq(filterRows(rows, "dns", all).map((r) => r.proto), ["UDP"], "service text");
eq(filterRows(rows, "", { ...all, proto: "udp" }).length, 1, "udp filter");
eq(filterRows(rows, "", { ...all, proto: "tcp" }).length, 3, "tcp filter incl v6");
eq(filterRows(rows, "", { ...all, hideSystem: true }).length, 2, "hide system");
eq(filterRows(rows, "", { ...all, listeningOnly: true }).length, 3, "udp counts as listening");
eq(sortRows(rows).map((r) => r.local_port), [53, 135, 3000, 52000], "sort");

eq(endpoint("127.0.0.1", 80), "127.0.0.1:80", "v4 endpoint");
eq(endpoint("::1", 80), "[::1]:80", "v6 endpoint");
eq(remoteText(rows[0]), "—", "listen remote");
eq(remoteText(rows[1]), "1.2.3.4:3000", "estab remote");
eq(rowText(rows[2]), "UDP\t0.0.0.0:53\t—\t—\tPID 900\tsvchost.exe\tC:\\Windows\\System32\\svchost.exe\tPC\\jdoe\tservices: Dnscache (DNS Client)", "row text");

console.log(`ports: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
