// Unit tests for the pure safety helpers behind the tool runners. Run: node scripts/unit/tools-a.test.ts
import assert from "node:assert/strict";
import { driveOf, imageSeqPattern, partialsToClean, reverseMemoryBytes, reverseProblem, sevenZipTotalSize, unpackProblem } from "../../src/lib/toolsafety.ts";

let fail = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    fail++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message}`);
  }
}

check("AUD-073: % in the folder is escaped, the frame counter is not", () => {
  assert.equal(imageSeqPattern("C:\\out\\50% off-frames", "frame-%05d.png"), "C:\\out\\50%% off-frames\\frame-%05d.png");
  assert.equal(imageSeqPattern("C:\\out\\clip-frames", "frame-%04d.png"), "C:\\out\\clip-frames\\frame-%04d.png");
});

check("AUD-072: unfinished outputs are listed, results (and their parents/children) are kept", () => {
  const owned = ["D:\\Kit\\a-compressed.mp4", "D:\\Kit\\clip-frames", "D:\\Kit\\clip-frames", "D:\\Kit\\other-parts"];
  assert.deepEqual(partialsToClean(owned, []), ["D:\\Kit\\a-compressed.mp4", "D:\\Kit\\clip-frames", "D:\\Kit\\other-parts"]);
  assert.deepEqual(partialsToClean(owned, ["d:/kit/CLIP-frames"]), ["D:\\Kit\\a-compressed.mp4", "D:\\Kit\\other-parts"]);
  assert.deepEqual(partialsToClean(["D:\\Kit\\x"], ["D:\\Kit\\x\\1.png"]), []);
  assert.deepEqual(partialsToClean(["D:\\Kit\\x"], ["D:\\Kit\\xy"]), ["D:\\Kit\\x"]);
});

check("AUD-084: a 5 min 1080p30 clip is refused, a 20 s one is allowed", () => {
  const big = { duration: 300, fps: 30, width: 1920, height: 1080 };
  assert.ok(reverseMemoryBytes(big) > 25 * 1024 ** 3);
  assert.match(reverseProblem(big)!, /GB of memory/);
  assert.equal(reverseProblem({ duration: 20, fps: 30, width: 1920, height: 1080 }), null);
  assert.ok(reverseProblem({ duration: 30, fps: 0, width: 3840, height: 2160 }) !== null, "unknown fps is assumed, not ignored");
});

check("AUD-082: archive footer size is read from 7z l output", () => {
  const zip = "2026-12-24 00:25:30 ....A            6            6  a.txt\r\n------------------- ----- ------------ ------------  ----\r\n2026-12-24 00:25:30                 11           11  2 files\r\n";
  assert.equal(sevenZipTotalSize(zip), 11);
  const solid = "2026-12-24 00:25:30 ....A            5               b.txt\n---\n2026-12-24 00:25:30           10737418240           15  2 files, 1 folders\n";
  assert.equal(sevenZipTotalSize(solid), 10737418240);
  assert.equal(sevenZipTotalSize("Can not open file as archive"), null);
});

check("AUD-082: refuse when it does not fit, or looks like a bomb; allow normal archives", () => {
  const GiB = 1024 ** 3;
  assert.match(unpackProblem(10 * GiB, 1000, 5 * GiB)!, /free on the drive/);
  assert.match(unpackProblem(20 * GiB, 4096)!, /zip bomb/);
  assert.equal(unpackProblem(2 * GiB, 1 * GiB, 100 * GiB), null);
  assert.equal(unpackProblem(30 * GiB, 20 * GiB, 100 * GiB), null);
});

check("drive of a path", () => {
  assert.equal(driveOf("C:\\Users\\jdoe\\x"), "c:\\");
  assert.equal(driveOf("\\\\srv\\share\\x"), null);
});

if (fail) process.exit(1);
