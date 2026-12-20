// Unit tests for the Mock Data Generator: seeded reproducibility, IBAN check digits, the regex
// generator, CSV quoting / formula neutralisation, SQL escaping per dialect, null %, chunking.
// Run: node scripts/unit/mockdata.test.ts
import * as M from "../../src/lib/mockdata.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const throws = (f: () => unknown, re: RegExp, m: string) => {
  try {
    f();
    ok(false, `${m}: did not throw`);
  } catch (e) {
    ok(re.test((e as Error).message), `${m}: message "${(e as Error).message}"`);
  }
};

// A schema with every column type (and some nulls) so reproducibility covers all generators.
const ALL_TYPES = M.TYPES.map((t) => M.newColumn(t.type, t.type));
ALL_TYPES.find((c) => c.type === "email")!.nullPct = 10;
ALL_TYPES.find((c) => c.type === "int")!.nullPct = 25;
const schemaFor = (locale: M.LocaleId) => ({ locale, columns: ALL_TYPES });
const out = (o: Partial<M.OutputOptions>): M.OutputOptions => ({ ...M.DEFAULT_OUTPUT, ...o });
const FORMATS: M.OutputOptions[] = [
  out({ format: "csv" }),
  out({ format: "csv", delimiter: ";", quoteAll: true, bom: true }),
  out({ format: "json" }),
  out({ format: "jsonl" }),
  ...M.DIALECTS.map((d) => out({ format: "sql", dialect: d.value, batch: 37, createTable: true })),
  out({ format: "xlsx" }),
];

// ---------- PRNG ----------
{
  const a = new M.Rng("seed"), b = new M.Rng("seed"), c = new M.Rng("seeD");
  const sa = Array.from({ length: 50 }, () => a.u32()), sb = Array.from({ length: 50 }, () => b.u32()), sc = Array.from({ length: 50 }, () => c.u32());
  eq(sa, sb, "same seed → same sequence");
  ok(JSON.stringify(sa) !== JSON.stringify(sc), "different seed → different sequence");
  const r = new M.Rng("ints");
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 20000; i++) {
    const v = r.int(-3, 3);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  eq([lo, hi], [-3, 3], "int() covers its inclusive range");
  const big = r.int(0, 2 ** 40);
  ok(Number.isInteger(big) && big >= 0 && big <= 2 ** 40, "int() wide range");
}

// ---------- reproducibility across all writers ----------
for (const loc of M.LOCALE_IDS) {
  const c = M.compile(schemaFor(loc));
  ok(c.ok, `${loc}: all types compile (${c.errors.filter(Boolean).join("; ")})`);
}
{
  const c = M.compile(schemaFor("de_DE"));
  for (const o of FORMATS) {
    const label = `${o.format}${o.format === "sql" ? `/${o.dialect}` : ""}`;
    const a = M.generateAll(c, o, "repro", 1000);
    const b = M.generateAll(M.compile(schemaFor("de_DE")), o, "repro", 1000);
    ok(a === b, `${label}: same seed → identical bytes for 1000 rows`);
    ok(a !== M.generateAll(c, o, "repro2", 1000), `${label}: different seed → different output`);
    const chunked = M.generateAll(c, o, "repro", 1000, 7);
    ok(a === chunked, `${label}: chunked (7 rows) equals one-shot`);
    eq([...M.generate(c, o, "repro", 1000, 7)].length, Math.ceil(1000 / 7), `${label}: one text part per chunk`);
  }
  // preview == first rows of the file
  const preview = M.previewRows(c, "repro");
  const first = M.rowChunks(c, "repro", 1000, 333).next().value!.slice(0, M.PREVIEW_ROWS);
  eq(preview, first, "preview = first 20 rows of a 1000-row run");
  const jsonl = M.generateAll(c, out({ format: "jsonl" }), "repro", 1000).split("\n").slice(0, 20).map((l) => JSON.parse(l));
  eq(jsonl.map((o) => Object.values(o)), preview, "JSONL file starts with the preview rows");
}

