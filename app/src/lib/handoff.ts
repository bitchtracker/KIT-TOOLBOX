// Hand files from one tool to another ("Burn into video", "Translate subtitles", "Use as voice-over").
import { expandPaths } from "./backend";
import { addFiles, openTool, toolState } from "./state.svelte";

/**
 * Open `toolId` with `paths` already added. File tools get the files in their list (and `opts` merged into their options);
 * custom tools that set `acceptsDrop` receive a `kit-drop` window event with `{ paths, opts }` once they are mounted.
 */
export async function handOff(toolId: string, paths: string[], opts: Record<string, unknown> = {}): Promise<boolean> {
  const { toolById } = await import("./tools");
  const tool = toolById(toolId);
  if (!tool) return false;
  openTool(toolId);
  if (tool.kind === "file") {
    addFiles(tool, await expandPaths(paths));
    Object.assign(toolState(tool).opts, opts);
    return true;
  }
  await new Promise((r) => setTimeout(r, 200)); // let the tool mount and listen
  window.dispatchEvent(new CustomEvent("kit-drop", { detail: { paths, opts } }));
  return true;
}
