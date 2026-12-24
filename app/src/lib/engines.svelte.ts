// Engine updates (Phase 5C): the reactive side. Keeps the engine table (installed / latest / status), runs the
// scheduled checks, installs updates (download → verify → extract → test → switch) and shows everything through the
// notification box. The rules (what is newer, when a check is due, where releases are published) are in engineupdate.ts;
// everything that touches files or the network is the Rust module engines.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { beforeRun, openUrl } from "./backend";
import { loadEncoders } from "./encoder.svelte";
import {
  ENGINE_IDS, REAL_ENDPOINTS, checkDue, fetchLatest, installArgs, installsUnattended, isNewer, shortVersion,
  type EngineId, type Endpoints, type HttpReply, type Latest,
} from "./engineupdate";
import { runningCount } from "./jobs.svelte";
import { dismissNote, patchNote, postNote } from "./notify.svelte";
import { saveSettings, settings, toast, ui } from "./state.svelte";
import type { CheckInterval, UpdateMode } from "./engineupdate";

export interface EngineRow {
  id: EngineId;
  name: string;
  installed: string | null;
  bundled: string | null;
  source: "bundled" | "updated";
  active: string | null;
  previous: string | null;
  pending: string | null;
  latest: Latest | null;
  checkedAt: number | null;
  error: string;
}

export const eng = $state<{ rows: EngineRow[]; checking: boolean; installing: Record<string, boolean>; loaded: boolean }>({ rows: [], checking: false, installing: {}, loaded: false });

// ---------------------------------------------------------------- cache of the last checks (kit.engines.v1)
const CACHE_KEY = "kit.engines.v1";
interface Cached {
  at: number;
  etag: string | null;
  latest: Latest | null;
  error: string;
}
interface Cache {
  checks: Record<string, Cached>;
  /** "Later": do not show this version's notification again until then */
  later: Record<string, { version: string; until: number }>;
}
function loadCache(): Cache {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    return { checks: c.checks ?? {}, later: c.later ?? {} };
  } catch {
    return { checks: {}, later: {} };
  }
}
let cache = loadCache();
/** Development/test hook: forget every stored check result. */
export function resetEngineCache() {
  cache = { checks: {}, later: {} };
  saveCache();
  for (const r of eng.rows) { r.latest = null; r.checkedAt = null; r.error = ""; }
}
const saveCache = () => localStorage.setItem(CACHE_KEY, JSON.stringify(cache));

/** Development builds can point the update checks at a local test server (scripts/engine-update-test.mjs). */
function endpoints(): Endpoints {
  const base = import.meta.env.DEV ? localStorage.getItem("kit.engines.testBase") : null;
  return base ? { gh: base, exiftool: `${base}/exiftool` } : REAL_ENDPOINTS;
}
const testing = () => endpoints() !== REAL_ENDPOINTS;

/** The native yes/no question. Dev builds talking to the test publisher let the test script answer it (`window.__askAnswer`). */
const askUser = (message: string, opts: { title: string; kind: "warning" }) => {
  const w = window as unknown as { __askAnswer?: boolean; __asked?: string[] };
  if (import.meta.env.DEV && testing() && typeof w.__askAnswer === "boolean") {
    (w.__asked ??= []).push(message);
    return Promise.resolve(w.__askAnswer);
  }
  return ask(message, opts);
};

const http = (url: string, etag?: string | null) => invoke<HttpReply>("engine_http", { url, etag: etag ?? null });

const rowOf = (id: string) => eng.rows.find((r) => r.id === id);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const updatesOff = () => settings.engineUpdates.mode === "off";

// ---------------------------------------------------------------- the table

interface RustInfo {
  id: EngineId;
  name: string;
  installed: string | null;
  bundled: string | null;
  source: "bundled" | "updated";
  active: string | null;
  previous: string | null;
  pending: string | null;
}

export async function refreshList() {
  const list = await invoke<RustInfo[]>("engine_list");
  eng.rows = list.map((r) => {
    const c = cache.checks[r.id];
    return { ...r, latest: c?.latest ?? null, checkedAt: c?.at ?? null, error: c?.error ?? "" };
  });
  eng.loaded = true;
}

export type Status = "off" | "checking" | "installing" | "available" | "uptodate" | "error" | "unchecked";
export function statusOf(r: EngineRow): Status {
  if (eng.installing[r.id]) return "installing";
  if (updatesOff() && !r.latest) return "off";
  if (eng.checking && !r.checkedAt) return "checking";
  if (r.error && !r.latest) return "error";
  if (!r.latest) return "unchecked";
  return isNewer(r.id, r.installed, r.latest) ? "available" : "uptodate";
}

