// Phase 4D AI tools: every `*.tool.ts` file in this folder exports (default) one ToolDef or an array of them.
import type { ToolDef } from "../../types";

const mods = import.meta.glob<{ default: ToolDef | ToolDef[] }>("./*.tool.ts", { eager: true });

export const aiTools: ToolDef[] = Object.keys(mods)
  .sort()
  .flatMap((k) => [mods[k].default].flat());
