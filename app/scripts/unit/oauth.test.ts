// Unit tests for browser sign-in (Phase 6C): PKCE, the loopback authorization-code flow, device code and token renewal,
// against scripts/mock-oauth.mjs. The loopback listener itself (Rust) is covered by `cargo test --lib oauth::`; here a fake
// `OAuthIo` plays the listener and the browser. Run: node scripts/unit/oauth.test.ts
import assert from "node:assert/strict";
import { aiDefaults, normalizeAi } from "../../src/lib/ai.ts";
import {
  PROVIDER_AUTH, OPENROUTER_PKCE, SignInError, authFor, buildAuthUrl, callbackUrl, pkcePair, pollDevice, renewDue, renewToken, renewalDue, signInPkce, startDevice, toSignInError,
  type DeviceDef, type OAuthIo, type PostOptions, type SignInMark,
} from "../../src/lib/oauth.ts";
// @ts-expect-error plain JS helper
import { sha256url, startOauth } from "../mock-oauth.mjs";

const tests: [string, () => void | Promise<void>][] = [];
const t = (name: string, fn: () => void | Promise<void>) => tests.push([name, fn]);
const mock = await startOauth();
const set = (o: object) => fetch(`${mock.url}/__set`, { method: "POST", body: JSON.stringify(o) });
const reset = () => set({ deny: false, pending: 0, slowDown: 0, deviceDenied: false, deviceExpired: false, refreshStatus: 200, expiresIn: 3600 });

const DEF = { authUrl: `${mock.url}/auth`, exchangeUrl: `${mock.url}/api/v1/auth/keys`, keyLabel: "Kit" };
const DEVICE: DeviceDef = { deviceUrl: `${mock.url}/device`, tokenUrl: `${mock.url}/token`, clientId: "kit-test" };

interface Fake extends OAuthIo {
  stored: Map<string, string>;
  log: string[];
  sleeps: number[];
  clock: { t: number };
  bindPort?: number;
}
/** What the Rust side does, in memory: the listener (state check), the token POST that stores into a Map, and a "browser" that asks the mock for the redirect. */
function fake(o: { browser?: "normal" | "wrongState" | "none" | "openFails" | "badCode"; bindError?: string; waitError?: string } = {}): Fake {
  const stored = new Map<string, string>();
  const log: string[] = [];
  const sleeps: number[] = [];
  const clock = { t: 1_000_000 };
  let cb: { resolve: (code: string) => void; reject: (e: Error) => void } | undefined;
  let expectedState = "";
  const io: Fake = {
    stored, log, sleeps, clock,
    async bind(port) {
      if (o.bindError) throw new Error(o.bindError);
      io.bindPort = port ?? 51423;
      log.push(`bind ${io.bindPort}`);
      return io.bindPort;
    },
    wait(state) {
      expectedState = state;
      return new Promise<string>((resolve, reject) => {
        cb = { resolve, reject };
        if (o.waitError) reject(new Error(o.waitError));
      });
    },
    cancel() {
      log.push("cancel");
      cb?.reject(new Error("cancelled: Cancelled."));
    },
    async post(p: PostOptions) {
      log.push(`post ${new URL(p.url).pathname}`);
      const r = await fetch(p.url, { method: "POST", headers: { "content-type": p.contentType }, body: p.secretFrom ? p.body.replace("{secret}", encodeURIComponent(stored.get(p.secretFrom) ?? "")) : p.body });
      const text = await r.text();
      if (r.ok && p.store) {
        const j = JSON.parse(text);
        stored.set(p.store, j[p.field ?? "key"]);
        if (p.refreshStore && j.refresh_token) stored.set(p.refreshStore, j.refresh_token);
        return { status: r.status, body: JSON.stringify({ expires_in: j.expires_in ?? null }) };
      }
      return { status: r.status, body: text };
    },
    async open(url) {
      log.push("open");
      if (o.browser === "openFails") throw new Error("blocked: Not an allowed link");
      if (o.browser === "none") return;
      const { location } = (await (await fetch(url)).json()) as { location: string };
      const back = new URL(location);
      if (o.browser === "wrongState") back.searchParams.set("state", "evil");
      if (o.browser === "badCode") back.searchParams.set("code", "forged");
      // the listener of the Rust side
      const q = back.searchParams;
      if (q.get("error")) return cb?.reject(new Error(`denied: The sign-in was not allowed (${q.get("error")}).`));
      if (q.get("state") !== expectedState) return cb?.reject(new Error("state: The sign-in answer did not match the request Kit started, so it was ignored."));
      cb?.resolve(q.get("code")!);
    },
    async sleep(ms, signal) {
      sleeps.push(ms);
      clock.t += ms;
      if (signal?.aborted) throw new Error("cancelled");
    },
    now: () => clock.t,
  };
  return io;
}