// ---------------------------------------------------------------- checking

/** Check one engine. Returns false when nothing was asked (updates off, or not due). */
export async function checkEngine(id: EngineId, force = false): Promise<boolean> {
  if (updatesOff()) return false; // Off = no update requests at all
  const now = Date.now();
  const c = cache.checks[id];
  if (!force && !checkDue(settings.engineUpdates.interval, c?.at, now)) return false;
  if (typeof navigator !== "undefined" && !navigator.onLine) return false; // offline: keep the last result, stay quiet
  try {
    const f = await fetchLatest(id, http, endpoints(), c?.etag ?? null);
    cache.checks[id] = f.notModified
      ? { at: now, etag: c?.etag ?? null, latest: c?.latest ?? null, error: "" }
      : { at: now, etag: f.etag, latest: f.latest, error: "" };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).replace(/^(network|timeout|offline|unreachable|tls|blocked): /, "");
    cache.checks[id] = { at: c?.at ?? 0, etag: c?.etag ?? null, latest: c?.latest ?? null, error: msg };
    if (/offline|unreachable|timeout/i.test(String(e))) cache.checks[id].error = "";
  }
  saveCache();
  const r = rowOf(id);
  if (r) {
    r.latest = cache.checks[id].latest;
    r.checkedAt = cache.checks[id].at || null;
    r.error = cache.checks[id].error;
  }
  return true;
}

/** Check every engine, one after the other; then notify or install, depending on the mode. */
export async function checkAll(force = false) {
  // While the first-run setup is open nothing goes online on its own; it checks when the setup is closed.
  if (updatesOff() || eng.checking || (!force && ui.setup)) return;
  eng.checking = true;
  try {
    if (!eng.loaded) await refreshList();
    for (const id of ENGINE_IDS) await checkEngine(id, force);
  } finally {
    eng.checking = false;
  }
  for (const r of eng.rows) await react(r, force);
}

/** What a found update leads to: a notification (Notify me) or an installation (Install automatically). */
async function react(r: EngineRow, manual: boolean) {
  if (!r.latest || !isNewer(r.id, r.installed, r.latest) || eng.installing[r.id] || updatesOff()) return;
  if (r.pending && r.pending === r.latest.version) {
    // downloaded and tested earlier, waiting for a quiet moment: finish it in auto mode
    if (settings.engineUpdates.mode === "auto") void installEngine(r.id, true);
    return;
  }
  if (settings.engineUpdates.mode === "auto" && installsUnattended(r.latest)) {
    void installEngine(r.id, true);
    return;
  }
  // Install automatically never installs a download without a published checksum: it is announced like Notify me
  const later = cache.later[r.id];
  if (!manual && later && later.version === r.latest.version && later.until > Date.now()) return;
  await announce(r);
}

async function announce(r: EngineRow) {
  const l = r.latest!;
  await postNote(
    {
      id: `engine-update:${r.id}`,
      kind: "update",
      title: `Update available: ${r.name} ${shortVersion(r.id, r.installed)} → ${shortVersion(r.id, l.version)}`,
      text: l.sha256 ? undefined : "The publisher lists no checksum for this download, so Kit will not install it automatically.",
      actions: [
        { label: l.sha256 ? "Update" : "Update…", primary: true, run: () => { dismissNote(`engine-update:${r.id}`); void installEngine(r.id); } },
        { label: "Later", run: () => { cache.later[r.id] = { version: l.version, until: Date.now() + 86400000 }; saveCache(); dismissNote(`engine-update:${r.id}`); } },
        { label: "Release notes", run: () => void openUrl(l.notesUrl).catch(() => toast("Could not open the release notes")) },
      ],
    },
    { hold: true },
  );
}

// ---------------------------------------------------------------- installing

const STEP_INDEX: Record<string, number> = { downloading: 1, verifying: 2, extracting: 3, testing: 4, switching: 5, waiting: 5 };

function cancelAction(id: string) {
  return { label: "Cancel", run: () => void invoke("engine_cancel", { id }) };
}

function failure(id: EngineId, name: string, e: unknown, retry: () => void) {
  const full = String(e instanceof Error ? e.message : e);
  const head = full.replace(/^(network|timeout|offline|unreachable|tls|blocked|verify|extract|test|disk|busy): /, "");
  void postNote({
    id: `engine:${id}`,
    kind: "failed",
    title: `${name} could not be updated`,
    text: head.split("\n")[0].slice(0, 220),
    details: full,
    actions: [{ label: "Retry", primary: true, run: retry }],
  });
}

