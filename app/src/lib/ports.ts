// Ports & Processes: pure helpers (search, filters, critical list, copy text). Tested in scripts/unit/ports.test.ts.

export interface PortRowLike {
  proto: string;
  local_addr: string;
  local_port: number;
  remote_addr: string;
  remote_port: number;
  state: string;
  pid: number;
  name: string;
  path: string;
  user: string;
  services: string[];
}

export interface PortFilters {
  listeningOnly: boolean;
  proto: "all" | "tcp" | "udp";
  hideSystem: boolean;
}

/** Never offered a kill button (mirrors CRITICAL in src-tauri/src/ports.rs). */
export const CRITICAL = [
  "system", "idle", "system idle process", "svchost", "csrss", "lsass", "wininit", "winlogon", "services", "smss",
  "registry", "msmpeng", "dwm", "fontdrvhost", "memory compression", "secure system", "lsaiso",
];

const baseName = (name: string) => name.trim().toLowerCase().replace(/\.exe$/, "");

export function isCritical(pid: number, name: string): boolean {
  return pid === 0 || pid === 4 || CRITICAL.includes(baseName(name));
}

/** "System" processes for the hide filter: critical ones plus anything living under C:\Windows. */
export function isSystemProcess(r: Pick<PortRowLike, "pid" | "name" | "path">): boolean {
  return isCritical(r.pid, r.name) || /^[a-z]:\\windows\\/i.test(r.path);
}

export type Query =
  | { kind: "all" }
  | { kind: "port"; port: number }
  | { kind: "pid"; pid: number }
  | { kind: "number"; n: number }
  | { kind: "text"; text: string };

/** "3000" / ":3000" / "port 3000" / "pid 1234" / "node" */
export function parseQuery(q: string): Query {
  const s = q.trim().toLowerCase();
  if (!s) return { kind: "all" };
  let m = s.match(/^(?:port\s*|:)(\d{1,5})$/);
  if (m) return { kind: "port", port: Number(m[1]) };
  m = s.match(/^pid\s*[:=]?\s*(\d+)$/);
  if (m) return { kind: "pid", pid: Number(m[1]) };
  if (/^\d+$/.test(s)) return { kind: "number", n: Number(s) };
  return { kind: "text", text: s };
}

export function matchesQuery(r: PortRowLike, q: Query): boolean {
  switch (q.kind) {
    case "all": return true;
    case "port": return r.local_port === q.port || r.remote_port === q.port;
    case "pid": return r.pid === q.pid;
    case "number": return r.local_port === q.n || r.remote_port === q.n || r.pid === q.n;
    case "text":
      return r.name.toLowerCase().includes(q.text) || r.path.toLowerCase().includes(q.text) ||
        r.services.some((s) => s.toLowerCase().includes(q.text)) || r.local_addr.includes(q.text);
  }
}

export const isUdp = (r: PortRowLike) => r.proto.startsWith("UDP");

export function filterRows<T extends PortRowLike>(rows: T[], query: string, f: PortFilters): T[] {
  const q = parseQuery(query);
  return rows.filter((r) => {
    if (f.proto === "tcp" && isUdp(r)) return false;
    if (f.proto === "udp" && !isUdp(r)) return false;
    // UDP has no states; an unconnected UDP socket is the listening equivalent
    if (f.listeningOnly && !isUdp(r) && r.state !== "LISTEN") return false;
    if (f.hideSystem && isSystemProcess(r)) return false;
    return matchesQuery(r, q);
  });
}

/** Sort: local port, then protocol, then PID. */
export function sortRows<T extends PortRowLike>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.local_port - b.local_port || a.proto.localeCompare(b.proto) || a.pid - b.pid);
}

export function endpoint(addr: string, port: number, proto = ""): string {
  if (addr === "*") return "*:*";
  const v6 = addr.includes(":") || proto.endsWith("v6");
  return v6 ? `[${addr}]:${port}` : `${addr}:${port}`;
}

export const remoteText = (r: PortRowLike) =>
  isUdp(r) || r.state === "LISTEN" ? "—" : endpoint(r.remote_addr, r.remote_port, r.proto);

export function rowText(r: PortRowLike): string {
  return [
    r.proto,
    endpoint(r.local_addr, r.local_port, r.proto),
    remoteText(r),
    r.state || "—",
    `PID ${r.pid}`,
    r.name || "?",
    r.path || "—",
    r.user || "—",
    r.services.length ? `services: ${r.services.join(", ")}` : "",
  ].filter(Boolean).join("\t");
}

export const rowKey = (r: PortRowLike) => `${r.proto}|${r.local_addr}|${r.local_port}|${r.remote_addr}|${r.remote_port}|${r.pid}`;
