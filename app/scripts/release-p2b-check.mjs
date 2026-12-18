// Release-only check: Smart noise reduction (bundled RNNoise model) and read_head work in the built app.
import { connect } from "./cdp.mjs";
const k = await connect(Number(process.argv[2] ?? 9334));
const r = await k.evaluate(`(async () => {
  const inv = window.__TAURI_INTERNALS__.invoke;
  const head = new Uint8Array(await inv("read_head", { path: "C:\\\\Windows\\\\notepad.exe", len: 2 }));
  const bin = (await inv("engines")).bin_dir;
  const model = "'" + (bin + "\\\\rnnoise-speech.rnnn").replace(/\\\\/g, "/").replace(/:/g, "\\\\:") + "'";
  const ff = await inv("run_capture", { program: "ffmpeg", args: ["-hide_banner", "-f", "lavfi", "-i", "anoisesrc=d=1", "-af", "arnndn=m=" + model, "-f", "null", "-"] });
  return { mz: String.fromCharCode(...head), rnnoise: ff.code, err: ff.stderr.slice(-200), tiles: document.querySelectorAll(".tool").length };
})()`);
console.log(JSON.stringify(r));
k.close();
process.exit(r.mz === "MZ" && r.rnnoise === 0 ? 0 : 1);
