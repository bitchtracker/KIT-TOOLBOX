// Browser sign-in at run time (Phase 6C): the Tauri side of `oauth.ts`, the reactive state the settings and the setup show,
// sign out, and background renewal. Tokens stay in Rust and Credential Manager; only "signed in since …" marks are saved in settings.
import { invoke } from "@tauri-apps/api/core";
import { keyName } from "./ai";
import { keys, refreshKey, removeKey } from "./aiclient.svelte";
import { newProcId, openUrl } from "./backend";
import { OPENROUTER_PKCE, REFRESHABLE, SIGN_IN_TIMEOUT_MS, SignInError, authFor, renewDue, signInPkce, toSignInError, type OAuthIo, type PkceDef, type PostOptions } from "./oauth";
import { saveSettings, settings, toast } from "./state.svelte";

export type Phase = "idle" | "waiting" | "exchanging";
export const signIn = $state<Record<string, { phase: Phase; error: string }>>({});
const ctl: Record<string, AbortController> = {};

/** Test-only overrides, honoured in development builds only: the sign-in page and the key exchange go to a local mock, and the browser is not opened. */
export const oauthHooks: { authUrl?: string; exchangeUrl?: string; open?: (url: string) => void; port?: number; timeoutMs?: number } = {};
const dev = () => !!(import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV;

/** Rust enforces `timeoutMs` itself; if its answer never arrives (the wait task died) the UI must not stay on "waiting" forever. */
function waitWithGrace<T>(p: Promise<T>, timeoutMs: number): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error("timeout: The sign-in was not finished in time. Try again.")), timeoutMs + 10_000); });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

/** The `OAuthIo` of the app: the loopback listener and the token POST run in Rust, the page opens in the default browser. */
export function tauriIo(id = newProcId("oauth")): OAuthIo {
  return {
    bind: (port) => invoke<number>("oauth_bind", { id, port: port ?? null }),
    wait: (state, timeoutMs) => waitWithGrace(invoke<string>("oauth_wait", { id, expectedState: state, timeoutMs }), timeoutMs),
    cancel: () => void invoke("oauth_cancel", { id }),
    post: async (o: PostOptions) => {
      const r = await invoke<{ status: number; body: string }>("ai_oauth_post", { id: newProcId("oauth-post"), url: o.url, body: o.body, contentType: o.contentType, store: o.store ?? null, field: o.field ?? "", refreshStore: o.refreshStore ?? null, secretFrom: o.secretFrom ?? null, timeoutMs: 30_000 });
      return { status: r.status, body: r.body };
    },
    open: async (url) => {
      if (dev() && oauthHooks.open) return oauthHooks.open(url);
      await openUrl(url);
    },
    sleep: (ms, signal) =>
      new Promise<void>((res, rej) => {
        const t = setTimeout(res, ms);
        signal?.addEventListener("abort", () => (clearTimeout(t), rej(new Error("cancelled"))), { once: true });
      }),
    now: () => Date.now(),
  };
}

function st(id: string) {
  if (!signIn[id]) signIn[id] = { phase: "idle", error: "" };
  return signIn[id]; // the reactive proxy, not the object that was assigned
}

/** Sign in to `provider` (only OpenRouter has a browser sign-in) and store the key as that provider's cloud key. */
export async function signInWithBrowser(provider: string): Promise<boolean> {
  if (authFor(provider).kind !== "pkce") return false;
  const s = st(provider);
  if (s.phase !== "idle") return false;
  const ac = (ctl[provider] = new AbortController());
  const def: PkceDef = dev() ? { ...OPENROUTER_PKCE, authUrl: oauthHooks.authUrl ?? OPENROUTER_PKCE.authUrl, exchangeUrl: oauthHooks.exchangeUrl ?? OPENROUTER_PKCE.exchangeUrl } : OPENROUTER_PKCE;
  s.phase = "waiting";
  s.error = "";
  try {
    await signInPkce(def, tauriIo(), { storeAs: keyName.cloud(provider), signal: ac.signal, timeoutMs: (dev() && oauthHooks.timeoutMs) || SIGN_IN_TIMEOUT_MS, port: dev() ? oauthHooks.port : undefined });
    settings.ai.signedIn[provider] = { at: Date.now() };
    saveSettings();
    await refreshKey(keyName.cloud(provider));
    toast(`Signed in to ${providerName(provider)}`);
    return true;
  } catch (e) {
    const err = toSignInError(e);
    if (err.code !== "cancelled") s.error = err.message;
    return false;
  } finally {
    s.phase = "idle";
    delete ctl[provider];
  }
}

export function cancelSignIn(provider: string) {
  ctl[provider]?.abort();
}

/** Delete the stored key/token (Credential Manager) and the sign-in mark. OpenRouter has no way to revoke a key from outside (that needs a management key), so the page of the key list is offered instead. */
export async function signOut(provider: string) {
  await removeKey(keyName.cloud(provider));
  forgetMark(provider);
}

/** A key was pasted over, or removed: it no longer comes from the browser sign-in. */
export function forgetMark(provider: string) {
  if (settings.ai.signedIn[provider]) {
    delete settings.ai.signedIn[provider];
    saveSettings();
  }
}

const providerName = (id: string) => (id === "openrouter" ? "OpenRouter" : id);

export const isSignedIn = (provider: string) => !!settings.ai.signedIn[provider] && !!keys[keyName.cloud(provider)];

let timer: ReturnType<typeof setInterval> | undefined;

/** Renew expiring sign-ins now and then (hourly, and once at start). A failed renewal marks the provider "sign in again". */
export function startRenewal() {
  if (timer) return;
  const run = async () => {
    const marks = settings.ai.signedIn;
    if (!Object.keys(marks).some((id) => REFRESHABLE[id])) return;
    const next = await renewDue({ ...marks }, REFRESHABLE, tauriIo()).catch(() => marks);
    for (const [id, m] of Object.entries(next)) if (JSON.stringify(m) !== JSON.stringify(marks[id])) marks[id] = m;
    saveSettings();
  };
  void run();
  timer = setInterval(run, 60 * 60_000);
}

export { SignInError };
