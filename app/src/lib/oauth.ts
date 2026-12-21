// Browser sign-in for AI providers (Phase 6C): OAuth authorization code with PKCE and a loopback redirect,
// the device-code flow, token renewal and the per-provider rules for what Kit may offer.
// Pure logic: everything that touches the PC (loopback listener, HTTP, Credential Manager, the browser) comes in
// through `OAuthIo`, which is Tauri in the app (`oauthrun.svelte.ts`) and a fake in the unit tests.
// Tokens never pass through here: the Rust side stores what the token endpoint returns straight into Credential Manager.

// ------------------------------------------------------------------ what each provider allows (checked 2026-12-21, see the README)

export type SignInKind = "pkce" | "key-page";

export interface ProviderAuth {
  kind: SignInKind;
  /** the provider's own page where an API key is created (opened by a button) */
  keyPage?: string;
  /** one line shown next to the sign-in, e.g. that a subscription is not an API key */
  note?: string;
}

const SUBSCRIPTION_NOTE = "A subscription (ChatGPT Plus, Claude Pro/Max, SuperGrok, …) is not an API key: API use is billed separately by the provider.";

/**
 * OpenRouter is the only provider with a documented browser sign-in for third-party apps (OAuth PKCE, no client registration).
 * OpenAI's "Sign in with ChatGPT" is limited to selected partners, Anthropic does not allow claude.ai / subscription
 * sign-in in third-party apps (and Kit never implements it), xAI and Google document no flow for desktop apps
 * (Google's OAuth needs a registered client), so those use the API key page.
 */
export const PROVIDER_AUTH: Record<string, ProviderAuth> = {
  openrouter: { kind: "pkce", keyPage: "https://openrouter.ai/keys", note: "One OpenRouter key gives access to models from many providers (Claude, GPT, Grok, Gemini, …), billed to your OpenRouter credits." },
  openai: { kind: "key-page", keyPage: "https://platform.openai.com/api-keys", note: SUBSCRIPTION_NOTE },
  anthropic: { kind: "key-page", keyPage: "https://console.anthropic.com/settings/keys", note: "Claude needs an API key from the Anthropic Console (billed separately). Anthropic does not allow signing in with a Claude Free, Pro or Max account in other apps." },
  google: { kind: "key-page", keyPage: "https://aistudio.google.com/apikey" },
  mistral: { kind: "key-page", keyPage: "https://console.mistral.ai/api-keys" },
  groq: { kind: "key-page", keyPage: "https://console.groq.com/keys" },
  xai: { kind: "key-page", keyPage: "https://console.x.ai", note: SUBSCRIPTION_NOTE },
  deepl: { kind: "key-page", keyPage: "https://www.deepl.com/en/pro-api" },
  custom: { kind: "key-page" },
};

export const authFor = (provider: string): ProviderAuth => PROVIDER_AUTH[provider] ?? { kind: "key-page" };

export interface PkceDef {
  /** the page the user signs in on (opened in the default browser) */
  authUrl: string;
  /** where the code is exchanged for a key */
  exchangeUrl: string;
  /** name shown on the key in the provider's key list */
  keyLabel: string;
}

export const OPENROUTER_PKCE: PkceDef = {
  authUrl: "https://openrouter.ai/auth",
  exchangeUrl: "https://openrouter.ai/api/v1/auth/keys",
  keyLabel: "Kit",
};

/** Device-code providers (none of the providers above offers one for third-party apps today; the flow is tested against a mock). */
export interface DeviceDef {
  deviceUrl: string;
  tokenUrl: string;
  clientId: string;
  scope?: string;
}

/** Providers whose tokens expire and can be renewed. OpenRouter keys do not expire, so this is empty today. */
export const REFRESHABLE: Record<string, { tokenUrl: string; clientId: string; store: string; refreshStore: string }> = {};

// ------------------------------------------------------------------ errors

export type SignInErrorCode = "denied" | "state" | "timeout" | "cancelled" | "portbusy" | "exchange" | "expired" | "reauth" | "blocked" | "offline" | "network" | "protocol";

