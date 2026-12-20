// Web Worker for BPM & Key Finder: runs the DSP off the UI thread.
import { analyze, pcmFromS16, type Analysis } from "./bpmkey.ts";

export interface BpmKeyRequest { id: number; bytes: ArrayBuffer; sr: number }
export type BpmKeyReply = { id: number; result: Analysis } | { id: number; error: string };

self.onmessage = (e: MessageEvent<BpmKeyRequest>) => {
  const { id, bytes, sr } = e.data;
  let reply: BpmKeyReply;
  try {
    reply = { id, result: analyze(pcmFromS16(new Uint8Array(bytes)), sr) };
  } catch (err) {
    reply = { id, error: String(err) };
  }
  self.postMessage(reply);
};
