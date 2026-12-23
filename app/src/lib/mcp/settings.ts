// Settings → MCP server (Phase 6E): the stored switches. Off by default; nothing is allowed until the user allows it.

export interface McpSettings {
  /** the pipe for `kit-mcp.exe` (stdio clients) listens only while this is on */
  enabled: boolean;
  /** optional localhost HTTP endpoint (needs `enabled`) */
  http: { enabled: boolean; port: number };
  /** folders agents may read from and write into (besides Kit's output folder); empty = none */
  allowedFolders: string[];
  /** exposed tools the user switched off (ids) */
  disabledTools: string[];
  /** tools that use the internet (registry `network` required/optional) are off for agents until this is on */
  allowOnline: boolean;
  /** ask before the first call of a client and before big batches */
  confirm: boolean;
  /** a call with more files than this asks again, even for a client set to "always" */
  batchConfirm: number;
  /** at most this many agent jobs run at the same time */
  maxJobs: number;
  /** a single input file may be at most this large (MB) */
  maxFileMb: number;
  /** clients the user chose "Always" for (by the name they report) */
  clients: Record<string, { always: boolean }>;
}

/** Names a client has when it never said who it is: they stand for many different programs, so "always" never applies to them. */
export const ANONYMOUS_CLIENTS: ReadonlySet<string> = new Set(["Unknown client", "HTTP client"]);
export const isTrustableClient = (name: string) => !ANONYMOUS_CLIENTS.has(name);

export const DEFAULT_HTTP_PORT = 38651;

export const mcpDefaults = (): McpSettings => ({
  enabled: false,
  http: { enabled: false, port: DEFAULT_HTTP_PORT },
  allowedFolders: [],
  disabledTools: [],
  allowOnline: false,
  confirm: true,
  batchConfirm: 10,
  maxJobs: 2,
  maxFileMb: 4096,
  clients: {},
});

const int = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
const strs = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length < 1024))] : []);

/** Merge saved settings over the defaults (older settings files have no `mcp`). */
export function normalizeMcp(raw: unknown): McpSettings {
  const d = mcpDefaults();
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<McpSettings> & { http?: Partial<McpSettings["http"]> };
  const clients: McpSettings["clients"] = {};
  if (r.clients && typeof r.clients === "object") {
    for (const [k, v] of Object.entries(r.clients)) if (k.length < 200 && isTrustableClient(k) && v && typeof v === "object") clients[k] = { always: (v as { always?: unknown }).always === true };
  }
  return {
    enabled: r.enabled === true,
    http: { enabled: r.http?.enabled === true, port: int(r.http?.port, d.http.port, 1024, 65535) },
    allowedFolders: strs(r.allowedFolders),
    disabledTools: strs(r.disabledTools),
    allowOnline: r.allowOnline === true,
    confirm: r.confirm !== false,
    batchConfirm: int(r.batchConfirm, d.batchConfirm, 1, 1000),
    maxJobs: int(r.maxJobs, d.maxJobs, 1, 8),
    maxFileMb: int(r.maxFileMb, d.maxFileMb, 1, 1_000_000),
    clients,
  };
}
