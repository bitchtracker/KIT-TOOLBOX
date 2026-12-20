// First-run setup (Phase 5D): the rules, with no UI and no Tauri, so they can be unit-tested.

/** Bumped when the setup has something new to ask. 1 = Phase 5D (Kit 0.16.0). */
export const SETUP_VERSION = 1;

/** Show the setup when the stored version is older than this build's (first start, or an update with new questions). */
export function needsSetup(stored: unknown): boolean {
  return !(typeof stored === "number" && Number.isFinite(stored) && stored >= SETUP_VERSION);
}

export type SetupStep = "welcome" | "engines" | "deepl" | "ai" | "cloud" | "done";
export const STEPS: { id: SetupStep; title: string }[] = [
  { id: "welcome", title: "Welcome" },
  { id: "engines", title: "Updates" },
  { id: "deepl", title: "DeepL" },
  { id: "ai", title: "AI models" },
  { id: "cloud", title: "Cloud AI" },
  { id: "done", title: "Done" },
];

export interface NetTool {
  id: string;
  name: string;
  network: "none" | "optional" | "required";
  networkNote?: string;
}

export interface NetItem {
  id: string;
  name: string;
  note: string;
}

/** The tools that go online, from the registry's `network` field: "Uses Internet" and "Internet optional", each by name. */
export function networkGroups(tools: readonly NetTool[]): { required: NetItem[]; optional: NetItem[] } {
  const pick = (kind: "required" | "optional"): NetItem[] =>
    tools
      .filter((t) => t.network === kind)
      .map((t) => ({ id: t.id, name: t.name, note: t.networkNote?.trim() ?? "" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  return { required: pick("required"), optional: pick("optional") };
}

/** One row of the built-in models checklist: a tool and the model files it needs for a good first run. */
export interface ModelChoice {
  id: string;
  tool: string;
  /** ids in the model catalog (aimodels/*.models.ts) */
  models: string[];
}

/** What Kit suggests downloading: the small defaults, not the big optional ones (no CUDA engine, no large Whisper). */
export const MODEL_CHOICES: ModelChoice[] = [
  { id: "transcribe", tool: "Transcribe", models: ["whisper-cpp-cpu", "whisper-base"] },
  { id: "tts", tool: "Text to Speech", models: ["piper-engine", "piper-voice-en_US-ljspeech-medium", "piper-voice-de_DE-thorsten-medium"] },
  { id: "removebg", tool: "Remove Background", models: ["u2netp"] },
  { id: "blurfaces", tool: "Blur Faces", models: ["yunet"] },
];

/** "MIT (OpenAI Whisper weights, …)" → "MIT": the licence name for a one-line summary. */
export function shortLicense(license: string): string {
  if (/^public domain/i.test(license)) return "Public domain";
  const i = license.search(/[ (;,]/);
  return (i > 0 ? license.slice(0, i) : license).replace(/\.$/, "").trim();
}

/** The licences of several models as one line without repeats ("MIT" or "MIT, Apache-2.0"). */
export function licenseLine(licenses: string[]): string {
  return [...new Set(licenses.map(shortLicense))].join(", ");
}

/** Which of the cloud providers the setup asks about, in this order. */
export const SETUP_CLOUD = ["anthropic", "openai", "xai", "google", "custom"] as const;

/** Pages where the user creates an API key (opened in the browser by a button). */
export const KEY_LINKS: Record<string, string> = {
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  xai: "https://console.x.ai",
  google: "https://aistudio.google.com/apikey",
  deepl: "https://www.deepl.com/en/pro-api",
};
