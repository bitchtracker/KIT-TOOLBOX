// Catalog of the built-in local models Kit can download on first use (Phase 4D, section 4.0).
// Nothing here is bundled. Every entry lists its licence; `commercialOk: false` models are never a default.
import type { AiTask } from "./ai";

export interface ModelFileDef {
  name: string;
  url: string;
  /** lowercase hex SHA-256 (required: the backend refuses a download it cannot verify) */
  sha256: string;
  /** unpack this .zip into the model folder */
  unzip?: boolean;
}

export interface ModelDef {
  id: string;
  name: string;
  task: AiTask;
  /** total download size in bytes */
  bytes: number;
  license: string;
  licenseUrl?: string;
  /** false: licence forbids commercial use (never a default) */
  commercialOk: boolean;
  files: ModelFileDef[];
  note?: string;
}

/** Third-party licence notes shown in Settings → Licenses and data sources. */
export interface LicenseNote {
  id: string;
  title: string;
  text: string;
}

// Each AI tool describes its own downloads in src/lib/aimodels/<tool>.models.ts
// (exports `models: ModelDef[]` and optional `licenses: LicenseNote[]`).
const mods = import.meta.glob<{ models?: ModelDef[]; licenses?: LicenseNote[] }>("./aimodels/*.models.ts", { eager: true });
export const MODELS: ModelDef[] = Object.keys(mods).sort().flatMap((k) => mods[k].models ?? []);
export const LICENSES: LicenseNote[] = Object.keys(mods).sort().flatMap((k) => mods[k].licenses ?? []);

export const modelById = (id: string) => MODELS.find((m) => m.id === id);

export function formatBytes(n: number): string {
  if (n >= 1 << 30) return `${(n / (1 << 30)).toFixed(1)} GB`;
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(n >= 100 << 20 ? 0 : 1)} MB`;
  if (n >= 1 << 10) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