export class SignInError extends Error {
  code: SignInErrorCode;
  constructor(code: SignInErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Rust returns `code: message`. */
export function toSignInError(e: unknown): SignInError {
  if (e instanceof SignInError) return e;
  const s = e instanceof Error ? e.message : String(e);
  const m = /^(\w+): ([\s\S]*)$/.exec(s);
  const known: SignInErrorCode[] = ["denied", "state", "timeout", "cancelled", "portbusy", "blocked", "offline", "protocol"];
  if (m) return new SignInError(known.includes(m[1] as SignInErrorCode) ? (m[1] as SignInErrorCode) : "network", m[2]);
  return new SignInError("network", s);
}

// ------------------------------------------------------------------ io

export interface PostOptions {
  url: string;
  body: string;
  contentType: string;
  /** Credential Manager name to store the token in (the reply then holds only `{"expires_in"}`) */
  store?: string;
  /** JSON field of the token */
  field?: string;
  refreshStore?: string;
  /** `{secret}` in the body is replaced with this stored credential */
  secretFrom?: string;
}

export interface OAuthIo {
  /** open the loopback listener; returns its port */
  bind(port?: number): Promise<number>;
  /** wait for the callback; resolves with the code */
  wait(state: string, timeoutMs: number): Promise<string>;
  cancel(): void;
  post(o: PostOptions): Promise<{ status: number; body: string }>;
  open(url: string): Promise<void>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  now(): number;
}

// ------------------------------------------------------------------ PKCE

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function pkcePair(verifier = randomToken(32)): Promise<{ verifier: string; challenge: string }> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

export function buildAuthUrl(base: string, p: { callbackUrl: string; challenge: string; state: string; keyLabel?: string }): string {
  const u = new URL(base);
  u.searchParams.set("callback_url", p.callbackUrl);
  u.searchParams.set("code_challenge", p.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("state", p.state);
  if (p.keyLabel) u.searchParams.set("key_label", p.keyLabel);
  return u.toString();
}

export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** The address the provider sends the browser back to; Kit listens on 127.0.0.1 only. */
export const callbackUrl = (port: number) => `http://127.0.0.1:${port}/callback`;

function bodyError(body: string): string {
  try {
    const j = JSON.parse(body) as Record<string, unknown>;
    const e = j.error;
    const m = typeof e === "string" ? e : typeof (e as Record<string, unknown> | undefined)?.message === "string" ? ((e as Record<string, unknown>).message as string) : typeof j.message === "string" ? j.message : "";
    const d = typeof j.error_description === "string" ? j.error_description : "";
    return [m, d].filter(Boolean).join(": ").slice(0, 200);
  } catch {
    return body.trim().slice(0, 160);
  }
}

export interface PkceOptions {
  /** Credential Manager name the key is stored under */
  storeAs: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** tests only: a fixed port (to provoke "port in use") */
  port?: number;
  /** called with the sign-in address right before the browser is opened */
  onOpen?: (authUrl: string) => void;
}

/** Sign in with the authorization code flow + PKCE; the key ends up in Credential Manager. */
export async function signInPkce(def: PkceDef, io: OAuthIo, o: PkceOptions): Promise<void> {
  if (o.signal?.aborted) throw new SignInError("cancelled", "Cancelled.");
  const { verifier, challenge } = await pkcePair();
  const state = randomToken(16);
  let port: number;
  try {
    port = await io.bind(o.port);
  } catch (e) {
    throw toSignInError(e);
  }
  const onAbort = () => io.cancel();
  o.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const authUrl = buildAuthUrl(def.authUrl, { callbackUrl: callbackUrl(port), challenge, state, keyLabel: def.keyLabel });
    // listen first, then open the browser: the answer cannot arrive before somebody is waiting for it
    const waiting = io.wait(state, o.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
    waiting.catch(() => {});
    try {
      o.onOpen?.(authUrl);
      await io.open(authUrl);
    } catch (e) {
      io.cancel();
      await waiting.catch(() => {});
      throw toSignInError(e);
    }
    let code: string;
    try {
      code = await waiting;
    } catch (e) {
      throw toSignInError(e);
    }
    let r;
    try {
      r = await io.post({ url: def.exchangeUrl, body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }), contentType: "application/json", store: o.storeAs, field: "key" });
    } catch (e) {
      throw toSignInError(e);
    }
    if (r.status < 200 || r.status >= 300) {
      const why = bodyError(r.body);
      throw new SignInError("exchange", `The provider did not give Kit a key (HTTP ${r.status}${why ? `: ${why}` : ""}). Try again.`);
    }
  } finally {
    o.signal?.removeEventListener("abort", onAbort);
  }
}

// ------------------------------------------------------------------ device code

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  /** seconds between polls */
  interval: number;
  expiresAt: number;
}