// ---------------------------------------------------------------- PKCE
t("PKCE: the RFC 7636 example verifier gives the RFC's challenge", async () => {
  const r = await pkcePair("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
  assert.equal(r.challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  assert.equal(r.challenge, sha256url(r.verifier));
  const a = await pkcePair(), b = await pkcePair();
  assert.notEqual(a.verifier, b.verifier);
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43}$/);
});

t("authorization URL carries callback, S256 challenge and state", () => {
  const u = new URL(buildAuthUrl("https://openrouter.ai/auth", { callbackUrl: callbackUrl(51423), challenge: "c", state: "s", keyLabel: "Kit" }));
  assert.equal(u.origin + u.pathname, "https://openrouter.ai/auth");
  assert.equal(u.searchParams.get("callback_url"), "http://127.0.0.1:51423/callback");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("state"), "s");
});

// ---------------------------------------------------------------- authorization code flow
t("PKCE flow, good case: key stored by the io, verifier proven, loopback callback, exchange used once", async () => {
  await reset();
  const io = fake();
  const opened: string[] = [];
  await signInPkce(DEF, io, { storeAs: "cloud-openrouter", onOpen: (u) => opened.push(u) });
  assert.match(io.stored.get("cloud-openrouter") ?? "", /^sk-or-mock-/);
  assert.deepEqual(io.log, ["bind 51423", "open", "post /api/v1/auth/keys"]);
  const q = new URL(opened[0]).searchParams;
  assert.match(q.get("callback_url")!, /^http:\/\/127\.0\.0\.1:51423\/callback$/);
  const ex = (await (await fetch(`${mock.url}/__seen`)).json()).find((s: { path: string }) => s.path === "/api/v1/auth/keys");
  assert.equal(sha256url(ex.body.code_verifier), q.get("code_challenge"), "the exchange proves the same verifier");
  assert.equal(ex.body.code_challenge_method, "S256");
});

t("PKCE flow, wrong state: refused, nothing exchanged or stored", async () => {
  await reset();
  const before = mock.seen.filter((s: { path: string }) => s.path === "/api/v1/auth/keys").length;
  const io = fake({ browser: "wrongState" });
  await assert.rejects(signInPkce(DEF, io, { storeAs: "k" }), (e: SignInError) => e.code === "state");
  assert.equal(io.stored.size, 0);
  assert.equal(mock.seen.filter((s: { path: string }) => s.path === "/api/v1/auth/keys").length, before);
});

t("PKCE flow, denied in the browser", async () => {
  await set({ deny: true });
  const io = fake();
  await assert.rejects(signInPkce(DEF, io, { storeAs: "k" }), (e: SignInError) => e.code === "denied" && /not allowed/.test(e.message));
  assert.equal(io.stored.size, 0);
  await reset();
});

t("PKCE flow, timeout and port in use", async () => {
  await assert.rejects(signInPkce(DEF, fake({ browser: "none", waitError: "timeout: The sign-in was not finished in time. Try again." }), { storeAs: "k" }), (e: SignInError) => e.code === "timeout");
  const io = fake({ bindError: "portbusy: Port 51423 is already in use" });
  await assert.rejects(signInPkce(DEF, io, { storeAs: "k", port: 51423 }), (e: SignInError) => e.code === "portbusy");
  assert.deepEqual(io.log, [], "the browser is not opened when there is no listener");
});

t("PKCE flow, a forged or replayed code fails at the exchange with the provider's reason", async () => {
  await reset();
  const io = fake({ browser: "badCode" });
  await assert.rejects(signInPkce(DEF, io, { storeAs: "k" }), (e: SignInError) => e.code === "exchange" && /HTTP 400/.test(e.message) && /Invalid or expired code/.test(e.message));
  assert.equal(io.stored.size, 0);
});

