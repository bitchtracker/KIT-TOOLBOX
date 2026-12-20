// Model manager state: installed models, and the first-use download dialog (`ensureModel`).
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { modelById, type ModelDef } from "./aimodels";
import { parseBackendError } from "./ai";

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

/** Folder of an installed model, or the first-use dialog (name, size, licence, location; Download / Cancel). Null = cancelled. */
export async function ensureModel(id: string): Promise<string | null> {
  if (!models.loaded) await refreshModels();
  const have = installedPath(id);
  if (have) return have;
  const def = modelById(id);
  if (!def) throw new Error(`Unknown model: ${id}`);
  if (pending) pending(null);
  Object.assign(modelDialog, { open: true, def, phase: "ask", file: "", done: 0, total: 0, error: "" });
  return new Promise((resolve) => (pending = resolve));
}

function close(path: string | null) {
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
    close(path);
  } catch (e) {
    const err = parseBackendError(e);
    if (err.code === "cancelled") {
      close(null);
    } else {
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
