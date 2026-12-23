// Web Worker for the Diff tool: large inputs never block the UI thread.
import { computeDiff, computePatch } from "./difflib.ts";
import { serve } from "./workerrpc.ts";

const handle = serve({ diff: computeDiff, patch: computePatch }, (r) => self.postMessage(r));
self.onmessage = (e: MessageEvent) => handle(e.data);
