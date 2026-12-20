// Notification box (Phase 5C): one stack in the bottom-right corner shared by plain toasts (`toast()` in state.svelte.ts)
// and richer notifications (an update is available, installing with progress, done, failed). Notifications flagged
// `hold` wait while Presentation Mode is on and appear when it ends.
import { invoke } from "@tauri-apps/api/core";

export interface NoteAction {
  label: string;
  run: () => void;
  primary?: boolean;
}

export interface Note {
  id: string;
  kind: "update" | "progress" | "done" | "failed";
  title: string;
  text?: string;
  /** progress notes: current step name, its position (1-based) and the number of steps */
  step?: string;
  stepIndex?: number;
  stepCount?: number;
  /** download progress (bytes); total 0 = unknown */
  done?: number;
  total?: number;
  speed?: number;
  /** failed notes: technical details, shown on demand */
  details?: string;
  showDetails?: boolean;
  actions: NoteAction[];
  /** done notes disappear after this many ms */
  autoDismissMs?: number;
}

export const notes = $state<Note[]>([]);
const held: Note[] = [];
let timers = new Map<string, ReturnType<typeof setTimeout>>();
let flushTimer: ReturnType<typeof setInterval> | undefined;

async function presentationOn(): Promise<boolean> {
  try {
    return !!(await invoke<{ on: boolean }>("presentation_status")).on;
  } catch {
    return false;
  }
}

function show(n: Note) {
  const i = notes.findIndex((x) => x.id === n.id);
  if (i >= 0) notes[i] = n;
  else notes.push(n);
  clearTimeout(timers.get(n.id));
  timers.delete(n.id);
  if (n.autoDismissMs) timers.set(n.id, setTimeout(() => dismissNote(n.id), n.autoDismissMs));
}

function startFlush() {
  if (flushTimer) return;
  flushTimer = setInterval(async () => {
    if (!held.length) {
      clearInterval(flushTimer);
      flushTimer = undefined;
      return;
    }
    if (await presentationOn()) return;
    for (const n of held.splice(0)) show(n);
  }, 15000);
}

/** Show a notification (replacing one with the same id). With `hold`, it waits while Presentation Mode is on. */
export async function postNote(n: Note, opts: { hold?: boolean } = {}) {
  const j = held.findIndex((x) => x.id === n.id);
  if (j >= 0) held.splice(j, 1);
  if (opts.hold && (await presentationOn())) {
    held.push(n);
    startFlush();
    return;
  }
  show(n);
}

export function patchNote(id: string, patch: Partial<Note>) {
  const i = notes.findIndex((x) => x.id === id);
  if (i >= 0) {
    notes[i] = { ...notes[i], ...patch };
    if (patch.autoDismissMs) {
      clearTimeout(timers.get(id));
      timers.set(id, setTimeout(() => dismissNote(id), patch.autoDismissMs));
    }
    return;
  }
  const h = held.find((x) => x.id === id);
  if (h) Object.assign(h, patch);
}

export function dismissNote(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const i = notes.findIndex((x) => x.id === id);
  if (i >= 0) notes.splice(i, 1);
  const j = held.findIndex((x) => x.id === id);
  if (j >= 0) held.splice(j, 1);
}

export const heldCount = () => held.length;
