// Web Worker for the Regex tester: user patterns can backtrack forever, so they never run on the UI thread.
import { evalRegex } from "./regexrun.ts";
import { serve } from "./workerrpc.ts";

const handle = serve({ eval: evalRegex }, (r) => self.postMessage(r));
self.onmessage = (e: MessageEvent) => handle(e.data);
