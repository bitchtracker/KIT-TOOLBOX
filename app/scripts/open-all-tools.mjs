// Opens every registered tool through the real app (dev hook) and reports tools that fail to render
// or throw while mounting. Needs `tauri dev` with --remote-debugging-port=9333.
import { connect } from "./cdp.mjs";

const k = await connect();
const ev = k.evaluate;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

await ev(`(() => {
  window.__errs = [];
  if (!window.__errHooked) {
    window.__errHooked = true;
    window.addEventListener("error", (e) => window.__errs.push(String(e.message || e.error)));
    window.addEventListener("unhandledrejection", (e) => window.__errs.push("rejection: " + String(e.reason?.message ?? e.reason)));
    const ce = console.error.bind(console);
    console.error = (...a) => { window.__errs.push(a.map(String).join(" ")); ce(...a); };
  }
  return true;
})()`);

const ids = await ev(`window.__kit.TOOLS.map((t) => t.id)`);
const failed = [];
for (const id of ids) {
  await ev(`(() => { window.__errs = []; window.__kit.state.nav.view = "home"; return true; })()`);
  await sleep(60);
  await ev(`(() => { window.__kit.state.openTool(${J(id)}); return true; })()`);
  await sleep(250);
  const r = await ev(`(() => {
    const t = window.__kit.toolById(${J(id)});
    const h = document.querySelector("main h1")?.textContent?.trim() ?? "";
    return { view: window.__kit.state.nav.view, h, name: t.name, errs: window.__errs.slice() };
  })()`);
  const ok = r.view === "tool" && r.h.includes(r.name) && !r.errs.length;
  if (!ok) failed.push({ id, ...r });
}
await ev(`(() => { window.__kit.state.nav.view = "home"; return true; })()`);
console.log(`${ids.length - failed.length}/${ids.length} tools open cleanly`);
for (const f of failed) console.log("FAIL", J(f));
k.close();
process.exit(failed.length ? 1 : 0);
