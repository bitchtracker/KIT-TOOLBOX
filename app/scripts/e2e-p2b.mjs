// Run only the Phase 2b cases of e2e.mjs (by tool id list). Usage: node scripts/e2e-p2b.mjs
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const IDS = ["compress-to-size", "split-video", "stabilize-video", "loop-video", "gif-to-video", "add-text-video", "photos-to-slideshow", "subtitle-tools",
  "change-pitch", "reverse-audio", "fade-audio", "make-ringtone", "clean-up-audio", "gif-tools", "collage", "split-image", "adjust-image", "icon-maker",
  "svg-to-png", "image-to-svg", "repair-pdf", "optimize-pdf-web", "remove-pdf-metadata", "extract-pdf-images", "file-type", "split-file", "join-files",
  "convert-archive", "encrypt-file", "spreadsheet-convert"];
const only = process.argv[2] ? IDS.filter((i) => i.includes(process.argv[2])) : IDS;
let pass = 0, fail = 0;
const fails = [];
for (const id of only) {
  const r = spawnSync("node", [resolve(import.meta.dirname, "e2e.mjs"), id], { encoding: "utf8" });
  // e2e filters by substring; keep only lines for this exact tool (or its round-trip check)
  for (const l of r.stdout.split(/\r?\n/)) {
    if (!/^(PASS|FAIL)/.test(l)) continue;
    const toolOf = l.replace(/^(PASS|FAIL)\s+[\d.]*s?\s+/, "").split(" ")[0];
    if (toolOf !== id && !l.includes("round trip")) continue;
    if (l.includes("round trip") && !((id === "join-files" && l.includes("split → join")) || (id === "encrypt-file" && l.includes("encrypt → decrypt")))) continue;
    console.log(l);
    if (l.startsWith("PASS")) pass++; else { fail++; fails.push(l); }
  }
  const detail = r.stdout.split(/\r?\n/).filter((l) => /^\s{6}\S/.test(l));
  if (detail.length) console.log(detail.join("\n"));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
