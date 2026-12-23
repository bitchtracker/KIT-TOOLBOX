// Unit tests for Phase 4A pure logic: tool search (aliases, typos, ranking) and the merge migration.
// Run: node scripts/unit/search.test.ts
import assert from "node:assert/strict";
import { editDistance, fuzzy } from "../../src/lib/search.ts";
import { migrateSettings } from "../../src/lib/migrate.ts";

const tool = (name: string, desc: string, cat: string, extra: { keywords?: string; aliases?: string[] } = {}) =>
  ({ name, desc, cat, keywords: extra.keywords ?? "", aliases: extra.aliases ?? [] });

// ---------- edit distance ----------
assert.equal(editDistance("video", "vidoe"), 1, "transposition costs one edit");
assert.equal(editDistance("comprss", "compress"), 1, "missing letter");
assert.equal(editDistance("abc", "abc"), 0, "identical");
assert.ok(editDistance("abc", "xyz", 1) > 1, "cutoff");

// ---------- fuzzy / typo search ----------
const compress = tool("Compress Video", "Shrink video files while keeping them looking good", "Video", { keywords: "smaller size reduce shrink email discord", aliases: ["shrink", "compress to size", "target size"] });
const json = tool("JSON Formatter", "Pretty-print, minify and validate JSON", "Developer", { keywords: "json pretty minify validate beautify" });
const ocr = tool("Text from Images", "Recognise text in photos, screenshots and scans (OCR)", "Images", { aliases: ["ocr", "text recognition", "scan text"] });
const color = tool("Color Tools", "Pick colors from the screen, convert them, check contrast", "Developer", { aliases: ["color picker", "colour picker", "eyedropper"] });
const screenshot = tool("Screenshot", "Capture the screen, keep any part of it, annotate existing images or copy", "Images", { keywords: "screenshot screen capture", aliases: ["annotate", "annotate screenshot", "markup"] });
const excelJson = tool("Excel ⇄ CSV / JSON", "Convert spreadsheets to JSON and back", "Developer", { keywords: "csv json convert table spreadsheet excel" });

assert.equal(fuzzy("", compress), 0, "empty query");
assert.ok(fuzzy("compress video", compress) > fuzzy("compress", compress), "exact name ranks above prefix");
assert.ok(fuzzy("compress", compress) > fuzzy("comprss vidoe", compress), "prefix ranks above fuzzy");
assert.ok(fuzzy("comprss vidoe", compress) > 0, "typo finds Compress Video");
assert.ok(fuzzy("vidoe", compress) > 0, "single typo");
assert.ok(fuzzy("jsn", json) > 0, "compact subsequence finds JSON Formatter");
assert.ok(fuzzy("jsn", json) > fuzzy("jsn", excelJson), "name starting with the typo'd word ranks first");
assert.ok(fuzzy("json formatter", json) >= 1200, "exact name score");
assert.ok(fuzzy("ocr", ocr) > 0 && fuzzy("scan text", ocr) > 0, "alias finds Text from Images");
assert.ok(fuzzy("color picker", color) > 0 && fuzzy("eyedropper", color) > 0, "old name finds Color Tools");
assert.ok(fuzzy("annotate", screenshot) > 0 && fuzzy("annotate screenshot", screenshot) > 0, "old name finds Screenshot");
assert.ok(fuzzy("compress to size", compress) > 0 && fuzzy("shrink", compress) > 0, "old name / nickname finds Compress Video");
assert.equal(fuzzy("zzzzqqqq", compress), -1, "unrelated query does not match");

// ranking order: exact > alias exact > name prefix > name contains > fuzzy
const scores = { exact: fuzzy("compress video", compress), alias: fuzzy("shrink", compress), prefix: fuzzy("compress", compress), fuzzy: fuzzy("comprss vidoe", compress) };
assert.ok(scores.exact > scores.alias, "exact name above alias");
assert.ok(scores.alias > scores.prefix, "alias exact above prefix");
assert.ok(scores.prefix > scores.fuzzy, "prefix above fuzzy");

// ---------- migration ----------
const migrated = migrateSettings({
  favorites: ["annotate-image", "color-picker", "annotate-image", "screenshot"],
  recent: ["compress-to-size", "color-picker", "annotate-image", "keep-awake", "base64", "json-formatter", "qr-code", "uuid-generator", "download-video"],
  toolOptions: {
    "compress-to-size": { target: "custom", custom: 0.3, audio: "64k" },
    "compress-video": { quality: "high", codec: "h265" },
    "annotate-image": { zoom: 2 },
    "color-picker": {},
  },
});
assert.deepEqual(migrated.favorites, ["screenshot", "color-tools"], "favorites remapped and deduped");
assert.deepEqual(migrated.recent.slice(0, 3), ["compress-video", "color-tools", "screenshot"], "recents remapped");
assert.equal(migrated.recent.length, 8, "recents capped at 8");
assert.equal(migrated.toolOptions["compress-to-size"], undefined, "old options removed");
assert.equal(migrated.toolOptions["annotate-image"], undefined, "old annotate options removed");
assert.equal((migrated.toolOptions as Record<string, unknown>)["approx" as string], undefined, "unrelated untouched");
assert.deepEqual(migrated.toolOptions["compress-video"], { quality: "high", codec: "h265", mode: "size", target: "custom", custom: 0.3, audio: "64k" }, "Compress to Size options become Target size mode");
assert.deepEqual((migrated.toolOptions as Record<string, unknown>)["screenshot"], { zoom: 2 }, "old annotate options move to Screenshot");
const again = migrateSettings(migrated);
assert.deepEqual(again.favorites, migrated.favorites, "migration is idempotent");

console.log("search + migration tests passed");
