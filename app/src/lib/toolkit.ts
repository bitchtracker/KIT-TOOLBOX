// Shared helpers for the interactive (custom) tools.
import { makeOutputDir, uniquePath, writeText, reveal } from "./backend";
import { settings, toast } from "./state.svelte";

/** Save text into today's output folder (never overwrites) and return the path. */
export async function saveTextOutput(name: string, text: string): Promise<string> {
  const dir = await makeOutputDir(settings.outputRoot);
  const path = await uniquePath(dir, name.replace(/[\\/:*?"<>|]/g, "_"));
  await writeText(path, text);
  toast(`Saved ${path.split("\\").pop()}`);
  return path;
}

export async function saveAndShow(name: string, text: string) {
  try {
    const p = await saveTextOutput(name, text);
    await reveal(p);
  } catch (e) {
    toast(String(e));
  }
}

export async function copyText(t: string, what = "Copied to clipboard") {
  await navigator.clipboard.writeText(t);
  toast(what);
}

/** Uniform random integer in [0, n) using rejection sampling (no modulo bias). */
export function randomInt(n: number): number {
  if (n <= 0) return 0;
  const max = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < max) return buf[0] % n;
  }
}

/** Subscribe to files/folders dropped on the current custom tool. Use inside $effect; returns the cleanup. */
export function onDrop(fn: (paths: string[]) => void) {
  const h = (e: Event) => fn((e as CustomEvent<{ paths: string[] }>).detail.paths);
  window.addEventListener("kit-drop", h);
  return () => window.removeEventListener("kit-drop", h);
}