// ---------- JSON / JSONL are valid ----------
{
  const c = M.compile(schemaFor("fr_FR"));
  const arr = JSON.parse(M.generateAll(c, out({ format: "json" }), "j", 123, 10));
  ok(Array.isArray(arr) && arr.length === 123, "JSON array parses with all rows");
  eq(Object.keys(arr[0]), ALL_TYPES.map((x) => x.name), "JSON keys = column names in order");
  eq(JSON.parse(M.generateAll(c, out({ format: "json" }), "j", 0)), [], "JSON with zero rows is []");
  const lines = M.generateAll(c, out({ format: "jsonl" }), "j", 50).trimEnd().split("\n");
  ok(lines.length === 50 && lines.every((l) => typeof JSON.parse(l) === "object"), "JSONL: one object per line");
}

// ---------- column semantics ----------
{
  const cols = [
    M.newColumn("autoId"),
    { ...M.newColumn("autoId", "id2"), start: 100, step: -5 },
    M.newColumn("firstName"),
    M.newColumn("lastName"),
    M.newColumn("fullName"),
    M.newColumn("email"),
    { ...M.newColumn("email", "work_email"), domain: "corp.test" },
    M.newColumn("uuid"),
    { ...M.newColumn("int"), min: 5, max: 9 },
    { ...M.newColumn("float"), min: 1, max: 2, decimals: 3 },
    { ...M.newColumn("date"), from: "2024-02-28", to: "2024-03-01", format: "DD.MM.YYYY" },
    { ...M.newColumn("date", "ts"), from: "2024-01-01", to: "2024-01-01", format: "unix" },
    { ...M.newColumn("boolean"), truePct: 100 },
    { ...M.newColumn("enum"), values: "a|0\nb|1" },
    M.newColumn("color"),
    { ...M.newColumn("ipv4"), ipRange: "doc" as const },
    { ...M.newColumn("ipv6"), ipRange: "doc" as const },
    M.newColumn("postalCode"),
    M.newColumn("phone"),
    { ...M.newColumn("lorem"), wordsMin: 2, wordsMax: 4 },
  ];
  const c = M.compile({ locale: "de_DE", columns: cols });
  ok(c.ok, `semantic schema compiles: ${c.errors.join("|")}`);
  const rows = [...M.rowChunks(c, "sem", 300, 64)].flat();
  const col = (name: string) => rows.map((r) => r[cols.findIndex((x) => x.name === name)]);
  eq(col("id").slice(0, 4), [1, 2, 3, 4], "auto-increment from 1");
  eq(col("id2").slice(0, 3), [100, 95, 90], "auto-increment with start/step");
  ok(rows.every((r) => r[4] === `${r[2]} ${r[3]}`), "full name = first + last of the same row");
  ok(rows.every((r) => /^[a-z0-9._]+@example\.(com|org|net)$/.test(String(r[5]))), "emails are ASCII on example domains");
  ok(rows.every((r) => String(r[5]).includes(M.asciiSlug(String(r[3])))), "email derived from the row's last name");
  ok(col("work_email").every((v) => String(v).endsWith("@corp.test")), "custom email domain");
  ok(col("uuid").every((v) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(String(v))), "UUID v4 format");
  eq(new Set(col("uuid")).size, 300, "UUIDs unique");
  ok(col("number").every((v) => typeof v === "number" && v >= 5 && v <= 9), "int in range");
  ok(col("amount").every((v) => typeof v === "number" && v >= 1 && v <= 2 && Number((v as number).toFixed(3)) === v), "float in range with 3 decimals");
  ok(col("date").every((v) => ["28.02.2024", "29.02.2024", "01.03.2024"].includes(String(v))), "date range inclusive, formatted");
  ok(col("ts").every((v) => typeof v === "number" && v >= 1704067200 && v < 1704067200 + 86400), "unix timestamps inside the day");
  ok(col("active").every((v) => v === true), "boolean 100% true");
  ok(col("status").every((v) => v === "b"), "enum weight 0 never picked");
  ok(col("color").every((v) => /^#[0-9a-f]{6}$/.test(String(v))), "hex colour");
  ok(col("ip").every((v) => /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$/.test(String(v))), "IPv4 documentation range");
  ok(col("ipv6").every((v) => /^2001:db8(:[0-9a-f]{1,4}){6}$/.test(String(v))), "IPv6 documentation prefix");
  ok(col("postal_code").every((v) => /^\d{5}$/.test(String(v))), "German postal codes have 5 digits");
  ok(col("phone").every((v) => /^0\d{2,3} \d{7,8}$/.test(String(v))), "German national phone format");
  ok(col("notes").every((v) => /^[A-Z][a-z]*( [a-z]+){1,3}\.$/.test(String(v))), "lorem word count");
  const gb = M.compile({ locale: "en_GB", columns: [M.newColumn("postalCode"), { ...M.newColumn("phone"), phoneFormat: "intl" as const }] });
  const gbRows = [...M.rowChunks(gb, "gb", 200)].flat();
  ok(gbRows.every((r) => /^[A-Z]{1,2}\d \d[ABDEFGHJLNPQRSTUWXYZ]{2}$/.test(String(r[0]))), "UK postcode shape");
  ok(gbRows.every((r) => /^\+44 /.test(String(r[1]))), "UK international phone");
  const us = M.compile({ locale: "en_US", columns: [M.newColumn("phone"), M.newColumn("country"), { ...M.newColumn("country", "cc"), countryFormat: "code" as const }] });
  ok([...M.rowChunks(us, "us", 100)].flat().every((r) => /^\([2-9]\d\d\) 555-01\d\d$/.test(String(r[0])) && r[1] === "United States" && r[2] === "US"), "US fictional 555-01xx phones + locale country");
  eq(M.asciiSlug("Jürgen O'Brien-Ståhl"), "juergenobrienstahl", "asciiSlug transliterates");
}

// ---------- validation ----------
{
  const bad = M.compile({ locale: "en_US", columns: [
    { ...M.newColumn("int"), min: 10, max: 1 },
    { ...M.newColumn("date"), from: "2024-02-30" },
    { ...M.newColumn("enum"), values: "  \n" },
    { ...M.newColumn("regex"), pattern: "(?=a)b" },
    M.newColumn("city", "dup"),
    M.newColumn("city", "DUP"),
    M.newColumn("city", " "),
    { ...M.newColumn("email"), domain: "not a domain" },
  ] });
  ok(!bad.ok, "invalid schema is not ok");
  ok(/larger/.test(bad.errors[0]), "int min > max");
  ok(/start date/.test(bad.errors[1]), "invalid date (Feb 30)");
  ok(/at least one value/.test(bad.errors[2]), "empty enum");
  ok(/Lookahead/.test(bad.errors[3]), "regex lookahead rejected");
  ok(bad.errors[4] === "" && /already called/.test(bad.errors[5]), "duplicate names (case-insensitive)");
  ok(/name/.test(bad.errors[6]), "blank name");
  ok(/domain/.test(bad.errors[7]), "bad email domain");
  throws(() => [...M.rowChunks(bad, "x", 10)], /Fix the column/, "generation refuses an invalid schema");
}

// ---------- IBAN ----------
{
  eq(M.mod97("3214282912345698765432161182") , 1, "mod97 reference (DE89 3704 0044 0532 0130 00 rearranged)");
  ok(M.ibanValid("DE89 3704 0044 0532 0130 00"), "known valid IBAN");
  ok(!M.ibanValid("DE88 3704 0044 0532 0130 00"), "wrong check digits rejected");
  const r = new M.Rng("iban");
  for (const [cc, spec] of Object.entries(M.IBAN_COUNTRIES)) {
    let good = 0;
    for (let i = 0; i < 300; i++) {
      const iban = M.fakeIban(cc, r);
      if (iban.length === spec.len && iban.startsWith(cc) && M.ibanValid(iban)) good++;
    }
    eq(good, 300, `${cc}: 300 IBANs with correct length and mod-97`);
    const g = M.fakeIban(cc, r, true);
    ok(/^([A-Z0-9]{4} )*[A-Z0-9]{1,4}$/.test(g) && M.ibanValid(g), `${cc}: grouped form valid`);
  }
  // national check digits: Belgium (mod 97 of the first 10 digits), Spain (DC), France (RIB key)
  for (let i = 0; i < 50; i++) {
    const be = M.fakeIban("BE", r).slice(4);
    ok((Number(be.slice(0, 10)) % 97 || 97) === Number(be.slice(10)), "BE national check");
    const fr = M.fakeIban("FR", r).slice(4);
    const rib = (89 * Number(fr.slice(0, 5)) + 15 * Number(fr.slice(5, 10)) + 3 * Number(fr.slice(10, 21)) + Number(fr.slice(21))) % 97;
    ok(rib === 0, "FR RIB key");
  }
  const locs = M.LOCALE_IDS.map((l) => M.ibanCountryFor(M.newColumn("iban"), M.LOCALES[l]));
  eq(locs, ["DE", "DE", "GB", "FR", "ES", "IT", "NL"], "IBAN country follows the locale (US → DE)");
}

// ---------- regex generator ----------
{
  const patterns = [
    "[A-Z]{3}-\\d{4}",
    "\\w+@\\w+\\.(com|org|net)",
    "(foo|bar|baz)?_[a-f0-9]{2,6}",
    "^\\d{3}\\s?\\d{2}$",
    "[^aeiou]{5}",
    "a.b.c",
    "\\D\\W\\S",
    "(?:ab|cd)*x+y{2,}",
    "[\\d\\-_.]{1,3}",
    "\\x41\\u00e4[\\x30-\\x39]",
    "(?<year>19|20)\\d\\d",
    "[a-]z[-b]",
    "colou?r|gr[ae]y",
    "\\(\\)\\[\\]\\{\\}\\.\\*\\+\\?\\|\\^\\$\\\\",
    "[a-\\d]",
    "x{0}y",
    "ä+ü{2}",
    "a{1,3}?b*?",
    "}]",
  ];
  const r = new M.Rng("re");
  for (const p of patterns) {
    let gen: (rng: M.Rng) => string;
    try {
      gen = M.regexGenerator(p);
    } catch (e) {
      ok(false, `pattern ${p} should be supported: ${(e as Error).message}`);
      continue;
    }
    const re = new RegExp(`^(?:${p})$`);
    let good = 0;
    for (let i = 0; i < 400; i++) if (re.test(gen(r))) good++;
    eq(good, 400, `regex ${p}: every output matches`);
  }
  const bounded = M.regexGenerator("a*");
  ok(Array.from({ length: 200 }, () => bounded(r).length).every((l) => l <= M.REGEX_OPEN_EXTRA), "* is capped");
  const rejects: [string, RegExp][] = [
    ["(?=a)b", /Lookahead/],
    ["(?<!a)b", /Lookahead/],
    ["(a)\\1", /Back-references/],
    ["\\bword", /Word boundaries/],
    ["\\p{L}", /property|Invalid/],
    ["(?i)abc", /Invalid|Inline/],
    ["a{2000}", /above 1000/],
    ["(a{1000}){1000}", /longer than/],
    ["a^b", /start/],
    ["a$b", /end/],
    ["[]", /Empty/],
    ["[^ -~]", /excludes every/],
    ["(abc", /Invalid|Missing/],
    ["*a", /Invalid|Nothing/],
    ["", /Enter a pattern/],
    ["\\q", /Unknown escape/],
  ];
  for (const [p, re] of rejects) throws(() => M.parseRegex(p), re, `regex ${JSON.stringify(p)} rejected`);
}

// ---------- CSV ----------
{
  eq(M.csvCell("plain", ",", false, false), "plain", "csv plain");
  eq(M.csvCell('say "hi", ok', ",", false, false), '"say ""hi"", ok"', "csv quotes + delimiter");
  eq(M.csvCell("a;b", ",", false, false), "a;b", "other delimiter char not quoted");
  eq(M.csvCell("a;b", ";", false, false), '"a;b"', "semicolon delimiter quotes");
  eq(M.csvCell("line\nbreak", ",", false, false), '"line\nbreak"', "csv newline quoted");
  eq(M.csvCell(null, ",", true, true), "", "csv null is empty even with quote-all");
  eq(M.csvCell(42, ",", true, false), '"42"', "quote-all quotes numbers");
  eq(M.csvCell(-5, ",", false, true), "-5", "negative numbers aren't neutralised");
  for (const f of ["=SUM(A1)", "+1", "-1", "@cmd", "\tx", "\rx"]) eq(M.csvCell(f, ",", false, true).replace(/^"/, "").startsWith("'"), true, `formula neutralised: ${JSON.stringify(f)}`);
  eq(M.csvCell("=1,2", ",", false, true), `"'=1,2"`, "neutralised + quoted");
  eq(M.csvCell("=SUM(A1)", ",", false, false), "=SUM(A1)", "neutralise off keeps value");
  const c = M.compile({ locale: "en_US", columns: [{ ...M.newColumn("enum", "v"), values: "=HYPERLINK(\"x\")" }, M.newColumn("autoId")] });
  const csv = M.generateAll(c, out({ format: "csv", bom: true }), "c", 2);
  eq(csv, "\uFEFFv,id\r\n\"'=HYPERLINK(\"\"x\"\")\",1\r\n\"'=HYPERLINK(\"\"x\"\")\",2\r\n", "CSV file: BOM, header, CRLF, neutralised + quoted");
  eq(M.generateAll(c, out({ format: "csv", header: false, delimiter: "\t" }), "c", 1), "\"'=HYPERLINK(\"\"x\"\")\"\t1\r\n", "no header, tab delimiter");
}

// ---------- SQL ----------
{
  const v = "O'Brien \\ path";
  eq(M.sqlLiteral(v, "mysql"), "'O''Brien \\\\ path'", "MySQL escapes quote and backslash");
  eq(M.sqlLiteral(v, "postgres"), "'O''Brien \\ path'", "PostgreSQL: backslash literal");
  eq(M.sqlLiteral(v, "sqlite"), "'O''Brien \\ path'", "SQLite: backslash literal");
  eq(M.sqlLiteral(v, "mssql"), "N'O''Brien \\ path'", "SQL Server: N'' unicode literal");
  eq(M.sqlLiteral("a\0b", "mysql"), "'a\\0b'", "MySQL NUL escaped");
  for (const d of M.DIALECTS) eq(M.sqlLiteral(null, d.value), "NULL", `${d.value} NULL`);
  eq(M.DIALECTS.map((d) => M.sqlLiteral(true, d.value)), ["TRUE", "TRUE", "1", "1"], "booleans per dialect");
  eq(M.sqlLiteral(1.5, "mysql"), "1.5", "numbers unquoted");
  eq(M.sqlIdent("we`ird", "mysql"), "`we``ird`", "MySQL identifier");
  eq(M.sqlIdent('we"ird', "postgres"), '"we""ird"', "PG identifier");
  eq(M.sqlIdent("we]ird", "mssql"), "[we]]ird]", "SQL Server identifier");
  eq(M.sqlTableName("dbo.people", "mssql"), "[dbo].[people]", "schema-qualified table");
  const cols = [M.newColumn("autoId"), { ...M.newColumn("enum", "name"), values: "it's" }, { ...M.newColumn("boolean", "flag"), truePct: 0 }];
  const c = M.compile({ locale: "en_US", columns: cols });
  const sql = M.generateAll(c, out({ format: "sql", dialect: "postgres", table: "people", batch: 2 }), "s", 3);
  eq(sql, `INSERT INTO "people" ("id", "name", "flag") VALUES\n(1, 'it''s', FALSE),\n(2, 'it''s', FALSE);\nINSERT INTO "people" ("id", "name", "flag") VALUES\n(3, 'it''s', FALSE);\n`, "PG batched INSERTs");
  const ms = M.generateAll(c, out({ format: "sql", dialect: "mssql", table: "t", batch: 5000, createTable: true }), "s", 1);
  eq(ms, "CREATE TABLE [t] (\n  [id] BIGINT,\n  [name] NVARCHAR(255),\n  [flag] BIT\n);\n\nINSERT INTO [t] ([id], [name], [flag]) VALUES\n(1, N'it''s', 0);\n", "SQL Server CREATE TABLE + insert");
  // batches never exceed 1000 rows (SQL Server limit)
  const big = M.generateAll(c, out({ format: "sql", dialect: "mssql", batch: 5000 }), "s", 2500);
  eq(big.split("INSERT INTO").length - 1, 3, "batch size capped at 1000");
  const nulls = M.compile({ locale: "en_US", columns: [{ ...M.newColumn("city"), nullPct: 100 }] });
  eq(M.generateAll(nulls, out({ format: "sql", dialect: "mysql", table: "t" }), "n", 1), "INSERT INTO `t` (`city`) VALUES\n(NULL);\n", "NULL in SQL");
  eq(M.generateAll(nulls, out({ format: "jsonl" }), "n", 1), '{"city":null}\n', "null in JSON");
}

// ---------- null % ----------
{
  const c = M.compile({ locale: "en_US", columns: [{ ...M.newColumn("int"), nullPct: 30 }, M.newColumn("city")] });
  const rows = [...M.rowChunks(c, "nulls", 20000)].flat();
  const pct = (rows.filter((r) => r[0] === null).length / rows.length) * 100;
  ok(pct > 28 && pct < 32, `null % roughly respected (${pct.toFixed(2)}%)`);
  ok(rows.every((r) => r[1] !== null), "0% null column has no nulls");
}

// ---------- schema import/export ----------
{
  const s = schemaFor("it_IT");
  const back = M.sanitizeSchema(JSON.parse(M.exportSchema(s, "all")));
  eq(back.locale, "it_IT", "export/import keeps locale");
  eq(back.columns.map(({ id: _i, ...c }) => c), s.columns.map(({ id: _i, ...c }) => c), "export/import keeps columns");
  throws(() => M.sanitizeSchema({ columns: [{ type: "nope" }] }), /unknown type/, "unknown type rejected");
  throws(() => M.sanitizeSchema({ columns: [] }), /no columns/, "empty schema rejected");
  throws(() => M.sanitizeSchema("x"), /Not a schema/, "non-object rejected");
  eq(M.sanitizeSchema({ locale: "xx", columns: [{ type: "city", nullPct: 400 }] }).columns[0].nullPct, 100, "null % clamped");
}

// ---------- misc ----------
eq(M.sanitizeOutput({ format: "sql", dialect: "mssql", batch: 99999, delimiter: "x", header: "yes", bom: true }), { ...M.DEFAULT_OUTPUT, format: "sql", dialect: "mssql", batch: 1000, bom: true }, "sanitizeOutput keeps valid keys only");
eq(M.sanitizeOutput(null), M.DEFAULT_OUTPUT, "sanitizeOutput(null) = defaults");
eq(M.outputName(out({ format: "sql", table: "a/b" })), "a_b.sql", "SQL file named after the table");
eq(M.outputName(out({ format: "jsonl" })), "mock-data.jsonl", "default file name");
eq(M.excelColumnFormats([M.newColumn("autoId"), M.newColumn("postalCode"), M.newColumn("date")]), "1/1/2/2/3/1", "Excel column formats");
eq(M.formatDate(Date.UTC(2024, 2, 5, 7, 8, 9), "D.M.YY H:mm:ss"), "5.3.24 7:08:09", "date tokens");

// ---------- 1 M rows stream in bounded chunks (generation only, no file) ----------
{
  const c = M.compile({ locale: "en_US", columns: [M.newColumn("autoId"), M.newColumn("fullName"), M.newColumn("email")] });
  let maxPart = 0, rows = 0, parts = 0;
  const t0 = Date.now();
  for (const p of M.generate(c, out({ format: "csv" }), "big", M.MAX_ROWS)) {
    maxPart = Math.max(maxPart, p.text.length);
    rows = p.rows;
    parts++;
  }
  eq(rows, M.MAX_ROWS, "1 M rows generated");
  eq(parts, M.MAX_ROWS / M.DEFAULT_CHUNK, "streamed in 5000-row parts");
  ok(maxPart < 1_000_000, `each part stays small (${maxPart} chars)`);
  console.log(`  (1 M CSV rows generated in ${Date.now() - t0} ms)`);
}

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
