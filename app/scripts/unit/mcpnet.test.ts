// Regression tests for AUD-044 (Content-Security-Policy), AUD-049 (serialised MCP start/stop) and AUD-058 (Song ID cover
// art hosts). Run: node scripts/unit/mcpnet.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { serialQueue } from "../../src/lib/mcp/serial.ts";
import { isArtworkUrl, parseRecognition } from "../../src/lib/songid.ts";

const cases: [string, () => void | Promise<void>][] = [];
const t = (name: string, fn: () => void | Promise<void>) => cases.push([name, fn]);

// ---------------------------------------------------------------- AUD-044
const conf = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const parse = (csp: string) => new Map(csp.split(";").map((d) => d.trim()).filter(Boolean).map((d) => { const [name, ...src] = d.split(/\s+/); return [name, src] as const; }));

for (const key of ["csp", "devCsp"] as const) {
  t(`AUD-044: ${key} is a real policy (default-src, no eval, no remote scripts, no plugins)`, () => {
    const csp = conf.app.security[key];
    assert.equal(typeof csp, "string");
    const p = parse(csp);
    assert.ok(p.has("default-src"), "default-src");
    assert.deepEqual(p.get("default-src"), ["'self'"]);
    for (const [name, src] of p) assert.ok(!src.includes("'unsafe-eval'"), `${name} must not allow unsafe-eval`);
    const script = p.get("script-src") ?? [];
    assert.ok(script.includes("'self'") && script.includes("'wasm-unsafe-eval'"), "scripts: own files and wasm (sql.js, onnxruntime)");
    assert.ok(!script.includes("'unsafe-inline'") && !script.some((s) => /^(https?:|\*)/.test(s)), `script-src: ${script}`);
    assert.deepEqual(p.get("object-src"), ["'none'"]);
    assert.deepEqual(p.get("frame-src"), ["'none'"]);
    assert.deepEqual(p.get("base-uri"), ["'none'"]);
    const connect = p.get("connect-src") ?? [];
    assert.ok(connect.includes("ipc:") && connect.includes("http://ipc.localhost"), "Tauri IPC");
    assert.ok(!connect.includes("https:") && !connect.includes("*"), "the webview may not open connections to arbitrary hosts");
    assert.ok(connect.every((s) => !/^https?:\/\/(?!ipc\.localhost|nominatim\.openstreetmap\.org)/.test(s)), `connect-src: ${connect}`);
  });
}
t("AUD-044: the style-src of the policy is kept as written (Tauri must not add a nonce that disables 'unsafe-inline')", () => {
  assert.ok(parse(conf.app.security.csp).get("style-src")!.includes("'unsafe-inline'"));
  assert.deepEqual(conf.app.security.dangerousDisableAssetCspModification, ["style-src"]);
});

// ---------------------------------------------------------------- AUD-049
t("AUD-049: start/stop jobs run one at a time, in order, even when one fails", async () => {
  const q = serialQueue();
  const log: string[] = [];
  const gates = { a: Promise.withResolvers<void>(), b: Promise.withResolvers<void>(), c: Promise.withResolvers<void>() };
  const job = (name: keyof typeof gates, fail = false) => async () => {
    log.push(`${name}:start`);
    await gates[name].promise;
    log.push(`${name}:end`);
    if (fail) throw new Error(name);
    return name;
  };
  const a = q(job("a"));
  const b = q(job("b", true));
  const c = q(job("c"));
  // everything is queued, c and b are released first: they must still wait for a
  gates.c.resolve();
  gates.b.resolve();
  await Promise.resolve();
  assert.deepEqual(log, ["a:start"], "b and c do not start while a runs");
  gates.a.resolve();
  assert.equal(await a, "a");
  await assert.rejects(b, /b/);
  assert.equal(await c, "c");
  assert.deepEqual(log, ["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
});

// ---------------------------------------------------------------- AUD-058
t("AUD-058: cover art is accepted only from the recognition service's image hosts", () => {
  for (const ok of ["https://is1-ssl.mzstatic.com/image/thumb/Music/a/400x400cc.jpg", "https://images.shazam.com/coverart/x.jpg", "https://IS5-SSL.MZSTATIC.COM/a.jpg"]) assert.ok(isArtworkUrl(ok), ok);
  for (const bad of ["http://is1-ssl.mzstatic.com/a.jpg", "https://evil.example/a.jpg", "https://mzstatic.com/a.jpg", "https://is1-ssl.mzstatic.com.evil.example/a.jpg",
    "https://images.shazam.com.evil.example/a.jpg", "https://evil.example\\.mzstatic.com/a.jpg", "https://images.shazam.com@evil.example/a.jpg", "https://10.0.0.1/a.jpg", ""]) assert.ok(!isArtworkUrl(bad), bad);
});
t("AUD-058: a foreign artwork URL in a recognition reply is dropped", () => {
  const reply = (art: string) => ({ matches: [{ id: "1" }], track: { title: "T", subtitle: "A", images: { coverarthq: art } } });
  assert.equal(parseRecognition(reply("https://tracker.example/pixel.gif?u=1"))?.artwork, undefined);
  assert.equal(parseRecognition(reply("https://is1-ssl.mzstatic.com/x.jpg"))?.artwork, "https://is1-ssl.mzstatic.com/x.jpg");
});

let failed = 0;
for (const [name, fn] of cases) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${e instanceof Error ? e.stack : e}`);
  }
}
console.log(`${cases.length} tests`);
if (failed) process.exit(1);