/** Download, verify, test and switch to the latest version of an engine (see engines.rs for the safety steps). */
export async function installEngine(id: EngineId, auto = false) {
  const r = rowOf(id);
  const l = r?.latest;
  if (!r || !l || eng.installing[id]) return;
  if (updatesOff()) return;
  const version = r.pending && r.pending === l.version ? r.pending : null;
  let allowUnverified = false;
  if (!version && !installsUnattended(l)) {
    if (auto) return; // Install automatically never installs an unverified download
    allowUnverified = await askUser(
      `The publisher lists no checksum for ${r.name} ${shortVersion(id, l.version)}, so Kit cannot check that the download is genuine. It would be downloaded from ${l.source}, tested and then used by Kit's tools. Install it anyway?`,
      { title: "No published checksum", kind: "warning" },
    );
    if (!allowUnverified) return;
  }
  eng.installing[id] = true;
  const noteId = `engine:${id}`;
  const from = shortVersion(id, r.installed);
  const to = shortVersion(id, l.version);
  let cancelled = false;
  const un = await listen<{ id: string; step: string; done: number; total: number; speed: number }>("engine-progress", (e) => {
    if (e.payload.id !== id) return;
    const step = e.payload.step;
    patchNote(noteId, {
      step,
      stepIndex: STEP_INDEX[step] ?? 4,
      done: e.payload.done,
      total: e.payload.total,
      speed: e.payload.speed,
      actions: step === "downloading" || step === "extracting" ? [cancelAction(id)] : [],
    });
  });
  try {
    await postNote({ id: noteId, kind: "progress", title: `Updating ${r.name} ${from} → ${to}`, step: "downloading", stepIndex: 1, stepCount: 5, actions: [cancelAction(id)] }, { hold: true });
    dismissNote(`engine-update:${id}`);
    if (!version) {
      await invoke("engine_install", { args: installArgs(id, l, !testing(), allowUnverified) });
    }
    // Never switch while a job runs: wait for a quiet moment (the new copy is already tested and kept)
    patchNote(noteId, { step: "switching", stepIndex: 5, actions: [] });
    for (;;) {
      if (runningCount() > 0) {
        patchNote(noteId, { step: "waiting", stepIndex: 5, actions: [{ label: "Switch later", run: () => { cancelled = true; } }] });
        await sleep(2500);
        if (cancelled) break;
        continue;
      }
      try {
        await invoke("engine_activate", { id, version: l.version });
        break;
      } catch (e) {
        if (String(e).startsWith("busy")) {
          patchNote(noteId, { step: "waiting", stepIndex: 5, actions: [{ label: "Switch later", run: () => { cancelled = true; } }] });
          await sleep(2500);
          if (cancelled) break;
          continue;
        }
        throw e;
      }
    }
    if (cancelled) {
      dismissNote(noteId);
      toast(`${r.name} ${to} is downloaded and tested; it will be switched on after the next update check`);
      await refreshList();
      return;
    }
    await refreshList();
    if (id === "ffmpeg") void loadEncoders(true); // new build: GPU encoders may differ
    await postNote({ id: noteId, kind: "done", title: `${r.name} updated to ${to}`, actions: [{ label: "Roll back", run: () => void rollbackEngine(id) }], autoDismissMs: 8000 }, { hold: true });
  } catch (e) {
    if (String(e).startsWith("cancelled")) {
      dismissNote(noteId);
      toast(`${r.name} update cancelled`);
    } else {
      failure(id, r.name, e, () => void installEngine(id, auto));
    }
    await refreshList().catch(() => {});
  } finally {
    un();
    eng.installing[id] = false;
  }
}

export async function rollbackEngine(id: EngineId) {
  const r = rowOf(id);
  try {
    const to = await invoke<string>("engine_rollback", { id });
    dismissNote(`engine:${id}`);
    await refreshList();
    if (id === "ffmpeg") void loadEncoders(true);
    toast(`${r?.name ?? id} is back on ${to === "bundled" ? "the bundled version" : shortVersion(id, to)}`);
  } catch (e) {
    const m = String(e);
    toast(m.startsWith("busy") ? `${r?.name ?? id} is in use. Roll back when the running jobs are finished.` : m);
  }
}

// ---------------------------------------------------------------- the user's choice (Settings and the first-run setup)

/** Off / Notify me / Install automatically. Switching it on checks right away, unless the setup is open. */
export function setEngineMode(v: UpdateMode) {
  settings.engineUpdates.mode = v;
  saveSettings();
  if (v !== "off") void checkAll(false);
}

export function setEngineInterval(v: CheckInterval) {
  settings.engineUpdates.interval = v;
  saveSettings();
}

// ---------------------------------------------------------------- startup

