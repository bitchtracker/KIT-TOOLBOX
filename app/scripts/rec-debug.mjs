// Debug: start a screen recording via the recorder module and report state/errors.
import { connect } from "./cdp.mjs";
const k = await connect();
const r = await k.evaluate(`(async () => {
  const rec = await import("/src/lib/recorder.svelte.ts");
  const log = [];
  const t = setInterval(() => log.push(rec.rec.status + (rec.rec.error ? ":" + rec.rec.error : "")), 300);
  const p = rec.startScreenRecording({ area: { x: 0, y: 0, w: 0, h: 0 }, fps: 30, cursor: true, mic: "", countdown: 0, hideKit: false });
  await new Promise((r) => setTimeout(r, 3000));
  await rec.stopRecording();
  await Promise.race([p, new Promise((r) => setTimeout(r, 20000))]);
  clearInterval(t);
  return JSON.stringify({ log: [...new Set(log)], error: rec.rec.error, out: rec.rec.lastOutput, status: rec.rec.status });
})()`);
console.log(r);
k.close();
