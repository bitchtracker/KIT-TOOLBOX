// Minimal Chrome DevTools Protocol client for the WebView2 window (needs
// WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333 when starting the app).
import { writeFileSync } from "node:fs";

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
      msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      pending.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  /** Evaluate an async expression in the page and return its JSON value. */
  const evaluate = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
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

/**
 * Point the app at a test output folder (and turn off "open when done") for a test run.
 * Returns the user's real settings so `restoreSettings` can put them back. A previous value that
 * is not a valid absolute path, or that is itself a test folder, is replaced by the app default,
 * so one crashed run can't leave the test folder behind as the user's setting.
 */
export async function useTestSettings(k, outDir) {
  return k.evaluate(`(async () => {
    const s = window.__kit.state.settings;
    const bad = (p) => !/^[A-Za-z]:[\\\\/]/.test(p ?? "") || /[\\\\/]test[\\\\/]out([\\\\/]|$)/i.test(p);
    const prev = { outputRoot: bad(s.outputRoot) ? await window.__kit.backend.defaultOutputRoot() : s.outputRoot, openWhenDone: s.openWhenDone, setupVersion: s.setupVersion };
    s.outputRoot = ${JSON.stringify(outDir)};
    s.openWhenDone = false;
    s.setupVersion = 999; // the first-run setup must not open over a test run (restoreSettings puts the real value back)
    window.__kit.state.ui.setup = false;
    return prev;
  })()`);
}

export async function restoreSettings(k, prev) {
  await k.evaluate(`(() => {
    Object.assign(window.__kit.state.settings, ${JSON.stringify(prev)});
    window.__kit.state.saveSettings();
    return true;
  })()`);
}
