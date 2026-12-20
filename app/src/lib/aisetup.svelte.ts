// The AI settings actions shared by Settings → AI and the first-run setup: finding / choosing / testing the local LLM
// server, testing a cloud key, testing the DeepL key. One code path, so a value set in one place is the value in the other.
import { AiError, Provider, deeplUsage, findLocalServers, keyName, normalizeBaseUrl, providerFor, resolveCloud, type FoundServer } from "./ai";
import { applyServers, contextFor, forgetContext, keys } from "./aiclient.svelte";
import { tauriTransport } from "./aitransport";
import { saveSettings, settings } from "./state.svelte";

export const errorText = (e: unknown) => (e instanceof AiError ? e.message : e instanceof Error ? e.message : String(e));

/** Settings → AI → Local LLM server, as reactive state plus the actions on it. */
export class LlmSetup {
  found = $state<FoundServer[] | null>(null);
  finding = $state(false);
  urlDraft = $state(settings.ai.llm.baseUrl);
  models = $state<string[]>([]);
  error = $state("");
  testing = $state(false);
  testResult = $state("");
  detectedCtx = $state<number | null>(null);

  private get ai() {
    return settings.ai;
  }

  persist = () => {
    saveSettings();
    void applyServers();
  };

  /** Look at this PC's usual ports once (KoboldCpp, Ollama, LM Studio, …). */
  async find() {
    this.finding = true;
    this.error = "";
    try {
      this.found = await findLocalServers(tauriTransport);
    } finally {
      this.finding = false;
    }
  }

  use(s: FoundServer) {
    this.ai.llm.baseUrl = s.baseUrl;
    this.urlDraft = s.baseUrl;
    this.models = s.models;
    if (!s.models.includes(this.ai.llm.model)) this.ai.llm.model = s.models[0] ?? "";
    forgetContext();
    this.persist();
    void this.loadContext();
  }

  /** The address field was edited: normalise it, save it and read the model list. */
  async commitUrl() {
    const u = normalizeBaseUrl(this.urlDraft);
    this.urlDraft = u;
    if (u === this.ai.llm.baseUrl) return;
    this.ai.llm.baseUrl = u;
    forgetContext();
    this.persist();
    this.models = [];
    this.detectedCtx = null;
    if (u) await this.loadModels(false);
  }

  async loadModels(quiet: boolean) {
    if (!this.ai.llm.baseUrl) return;
    this.error = "";
    try {
      await applyServers();
      const { cfg } = providerFor("llm", this.ai, !!keys[keyName.llm]);
      this.models = await new Provider(cfg, tauriTransport).listModels();
      if (this.models.length && !this.models.includes(this.ai.llm.model)) {
        this.ai.llm.model = this.models[0];
        this.persist();
      }
      void this.loadContext();
    } catch (e) {
      if (!quiet) this.error = errorText(e);
    }
  }

  setModel(m: string) {
    this.ai.llm.model = m;
    this.persist();
    void this.loadContext();
  }

  async loadContext() {
    this.detectedCtx = null;
    if (!this.ai.llm.baseUrl || !this.ai.llm.model) return;
    forgetContext();
    this.detectedCtx = await contextFor("llm").catch(() => null);
  }

  async test() {
    this.testing = true;
    this.testResult = "";
    this.error = "";
    try {
      await applyServers();
      const { cfg, model } = providerFor("llm", this.ai, !!keys[keyName.llm]);
      const r = await new Provider(cfg, tauriTransport).test(model);
      this.testResult = `Reply: “${r.text.trim().slice(0, 80)}” · ${r.tokensPerSec.toFixed(1)} tokens/s · ${(r.ms / 1000).toFixed(1)} s`;
    } catch (e) {
      this.error = errorText(e);
    } finally {
      this.testing = false;
    }
  }
}

/** "Test key" of a cloud provider (the chosen one when `id` is left out). Sends one tiny request with the stored key. */
export async function testCloudKey(id: string = settings.ai.cloud.provider): Promise<string> {
  const ai = settings.ai;
  await applyServers();
  const { cfg, model } = providerFor("cloud", ai, false, id);
  if (!cfg.baseUrl) throw new AiError("noserver", "Enter the provider's address first.");
  if (!model) throw new AiError("nomodel", "Enter a model name first.");
  const r = await new Provider(cfg, tauriTransport).test(model);
  return `Key works. ${resolveCloud(ai, id).name} replied “${r.text.trim().slice(0, 60)}” in ${(r.ms / 1000).toFixed(1)} s.`;
}

/** "Test key" for DeepL; also returns the usage line. */
export async function testDeeplKey(): Promise<{ text: string; usage: string }> {
  const ai = settings.ai;
  await applyServers();
  const u = await deeplUsage(tauriTransport, ai.deeplPlan);
  const usage = `${u.used.toLocaleString("en-US")} of ${u.limit.toLocaleString("en-US")} characters used this billing period`;
  return { text: `Key works (${ai.deeplPlan === "pro" ? "Pro" : "Free"} plan). ${usage}.`, usage };
}

export function setDeeplPlan(plan: "free" | "pro") {
  settings.ai.deeplPlan = plan;
  saveSettings();
}

/** Choose the cloud provider the tools use. A different provider starts with its own default model. */
export function setCloudProvider(id: string) {
  if (settings.ai.cloud.provider === id) return;
  settings.ai.cloud.provider = id;
  settings.ai.cloud.model = "";
  saveSettings();
  void applyServers();
}

export function setCloudModel(m: string) {
  settings.ai.cloud.model = m.trim();
  saveSettings();
}

export function setCustomModel(m: string) {
  settings.ai.cloud.customModel = m.trim();
  saveSettings();
}

export function setCustomUrl(u: string) {
  settings.ai.cloud.customUrl = u.trim();
  saveSettings();
  void applyServers();
}
