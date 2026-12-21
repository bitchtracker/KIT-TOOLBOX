// Small mock of an OAuth provider for tests (Phase 6C): OpenRouter-style PKCE (GET /auth → code, POST /api/v1/auth/keys → key)
// and RFC 8628 device code (POST /device, POST /token with device_code and refresh_token grants).
// GET /auth answers JSON {location} instead of redirecting, so a test can play the browser itself.
// POST /__set changes behaviour: {deny, pending, slowDown, deviceDenied, deviceExpired, refreshStatus, expiresIn}.
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";

export const sha256url = (s) => createHash("sha256").update(s).digest("base64url");

/** @param {{port?: number}} o */
export function startOauth(o = {}) {
  const S = { deny: false, pending: 0, slowDown: 0, deviceDenied: false, deviceExpired: false, refreshStatus: 200, expiresIn: 3600 };
  const seen = [];
  const codes = new Map(); // code → challenge
  const refreshTokens = new Set();
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const url = new URL(req.url, "http://x");
    const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (url.pathname === "/__set") { Object.assign(S, JSON.parse(raw)); return json(200, S); }
    if (url.pathname === "/__seen") return json(200, seen);
    const ct = (req.headers["content-type"] ?? "").split(";")[0];
    const body = ct === "application/json" && raw ? JSON.parse(raw) : ct === "application/x-www-form-urlencoded" ? Object.fromEntries(new URLSearchParams(raw)) : undefined;
    seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, ct });
    const p = url.pathname;
    if (p === "/auth" && req.method === "GET") {
      const q = url.searchParams;
      const cb = q.get("callback_url");
      if (!q.get("code_challenge") || q.get("code_challenge_method") !== "S256" || !cb) return json(400, { error: "invalid_request" });
      const back = new URL(cb);
      if (S.deny) { back.searchParams.set("error", "access_denied"); return json(200, { location: back.toString() }); }
      const code = randomBytes(12).toString("hex");
      codes.set(code, q.get("code_challenge"));
      back.searchParams.set("code", code);
      if (q.get("state")) back.searchParams.set("state", q.get("state"));
      return json(200, { location: back.toString() });
    }
    if (p === "/api/v1/auth/keys" && req.method === "POST") {
      const challenge = codes.get(body?.code);
      codes.delete(body?.code); // single use
      if (!challenge) return json(400, { error: { message: "Invalid or expired code" } });
      if (body.code_challenge_method !== "S256" || sha256url(body.code_verifier ?? "") !== challenge) return json(403, { error: { message: "code_verifier does not match" } });
      return json(200, { key: `sk-or-mock-${randomBytes(8).toString("hex")}` });
    }
    if (p === "/device" && req.method === "POST") {
      if (!body?.client_id) return json(400, { error: "invalid_client" });
      return json(200, { device_code: "dev-123", user_code: "WDJB-MJHT", verification_uri: "http://127.0.0.1/verify", interval: 5, expires_in: 900 });
    }
    if (p === "/token" && req.method === "POST") {
      if (body?.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
        if (body.device_code !== "dev-123") return json(400, { error: "invalid_grant" });
        if (S.deviceExpired) return json(400, { error: "expired_token" });
        if (S.deviceDenied) return json(400, { error: "access_denied" });
        if (S.slowDown > 0) { S.slowDown--; return json(400, { error: "slow_down" }); }
        if (S.pending > 0) { S.pending--; return json(400, { error: "authorization_pending" }); }
        const r = `refresh-${randomBytes(4).toString("hex")}`;
        refreshTokens.add(r);
        return json(200, { access_token: "at-device", refresh_token: r, expires_in: S.expiresIn });
      }
      if (body?.grant_type === "refresh_token") {
        if (S.refreshStatus !== 200) return json(S.refreshStatus, { error: S.refreshStatus === 400 ? "invalid_grant" : "server_error" });
        if (!refreshTokens.has(body.refresh_token)) return json(400, { error: "invalid_grant" });
        return json(200, { access_token: "at-renewed", expires_in: S.expiresIn });
      }
    }
    json(404, { error: "not found" });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port ?? 0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({ url: `http://127.0.0.1:${port}`, port, state: S, seen, refreshTokens, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) });
    });
  });
}

if (import.meta.main) {
  const m = await startOauth({ port: Number(process.argv[2] ?? 8788) });
  console.log(`mock OAuth on ${m.url}`);
}