t("PKCE flow, Cancel closes the listener; a browser that cannot be opened does too", async () => {
  const io = fake({ browser: "none" });
  const ac = new AbortController();
  const p = signInPkce(DEF, io, { storeAs: "k", signal: ac.signal });
  await new Promise((r) => setTimeout(r, 20));
  ac.abort();
  await assert.rejects(p, (e: SignInError) => e.code === "cancelled");
  assert.ok(io.log.includes("cancel"));
  const io2 = fake({ browser: "openFails" });
  await assert.rejects(signInPkce(DEF, io2, { storeAs: "k" }), (e: SignInError) => e.code === "blocked");
  assert.ok(io2.log.includes("cancel"), "listener closed again");
  await assert.rejects(signInPkce(DEF, fake(), { storeAs: "k", signal: AbortSignal.abort() }), (e: SignInError) => e.code === "cancelled");
});

t("backend error strings map to sign-in error codes", () => {
  assert.equal(toSignInError(new Error("denied: no")).code, "denied");
  assert.equal(toSignInError("portbusy: x").code, "portbusy");
  assert.equal(toSignInError("weird: x").code, "network");
  assert.equal(toSignInError(new SignInError("expired", "x")).code, "expired");
});

// ---------------------------------------------------------------- device code
t("device code: pending, then approved; polls at the provider's interval; token stored by the io", async () => {
  await reset();
  await set({ pending: 2 });
  const io = fake();
  const d = await startDevice(DEVICE, io);
  assert.equal(d.userCode, "WDJB-MJHT");
  assert.equal(d.interval, 5);
  const r = await pollDevice(DEVICE, io, d, { storeAs: "cloud-x", refreshStore: "cloud-x-refresh" });
  assert.deepEqual(io.sleeps, [5000, 5000, 5000]);
  assert.equal(io.stored.get("cloud-x"), "at-device");
  assert.match(io.stored.get("cloud-x-refresh") ?? "", /^refresh-/);
  assert.equal(r.expiresIn, 3600);
});

t("device code: slow_down adds 5 seconds for every later poll", async () => {
  await reset();
  await set({ slowDown: 2 });
  const io = fake();
  const d = await startDevice(DEVICE, io);
  await pollDevice(DEVICE, io, d, { storeAs: "k" });
  assert.deepEqual(io.sleeps, [5000, 10000, 15000]);
});

t("device code: denied, expired (by the server and by the clock), cancelled", async () => {
  await reset();
  await set({ deviceDenied: true });
  let io = fake();
  let d = await startDevice(DEVICE, io);
  await assert.rejects(pollDevice(DEVICE, io, d, { storeAs: "k" }), (e: SignInError) => e.code === "denied");
  await reset();
  await set({ deviceExpired: true });
  io = fake();
  d = await startDevice(DEVICE, io);
  await assert.rejects(pollDevice(DEVICE, io, d, { storeAs: "k" }), (e: SignInError) => e.code === "expired");
  await reset();
  await set({ pending: 1000 });
  io = fake();
  d = await startDevice(DEVICE, io);
  await assert.rejects(pollDevice(DEVICE, io, d, { storeAs: "k" }), (e: SignInError) => e.code === "expired" && io.sleeps.length > 100 && io.sleeps.length < 200, "fake clock runs past expires_in (900 s)");
  io = fake();
  d = await startDevice(DEVICE, io);
  await assert.rejects(pollDevice(DEVICE, io, d, { storeAs: "k", signal: AbortSignal.abort() }), (e: SignInError) => e.code === "cancelled");
  assert.equal(io.stored.size, 0);
  await reset();
});

t("device code: a provider that rejects the start is reported", async () => {
  await assert.rejects(startDevice({ ...DEVICE, clientId: "" }, fake()), (e: SignInError) => e.code === "exchange");
});

// ---------------------------------------------------------------- renewal
const DUE: SignInMark = { at: 1, expiresAt: 1_000_000 + 60_000 };
const RDEF = { tokenUrl: `${DEVICE.tokenUrl}`, clientId: "kit-test", store: "cloud-x", refreshStore: "cloud-x-refresh" };

