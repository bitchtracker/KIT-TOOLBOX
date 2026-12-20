// Spectrogram Web Worker: turns interleaved 16-bit analysis windows into quantised dB columns (spectro.ts),
// so FFTs never run on the UI thread.
import { makeWindow, midSide, spectrumColumns, type WindowKind } from "../../../lib/spectro.ts";

export type Lane = "mid" | "side" | "left" | "right";
export interface SpecRequest { seq: number; frames: Int16Array; channels: number; count: number; size: number; window: WindowKind; lane: Lane }
export interface SpecReply { seq: number; data: Uint8Array }

const windows = new Map<string, Float32Array>();

self.onmessage = (e: MessageEvent<SpecRequest>) => {
  const { seq, frames, channels, count, size, window, lane } = e.data;
  const key = `${window}:${size}`;
  let win = windows.get(key);
  if (!win) windows.set(key, (win = makeWindow(window, size)));
  const n = count * size;
  let x: Float32Array;
  if (channels === 1) {
    x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = frames[i] / 32768;
  } else {
    const l = new Float32Array(n), r = new Float32Array(n);
    for (let i = 0; i < n; i++) { l[i] = frames[i * 2] / 32768; r[i] = frames[i * 2 + 1] / 32768; }
    if (lane === "left") x = l;
    else if (lane === "right") x = r;
    else { const ms = midSide(l, r); x = lane === "side" ? ms.side : ms.mid; }
  }
  const data = spectrumColumns(x, count, size, win);
  (self as unknown as Worker).postMessage({ seq, data } satisfies SpecReply, [data.buffer]);
};