let started = false;
/** Called once after startup: reads the engine table and, depending on the mode, checks (never blocks anything). */
export function initEngineUpdates() {
  if (started) return;
  started = true;
  void invoke("engine_cleanup").catch(() => {});
  void refreshList().catch(() => {});
  setTimeout(() => void checkAll(false), 8000);
  // "daily": keep checking while Kit stays open (still at most one request per engine per day)
  setInterval(() => {
    if (settings.engineUpdates.interval !== "startup") void checkAll(false);
  }, 6 * 3600 * 1000);
}

// ---------------------------------------------------------------- engines that are not in the installer (first use)

/** Engines the installer does not contain: downloaded once, when a tool first needs them. */
export const ON_DEMAND: Partial<Record<EngineId, { why: string; size: string }>> = {
  "yt-dlp": { why: "Download Video, YouTube Subtitles, YouTube Thumbnail and the Song Identifier's link mode use yt-dlp to read links.", size: "about 23 MB" },
};

export const engineDialog = $state<{ open: boolean; id: EngineId | null; phase: "ask" | "working" | "error" | "unverified"; step: string; done: number; total: number; error: string; where: string }>({
  open: false, id: null, phase: "ask", step: "", done: 0, total: 0, error: "", where: "",
});

let waiting: { id: EngineId; promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } | null = null;

/** Resolves when `id` is installed. For an on-demand engine that is missing it asks first (what, how big, from where) and downloads. Rejects when the user says no. */
export async function ensureEngine(id: EngineId): Promise<void> {
  if (!eng.loaded) await refreshList();
  if (rowOf(id)?.installed) return;
  if (!ON_DEMAND[id]) throw new Error(`${rowOf(id)?.name ?? id} is missing from this installation.`);
  if (waiting?.id === id) return waiting.promise;
  let resolve!: () => void, reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)));
  waiting = { id, promise, resolve, reject };
  const where = await invoke<string>("engines_root_path").catch(() => "");
  Object.assign(engineDialog, { open: true, id, phase: "ask", step: "", done: 0, total: 0, error: "", where });
  return promise;
}

function closeEngineDialog(err?: Error) {
  engineDialog.open = false;
  const w = waiting;
  waiting = null;
  if (err) w?.reject(err);
  else w?.resolve();
}

/** The dialog's Download button: latest release → download, verify, test → switch on. Works whatever the update mode is. */
export async function downloadEngineNow(allowUnverified = false) {
  const id = engineDialog.id;
  if (!id) return;
  const name = rowOf(id)?.name ?? id;
  if (eng.installing[id]) {
    // the background updater is on it already; a second install of the same engine would fight over its folder
    Object.assign(engineDialog, { phase: "error", error: `${name} is being updated right now. Try again in a moment.` });
    return;
  }
  eng.installing[id] = true;
  Object.assign(engineDialog, { phase: "working", step: "downloading", done: 0, total: 0, error: "" });
  const un = await listen<{ id: string; step: string; done: number; total: number }>("engine-progress", (e) => {
    if (e.payload.id !== id) return;
    engineDialog.step = e.payload.step;
    engineDialog.done = e.payload.done;
    engineDialog.total = e.payload.total;
  });
  try {
    engineDialog.step = "looking";
    const f = await fetchLatest(id, http, endpoints(), null);
    if (f.notModified) throw new Error(`${name}: the publisher's answer was empty.`);
    const l = f.latest;
    if (!installsUnattended(l) && !allowUnverified) {
      // no published checksum: only after the user chose "Install anyway"
      engineDialog.phase = "unverified";
      return;
    }
    await invoke("engine_install", { args: installArgs(id, l, !testing(), allowUnverified) });
    await invoke("engine_activate", { id, version: l.version });
    await refreshList();
    closeEngineDialog();
    toast(`${name} ${shortVersion(id, l.version)} installed`);
  } catch (e) {
    const m = String(e instanceof Error ? e.message : e);
    if (m.startsWith("cancelled")) closeEngineDialog(new Error(`${name} was not downloaded.`));
    else {
      engineDialog.phase = "error";
      engineDialog.error = m.replace(/^(network|timeout|offline|unreachable|tls|blocked|verify|extract|test|disk|busy): /, "");
    }
  } finally {
    un();
    eng.installing[id] = false;
  }
}

/** The dialog's Cancel button. */
export async function cancelEngineDialog() {
  const id = engineDialog.id;
  if (engineDialog.phase === "working" && id && engineDialog.step !== "looking") {
    await invoke("engine_cancel", { id });
    return; // downloadEngineNow() closes the dialog when Rust reports "cancelled"
  }
  closeEngineDialog(new Error(`${rowOf(id!)?.name ?? id} was not downloaded.`));
}

beforeRun["yt-dlp"] = () => ensureEngine("yt-dlp");