async function signedInDevice(io: Fake) {
  const d = await startDevice(DEVICE, io);
  await pollDevice(DEVICE, io, d, { storeAs: "cloud-x", refreshStore: "cloud-x-refresh" });
  io.clock.t = 1_000_000;
}

t("renewal: due five minutes before the end, never for keys that do not expire or already need a new sign-in", () => {
  assert.equal(renewalDue({ at: 1, expiresAt: 10_000_000 }, 1_000_000), false);
  assert.equal(renewalDue({ at: 1, expiresAt: 1_000_000 + 4 * 60_000 }, 1_000_000), true);
  assert.equal(renewalDue({ at: 1 }, 9e15), false);
  assert.equal(renewalDue({ at: 1, expiresAt: 1, reauth: true }, 9e15), false);
});

t("renewal: the stored refresh token buys a new access token and a new expiry", async () => {
  await reset();
  const io = fake();
  await signedInDevice(io);
  const m = await renewToken(RDEF, io, { at: 7, expiresAt: 1 });
  assert.equal(io.stored.get("cloud-x"), "at-renewed");
  assert.equal(m.expiresAt, 1_000_000 + 3600 * 1000);
  assert.equal(m.reauth, undefined);
  assert.equal(m.at, 7);
});

t("renewal: a refused refresh token means 'sign in again'; a server hiccup or no connection does not", async () => {
  await reset();
  const io = fake();
  await signedInDevice(io);
  await set({ refreshStatus: 400 });
  assert.equal((await renewToken(RDEF, io, DUE)).reauth, true);
  await set({ refreshStatus: 503 });
  assert.deepEqual(await renewToken(RDEF, io, DUE), DUE);
  const offline = { ...io, post: async () => { throw new Error("offline: No internet connection."); } };
  assert.deepEqual(await renewToken(RDEF, offline, DUE), DUE);
  await reset();
});

t("renewDue renews only what is due and only providers with a renewal definition", async () => {
  await reset();
  const io = fake();
  await signedInDevice(io);
  const marks = { a: { at: 1, expiresAt: 1_000_000 + 1000 }, b: { at: 2, expiresAt: 99_000_000 }, c: { at: 3 }, d: { at: 4, expiresAt: 1 } };
  const out = await renewDue(marks, { a: RDEF, b: RDEF, c: RDEF }, io);
  assert.equal(out.a.expiresAt, 1_000_000 + 3600_000);
  assert.deepEqual(out.b, marks.b);
  assert.deepEqual(out.c, marks.c);
  assert.deepEqual(out.d, marks.d, "no definition: untouched");
});

// ---------------------------------------------------------------- policy
t("only OpenRouter has a browser sign-in; Anthropic, OpenAI, xAI and Google use the key page", () => {
  assert.deepEqual(Object.entries(PROVIDER_AUTH).filter(([, a]) => a.kind === "pkce").map(([id]) => id), ["openrouter"]);
  for (const id of ["anthropic", "openai", "xai", "google", "mistral", "groq", "deepl"]) assert.match(authFor(id).keyPage ?? "", /^https:\/\//, id);
  assert.match(authFor("anthropic").note ?? "", /Anthropic Console/);
  assert.equal(authFor("custom").kind, "key-page");
  assert.equal(authFor("nonsense").kind, "key-page");
  assert.equal(OPENROUTER_PKCE.authUrl, "https://openrouter.ai/auth");
  assert.equal(OPENROUTER_PKCE.exchangeUrl, "https://openrouter.ai/api/v1/auth/keys");
});

t("settings keep sign-in marks and drop junk", () => {
  assert.deepEqual(aiDefaults().signedIn, {});
  const n = normalizeAi({ signedIn: { openrouter: { at: 5, expiresAt: 9, reauth: true, token: "leak" }, bad: { at: "x" }, worse: null } });
  assert.deepEqual(n.signedIn, { openrouter: { at: 5, expiresAt: 9, reauth: true } });
  assert.deepEqual(normalizeAi({ signedIn: 5 }).signedIn, {});
});

for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    console.log(`FAIL  ${name}\n${e instanceof Error ? e.stack : e}`);
    process.exitCode = 1;
  }
}
await mock.close();
console.log(`${tests.length - (process.exitCode ? 1 : 0)}/${tests.length} done`);
