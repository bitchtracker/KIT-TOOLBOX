// IPv4 / IPv6 CIDR math (BigInt, pure; runnable under node).

export type Ver = 4 | 6;

export interface Net {
  v: Ver;
  bits: number; // 32 or 128
  addr: bigint; // the address as typed
  prefix: number;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const maxOf = (bits: number) => (1n << BigInt(bits)) - 1n;

export function parseIPv4(s: string): bigint | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s.trim());
  if (!m) return null;
  let v = 0n;
  for (let i = 1; i <= 4; i++) {
    if (m[i].length > 1 && m[i][0] === "0") return null; // no ambiguous octal-looking octets
    const n = Number(m[i]);
    if (n > 255) return null;
    v = (v << 8n) | BigInt(n);
  }
  return v;
}

export function parseIPv6(input: string): bigint | null {
  let s = input.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!s.includes(":")) return null;
  let tail: bigint | null = null;
  const lc = s.lastIndexOf(":");
  if (s.slice(lc + 1).includes(".")) {
    tail = parseIPv4(s.slice(lc + 1));
    if (tail === null) return null;
    s = s.slice(0, lc + 1) + "0:0";
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const grp = (p: string) => (p === "" ? [] : p.split(":"));
  const head = grp(halves[0]);
  const rest = halves.length === 2 ? grp(halves[1]) : [];
  if (![...head, ...rest].every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  const n = head.length + rest.length;
  if (halves.length === 2 ? n > 7 : n !== 8) return null;
  const groups = [...head, ...Array(8 - n).fill("0"), ...rest];
  let v = 0n;
  for (const g of groups) v = (v << 16n) | BigInt(parseInt(g, 16));
  if (tail !== null) v = (v & ~0xffffffffn) | tail;
  return v;
}

export function parseIp(s: string): { v: Ver; value: bigint } | null {
  const a = parseIPv4(s);
  if (a !== null) return { v: 4, value: a };
  const b = parseIPv6(s);
  if (b !== null) return { v: 6, value: b };
  return null;
}

export function formatIPv4(v: bigint): string {
  return [24n, 16n, 8n, 0n].map((sh) => String((v >> sh) & 255n)).join(".");
}

export function expandIPv6(v: bigint): string {
  const g: string[] = [];
  for (let i = 7; i >= 0; i--) g.push(((v >> BigInt(i * 16)) & 0xffffn).toString(16).padStart(4, "0"));
  return g.join(":");
}

/** RFC 5952 canonical form: lowercase, no leading zeros, longest zero run (≥2) as "::". */
export function formatIPv6(v: bigint): string {
  const g: number[] = [];
  for (let i = 7; i >= 0; i--) g.push(Number((v >> BigInt(i * 16)) & 0xffffn));
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8; ) {
    if (g[i] !== 0) { i++; continue; }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = g.map((x) => x.toString(16));
  if (best < 0) return hex.join(":");
  return hex.slice(0, best).join(":") + "::" + hex.slice(best + bestLen).join(":");
}

export const formatIp = (v: Ver, x: bigint) => (v === 4 ? formatIPv4(x) : formatIPv6(x));

export function maskOf(bits: number, prefix: number): bigint {
  return prefix === 0 ? 0n : (maxOf(prefix) << BigInt(bits - prefix));
}

/** Prefix length of a contiguous IPv4 netmask, or null. */
export function maskToPrefix(mask: bigint, bits = 32): number | null {
  for (let p = 0; p <= bits; p++) if (maskOf(bits, p) === mask) return p;
  return null;
}

/** Accepts "ip/len", "ip/255.255.255.0", "ip 255.255.255.0" or a bare ip (host route). */
export function parseCidr(input: string): Result<Net> {
  const t = input.trim();
  if (!t) return { ok: false, error: "Enter an address, e.g. 192.168.1.10/24 or 2001:db8::/48" };
  const m = /^(\S+?)(?:\s*\/\s*|\s+)(\S+)$/.exec(t);
  const ipStr = m ? m[1] : t;
  const ip = parseIp(ipStr);
  if (!ip) return { ok: false, error: `“${ipStr}” is not a valid IPv4 or IPv6 address` };
  const bits = ip.v === 4 ? 32 : 128;
  let prefix = bits;
  if (m) {
    const p = m[2];
    if (/^\d{1,3}$/.test(p)) {
      prefix = Number(p);
      if (prefix > bits) return { ok: false, error: `Prefix must be 0–${bits}` };
    } else if (ip.v === 4) {
      const mk = parseIPv4(p);
      if (mk === null) return { ok: false, error: `“${p}” is not a prefix length or netmask` };
      const pl = maskToPrefix(mk);
      if (pl === null) {
        const wl = maskToPrefix(maxOf(32) ^ mk);
        if (wl === null) return { ok: false, error: `${p} is not a contiguous netmask` };
        prefix = wl; // wildcard mask given (0.0.0.255)
      } else prefix = pl;
    } else return { ok: false, error: `“${p}” is not a prefix length` };
  }
  return { ok: true, value: { v: ip.v, bits, addr: ip.value, prefix } };
}

interface Range { cidr: string; label: string }
const V4_RANGES: Range[] = [
  { cidr: "0.0.0.0/8", label: "“This network” (reserved)" },
  { cidr: "10.0.0.0/8", label: "Private (RFC 1918)" },
  { cidr: "100.64.0.0/10", label: "Carrier-grade NAT (RFC 6598)" },
  { cidr: "127.0.0.0/8", label: "Loopback" },
  { cidr: "169.254.0.0/16", label: "Link-local" },
  { cidr: "172.16.0.0/12", label: "Private (RFC 1918)" },
  { cidr: "192.0.0.0/24", label: "IETF protocol assignments" },
  { cidr: "192.0.2.0/24", label: "Documentation (TEST-NET-1)" },
  { cidr: "192.88.99.0/24", label: "6to4 relay (deprecated)" },
  { cidr: "192.168.0.0/16", label: "Private (RFC 1918)" },
  { cidr: "198.18.0.0/15", label: "Benchmarking" },
  { cidr: "198.51.100.0/24", label: "Documentation (TEST-NET-2)" },
  { cidr: "203.0.113.0/24", label: "Documentation (TEST-NET-3)" },
  { cidr: "224.0.0.0/4", label: "Multicast" },
  { cidr: "255.255.255.255/32", label: "Limited broadcast" },
  { cidr: "240.0.0.0/4", label: "Reserved (future use)" },
];
const V6_RANGES: Range[] = [
  { cidr: "::/128", label: "Unspecified" },
  { cidr: "::1/128", label: "Loopback" },
  { cidr: "::ffff:0:0/96", label: "IPv4-mapped" },
  { cidr: "64:ff9b::/96", label: "NAT64" },
  { cidr: "2001:db8::/32", label: "Documentation" },
  { cidr: "2001::/32", label: "Teredo" },
  { cidr: "2002::/16", label: "6to4" },
  { cidr: "fc00::/7", label: "Unique local (ULA, private)" },
  { cidr: "fe80::/10", label: "Link-local" },
  { cidr: "ff00::/8", label: "Multicast" },
  { cidr: "2000::/3", label: "Global unicast (public)" },
];

function inRange(v: Ver, x: bigint, cidr: string): boolean {
  const r = parseCidr(cidr);
  if (!r.ok || r.value.v !== v) return false;
  const m = maskOf(r.value.bits, r.value.prefix);
  return (x & m) === (r.value.addr & m);
}

export function addressType(v: Ver, x: bigint): string {
  const hit = (v === 4 ? V4_RANGES : V6_RANGES).find((r) => inRange(v, x, r.cidr));
  return hit ? hit.label : v === 4 ? "Public" : "Reserved / unassigned";
}

export function ipv4Class(x: bigint): string {
  const a = Number(x >> 24n);
  return a < 128 ? "A" : a < 192 ? "B" : a < 224 ? "C" : a < 240 ? "D (multicast)" : "E (reserved)";
}

export const toBinary4 = (x: bigint) => [24n, 16n, 8n, 0n].map((sh) => ((x >> sh) & 255n).toString(2).padStart(8, "0")).join(".");

export interface NetInfo {
  v: Ver;
  cidr: string; // network/prefix
  address: string;
  network: string;
  broadcast: string | null; // IPv4 only
  lastAddress: string;
  netmask: string;
  wildcard: string;
  firstHost: string;
  lastHost: string;
  total: bigint;
  usable: bigint;
  type: string;
  ipClass: string | null;
  expanded: string | null; // IPv6 full form of the address
  binary: { address: string; netmask: string; network: string } | null;
}

export function netInfo(n: Net): NetInfo {
  const m = maskOf(n.bits, n.prefix);
  const all = maxOf(n.bits);
  const net = n.addr & m;
  const last = net | (all ^ m);
  const total = 1n << BigInt(n.bits - n.prefix);
  const f = (x: bigint) => formatIp(n.v, x);
  let first = net, lastH = last, usable = total;
  if (n.v === 4) {
    if (n.prefix <= 30) { first = net + 1n; lastH = last - 1n; usable = total - 2n; }
  }
  return {
    v: n.v,
    cidr: `${f(net)}/${n.prefix}`,
    address: f(n.addr),
    network: f(net),
    broadcast: n.v === 4 ? f(last) : null,
    lastAddress: f(last),
    netmask: f(m),
    wildcard: f(all ^ m),
    firstHost: f(first),
    lastHost: f(lastH),
    total,
    usable,
    type: addressType(n.v, n.addr),
    ipClass: n.v === 4 ? ipv4Class(n.addr) : null,
    expanded: n.v === 6 ? expandIPv6(n.addr) : null,
    binary: n.v === 4 ? { address: toBinary4(n.addr), netmask: toBinary4(m), network: toBinary4(net) } : null,
  };
}

export interface SubnetRow { cidr: string; network: string; first: string; last: string; broadcast: string | null }

/** Split a network into subnets of `newPrefix` (rows capped at `limit`). */
export function splitByPrefix(n: Net, newPrefix: number, limit = 256): Result<{ total: bigint; rows: SubnetRow[] }> {
  if (!Number.isInteger(newPrefix) || newPrefix < n.prefix || newPrefix > n.bits)
    return { ok: false, error: `New prefix must be between /${n.prefix} and /${n.bits}` };
  const m = maskOf(n.bits, n.prefix);
  const base = n.addr & m;
  const count = 1n << BigInt(newPrefix - n.prefix);
  const size = 1n << BigInt(n.bits - newPrefix);
  const rows: SubnetRow[] = [];
  const f = (x: bigint) => formatIp(n.v, x);
  for (let i = 0n; i < count && i < BigInt(limit); i++) {
    const s = base + i * size;
    const e = s + size - 1n;
    const hosts = n.v === 4 && newPrefix <= 30;
    rows.push({ cidr: `${f(s)}/${newPrefix}`, network: f(s), first: f(hosts ? s + 1n : s), last: f(hosts ? e - 1n : e), broadcast: n.v === 4 ? f(e) : null });
  }
  return { ok: true, value: { total: count, rows } };
}

/** Split into at least `count` equal subnets (rounded up to a power of two). */
export function splitIntoN(n: Net, count: number, limit = 256): Result<{ total: bigint; rows: SubnetRow[]; prefix: number }> {
  if (!Number.isInteger(count) || count < 1) return { ok: false, error: "Number of subnets must be 1 or more" };
  let add = 0;
  while (2 ** add < count) add++;
  const p = n.prefix + add;
  if (p > n.bits) return { ok: false, error: `/${n.prefix} can't be split into ${count} subnets` };
  const r = splitByPrefix(n, p, limit);
  return r.ok ? { ok: true, value: { ...r.value, prefix: p } } : r;
}

export function contains(n: Net, ipStr: string): Result<boolean> {
  const ip = parseIp(ipStr);
  if (!ip) return { ok: false, error: `“${ipStr.trim()}” is not a valid IP address` };
  if (ip.v !== n.v) return { ok: true, value: false };
  const m = maskOf(n.bits, n.prefix);
  return { ok: true, value: (ip.value & m) === (n.addr & m) };
}
