// Hosts File Editor: pure parsing/serialising/validation (unit-tested in scripts/unit/hosts.test.ts).
// Text uses "\n" line endings (Rust converts to/from the file's own line endings and encoding).

export interface HostsLine {
  id: number;
  /** "entry" = IP + hostnames (enabled, or disabled with a leading #); "other" = comment/blank/unparsable. */
  kind: "entry" | "other";
  raw: string;
  enabled: boolean;
  ip: string;
  hosts: string[];
  comment: string;
  /** Snapshot of the parsed fields; when unchanged the original `raw` text is written back as-is. */
  orig: string;
}

export interface HostsIssue {
  id: number;
  level: "error" | "warn";
  msg: string;
}

let nextId = 1;
const key = (l: Pick<HostsLine, "enabled" | "ip" | "hosts" | "comment">) => JSON.stringify([l.enabled, l.ip, l.hosts, l.comment]);

/** Split "ip host host # comment" into fields, or null when it isn't an entry. */
interface EntryFields {
  ip: string;
  hosts: string[];
  comment: string;
}

function entryFields(body: string, strict = true): EntryFields | null {
  const hash = body.indexOf("#");
  const main = hash >= 0 ? body.slice(0, hash) : body;
  const comment = hash >= 0 ? body.slice(hash + 1).trim() : "";
  const tok = main.trim().split(/\s+/).filter(Boolean);
  if (!tok.length || (strict && (tok.length < 2 || !isIp(tok[0])))) return null;
  return { ip: tok[0], hosts: tok.slice(1), comment };
}

