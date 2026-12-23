// Model manager state: installed models, and the first-use download dialog (`ensureModel`).
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { modelById, type ModelDef } from "./aimodels";
import { createSerial } from "./serial";
import { parseBackendError } from "./ai";
import { dismissNote, patchNote, postNote } from "./notify.svelte";

export interface InstalledModel {
  id: string;
  bytes: number;
  path: string;
}

export const models = $state<{ installed: InstalledModel[]; root: string; loaded: boolean }>({ installed: [], root: "", loaded: false });

export async function refreshModels() {
  const [list, root] = await Promise.all([invoke<InstalledModel[]>("ai_models_list"), invoke<string>("ai_models_root")]);
  models.installed = list;
  models.root = root;
  models.loaded = true;
}

export const installedPath = (id: string) => models.installed.find((m) => m.id === id)?.path ?? null;

export async function deleteModel(id: string) {
  await invoke("ai_model_delete", { id });
  await refreshModels();
}

/** The first-use dialog (rendered by ModelDialog.svelte). `null` when closed. */
export const modelDialog = $state<{
  open: boolean;
  def: ModelDef | null;
  phase: "ask" | "downloading" | "error";
  file: string;
  done: number;
  total: number;
  error: string;
}>({ open: false, def: null, phase: "ask", file: "", done: 0, total: 0, error: "" });

let pending: ((path: string | null) => void) | null = null;

/** One dialog at a time: a second request waits until the first dialog is closed, then looks again whether the model is there. */
const oneDialog = createSerial();

/** Folder of an installed model, or the first-use dialog (name, size, licence, location; Download / Cancel). Null = cancelled. */
export function ensureModel(id: string): Promise<string | null> {
  return oneDialog(async () => {
    if (!models.loaded) await refreshModels();
    const have = installedPath(id);
    if (have) return have;
    const def = modelById(id);
    if (!def) throw new Error(`Unknown model: ${id}`);
    Object.assign(modelDialog, { open: true, def, phase: "ask", file: "", done: 0, total: 0, error: "" });
    return new Promise<string | null>((resolve) => (pending = resolve));
  });
}

/** Close the dialog with the result of the model `id`; a download of another model than the one on screen leaves the dialog alone. */
function close(path: string | null, id?: string) {
  if (id !== undefined && modelDialog.def?.id !== id) return;
  modelDialog.open = false;
  const p = pending;
  pending = null;
  p?.(path);
}

export async function startDownload() {
  const def = modelDialog.def;
  if (!def) return;
  modelDialog.phase = "downloading";
  modelDialog.error = "";
  const un = await listen<{ id: string; file: string; done: number; total: number }>("ai-dl", (e) => {
    if (e.payload.id !== def.id) return;
    modelDialog.file = e.payload.file;
    modelDialog.done = e.payload.done;
    modelDialog.total = e.payload.total;
  });
  try {
    const path = await invoke<string>("ai_model_download", { id: def.id, files: def.files.map((f) => ({ name: f.name, url: f.url, sha256: f.sha256 ?? null, unzip: f.unzip ?? null })) });
    await refreshModels();
    close(path, def.id);
  } catch (e) {
    const err = parseBackendError(e);
    if (err.code === "cancelled") {
      close(null, def.id);
    } else if (modelDialog.def?.id === def.id) {
      modelDialog.phase = "error";
      modelDialog.error = err.message;
    }
  } finally {
    un();
  }
}

/** Cancel button: stops a running download, or just closes the dialog. */
export async function cancelDialog() {
  if (modelDialog.phase === "downloading" && modelDialog.def) {
    await invoke("ai_model_cancel", { id: modelDialog.def.id });
    return; // startDownload() closes the dialog when Rust reports "cancelled"
  }
  close(null);
}

// ---------------------------------------------------------------- background downloads (first-run setup)

/** State of the models queued from the setup, by model id. */
export const bg = $state<Record<string, "queued" | "downloading" | "done" | "failed">>({});
const queue: string[] = [];
let running = false;

const noteId = (id: string) => `model-${id}`;

/** Download these models one after the other in the background; each one shows progress in the notification box. */
export function downloadInBackground(ids: string[]) {
  if (!models.loaded) void refreshModels();
  for (const id of ids) {
    if (bg[id] === "queued" || bg[id] === "downloading") continue;
    bg[id] = "queued";
    queue.push(id);
  }
  void drain();
}

async function drain() {
  if (running) return;
  running = true;
  try {
    for (let id = queue.shift(); id; id = queue.shift()) await downloadOne(id);
  } finally {
    running = false;
  }
}

async function downloadOne(id: string) {
  const def = modelById(id);
  if (!def) return void delete bg[id];
  await refreshModels().catch(() => {});
  if (installedPath(id)) return void (bg[id] = "done");
  bg[id] = "downloading";
  const nid = noteId(id);
  const base = { id: nid, kind: "progress" as const, title: `Downloading ${def.name}`, step: "downloading", stepIndex: 1, stepCount: 1, done: 0, total: def.bytes };
  const cancel = { label: "Cancel", run: () => void invoke("ai_model_cancel", { id }) };
  await postNote({ ...base, actions: [cancel] });
  const un = await listen<{ id: string; file: string; done: number; total: number }>("ai-dl", (e) => {
    if (e.payload.id === id) patchNote(nid, { done: e.payload.done, total: e.payload.total || def.bytes });
  });
  try {
    await invoke<string>("ai_model_download", { id, files: def.files.map((f) => ({ name: f.name, url: f.url, sha256: f.sha256 ?? null, unzip: f.unzip ?? null })) });
    await refreshModels();
    bg[id] = "done";
    await postNote({ id: nid, kind: "done", title: `${def.name} is ready`, text: "Downloaded, checked and installed.", actions: [], autoDismissMs: 6000 });
  } catch (e) {
    const err = parseBackendError(e);
    if (err.code === "cancelled") {
      delete bg[id];
      dismissNote(nid);
    } else {
      bg[id] = "failed";
      await postNote({ id: nid, kind: "failed", title: `Could not download ${def.name}`, text: err.message, details: err.message, actions: [{ label: "Try again", run: () => downloadInBackground([id]), primary: true }] });
    }
  } finally {
    un();
  }
}