const form = (o: Record<string, string | undefined>) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`).join("&");
const FORM = "application/x-www-form-urlencoded";

export async function startDevice(def: DeviceDef, io: OAuthIo): Promise<DeviceStart> {
  let r;
  try {
    r = await io.post({ url: def.deviceUrl, body: form({ client_id: def.clientId, scope: def.scope }), contentType: FORM });
  } catch (e) {
    throw toSignInError(e);
  }
  if (r.status < 200 || r.status >= 300) throw new SignInError("exchange", `The provider did not start the sign-in (HTTP ${r.status}${bodyError(r.body) ? `: ${bodyError(r.body)}` : ""}).`);
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(r.body);
  } catch {
    throw new SignInError("protocol", "The provider's answer was not understood.");
  }
  const s = (k: string) => (typeof j[k] === "string" ? (j[k] as string) : "");
  const n = (k: string, d: number) => (typeof j[k] === "number" && Number.isFinite(j[k]) ? (j[k] as number) : d);
  if (!s("device_code") || !s("user_code") || !(s("verification_uri") || s("verification_url"))) throw new SignInError("protocol", "The provider's answer was missing the code or the verification page.");
  return {
    deviceCode: s("device_code"),
    userCode: s("user_code"),
    verificationUri: s("verification_uri") || s("verification_url"),
    verificationUriComplete: s("verification_uri_complete") || undefined,
    interval: Math.max(1, n("interval", 5)),
    expiresAt: io.now() + n("expires_in", 900) * 1000,
  };
}

/** Poll the token endpoint until the user approves in the browser (respects `interval` and `slow_down`). */
export async function pollDevice(def: DeviceDef, io: OAuthIo, d: DeviceStart, o: { storeAs: string; refreshStore?: string; signal?: AbortSignal; onWait?: (intervalSec: number) => void }): Promise<{ expiresIn?: number }> {
  let interval = d.interval;
  for (;;) {
    o.onWait?.(interval);
    try {
      await io.sleep(interval * 1000, o.signal);
    } catch {
      throw new SignInError("cancelled", "Cancelled.");
    }
    if (o.signal?.aborted) throw new SignInError("cancelled", "Cancelled.");
    if (io.now() >= d.expiresAt) throw new SignInError("expired", "The code expired before it was used. Start again.");
    let r;
    try {
      r = await io.post({ url: def.tokenUrl, body: form({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: d.deviceCode, client_id: def.clientId }), contentType: FORM, store: o.storeAs, field: "access_token", refreshStore: o.refreshStore });
    } catch (e) {
      throw toSignInError(e);
    }
    if (r.status >= 200 && r.status < 300) {
      let exp: number | undefined;
      try {
        const v = (JSON.parse(r.body) as { expires_in?: unknown }).expires_in;
        exp = typeof v === "number" ? v : undefined;
      } catch { /* no expiry */ }
      return { expiresIn: exp };
    }
    let err = "";
    try {
      err = String((JSON.parse(r.body) as { error?: unknown }).error ?? "");
    } catch { /* not JSON */ }
    if (err === "authorization_pending") continue;
    if (err === "slow_down") {
      interval += 5;
      continue;
    }
    if (err === "access_denied") throw new SignInError("denied", "The sign-in was not allowed in the browser.");
    if (err === "expired_token") throw new SignInError("expired", "The code expired before it was used. Start again.");
    throw new SignInError("exchange", `The provider refused the sign-in (HTTP ${r.status}${bodyError(r.body) ? `: ${bodyError(r.body)}` : ""}).`);
  }
}

// ------------------------------------------------------------------ renewal

export interface SignInMark {
  /** when the browser sign-in happened (ms) */
  at: number;
  /** when the access token ends (ms); unset = the key does not expire */
  expiresAt?: number;
  /** the last renewal failed: the user has to sign in again */
  reauth?: boolean;
}

/** Renew five minutes before the end. */
export const RENEW_SKEW_MS = 5 * 60_000;
export const renewalDue = (m: SignInMark, now: number) => m.expiresAt !== undefined && !m.reauth && now >= m.expiresAt - RENEW_SKEW_MS;

/** Exchange the stored refresh token for a new access token (stored again by the Rust side). Returns the new mark. */
export async function renewToken(def: { tokenUrl: string; clientId: string; store: string; refreshStore: string }, io: OAuthIo, mark: SignInMark): Promise<SignInMark> {
  let r;
  try {
    r = await io.post({ url: def.tokenUrl, body: `${form({ grant_type: "refresh_token", client_id: def.clientId })}&refresh_token={secret}`, contentType: FORM, store: def.store, field: "access_token", refreshStore: def.refreshStore, secretFrom: def.refreshStore });
  } catch (e) {
    const err = toSignInError(e);
    // no connection: try again later, the sign-in itself is fine
    if (err.code === "offline" || err.code === "network" || err.code === "timeout") return mark;
    return { ...mark, reauth: true };
  }
  if (r.status < 200 || r.status >= 300) {
    // a server hiccup is retried later; a refused refresh token means "sign in again"
    return r.status >= 500 || r.status === 429 ? mark : { ...mark, reauth: true };
  }
  let exp: number | undefined;
  try {
    const v = (JSON.parse(r.body) as { expires_in?: unknown }).expires_in;
    exp = typeof v === "number" ? v : undefined;
  } catch { /* no expiry */ }
  return { at: mark.at, expiresAt: exp !== undefined ? io.now() + exp * 1000 : undefined };
}

/** Renew every sign-in that is due; marks of providers without a renewal definition are left alone. */
export async function renewDue(marks: Record<string, SignInMark>, defs: typeof REFRESHABLE, io: OAuthIo): Promise<Record<string, SignInMark>> {
  const out: Record<string, SignInMark> = { ...marks };
  for (const [id, m] of Object.entries(marks)) {
    const def = defs[id];
    if (def && renewalDue(m, io.now())) out[id] = await renewToken(def, io, m);
  }
  return out;
}
