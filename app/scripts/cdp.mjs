// Minimal Chrome DevTools Protocol client for the WebView2 window (needs
// WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 when starting the app).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A CDP call that gets no answer within this long (stuck page, reload during evaluate) rejects instead of hanging the run. */
export const DEFAULT_CDP_TIMEOUT_MS = 120_000;
/** `evaluate` runs whole tool jobs and model downloads in the page, so it waits longer. */
export const DEFAULT_EVALUATE_TIMEOUT_MS = 15 * 60_000;

export async function connect(port = 9333) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find((t) => t.type === "page" && /localhost:1420|tauri\.localhost/.test(t.url));
  if (!page) throw new Error("Kit window not found. Is `tauri dev` running with remote debugging?");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(timers.get(msg.id));
      timers.delete(msg.id);
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  };
  ws.onclose = () => {
    for (const [i, { rej }] of pending) {
      clearTimeout(timers.get(i));
      rej(new Error("DevTools connection closed (the page reloaded or the app quit)"));
    }
    pending.clear();
    timers.clear();
  };
  const timers = new Map();
  const send = (method, params = {}, timeoutMs = DEFAULT_CDP_TIMEOUT_MS) =>
    new Promise((res, rej) => {
      const i = ++id;
      pending.set(i, { res, rej });
      timers.set(i, setTimeout(() => {
        pending.delete(i);
        timers.delete(i);
        rej(new Error(`${method} got no answer within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs));
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  /** Evaluate an async expression in the page and return its JSON value. `timeoutMs` covers long-running expressions. */
  const evaluate = async (expr, timeoutMs = DEFAULT_EVALUATE_TIMEOUT_MS) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const screenshot = async (path) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(path, Buffer.from(r.data, "base64"));
    return path;
  };
  return { send, evaluate, screenshot, close: () => ws.close() };
}

const BACKUP_FILE = join(import.meta.dirname, "..", "test", "out", ".kit-settings-backup.json");
let active = null; // { k, prev, backupFile }: the run whose settings restoreSettings still has to put back
let handlersInstalled = false;

/** Put the real settings back and drop the backup. Safe to call twice. */
async function restoreActive() {
  const a = active;
  if (!a) return;
  active = null;
  await a.k.evaluate(`(() => {
    Object.assign(window.__kit.state.settings, ${JSON.stringify(a.prev)});
    window.__kit.state.saveSettings();
    return true;
  })()`, 15_000);
  rmSync(a.backupFile, { force: true });
}

function installCrashRestore() {
  if (handlersInstalled) return;
  handlersInstalled = true;
  const bail = (code, err) => async () => {
    if (err) console.error(err);
    try { await restoreActive(); } catch (e) { console.error(`could not restore the real settings (they are saved in ${BACKUP_FILE}):`, e.message); }
    process.exit(code);
  };
  process.on("SIGINT", bail(130));
  process.on("SIGTERM", bail(143));
  process.on("uncaughtException", (e) => bail(1, e)());
  process.on("unhandledRejection", (e) => bail(1, e)());
}

/**
 * Point the app at a test output folder (and turn off "open when done") for a test run.
 * Returns the user's real settings so `restoreSettings` can put them back. The real values are also written to
 * test/out/.kit-settings-backup.json first; if a previous run died before restoring (the file is still there), those
 * values are put back before this run changes anything, so a crash never leaves `setupVersion = 999` or the test folder
 * as the user's setting. Ctrl+C, SIGTERM and uncaught errors restore automatically. A previous outputRoot that is not a
 * valid absolute path, or is itself a test folder, is replaced by the app default.
 */
export async function useTestSettings(k, outDir, { backupFile = BACKUP_FILE } = {}) {
  if (existsSync(backupFile)) {
    const stale = JSON.parse(readFileSync(backupFile, "utf8"));
    await k.evaluate(`(() => { Object.assign(window.__kit.state.settings, ${JSON.stringify(stale)}); return true; })()`);
  }
  const prev = await k.evaluate(`(async () => {
    const s = window.__kit.state.settings;
    const bad = (p) => !/^[A-Za-z]:[\\/]/.test(p ?? "") || /[\\/]test[\\/]out([\\/]|$)/i.test(p);
    return { outputRoot: bad(s.outputRoot) ? await window.__kit.backend.defaultOutputRoot() : s.outputRoot, openWhenDone: s.openWhenDone, setupVersion: s.setupVersion };
  })()`);
  mkdirSync(dirname(backupFile), { recursive: true });
  writeFileSync(backupFile, JSON.stringify(prev));
  active = { k, prev, backupFile };
  installCrashRestore();
  await k.evaluate(`(() => {
    const s = window.__kit.state.settings;
    s.outputRoot = ${JSON.stringify(outDir)};
    s.openWhenDone = false;
    s.setupVersion = 999; // the first-run setup must not open over a test run (restoreSettings puts the real value back)
    window.__kit.state.ui.setup = false;
    return true;
  })()`);
  return prev;
}

/** Restores the settings `useTestSettings` saved (the `prev` argument is kept for the existing call sites). */
export async function restoreSettings(k, prev) {
  if (active) return restoreActive();
  await k.evaluate(`(() => {
    Object.assign(window.__kit.state.settings, ${JSON.stringify(prev)});
    window.__kit.state.saveSettings();
    return true;
  })()`);
}

/** The AI model folder the app reports is a test folder (start the dev app with KIT_MODELS_DIR=<repo>/app/test/out/models-test). */
export function isTestModelsRoot(root) {
  return /[\\/]models-test[\\/]?$/i.test(root ?? "");
}

/**
 * Suites that delete or download AI models must not touch the models the user installed: exit 2 unless the app was started
 * with KIT_MODELS_DIR pointing at a `models-test` folder (debug builds only, like KIT_ENGINES_DIR).
 */
export async function requireTestModels(k) {
  const root = await k.evaluate(`window.__TAURI_INTERNALS__.invoke("ai_models_root")`);
  if (!isTestModelsRoot(root)) {
    console.log(`REFUSING: this suite deletes and downloads AI models, and the app's model folder is "${root}". Start the dev app with KIT_MODELS_DIR=${join(import.meta.dirname, "..", "test", "out", "models-test")}`);
    k.close();
    process.exit(2);
  }
  return root;
}

/** Suites that reach real hosts (YouTube, Hugging Face, example.com, a recognition service) run only with `--online`. */
export function wantsOnline(argv = process.argv) {
  return argv.includes("--online");
}

export function requireOnline(name, argv = process.argv) {
  if (wantsOnline(argv)) return;
  console.log(`SKIP ${name}: it uses real network hosts. Run it with --online to include it.`);
  process.exit(0);
}

/** A TCP port that is free right now on 127.0.0.1 (so a test does not collide with a running Kit or another suite). */
export async function freePort() {
  const { createServer } = await import("node:net");
  return new Promise((res, rej) => {
    const s = createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}
