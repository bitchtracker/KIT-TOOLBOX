// Pure decisions of the global recorder and of the tools that start it (kept out of the .svelte modules so node can test them).

/** The raw recording may be deleted only after the final file exists and has content. */
export function remuxSucceeded(exitCode: number, outSize: number): boolean {
  return exitCode === 0 && outSize > 0;
}

export type RecStatus = "idle" | "countdown" | "recording" | "finishing";

export interface RecWatch {
  /** The tool asked for a recording and is waiting for it. */
  active: boolean;
  /** The recorder has left "idle" since then (startAudioRecording sets its status only after a few async calls). */
  seen: boolean;
}

/**
 * Follow a recorder started by a tool: "finished" is true once, when the status returns to idle after having
 * been seen non-idle. The idle status before the recorder has started is not a finish.
 */
export function watchRecording(w: RecWatch, status: RecStatus): { next: RecWatch; finished: boolean } {
  if (!w.active) return { next: w, finished: false };
  if (status !== "idle") return { next: w.seen ? w : { active: true, seen: true }, finished: false };
  if (!w.seen) return { next: w, finished: false };
  return { next: { active: false, seen: false }, finished: true };
}
