// What an agent can see (Phase 6E): the MCP tool list, generated from the tool registry.
//
// * Every file tool ("kind: file": drop files → options → Start) in an allowed category becomes one MCP tool whose input
//   schema comes from its `options`; a call runs the tool as a normal Kit job (the same `startJob` the UI uses).
// * Tools that are components (text and developer tools, converters) are exposed only when they have a headless entry in
//   `headless.ts`: there is no way to run a component without a person.
// * Never exposed: the whole System category and everything that needs a person (editors, recorders, anything that renames,
//   moves or deletes the user's files). Options that would change the originals ("Overwrite original files") are not offered.
// Pure logic, runnable under node.
import type { Category, Opt, ToolDef } from "../types.ts";
import { MCP_TOOL_HINT, type Headless } from "./headless.ts";
import { COLOR_RE } from "../imageadjust.ts";
import type { McpSettings } from "./settings.ts";

export const EXPOSED_CATEGORIES: Category[] = ["Video", "Audio", "Images", "PDF", "Documents", "Files", "AI Tools", "Converters", "Developer"];

/** File tools that stay out although their category is exposed. (None yet: every file tool writes new files.) */
export const NEVER_EXPOSE: ReadonlySet<string> = new Set<string>([]);

/** Option keys that make a tool change the originals; they are removed from the schema and forced off. */
export const OVERWRITE_KEYS: ReadonlySet<string> = new Set(["overwrite", "overwriteOriginal", "inPlace", "replaceOriginal"]);

export const toolName = (id: string) => id.replace(/-/g, "_");

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

export type Net = { network: "none" | "optional" | "required"; note: string };
export type NetOf = (t: ToolDef) => Net;

export interface Entry {
  id: string;
  name: string;
  cat: Category;
  kind: "file" | "headless";
  net: Net;
  tool?: ToolDef;
  headless?: Headless;
}

/** Everything that can be exposed at all (before the user's switches). */
export function exposable(tools: ToolDef[], headless: Headless[], netOf: NetOf): Entry[] {
  const out: Entry[] = [];
  const h = new Map(headless.map((x) => [x.id, x]));
  for (const t of tools) {
    if (!EXPOSED_CATEGORIES.includes(t.cat) || NEVER_EXPOSE.has(t.id)) continue;
    if (t.kind === "file" && (t.runEach || t.runAll)) out.push({ id: t.id, name: t.name, cat: t.cat, kind: "file", net: netOf(t), tool: t });
    else if (h.has(t.id)) out.push({ id: t.id, name: t.name, cat: t.cat, kind: "headless", net: netOf(t), tool: t, headless: h.get(t.id)! });
  }
  return out;
}

/** What the agent is told right now: exposable, switched on, and online tools only when the user allowed them. */
export function visible(entries: Entry[], s: Pick<McpSettings, "disabledTools" | "allowOnline">): Entry[] {
  return entries.filter((e) => !s.disabledTools.includes(e.id) && (s.allowOnline || e.net.network === "none"));
}

// ---------------------------------------------------------------- JSON Schema

export function optionSchema(o: Opt): Record<string, unknown> | null {
  if (OVERWRITE_KEYS.has(o.key)) return null;
  const desc = [o.label, o.help].filter(Boolean).join(". ");
  switch (o.type) {
    case "seg":
    case "select":
    case "cards":
      return {
        type: "string",
        enum: o.choices.map((c) => c.value),
        default: o.default,
        description: `${desc}. Choices: ${o.choices.map((c) => `${c.value} (${c.label}${c.desc ? `: ${c.desc}` : ""})`).join("; ")}`,
      };
    case "switch":
      return { type: "boolean", default: o.default, description: desc };
    case "number":
      return { type: "number", default: o.default, ...(o.min !== undefined ? { minimum: o.min } : {}), ...(o.max !== undefined ? { maximum: o.max } : {}), description: `${desc}${o.suffix ? ` (${o.suffix})` : ""}` };
    case "time":
      return { type: "string", default: o.default, description: `${desc}. A time such as 90, 1:30 or 00:01:30.5` };
    case "color":
      return { type: "string", default: o.default, description: `${desc}. A colour such as #ff8800` };
    case "file":
      return { type: "string", default: o.default, description: `${desc}. Full path of a file inside an allowed folder${o.accept?.length ? ` (${o.accept.join(", ")})` : ""}; empty for none` };
    case "password":
      return { type: "string", default: o.default, description: `${desc} (never written to Kit's MCP log)` };
    default:
      return { type: "string", default: (o as { default: string }).default, description: desc };
  }
}

const netLine = (n: Net) => (n.network === "none" ? "" : ` Uses the internet${n.note ? `: ${n.note}` : ""}.`);

export function fileToolSchema(t: ToolDef): McpTool {
  const props: Record<string, unknown> = {};
  for (const o of t.options ?? []) {
    const s = optionSchema(o);
    if (s) props[o.key] = s;
  }
  const min = Math.max(1, t.minFiles ?? 1);
  return {
    name: toolName(t.id),
    title: t.name,
    description: "", // filled by the caller (needs the network state)
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          minItems: min,
          maxItems: 2000,
          description: `Full paths of the input files, or of folders (every matching file inside is used). Everything must be inside a folder the user allowed in Kit.${t.accept?.length && !t.accept.includes("*") ? ` Accepted: ${t.accept.join(", ")}.` : ""}${t.ordered ? " The order matters." : ""}`,
        },
        options: { type: "object", properties: props, additionalProperties: false, description: "Tool options; leave out what you do not need (defaults apply)." },
        output_folder: { type: "string", description: "Optional: a folder (inside an allowed folder) to put the results in. Default: a dated folder in Kit's output folder. Existing files are never overwritten." },
      },
      required: ["files"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["done", "failed", "cancelled"] },
        outputs: { type: "array", items: { type: "string" }, description: "Paths of the files that were created" },
        output_folder: { type: "string" },
        files: { type: "array", items: { type: "object", properties: { name: { type: "string" }, status: { type: "string" }, error: { type: "string" }, detail: { type: "string" } } } },
        notes: { type: "array", items: { type: "string" } },
        texts: { type: "array", items: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } } } },
      },
      required: ["status"],
    },
    annotations: { title: t.name, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  };
}

