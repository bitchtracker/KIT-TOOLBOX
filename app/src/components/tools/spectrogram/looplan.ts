// Selection looping: pure helpers (Erasable TypeScript only, runs in plain Node for the unit test).

/** Shortest loop that is scheduled; shorter selections play once. */
export const MIN_LOOP_SEC = 0.02;

export const minLoopFrames = (rate: number): number => Math.max(1, Math.ceil(MIN_LOOP_SEC * rate));

/** The loop range when it is long enough to loop, else null. */
export function usableLoop(loop: { start: number; end: number } | null, rate: number): { start: number; end: number } | null {
  return loop && loop.end - loop.start >= minLoopFrames(rate) ? loop : null;
}

/** How many times a loop of `len` frames is repeated into one buffer of at least `chunk` frames, so playing it never needs more than a few nodes per second. */
export const loopRepeats = (len: number, chunk: number): number => (len >= chunk ? 1 : Math.ceil(chunk / len));

/** Repeat `src` (one channel) `reps` times into `out` (length reps * src.length). */
export function tileInto(out: Float32Array, src: Float32Array, reps: number): void {
  for (let r = 0; r < reps; r++) out.set(src, r * src.length);
}
