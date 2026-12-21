// First-run setup rules: when it shows, the registry-generated internet list, the models checklist.
// Run: node scripts/unit/setup.test.ts
import assert from "node:assert/strict";
import { models as faces } from "../../src/lib/aimodels/faces.models.ts";
import { models as removebg } from "../../src/lib/aimodels/removebg.models.ts";
import { models as transcribe } from "../../src/lib/aimodels/transcribe.models.ts";
import { models as tts } from "../../src/lib/aimodels/tts.models.ts";
import { MODEL_CHOICES, SETUP_CLOUD, SETUP_VERSION, STEPS, licenseLine, needsSetup, networkGroups, shortLicense } from "../../src/lib/setup.ts";

// ---- when it shows
assert.equal(needsSetup(0), true, "first start");
assert.equal(needsSetup(undefined), true);
assert.equal(needsSetup("1"), true, "garbage counts as never");
assert.equal(needsSetup(NaN), true);
assert.equal(needsSetup(SETUP_VERSION - 1), true, "an update with new questions asks once");
assert.equal(needsSetup(SETUP_VERSION), false, "finished or skipped");
assert.equal(needsSetup(SETUP_VERSION + 5), false, "a later version's choice is kept");

// ---- the internet list comes from the registry, not from this file
const tools = [
  { id: "b", name: "Beta", network: "required" as const, networkNote: "  sends text to Beta " },
  { id: "a", name: "Alpha", network: "optional" as const },
  { id: "c", name: "Charlie", network: "none" as const, networkNote: "never shown" },
  { id: "d", name: "Delta", network: "required" as const },
  { id: "e", name: "Echo", network: "optional" as const, networkNote: "only for rates" },
];
const g = networkGroups(tools);
assert.deepEqual(g.required.map((t) => t.name), ["Beta", "Delta"], "sorted by name, offline tools left out");
assert.deepEqual(g.optional.map((t) => t.name), ["Alpha", "Echo"]);
assert.equal(g.required[0].note, "sends text to Beta", "notes are trimmed");
assert.equal(g.required[1].note, "", "no note → the UI shows its fallback");
assert.deepEqual(networkGroups([]), { required: [], optional: [] });

// ---- steps
assert.deepEqual(STEPS.map((s) => s.id), ["welcome", "engines", "deepl", "ai", "cloud", "done"]);
assert.deepEqual([...SETUP_CLOUD], ["anthropic", "openai", "xai", "google", "openrouter", "custom"]);

// ---- licence one-liners
assert.equal(shortLicense("MIT (OpenAI Whisper weights, ggml conversion by whisper.cpp)"), "MIT");
assert.equal(shortLicense("Apache-2.0 (U²-Net, Xuebin Qin et al.)"), "Apache-2.0");
assert.equal(shortLicense("BSD-3-Clause"), "BSD-3-Clause");
assert.equal(shortLicense("Public domain (CC0 1.0)"), "Public domain");
assert.equal(licenseLine(["MIT (a)", "MIT (b)", "Apache-2.0 (c)"]), "MIT, Apache-2.0", "no repeats");

const MODELS = [...faces, ...removebg, ...transcribe, ...tts];
// ---- every suggested model exists in the catalog, and none is the big optional download
const ids = new Set(MODELS.map((m) => m.id));
for (const c of MODEL_CHOICES) for (const id of c.models) assert.ok(ids.has(id), `${c.id}: ${id} is not in the model catalog`);
const bytes = (id: string) => MODELS.find((m) => m.id === id)!.bytes;
const total = MODEL_CHOICES.flatMap((c) => c.models).reduce((n, id) => n + bytes(id), 0);
assert.ok(total < 400 * 1024 * 1024, `the suggested set is ${total} bytes; keep it small`);
assert.ok(!MODEL_CHOICES.some((c) => c.models.includes("whisper-cpp-cuda")), "the 700 MB CUDA engine is never suggested");
assert.ok(MODELS.filter((m) => MODEL_CHOICES.some((c) => c.models.includes(m.id))).every((m) => m.commercialOk), "only commercially usable models");

console.log("setup tests passed");
