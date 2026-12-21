// Reactive glue between Settings → AI and the tools: key presence, provider objects, context length.
import { invoke } from "@tauri-apps/api/core";
import { AiError, Provider, detectContext, effectiveCtx, keyName, providerFor, parseBackendError } from "./ai";
import { syncAiServers, tauriTransport } from "./aitransport";
import { settings } from "./state.svelte";

/** Which API keys exist in Credential Manager (names only; a key can never be read back). */
export const keys = $state<Record<string, boolean>>({});

/** Last four characters of each stored key (only keys of 12+ characters have one), to show which key is saved. */
export const keyHints = $state<Record<string, string>>({});

export async function refreshKey(name: string) {
  try {
    keys[name] = await invoke<boolean>("ai_key_has", { name });
    keyHints[name] = keys[name] ? ((await invoke<string | null>("ai_key_hint", { name })) ?? "") : "";
  } catch {
    keys[name] = false;
    keyHints[name] = "";
  }
}

export async function saveKey(name: string, secret: string) {
  try {
    await invoke("ai_key_set", { name, secret });
  } catch (e) {
    throw parseBackendError(e);
  }
  await refreshKey(name);
}

export async function removeKey(name: string) {
  await invoke("ai_key_delete", { name });
  keys[name] = false;
  keyHints[name] = "";
}

/** Call after the LLM server address changes (and once at startup). */
export const applyServers = () => syncAiServers(settings.ai);

/** The provider for a text task's chosen engine, or an error that tells the user what to set up. */
export function textProvider(engine: "llm" | "cloud"): { provider: Provider; model: string; who: string } {
  const ai = settings.ai;
  const { cfg, model } = providerFor(engine, ai, !!keys[keyName.llm]);
  if (engine === "llm" && !ai.llm.baseUrl) throw new AiError("noserver", "No LLM server is set up. Open Settings → AI and press “Find local servers”.");
  if (engine === "cloud" && !keys[keyName.cloud(ai.cloud.provider)]) throw new AiError("nokey", `No ${cfg.who} API key yet. Add it in Settings → AI.`);
  if (engine === "cloud" && ai.signedIn[ai.cloud.provider]?.reauth) throw new AiError("auth", `Your sign-in to ${cfg.who} ended. Open Settings → AI and press “Sign in again”.`);
  if (!model) throw new AiError("nomodel", "No model is chosen. Pick one in Settings → AI.");
  return { provider: new Provider(cfg, tauriTransport), model, who: cfg.who };
}

const ctxCache = new Map<string, number | null>();

/** Context length in tokens: the user's setting, else what the server says, else 4096. Cloud models: 32k unless set. */
export async function contextFor(engine: "llm" | "cloud"): Promise<number> {
  const ai = settings.ai;
  if (ai.llm.ctx > 0 && engine === "llm") return ai.llm.ctx;
  if (engine === "cloud") return 32_000;
  const k = `${ai.llm.baseUrl}|${ai.llm.model}`;
  if (!ctxCache.has(k)) ctxCache.set(k, await detectContext(tauriTransport, ai.llm.baseUrl, ai.llm.model));
  return effectiveCtx(0, ctxCache.get(k) ?? null);
}

export const forgetContext = () => ctxCache.clear();
