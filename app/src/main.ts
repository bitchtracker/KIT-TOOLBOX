import "@fontsource/hanken-grotesk/400.css";
import "@fontsource/hanken-grotesk/500.css";
import "@fontsource/hanken-grotesk/600.css";
import "@fontsource/hanken-grotesk/700.css";
import "./styles.css";
import "./app.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { initSettings } from "./lib/state.svelte";
import { initHotkey } from "./lib/hotkey";
import { initEngineUpdates } from "./lib/engines.svelte";
import { initTools } from "./lib/tools";
import { loadEncoders } from "./lib/encoder.svelte";
import { runStartup } from "./lib/startup";
import { postNote } from "./lib/notify.svelte";

// Block the webview's own context menu and file-open-on-drop; keep text fields usable.
window.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest("input, textarea, pre")) e.preventDefault();
});

const pixelMode = new URLSearchParams(location.search).has("pixel");
if (pixelMode) {
  const PixelTest = (await import("./components/PixelTest.svelte")).default;
  mount(PixelTest, { target: document.getElementById("root")! });
} else {
// A failing step must not leave an empty window: mount anyway and say what went wrong.
const problems = await runStartup([
  { name: "load settings", run: initSettings },
  { name: "load tools", run: initTools },
]);
mount(App, { target: document.getElementById("root")! });
for (const p of problems) {
  void postNote({ id: `startup-${p.step}`, kind: "failed", title: `Kit could not ${p.step}`, text: p.message, details: p.message, actions: [] });
}
void initHotkey();
initEngineUpdates();
void loadEncoders(false);

  // Dev-only hook used by scripts/e2e.mjs to drive tools through the real backend.
  if (import.meta.env.DEV) {
    const [{ TOOLS, toolById }, jobsMod, state, backend, pdfedit, pdf, imaging, system, aiLib, aiTransport, aiClient, aiModels, engineMod, notifyMod, oauthRun, mcpRun] = await Promise.all([
      import("./lib/tools"), import("./lib/jobs.svelte"), import("./lib/state.svelte"), import("./lib/backend"),
      import("./lib/tools/pdfedit"), import("./lib/tools/pdf"), import("./lib/imaging"), import("./lib/system"),
      import("./lib/ai"), import("./lib/aitransport"), import("./lib/aiclient.svelte"), import("./lib/aimodels.svelte"), import("./lib/engines.svelte"), import("./lib/notify.svelte"), import("./lib/oauthrun.svelte"), import("./lib/mcp/runtime.svelte"),
    ]);
    (window as any).__kit = { TOOLS, toolById, jobs: jobsMod.jobs, startJob: jobsMod.startJob, cancelJob: jobsMod.cancelJob, state, backend, editors: { ...pdfedit, loadPdfJs: pdf.loadPdfJs }, imaging, system, ai: { lib: aiLib, transport: aiTransport, client: aiClient, models: aiModels, oauth: oauthRun }, engines: engineMod, notify: notifyMod, mcp: mcpRun };
  }
}
