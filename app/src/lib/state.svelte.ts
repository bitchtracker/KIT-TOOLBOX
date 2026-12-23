// Persistent user settings + UI state shared across components.
import { mcpDefaults, normalizeMcp, type McpSettings } from "./mcp/settings";
import { defaultOutputRoot } from "./backend";
import { migrateSettings } from "./migrate";
import { migrateHotkey, type Overrides } from "./keybinds";
import { cleanPrefs, type Prefs } from "./engineupdate";
import { aiNetState, normalizeAi, type AiSettings, type NetState } from "./ai";

const KEY = "kit.settings.v1";

export const ACCENTS: Record<string, string> = {
  mint: "#a9d4b8",
  sand: "#dfbd8d",
  sky: "#9cc8df",
  rose: "#e3a9a2",
  lime: "#c5d58b",
};

interface Settings {
  outputRoot: string;
  openWhenDone: boolean;
  keepAwake: boolean;
  accent: string;
  density: "compact" | "comfortable";
  layout: "grid" | "list";
  favorites: string[];
  recent: string[];
  toolOptions: Record<string, Record<string, any>>;
  /** Keyboard shortcuts the user changed (id → combo; "" = unbound). Only changes are stored: see keybinds.ts. */
  keybinds: Overrides;
  /** The global shortcut (keybind "hotkey.palette") is registered with Windows only while this is on. */
  hotkeyEnabled: boolean;
  /** Settings → Engine updates: Off / Notify me / Install automatically, and how often to check. */
  engineUpdates: Prefs;
  /** Video encoder: "auto", "cpu", or a detected encoder id (e.g. "h264_nvenc"). */
  videoEncoder: string;
  /** Settings → AI (engines, server address, model names; never an API key: those live in Credential Manager) */
  ai: AiSettings;
  /** Settings → MCP server: off by default; allowed folders, tool switches, limits (Phase 6E). */
  mcp: McpSettings;
  /** The first-run setup was finished or skipped at this version (setup.ts: SETUP_VERSION); 0 = never. */
  setupVersion: number;
}

const defaults: Settings = {
  outputRoot: "",
  openWhenDone: false,
  keepAwake: true,
  accent: "mint",
  density: "compact",
  layout: "grid",
  favorites: [],
  recent: [],
  toolOptions: {},
  keybinds: {},
  hotkeyEnabled: true,
  engineUpdates: cleanPrefs(undefined),
  videoEncoder: "auto",
  ai: normalizeAi(undefined),
  mcp: mcpDefaults(),
  setupVersion: 0,
};

function load(): Settings {
  try {
    const saved = { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
    const keybinds = migrateHotkey(saved); // before 5B the global hotkey had its own `hotkey` setting
    delete (saved as { hotkey?: string }).hotkey;
    const setupVersion = Number.isFinite(saved.setupVersion) && saved.setupVersion > 0 ? Math.floor(saved.setupVersion) : 0;
    return migrateSettings({ ...saved, keybinds, engineUpdates: cleanPrefs(saved.engineUpdates), ai: normalizeAi(saved.ai), mcp: normalizeMcp(saved.mcp), setupVersion });
  } catch {
    return { ...defaults };
  }
}

export const settings = $state<Settings>(load());

/** The network badge a tool shows right now (AI tools follow their engine choice in Settings → AI). */
export function toolNet(t: { network: NetState["network"]; networkNote?: string; aiTask?: import("./ai").AiTask }): NetState {
  return aiNetState(t.aiTask, settings.ai, { network: t.network, note: t.networkNote ?? "" });
}

export function saveSettings() {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

/** Apply the look, then make sure there is an output folder. Throws when none can be found (the settings stay usable; the caller reports it). */
export async function initSettings() {
  applyAppearance();
  if (!settings.outputRoot) {
    settings.outputRoot = await defaultOutputRoot();
    saveSettings();
  }
}

export function applyAppearance() {
  document.documentElement.style.setProperty("--accent", ACCENTS[settings.accent] ?? ACCENTS.mint);
  document.body.classList.toggle("room", settings.density === "comfortable");
}

export function toggleFavorite(id: string) {
  const i = settings.favorites.indexOf(id);
  if (i >= 0) settings.favorites.splice(i, 1);
  else settings.favorites.push(id);
  saveSettings();
}

export function touchRecent(id: string) {
  const r = settings.recent.filter((x) => x !== id);
  r.unshift(id);
  settings.recent = r.slice(0, 8);
  saveSettings();
}

// ---- navigation ----
export const nav = $state<{ view: "home" | "tool" | "settings" | "keybinds"; toolId: string; cat: string; query: string }>({
  view: "home",
  toolId: "",
  cat: "All",
  query: "",
});

export const ui = $state<{
  palette: boolean;
  jobs: boolean;
  toast: string;
  dragging: boolean;
  dropped: import("./types").InFile[];
  /** the first-run setup is open */
  setup: boolean;
}>({ palette: false, jobs: false, toast: "", dragging: false, dropped: [], setup: false });

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string) {
  ui.toast = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (ui.toast = ""), 2800);
}

export function openTool(id: string) {
  nav.view = "tool";
  nav.toolId = id;
  touchRecent(id);
}

// ---- per-tool working state (kept while you switch tools) ----
import type { InFile, ToolDef } from "./types";

export interface ToolState {
  files: InFile[];
  opts: Record<string, any>;
  jobId: string;
}
export const toolStates = $state<Record<string, ToolState>>({});

export function defaultsFor(tool: ToolDef) {
  const saved = settings.toolOptions[tool.id] ?? {};
  const o: Record<string, any> = {};
  for (const opt of tool.options ?? []) {
    o[opt.key] = opt.type !== "password" && opt.key in saved ? saved[opt.key] : opt.default;
  }
  return o;
}

export function toolState(tool: ToolDef): ToolState {
  if (!toolStates[tool.id]) toolStates[tool.id] = { files: [], opts: defaultsFor(tool), jobId: "" };
  return toolStates[tool.id];
}

export function rememberOptions(tool: ToolDef, opts: Record<string, any>) {
  const keep: Record<string, any> = {};
  for (const o of tool.options ?? []) if (o.type !== "password") keep[o.key] = opts[o.key];
  settings.toolOptions[tool.id] = keep;
  saveSettings();
}

const extOfName = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");

/** Add files to a tool, skipping duplicates and files it can't handle. Returns how many were rejected. */
export function addFiles(tool: ToolDef, entries: InFile[]) {
  const st = toolState(tool);
  const accept = tool.accept ?? [];
  let rejected = 0;
  for (const e of entries) {
    if (!accept.includes("*") && !accept.includes(extOfName(e.name))) {
      rejected++;
      continue;
    }
    if (!st.files.some((f) => f.path === e.path)) st.files.push({ path: e.path, name: e.name, size: e.size });
  }
  if (rejected) toast(`${rejected} file${rejected > 1 ? "s" : ""} skipped: ${tool.name} can't open ${rejected > 1 ? "them" : "it"}`);
  return rejected;
}
