// Unit tests for the EXIF viewer + SQLite viewer logic (batch C).
// Run: node scripts/unit/batch-c.test.ts   (Node 24 strips the TS types)
// Fixtures: test/fixtures/p2b (regenerate with python test/fixtures/p2b/make-batch-c-fixtures.py)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import exifr from "exifr";
import initSqlJs from "sql.js";
import * as X from "../../src/lib/exifview.ts";
import * as Q from "../../src/lib/sqliteview.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fx = (n: string) => path.join(root, "test", "fixtures", "p2b", n);
let failed = 0;
let passed = 0;
function check(name: string, cond: unknown, detail?: unknown) {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail === undefined ? "" : ` -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  }
}
const eq = (name: string, got: unknown, want: unknown) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });
function throws(fn: () => unknown, re?: RegExp): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return re ? re.test(String((e as Error)?.message ?? e)) : true;
  }
}

// ---------------- EXIF formatting ----------------
eq("exposure 1/250", X.formatExposure(0.004), "1/250 s");
eq("exposure 1/8000", X.formatExposure(1 / 8000), "1/8000 s");
eq("exposure rational [1,60]", X.formatExposure([1, 60]), "1/60 s");
eq("exposure 2 s", X.formatExposure(2), "2 s");
eq("exposure 0.3 s", X.formatExposure(0.3), "0.3 s");
eq("exposure 1/2", X.formatExposure(0.5), "1/2 s");
eq("f-number", X.formatFNumber(2.8), "f/2.8");
eq("f-number rational", X.formatFNumber([28, 10]), "f/2.8");
eq("focal + 35mm", X.formatFocal(50, 75), "50 mm (75 mm in 35 mm terms)");
eq("focal same 35mm", X.formatFocal(50, 50), "50 mm");
eq("orientation number", X.orientationText(6), "Rotated 90° clockwise");
eq("orientation exifr text", X.orientationText("Rotate 90 CW"), "Rotated 90° clockwise");
eq("orientation 1", X.orientationText(1), "Normal");
eq("flash 16", X.flashText(16), "Did not fire (off mode)");
eq("flash 0x19", X.flashText(0x19), "Fired (auto mode)");
eq("flash 0x59 red-eye", X.flashText(0x59), "Fired (auto mode, red-eye reduction)");
eq("flash no function", X.flashText(0x20), "No flash function");
eq("color space", [X.colorSpaceText(1), X.colorSpaceText(65535), X.colorSpaceText(2)], ["sRGB", "Uncalibrated", "Adobe RGB"]);
eq("exif date", X.formatExifDate("2024:05:17 14:23:05"), "2024-05-17 14:23:05");
eq("exif date tz", X.formatExifDate("2024:05:17 14:23:05+02:00"), "2024-05-17 14:23:05 +02:00");
eq("non-date unchanged", X.formatExifDate("hello"), "hello");
eq("bytes ascii", X.formatBytes(new Uint8Array([48, 50, 51, 48, 0])), "0230");
check("bytes long hex shortened", /^00 01 02 .* … \(100 bytes\)$/.test(X.formatBytes(new Uint8Array(100).map((_, i) => i))), X.formatBytes(new Uint8Array(100).map((_, i) => i)));
eq("bytes short binary", X.formatBytes(new Uint8Array([1, 2, 0xff])), "01 02 ff");
eq("dms", X.formatValue("GPSLatitude", [52, 31, 12.36]), "52° 31′ 12.36″");
eq("altitude", X.formatValue("GPSAltitude", 34.5), "34.5 m");
eq("float rounding", X.formatValue("XResolution", 72.00000001), "72");
eq("long number array shortened", X.formatValue("Curve", Array.from({ length: 40 }, (_, i) => i)).endsWith("(40 values)"), true);
eq("osm url", X.osmUrl(52.5201, 13.4105), "https://www.openstreetmap.org/?mlat=52.520100&mlon=13.410500#map=16/52.520100/13.410500");
eq("gps south/west from DMS", (() => {
  const g = X.gpsInfo({ gps: { GPSLatitude: [33, 52, 4], GPSLatitudeRef: "S", GPSLongitude: [151, 12, 36], GPSLongitudeRef: "W" } });
  return g && [g.lat, g.lon, g.latText.endsWith("S"), g.lonText.endsWith("W")];
})(), [-33.867778, -151.21, true, true]);
eq("gps 0/0 ignored", X.gpsInfo({ gps: { latitude: 0, longitude: 0 } }), null);
eq("gps below sea level", X.gpsInfo({ gps: { latitude: 31.5, longitude: 35.5, GPSAltitude: 430, GPSAltitudeRef: new Uint8Array([1]) } })?.alt, -430);
eq("gps from xmp", X.gpsInfo({ xmp: { GPSLatitude: "52,31.206N", GPSLongitude: "13,24.63E" } })?.lat, 52.5201);
eq("no privacy findings on plain data", X.privacyFindings({ ifd0: { Make: "Canon" } }), []);
eq("privacy serial only", X.privacyMessage(X.privacyFindings({ exif: { SerialNumber: "123" } })), "This photo contains personal details: serial number.");
const rowsAll: X.TagRow[] = [{ group: "exif", key: "ISO", value: "400" }, { group: "ifd0", key: "Make", value: "Canon" }];
eq("filter by key", X.filterRows(rowsAll, "mak").map((r) => r.key), ["Make"]);
eq("filter by value", X.filterRows(rowsAll, "400").map((r) => r.key), ["ISO"]);
eq("filter empty", X.filterRows(rowsAll, " ").length, 2);

// ---------------- EXIF fixture (real exifr parse) ----------------
const jpg = new Uint8Array(fs.readFileSync(fx("Urlaub Berlin [exif].jpg")));
const groups = await X.parseMetadata(exifr as unknown as X.ExifrLike, jpg);
check("fixture: groups ifd0/exif/gps/xmp", ["ifd0", "exif", "gps", "xmp"].every((g) => groups[g]), Object.keys(groups));
const summary = X.buildSummary(groups);
const sm = Object.fromEntries(summary.map((r) => [r.key, r.value]));
eq("fixture: Make", sm.Make, "Canon");
eq("fixture: Model", sm.Model, "Canon EOS R6");
eq("fixture: Lens", sm.Lens, "RF24-105mm F4 L IS USM");
eq("fixture: DateTaken", sm.DateTaken, "2024-05-17 14:23:05");
eq("fixture: Exposure", sm.ExposureTime, "1/250 s");
eq("fixture: FNumber", sm.FNumber, "f/2.8");
eq("fixture: ISO", sm.ISO, "400");
eq("fixture: FocalLength", sm.FocalLength, "50 mm (75 mm in 35 mm terms)");
check("fixture: Flash", /did not fire/i.test(sm.Flash ?? ""), sm.Flash);
eq("fixture: Dimensions", sm.Dimensions, "64 × 48 px");
eq("fixture: Orientation", sm.Orientation, "Rotated 90° clockwise");
eq("fixture: Software", sm.Software, "Kit Test 1.0");
eq("fixture: ColorSpace", sm.ColorSpace, "sRGB");
const gps = X.gpsInfo(groups);
eq("fixture: GPS decimal", gps && [gps.lat, gps.lon, gps.alt], [52.5201, 13.4105, 34.5]);
check("fixture: GPS url", gps?.url.startsWith("https://www.openstreetmap.org/?mlat=52.520100&mlon=13.410500#map=16/"), gps?.url);
const findings = X.privacyFindings(groups);
check("fixture: privacy location+serial+owner", findings.includes("location") && findings.includes("serial number") && findings.includes("owner / author name"), findings);
check("fixture: privacy message", X.privacyMessage(findings).startsWith("This photo contains location data"), X.privacyMessage(findings));
const json = X.metadataToJson("Urlaub Berlin [exif].jpg", groups, summary);
const parsedJson = JSON.parse(json);
eq("fixture: json gps", parsedJson.gps.latitude, 52.5201);
eq("fixture: json GPSVersionID bytes", parsedJson.groups.gps.GPSVersionID, "hex:02030000");
eq("fixture: json summary make", parsedJson.summary.Make, "Canon");
const txt = X.metadataToText("Urlaub Berlin [exif].jpg", groups, summary);
check("fixture: text export", txt.includes("[GPS]\r\n") && txt.includes("GPSLatitude: 52° 31′ 12.36″") && txt.includes("Camera model: Canon EOS R6"), txt.slice(0, 300));
check("fixture: groupRows formats exposure", X.groupRows(groups, "exif").some((r) => r.key === "ExposureTime" && r.value === "1/250 s"));
const png = new Uint8Array(fs.readFileSync(fx("plain.png")));
const pg = await X.parseMetadata(exifr as unknown as X.ExifrLike, png);
eq("plain png: no gps / no findings", [X.gpsInfo(pg), X.privacyFindings(pg)], [null, []]);
eq("plain png: dims from IHDR", X.buildSummary(pg).find((r) => r.key === "Dimensions")?.value, "32 × 32 px");
eq("summary dims fallback", X.buildSummary({}, { width: 10, height: 20 }).find((r) => r.key === "Dimensions")?.value, "10 × 20 px");

// ---------------- SQL helpers ----------------
eq("quoteIdent", Q.quoteIdent('item "name"'), '"item ""name"""');
eq("quoteIdent plain", Q.quoteIdent("order items"), '"order items"');
eq("likePattern escapes", Q.likePattern("50%_a\\b"), "%50\\%\\_a\\\\b%");
eq("split basic", Q.splitStatements("SELECT 1; SELECT 2;"), ["SELECT 1", "SELECT 2"]);
eq("split strings keep ;", Q.splitStatements("SELECT ';' AS a; SELECT \"x;y\" FROM t"), ["SELECT ';' AS a", 'SELECT "x;y" FROM t']);
eq("split comments", Q.splitStatements("-- hi; there\n  /* a; b */ SELECT 1 -- tail"), ["SELECT 1"]);
const ro = (s: string) => Q.checkReadOnly(s).ok;
check("ro: select", ro("SELECT * FROM t"));
check("ro: leading whitespace + comments", ro("  \n -- comment\n /* block DELETE */ select 1"));
check("ro: pragma read", ro("PRAGMA table_info('customers')"));
check("ro: explain", ro("EXPLAIN QUERY PLAN SELECT * FROM t"));
check("ro: with", ro("WITH x AS (SELECT 1) SELECT * FROM x"));
check("ro: replace() function ok", ro("SELECT replace(name, 'a', 'b') FROM t"));
check("ro: keywords in strings ok", ro("SELECT 'DROP TABLE x; DELETE' AS s, \"update\" FROM t"));
check("ro: multiple selects ok", ro("SELECT 1; SELECT 2"));
check("ro: reject insert", !ro("INSERT INTO t VALUES (1)"));
check("ro: reject lower-case delete after comment", !ro("/* x */ delete from t"));
check("ro: reject second statement", !ro("SELECT 1; DROP TABLE t"));
check("ro: reject with...delete", !ro("WITH x AS (SELECT 1) DELETE FROM t"));
check("ro: reject replace into", !ro("REPLACE INTO t VALUES (1)"));
check("ro: reject attach", !ro("ATTACH 'x.db' AS y"));
check("ro: reject vacuum", !ro("VACUUM"));
check("ro: reject create", !ro("  CREATE TABLE z(a)"));
check("ro: reject alter", !ro("ALTER TABLE t ADD c"));
check("ro: reject update", !ro("UPDATE t SET a=1"));
check("ro: reject pragma assignment", !ro("PRAGMA query_only = OFF"));
check("ro: reject function-style pragma assignment", !ro("PRAGMA cache_size(10)") && !ro("PRAGMA wal_checkpoint(TRUNCATE)"));
check("ro: allow function-style metadata pragmas", ro("PRAGMA table_info('customers')") && ro("PRAGMA foreign_key_list('orders')") && ro("PRAGMA integrity_check(1)"));
check("ro: reject empty", !ro("  -- only a comment"));
const rej = Q.checkReadOnly("DELETE FROM t");
check("ro: friendly message", !rej.ok && /read-only/.test(rej.reason), rej);
eq("csv quoting", Q.csvField('a "b", c'), '"a ""b"", c"');
eq("csv newline", Q.csvField("x\ny"), '"x\ny"');
eq("csv null/blob/num", [Q.csvField(null), Q.csvField(new Uint8Array([1, 171])), Q.csvField(1.5)], ["", "X'01AB'", "1.5"]);
eq("csv full", Q.toCsv(["a", "b"], [[1, "Müller"], [null, "x,y"]]), "\uFEFFa,b\r\n1,Müller\r\n,\"x,y\"\r\n");
eq("csv semicolon", Q.toCsv(["a"], [["x;y"]], ";"), "\uFEFFa\r\n\"x;y\"\r\n");
eq("json export", JSON.parse(Q.toJson(["a", "a", "b"], [[1, 2, new Uint8Array([255])]])), [{ a: 1, a_2: 2, b: { $blob: "FF" } }]);
eq("cellText", [Q.cellText(null), Q.cellText(new Uint8Array(16)), Q.cellText(3)], ["NULL", "<BLOB 16 bytes>", "3"]);
eq("hexPreview", Q.hexPreview(new Uint8Array([0, 255, 16]), 2), "00 FF … (3 bytes)");
const pq = Q.buildPageQuery({ table: 'order items', columns: ["id", 'item "name"'], sortCol: 'item "name"', sortDir: "desc", filter: "50%", page: 2 });
eq("page query sql", pq.sql, `SELECT * FROM "order items" WHERE (CAST("id" AS TEXT) LIKE ? ESCAPE '\\' OR CAST("item ""name""" AS TEXT) LIKE ? ESCAPE '\\') ORDER BY "item ""name""" DESC LIMIT 100 OFFSET 200`);
eq("page query params", pq.params, ["%50\\%%", "%50\\%%"]);
eq("export query has no LIMIT", Q.buildPageQuery({ table: "t", columns: ["a"], sortCol: "a", pageSize: 0 }).sql, 'SELECT * FROM "t" ORDER BY "a" ASC');
eq("page query ignores unknown sort col", Q.buildPageQuery({ table: "t", columns: ["a"], sortCol: "x; DROP" }).sql, 'SELECT * FROM "t" LIMIT 100 OFFSET 0');

// ---------------- SQLite fixture ----------------
const SQL = await initSqlJs();
const dbBytes = new Uint8Array(fs.readFileSync(fx("Kunden & Bestellungen.sqlite")));
check("header ok", Q.isSqliteHeader(dbBytes));
const notDb = new Uint8Array(fs.readFileSync(fx("not-a-db.db")));
check("not a db: header", !Q.isSqliteHeader(notDb));
check("not a db: friendly error", throws(() => Q.openDatabase(SQL, notDb), /Not a SQLite database/));
check("tiny file rejected", throws(() => Q.openDatabase(SQL, new Uint8Array(10)), /Not a SQLite/));
const db = Q.openDatabase(SQL, dbBytes);
const info = Q.dbInfo(db, dbBytes);
check("info: version", /^3\.\d+/.test(info.sqliteVersion), info);
eq("info: page size/encoding/user_version/journal", [info.pageSize, info.encoding, info.userVersion, info.journal], [4096, "UTF-8", 7, "rollback"]);
const objs = Q.listObjects(db);
eq("objects", objs.map((o) => [o.name, o.type, o.rows]), [["customers", "table", 1200], ["order items", "table", 1500], ["big_spenders", "view", Q.listObjects(db).find((o) => o.name === "big_spenders")?.rows]]);
check("view row count is a number", typeof objs.find((o) => o.name === "big_spenders")?.rows === "number");
const cols = Q.columnsOf(db, "customers");
eq("columns", cols.map((c) => [c.name, c.type, c.pk]), [["id", "INTEGER", true], ["name", "TEXT", false], ["city", "TEXT", false], ["avatar", "BLOB", false], ["score", "REAL", false]]);
const schema = Q.schemaOf(db);
check("schema has index+trigger+view", ["idx_items_customer", "trg_noop", "big_spenders"].every((n) => schema.some((s) => s.name === n && s.sql.startsWith("CREATE"))), schema.map((s) => s.name));
check("schema text", Q.schemaText(schema).includes('CREATE INDEX idx_items_customer ON "order items"(customer_id);'));
const colNames = cols.map((c) => c.name);
const p0 = Q.fetchPage(db, { table: "customers", columns: colNames });
eq("page 0: 100 rows of 1200", [p0.rows.length, p0.total, p0.rows[0][0]], [100, 1200, 1]);
const p11 = Q.fetchPage(db, { table: "customers", columns: colNames, page: 11 });
eq("last page", [p11.rows.length, p11.rows[99][0]], [100, 1200]);
const sorted = Q.fetchPage(db, { table: "customers", columns: colNames, sortCol: "id", sortDir: "desc" });
eq("sort desc", sorted.rows[0][0], 1200);
const filtered = Q.fetchPage(db, { table: "customers", columns: colNames, filter: "東京" });
eq("filter unicode", filtered.total, 200);
const blobRow = p0.rows.find((r) => r[3] instanceof Uint8Array);
check("blob value is Uint8Array", blobRow && Q.cellText(blobRow[3]) === "<BLOB 16 bytes>");
check("NULLs present", p0.rows.some((r) => r[2] === null) && p0.rows.some((r) => r[4] === null));
const fl2 = Q.fetchPage(db, { table: "customers", columns: colNames, filter: "O'Brien, \"Pat\" 5" });
check("filter with quotes is parameterised", fl2.total > 0 && fl2.rows.every((r) => String(r[1]).startsWith("O'Brien")), fl2.total);
const items = Q.fetchPage(db, { table: "order items", columns: Q.columnsOf(db, "order items").map((c) => c.name), sortCol: 'item "name"', sortDir: "asc", filter: "Artikel 100" });
check("quoted identifier columns work", items.total >= 1 && String(items.rows[0][2]).startsWith("Artikel 100"), items.total);
const uq = Q.runUserQuery(db, "-- count\nSELECT city, count(*) AS n FROM customers GROUP BY city ORDER BY city;");
check("user query", uq.columns.join() === "city,n" && uq.rows.length === 6, uq);
const big = Q.runUserQuery(db, "SELECT * FROM \"order items\"");
eq("user query limited to 1000", [big.rows.length, big.truncated], [1000, true]);
check("user query rejects write", throws(() => Q.runUserQuery(db, "DELETE FROM customers"), /read-only/));
check("db unchanged after rejected write", Number(db.exec("SELECT count(*) FROM customers")[0].values[0][0]) === 1200);
check("query_only blocks writes at engine level too", throws(() => db.exec("DELETE FROM customers")) && Number(db.exec("SELECT count(*) FROM customers")[0].values[0][0]) === 1200);
check("pragma query ok", Q.runUserQuery(db, "PRAGMA table_info(customers)").rows.length === 5);
const exp = Q.buildPageQuery({ table: "customers", columns: colNames, filter: "Köln", sortCol: "id", sortDir: "desc", pageSize: 0 });
const expRows = Q.runStatement(db, exp.sql, exp.params);
eq("export whole filtered table", [expRows.rows.length, expRows.rows[0][0]], [200, 1199]);
const csv = Q.toCsv(p0.columns, p0.rows);
check("csv export of page", csv.startsWith("\uFEFFid,name,city,avatar,score\r\n") && csv.split("\r\n").length === 102 && csv.includes("\"O'Brien, \"\"Pat\"\" 4\""), csv.slice(0, 200));
const js = JSON.parse(Q.toJson(p0.columns, p0.rows));
check("json export of page", js.length === 100 && js[2].avatar.$blob.length === 32 && js[0].avatar === null, js[2]);
db.close();

// WAL-mode file: main file readable, data still in -wal is not
const walBytes = new Uint8Array(fs.readFileSync(fx("wal-mode.db")));
check("wal header detected", Q.isWalHeader(walBytes));
const wdb = Q.openDatabase(SQL, walBytes);
eq("wal db opens, main-file rows only", Q.fetchPage(wdb, { table: "notes", columns: ["id", "txt"] }).rows.map((r) => r[1]), ["committed before checkpoint"]);
eq("wal info journal", Q.dbInfo(wdb, walBytes).journal, "WAL");
check("wal original bytes untouched", walBytes[18] === 2 && walBytes[19] === 2);
wdb.close();
check("sizes", Q.fmtSize(135168) === "132 KB" && Q.fmtSize(500) === "500 B" && Q.fmtSize(Q.MAX_BYTES) === "1.5 GB", [Q.fmtSize(135168), Q.fmtSize(Q.MAX_BYTES)]);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
