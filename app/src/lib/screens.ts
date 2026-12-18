// Screens for capture: positions/sizes in physical pixels on the virtual desktop (what gdigrab uses).
import { availableMonitors } from "@tauri-apps/api/window";
import type { ScreenArea } from "./recorder.svelte";

export interface Screen { label: string; area: ScreenArea }

export async function listScreens(): Promise<Screen[]> {
  const ms = await availableMonitors().catch(() => []);
  const out: Screen[] = [{ label: ms.length > 1 ? "All screens" : "Whole screen", area: { x: 0, y: 0, w: 0, h: 0 } }];
  if (ms.length > 1)
    ms.forEach((m, i) => out.push({ label: `Screen ${i + 1} (${m.size.width}×${m.size.height})`, area: { x: m.position.x, y: m.position.y, w: m.size.width, h: m.size.height } }));
  return out;
}