export function toMcpTool(e: Entry): McpTool {
  const net = netLine(e.net);
  if (e.kind === "headless") {
    const h = e.headless!;
    return {
      name: toolName(e.id),
      title: e.name,
      description: `${h.description}${net}`,
      inputSchema: h.inputSchema,
      annotations: { title: e.name, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: e.net.network !== "none" },
    };
  }
  const t = e.tool!;
  const base = fileToolSchema(t);
  return {
    ...base,
    description: `${t.desc}.${t.note ? ` ${t.note}` : ""}${net} Runs as a Kit job; results are new files (originals are never changed).`,
    annotations: { ...base.annotations, openWorldHint: e.net.network !== "none" },
  };
}

export function mcpTools(entries: Entry[], s: Pick<McpSettings, "disabledTools" | "allowOnline">): McpTool[] {
  return visible(entries, s).map(toMcpTool);
}

export const SERVER_INSTRUCTIONS =
  `Kit is a Windows app of file and text tools. Each tool takes full file paths inside folders the user allowed in Kit's settings and writes new files (originals are never changed). ${MCP_TOOL_HINT}`;

// ---------------------------------------------------------------- argument validation

export class UserError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const TIME_RE = /^\d{1,7}([.,]\d{1,6})?(:\d{1,7}([.,]\d{1,6})?){0,2}$/;

/** Check `options` against the tool's schema and fill in the defaults. Throws UserError with a message the agent can act on. */
export function resolveOptions(t: ToolDef, raw: unknown): Record<string, unknown> {
  if (raw !== undefined && !isObj(raw)) throw new UserError("\"options\" must be an object.");
  const given = (raw ?? {}) as Obj;
  const opts: Record<string, unknown> = {};
  const known = new Map((t.options ?? []).map((o) => [o.key, o]));
  for (const k of Object.keys(given)) {
    if (OVERWRITE_KEYS.has(k) && known.has(k)) throw new UserError(`Option "${k}" is not available over MCP: Kit never changes original files for an agent.`);
    if (!known.has(k)) throw new UserError(`Unknown option "${k}". Known options: ${[...known.keys()].filter((x) => !OVERWRITE_KEYS.has(x)).join(", ") || "none"}.`);
  }
  for (const o of t.options ?? []) {
    if (OVERWRITE_KEYS.has(o.key)) {
      opts[o.key] = false;
      continue;
    }
    const v = given[o.key];
    if (v === undefined) {
      opts[o.key] = o.default;
      continue;
    }
    switch (o.type) {
      case "seg":
      case "select":
      case "cards":
        if (typeof v !== "string" || !o.choices.some((c) => c.value === v)) throw new UserError(`Option "${o.key}" must be one of: ${o.choices.map((c) => c.value).join(", ")}.`);
        break;
      case "switch":
        if (typeof v !== "boolean") throw new UserError(`Option "${o.key}" must be true or false.`);
        break;
      case "number":
        if (typeof v !== "number" || !Number.isFinite(v)) throw new UserError(`Option "${o.key}" must be a number.`);
        if ((o.min !== undefined && v < o.min) || (o.max !== undefined && v > o.max)) throw new UserError(`Option "${o.key}" must be between ${o.min ?? "-∞"} and ${o.max ?? "∞"}.`);
        break;
      case "color":
        // Colours and times are pasted into ffmpeg filter graphs: only their plain forms may pass.
        if (typeof v !== "string" || !COLOR_RE.test(v)) throw new UserError(`Option "${o.key}" must be a hex colour like #ff8800 (or #ff880080 with alpha).`);
        break;
      case "time":
        if (typeof v !== "string" || (v.trim() !== "" && !TIME_RE.test(v.trim()))) throw new UserError(`Option "${o.key}" must be a time like 90, 1:30 or 1:02:30.5 (or empty).`);
        break;
      default:
        if (typeof v !== "string" || v.length > 10_000) throw new UserError(`Option "${o.key}" must be text (at most 10000 characters).`);
    }
    opts[o.key] = v;
  }
  return opts;
}

/** Keys of options that hold a file path (they must be checked against the allowed folders). */
export const fileOptionKeys = (t: ToolDef) => (t.options ?? []).filter((o) => o.type === "file").map((o) => o.key);

/** Inputs as they go into the log: passwords and anything that looks like a secret are hidden. */
export function redact(t: ToolDef | undefined, args: unknown): unknown {
  const secret = new Set((t?.options ?? []).filter((o) => o.type === "password").map((o) => o.key));
  const walk = (v: unknown, key = ""): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    if (typeof v === "string" && (secret.has(key) || /pass(word)?|token|secret|api[-_]?key|authorization/i.test(key))) return "•••";
    if (typeof v === "string" && v.length > 300) return `${v.slice(0, 300)}… (${v.length} characters)`;
    return v;
  };
  return walk(args);
}

/** Inputs of text tools as they go into the log: their text may be a secret (a token, a password to hash), so only its length is kept. */
export function redactText(args: unknown): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return typeof v === "string" ? `(${v.length} characters)` : v;
  };
  return walk(args);
}
