// Shared state of the Translator tabs: the DeepL client (plan and key from Settings → AI), usage this period,
// language lists (cached for the session), glossaries and the language/formality/glossary choice.
import { Deepl, FALLBACK_SOURCES, FALLBACK_TARGETS, baseLang, deeplCfg, type DeeplIo, type DeeplOverride, type Glossary, type Lang } from "../../../lib/deepl";
import { AiError } from "../../../lib/ai";
import { aiFetchFile, aiForm, tauriTransport } from "../../../lib/aitransport";
import { keys, refreshKey } from "../../../lib/aiclient.svelte";
import { keyName } from "../../../lib/ai";
import { settings } from "../../../lib/state.svelte";

interface DebugWindow {
  __kitDeeplBase?: string;
  __kitDeeplKey?: string;
}

/** Debug builds only: a loopback mock server and a throw-away credential name, so tests never touch api.deepl.com or the real key. */
export function deeplOverride(): DeeplOverride | undefined {
  if (!import.meta.env.DEV) return undefined;
  const w = window as unknown as DebugWindow;
  return w.__kitDeeplBase || w.__kitDeeplKey ? { base: w.__kitDeeplBase, key: w.__kitDeeplKey } : undefined;
}

export const credName = () => deeplOverride()?.key ?? keyName.deepl;
export const hasKey = () => !!keys[credName()];
export const checkKey = () => refreshKey(credName());

const io: DeeplIo = {
  tp: tauriTransport,
  form: (o) => aiForm(o),
  fetchFile: (o) => aiFetchFile(o),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new AiError("cancelled", "Cancelled."));
      const t = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => { clearTimeout(t); reject(new AiError("cancelled", "Cancelled.")); }, { once: true });
    }),
};

export const client = () => new Deepl(io, deeplCfg(settings.ai.deeplPlan, deeplOverride()));

// ---------------------------------------------------------------- usage

export const usage = $state<{ used: number; limit: number; loaded: boolean; error: string }>({ used: 0, limit: 0, loaded: false, error: "" });

export async function refreshUsage() {
  try {
    const u = await client().usage();
    usage.used = u.used;
    usage.limit = u.limit;
    usage.loaded = true;
    usage.error = "";
  } catch (e) {
    usage.loaded = false;
    usage.error = e instanceof Error ? e.message : String(e);
  }
}

// ---------------------------------------------------------------- languages

export const langs = $state<{ source: Lang[]; target: Lang[]; live: boolean }>({ source: FALLBACK_SOURCES, target: FALLBACK_TARGETS, live: false });
let langKey = "";

/** Load DeepL's language lists once per session (and plan/server); the built-in lists stay if DeepL can't be reached. */
export async function loadLanguages() {
  const k = `${settings.ai.deeplPlan}|${deeplOverride()?.base ?? ""}`;
  if (langKey === k) return;
  langKey = k;
  try {
    const c = client();
    const [s, t] = await Promise.all([c.languages("source"), c.languages("target")]);
    langs.source = s;
    langs.target = t;
    langs.live = true;
  } catch {
    langKey = "";
  }
}

// ---------------------------------------------------------------- choices shared by the tabs

const SAVED = "kit.translator.v1";
function loadSaved(): { target: string; live: boolean } {
  try {
    const j: unknown = JSON.parse(localStorage.getItem(SAVED) ?? "{}");
    const o = (j && typeof j === "object" ? j : {}) as Record<string, unknown>;
    return { target: typeof o.target === "string" ? o.target : "EN-US", live: o.live !== false };
  } catch {
    return { target: "EN-US", live: true };
  }
}
const saved = loadSaved();

export const choice = $state<{ source: string; target: string; formality: "default" | "more" | "less"; glossaryId: string; live: boolean; glossaries: Glossary[]; glossariesLoaded: boolean }>({
  source: "",
  target: saved.target,
  formality: "default",
  glossaryId: "",
  live: saved.live,
  glossaries: [],
  glossariesLoaded: false,
});

export function persistChoice() {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ target: choice.target, live: choice.live }));
  } catch {
    /* private mode: nothing to keep */
  }
}

export const targetInfo = () => langs.target.find((l) => l.code === choice.target);
export const supportsFormality = () => !!targetInfo()?.formality;

export async function refreshGlossaries(): Promise<string> {
  try {
    choice.glossaries = await client().glossaries();
    choice.glossariesLoaded = true;
    if (choice.glossaryId && !choice.glossaries.some((g) => g.id === choice.glossaryId)) choice.glossaryId = "";
    return "";
  } catch (e) {
    choice.glossariesLoaded = false;
    return e instanceof Error ? e.message : String(e);
  }
}

/** What the next request needs for the chosen glossary: DeepL requires the glossary's source language. */
export function requestOpts(): { target: string; source?: string; formality: "default" | "more" | "less"; glossaryId?: string } {
  const g = choice.glossaries.find((x) => x.id === choice.glossaryId);
  return {
    target: choice.target,
    source: g ? baseLang(g.source) : choice.source || undefined,
    formality: supportsFormality() ? choice.formality : "default",
    glossaryId: g?.id,
  };
}

/** A code for "translate back": the target as a source, and the source (or detected language) as the target. */
export function targetFor(code: string): string {
  const c = code.toUpperCase();
  const exact = langs.target.find((l) => l.code === c);
  if (exact) return exact.code;
  const prefer: Record<string, string> = { EN: "EN-US", PT: "PT-BR", ZH: "ZH-HANS" };
  const p = prefer[baseLang(c)];
  if (p && langs.target.some((l) => l.code === p)) return p;
  return langs.target.find((l) => baseLang(l.code) === baseLang(c))?.code ?? c;
}

export const fmtNum = (n: number) => n.toLocaleString("en-US");