export function parseHosts(text: string): HostsLine[] {
  const lines = text.split("\n");
  return lines.map((raw) => {
    const t = raw.trim();
    let f: EntryFields | null = null;
    let enabled = true;
    if (t.startsWith("#")) {
      // A commented-out entry ("# 127.0.0.1 example.com") is a disabled entry; prose comments stay comments.
      const inner = entryFields(t.replace(/^#+/, ""));
      if (inner && inner.hosts.every((h) => validateHostname(h) === null)) {
        f = inner;
        enabled = false;
      }
    } else if (t) {
      // Every non-comment line is an entry for Windows; invalid ones are kept so validation can flag them.
      f = entryFields(t, false);
    }
    const l: HostsLine = f
      ? { id: nextId++, kind: "entry", raw, enabled, ...f, orig: "" }
      : { id: nextId++, kind: "other", raw, enabled: true, ip: "", hosts: [], comment: "", orig: "" };
    l.orig = key(l);
    return l;
  });
}

export function formatEntry(l: Pick<HostsLine, "enabled" | "ip" | "hosts" | "comment">): string {
  return `${l.enabled ? "" : "# "}${l.ip}\t${l.hosts.join(" ")}${l.comment ? `\t# ${l.comment}` : ""}`;
}

export function serializeHosts(lines: HostsLine[]): string {
  return lines.map((l) => (l.kind === "other" || key(l) === l.orig ? l.raw : formatEntry(l))).join("\n");
}

export function newEntry(ip = "127.0.0.1", host = ""): HostsLine {
  return { id: nextId++, kind: "entry", raw: "", enabled: true, ip, hosts: host ? [host] : [], comment: "", orig: "" };
}

/** Split a user-typed hostname field ("a.com b.com" or "a.com, b.com"). */
export const splitHosts = (s: string) => s.split(/[\s,]+/).filter(Boolean);

// ------------------------------------------------------------------ validation

export function isIpv4(s: string): boolean {
  const p = s.split(".");
  return p.length === 4 && p.every((x) => /^(0|[1-9]\d{0,2})$/.test(x) && Number(x) <= 255);
}

export function isIpv6(s: string): boolean {
  let a = s;
  const pct = a.indexOf("%");
  if (pct >= 0) {
    if (!/^[A-Za-z0-9_.-]+$/.test(a.slice(pct + 1))) return false;
    a = a.slice(0, pct);
  }
  let groups = 8;
  const lastColon = a.lastIndexOf(":");
  if (lastColon >= 0 && a.slice(lastColon + 1).includes(".")) {
    if (!isIpv4(a.slice(lastColon + 1))) return false;
    a = a.slice(0, lastColon + 1) + "0";
    groups = 7;
  }
  const dbl = a.split("::");
  if (dbl.length > 2) return false;
  const parts = (x: string) => (x === "" ? [] : x.split(":"));
  const head = parts(dbl[0]);
  const tail = dbl.length === 2 ? parts(dbl[1]) : [];
  const all = [...head, ...tail];
  if (!all.every((g) => /^[0-9A-Fa-f]{1,4}$/.test(g))) return false;
  return dbl.length === 2 ? all.length < groups : all.length === groups;
}

export const isIp = (s: string) => isIpv4(s) || isIpv6(s);

/** RFC 1123 hostname check; returns an error message or null. */
export function validateHostname(h: string): string | null {
  if (!h) return "Hostname is empty";
  if (h.includes("*")) return `“${h}”: wildcards don't work in the hosts file — list each hostname`;
  const name = h.endsWith(".") ? h.slice(0, -1) : h;
  if (name.length > 253) return `“${h}” is longer than 253 characters`;
  if (isIp(name)) return `“${h}” is an IP address, not a hostname`;
  for (const label of name.split(".")) {
    if (!label) return `“${h}” has an empty part (two dots in a row)`;
    if (label.length > 63) return `“${h}”: each part may be at most 63 characters`;
    if (!/^[A-Za-z0-9-]+$/.test(label)) return `“${h}” contains characters not allowed in hostnames (letters, digits, - and . only)`;
    if (label.startsWith("-") || label.endsWith("-")) return `“${h}”: parts may not start or end with -`;
  }
  return null;
}

/** Common/sensitive sites: overriding them is often malware or a mistake. */
export const PROTECTED_SITES: Record<string, string> = {
  "google.com": "Google",
  "googleapis.com": "Google",
  "gstatic.com": "Google",
  "youtube.com": "YouTube",
  "gmail.com": "Gmail",
  "microsoft.com": "Microsoft",
  "windowsupdate.com": "Windows Update",
  "update.microsoft.com": "Windows Update",
  "live.com": "Microsoft account",
  "microsoftonline.com": "Microsoft 365 sign-in",
  "office.com": "Microsoft Office",
  "windows.com": "Windows",
  "bing.com": "Bing",
  "apple.com": "Apple",
  "icloud.com": "iCloud",
  "github.com": "GitHub",
  "githubusercontent.com": "GitHub",
  "npmjs.org": "npm",
  "facebook.com": "Facebook",
  "instagram.com": "Instagram",
  "whatsapp.com": "WhatsApp",
  "amazon.com": "Amazon",
  "paypal.com": "PayPal",
  "stripe.com": "Stripe",
  "visa.com": "Visa",
  "mastercard.com": "Mastercard",
  "chase.com": "Chase (bank)",
  "bankofamerica.com": "Bank of America",
  "wellsfargo.com": "Wells Fargo",
  "citi.com": "Citibank",
  "hsbc.com": "HSBC",
  "barclays.co.uk": "Barclays",
  "deutsche-bank.de": "Deutsche Bank",
  "sparkasse.de": "Sparkasse",
  "ing.com": "ING",
  "revolut.com": "Revolut",
  "wise.com": "Wise",
  "coinbase.com": "Coinbase",
  "binance.com": "Binance",
  "steampowered.com": "Steam",
  "cloudflare.com": "Cloudflare",
};

const BANK_RE = /(^|[.-])(bank|banking|onlinebanking|paypal|sparkasse|creditunion)([.-]|$)/i;

export function protectedSite(host: string): string | null {
  const h = host.toLowerCase().replace(/\.$/, "");
  for (const [d, name] of Object.entries(PROTECTED_SITES)) if (h === d || h.endsWith("." + d)) return name;
  if (BANK_RE.test(h)) return "a bank-like site";
  return null;
}

/** Validate entries: IP/hostname format (errors), duplicates and overrides of common sites (warnings). */
export function validateHosts(lines: HostsLine[]): HostsIssue[] {
  const out: HostsIssue[] = [];
  const seen = new Map<string, string>();
  for (const l of lines) {
    if (l.kind !== "entry") continue;
    if (!isIp(l.ip)) out.push({ id: l.id, level: "error", msg: `“${l.ip || "(empty)"}” is not a valid IPv4 or IPv6 address` });
    if (!l.hosts.length) out.push({ id: l.id, level: "error", msg: "Add at least one hostname" });
    for (const h of l.hosts) {
      const e = validateHostname(h);
      if (e) out.push({ id: l.id, level: "error", msg: e });
    }
    if (!l.enabled) continue;
    for (const h of l.hosts) {
      const k = `${h.toLowerCase().replace(/\.$/, "")}|${isIpv6(l.ip) ? 6 : 4}`;
      const prev = seen.get(k);
      if (prev !== undefined) {
        out.push({ id: l.id, level: "warn", msg: prev === l.ip ? `Duplicate: “${h}” → ${l.ip} is already listed` : `“${h}” is already mapped to ${prev}; Windows uses the first entry` });
      } else seen.set(k, l.ip);
      const site = protectedSite(h);
      if (site && h.toLowerCase() !== "localhost") {
        out.push({ id: l.id, level: "warn", msg: `“${h}” overrides ${site}. Malware often does this — make sure you added it on purpose.` });
      }
    }
  }
  return out;
}

export const hasErrors = (issues: HostsIssue[]) => issues.some((i) => i.level === "error");
