// Regression tests for AUD-085, 087, 089, 091 pure logic.
// Run: node scripts/unit/ui1.test.ts
import assert from "node:assert/strict";
import { afterSide } from "../../src/lib/previewside.ts";
type ImageUrl = { url: string; width: number; height: number; revoke(): void };
import { failMessage, replaceQuestion } from "../../src/lib/markup.ts";
import { closePrompts } from "../../src/lib/closeguard.ts";
import { applyRead, systemSaveQuestion } from "../../src/lib/envreload.ts";

// AUD-085: keeping the original must not make the result slot share (and later revoke) the original's URL.
const revoked: string[] = [];
const img = (url: string): ImageUrl => ({ url, width: 10, height: 10, revoke: () => void revoked.push(url) });
const before = img("blob:before");
let after: ImageUrl | null = null; // kept original: nothing stored in the result slot
assert.equal(afterSide(before, after, true), before, "kept: after side shows the original");
(after as ImageUrl | null)?.revoke(); // what revokeAfter() does on the next render
assert.deepEqual(revoked, [], "revoking the result slot must not revoke the original");
after = img("blob:result");
assert.equal(afterSide(before, after, false), after, "not kept: encoded result");

// AUD-087
assert.equal(replaceQuestion(0), null, "no annotations: no prompt");
assert.match(replaceQuestion(1)!, /1 annotation will/);
assert.match(replaceQuestion(3)!, /3 annotations will/);
assert.equal(failMessage("save the image", new Error("access denied")), "Could not save the image: access denied");
assert.equal(failMessage("copy the image", "clipboard busy"), "Could not copy the image: clipboard busy");
assert.equal(failMessage("copy the image", ""), "Could not copy the image.");

// AUD-089
assert.deepEqual(closePrompts(0, false), []);
assert.equal(closePrompts(0, true).length, 1);
assert.match(closePrompts(0, true)[0].message, /recording/);
assert.match(closePrompts(1, false)[0].message, /1 job is still running/);
assert.match(closePrompts(3, false)[0].message, /3 jobs are still running/);
assert.equal(closePrompts(2, true).length, 2);

// AUD-091: saving one scope keeps the other scope's unsaved edits.
const v = (name: string, value: string) => ({ name, value, expand: false });
const cur = {
  orig: { user: [v("A", "1")], system: [v("S", "1")] },
  draft: { user: [v("A", "1")], system: [v("S", "edited")] },
};
const fresh = { user: [v("A", "2")], system: [v("S", "1")] };
const one = applyRead(cur, fresh, "user");
assert.deepEqual(one.draft.user, [v("A", "2")]);
assert.deepEqual(one.draft.system, [v("S", "edited")], "system edit survives a user save");
assert.deepEqual(one.orig.system, [v("S", "1")]);
const both = applyRead(cur, fresh);
assert.deepEqual(both.draft.system, [v("S", "1")]);
assert.notEqual(both.draft.user, fresh.user, "draft is a copy");
assert.match(systemSaveQuestion(1, true), /every user/);
assert.doesNotMatch(systemSaveQuestion(2, true), /administrator permission/);
assert.match(systemSaveQuestion(2, false), /2 changes.*administrator permission/);

console.log("ui1 ok");

// The title bar's close handler uses onCloseRequested; Tauri then destroys the window itself, which needs this permission.
// Without it the X button silently does nothing.
{
  const { readFileSync } = await import("node:fs");
  const caps = JSON.parse(readFileSync(new URL("../../src-tauri/capabilities/default.json", import.meta.url), "utf8"));
  assert.ok(caps.permissions.includes("core:window:allow-destroy"), "core:window:allow-destroy is missing: the Close button cannot close the window");
  assert.ok(caps.permissions.includes("core:window:allow-close"));
  console.log("ui1 close permissions ok");
}
