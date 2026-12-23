// Quick check of html_to_pdf (WebView2 PrintToPdf): a live web page and a local HTML file.
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connect, wantsOnline } from "./cdp.mjs";

const OUT = join(resolve(import.meta.dirname, ".."), "test", "out");
const html = join(OUT, "print test & more.html");
writeFileSync(html, '<!doctype html><meta charset="utf-8"><body style="font-family:Segoe UI"><h1>Grüße aus Kit</h1><p>Lokale HTML-Datei → PDF ✓</p><div style="background:#3fb68b;color:#fff;padding:10px">Hintergrundfarbe</div></body>');
const k = await connect();
const opts = { paper: "a4", landscape: false, backgrounds: true, margin: 0.4, wait_ms: 500 };
// the real web page (example.com) only with --online
for (const [url, out] of [...(wantsOnline() ? [["https://example.com", join(OUT, "web example.pdf")]] : []), [html, join(OUT, "local html.pdf")]]) {
  const t0 = Date.now();
  const r = await k.evaluate(`window.__TAURI_INTERNALS__.invoke("html_to_pdf", ${JSON.stringify({ url, out, opts })}).then(() => "ok", (e) => "ERR " + e)`);
  console.log(`${r} ${Date.now() - t0} ms  ${url} -> ${out}`);
}
k.close();
