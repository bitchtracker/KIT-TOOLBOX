// One-time migrations of saved settings when tools are merged (Phase 4A). Pure logic, unit-tested.

/** Old tool id → the tool that replaced it. */
export const MERGED_TOOLS: Record<string, string> = {
  "annotate-image": "screenshot",
  "color-picker": "color-tools",
  "compress-to-size": "compress-video",
};

export interface SavedSettings {
  favorites: string[];
  recent: string[];
  toolOptions: Record<string, Record<string, any>>;
}

function mapIds(ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids ?? []) {
    const m = MERGED_TOOLS[id] ?? id;
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

/** Remap favorites, recents and saved tool options from removed tool ids to the merged tools. */
export function migrateSettings<T extends SavedSettings>(s: T): T {
  const toolOptions: Record<string, Record<string, any>> = { ...(s.toolOptions ?? {}) };
  // Compress to Size options become Compress Video's Target size mode.
  const oldSize = toolOptions["compress-to-size"];
  if (oldSize) {
    const next: Record<string, any> = { ...(toolOptions["compress-video"] ?? {}), mode: "size" };
    for (const k of ["target", "custom", "audio"]) if (k in oldSize) next[k] = oldSize[k];
    toolOptions["compress-video"] = next;
  }
  for (const [oldId, newId] of Object.entries(MERGED_TOOLS)) {
    if (oldId === "compress-to-size") continue;
    const old = toolOptions[oldId];
    if (old && !toolOptions[newId]) toolOptions[newId] = old;
  }
  for (const oldId of Object.keys(MERGED_TOOLS)) delete toolOptions[oldId];

  return {
    ...s,
    favorites: mapIds(s.favorites),
    recent: mapIds(s.recent).slice(0, 8),
    toolOptions,
  };
}
