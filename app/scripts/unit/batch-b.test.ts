// Unit tests for batch B logic modules. Run: node scripts/unit/batch-b.test.ts
import {
  convertData, detectFormat, parseData, serializeData, formatFromPath, sortKeysDeep, DEFAULT_OPTIONS, type ConvOptions,
} from "../../src/lib/dataconv.ts";
import {
  detectLang, formatCode, minifyCode, minifyMarkup, minifySql, formatXml, sizeStats, langFromPath, DEFAULT_FORMAT,
} from "../../src/lib/codefmt.ts";
import {
  parseColor, toHex, rgbToOklch, rgbToOklab, rgbToLab, toOklchString, contrastRatio, apcaContrast, nearestName, NAMED_COLORS,
  tints, shades, harmony, gradientCss, canvasStops, wcagGrades, conversions, rgbToHsl, rgbToCmyk, oklchToRgbGamut, inGamut, linearGradientLine,
} from "../../src/lib/colors.ts";

let failed = 0, passed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) passed++;
  else failed++;
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
}
async function checkAsync(name: string, fn: () => Promise<boolean | string>) {
  try {
    const r = await fn();
    check(name, r === true, typeof r === "string" ? r : "");
  } catch (e) {
    check(name, false, `threw ${(e as Error).message}`);
  }
}
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;
const opts = (o: Partial<ConvOptions> = {}): ConvOptions => ({ ...DEFAULT_OPTIONS, ...o });

// ================================================================ dataconv
check("detect json", detectFormat('{"a":1}') === "json");
check("detect yaml", detectFormat("a: 1\nb:\n  - x") === "yaml");
check("detect xml", detectFormat("<a><b>1</b></a>") === "xml");
check("detect toml", detectFormat('title = "x"\n[server]\nport = 80') === "toml");
check("detect toml table first", detectFormat("[server]\nport = 80") === "toml");
check("formatFromPath", formatFromPath("C:\\x\\a.yml") === "yaml" && formatFromPath("b.TOML") === "toml" && formatFromPath("c.txt") === null);

{
  const r = convertData('{"name":"Anna","age":31,"zip":"01234","ok":true,"tags":["a","b"]}', "auto", "yaml", opts());
  check("json→yaml", r.out === 'name: Anna\nage: 31\nzip: "01234"\nok: true\ntags:\n  - a\n  - b\n', JSON.stringify(r));
  const back = convertData(r.out, "yaml", "json", opts({ indent: 0 }));
  check("yaml→json keeps types", back.out === '{"name":"Anna","age":31,"zip":"01234","ok":true,"tags":["a","b"]}', back.out + back.error);
}
{
  const r = convertData('{"b":1,"a":{"d":2,"c":3}}', "json", "json", opts({ sortKeys: true, indent: 0 }));
  check("sort keys deep", r.out === '{"a":{"c":3,"d":2},"b":1}', r.out);
  check("indent 4", convertData('{"a":1}', "json", "json", opts({ indent: 4 })).out === '{\n    "a": 1\n}');
}
{
  const r = convertData('title = "T"\ndob = 1979-05-27T07:32:00Z\nday = 1979-05-27\n[owner]\nn = 3\nf = 1.5', "toml", "json", opts({ indent: 0 }));
  check("toml→json dates as ISO", r.out === '{"title":"T","dob":"1979-05-27T07:32:00.000Z","day":"1979-05-27","owner":{"n":3,"f":1.5}}', r.out + r.error);
}
{
  const r = convertData('{"a":null}', "json", "toml", opts());
  check("toml null error", !r.out && /null/i.test(r.error) && /"a"/.test(r.error), r.error);
  const r2 = convertData("[1,2]", "json", "toml", opts());
  check("toml top-level array error", !r2.out && /wrap/i.test(r2.error), r2.error);
  const r3 = convertData('{"server":{"port":80,"hosts":["a","b"]},"name":"x"}', "json", "toml", opts());
  check("json→toml", /name = "x"/.test(r3.out) && /\[server\]/.test(r3.out) && /port = 80/.test(r3.out), r3.out + r3.error);
  const r4 = convertData(r3.out, "toml", "json", opts({ indent: 0 }));
  check("toml roundtrip", r4.out === '{"name":"x","server":{"port":80,"hosts":["a","b"]}}' || r4.out === '{"server":{"port":80,"hosts":["a","b"]},"name":"x"}', r4.out);
}
{
  const xml = '<?xml version="1.0"?><book id="7" lang="en"><title>Kit</title><price>9.5</price><code>007</code></book>';
  const r = convertData(xml, "auto", "json", opts({ indent: 0 }));
  check("xml→json attributes @_", r.out === '{"book":{"title":"Kit","price":9.5,"code":"007","@_id":7,"@_lang":"en"}}', r.out + r.error);
  const noAttr = convertData(xml, "xml", "json", opts({ indent: 0, xmlAttributes: false }));
  check("xml→json without attributes", noAttr.out === '{"book":{"title":"Kit","price":9.5,"code":"007"}}', noAttr.out);
  const back = convertData(r.out, "json", "xml", opts());
  check("json→xml attributes back", back.out.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<book id="7" lang="en">') && back.out.includes("<title>Kit</title>"), back.out);
  const wrap = convertData('{"a":1,"b":2}', "json", "xml", opts({ rootName: "data", xmlDeclaration: false }));
  check("json→xml wraps multiple keys", wrap.out === "<data>\n  <a>1</a>\n  <b>2</b>\n</data>\n", JSON.stringify(wrap.out));
  const arr = convertData('{"item":[1,2]}', "json", "xml", opts({ xmlDeclaration: false }));
  check("json→xml array wrapped in root", arr.out.startsWith("<root>") && (arr.out.match(/<item>/g) ?? []).length === 2, arr.out);
}
{
  const r = convertData('{\n  "a": 1,\n  "b": }', "json", "yaml", opts());
  check("json error has line/column", r.line === 3 && typeof r.column === "number" && /^Line 3/.test(r.error), JSON.stringify(r));
  const y = convertData("a: [1,\n b: }", "yaml", "json", opts());
  check("yaml error has line", !!y.line && /^Line/.test(y.error), JSON.stringify(y));
  const t = convertData("a = \nb = 1", "toml", "json", opts());
  check("toml error has line", t.line === 1 && /^Line 1/.test(t.error), JSON.stringify(t));
  const x = convertData("<a><b></a>", "xml", "json", opts());
  check("xml error has line", x.line === 1 && /^Line 1/.test(x.error), JSON.stringify(x));
  check("empty input no error", convertData("  ", "auto", "json", opts()).error === "");
}
check("serialize json undefined → null", serializeData(undefined, "json", opts()) === "null");
check("parseData yaml numbers", JSON.stringify(parseData("a: 1.50\nb: '2'", "yaml")) === '{"a":1.5,"b":"2"}');

// ================================================================ codefmt
check("detect lang json", detectLang('{"a": [1,2]}') === "json");
check("detect lang html", detectLang("<!DOCTYPE html><html><body><p>x</p></body></html>") === "html");
check("detect lang xml", detectLang('<?xml version="1.0"?><a/>') === "xml" && detectLang("<note><to>x</to></note>") === "xml");
check("detect lang sql", detectLang("select a, b from t where x = 1") === "sql");
check("detect lang js", detectLang("const a = (x) => x + 1;\nconsole.log(a(2));") === "javascript");
check("detect lang ts", detectLang("interface A { x: number }\nconst a: A = { x: 1 };") === "typescript");
check("detect lang css", detectLang("body { color: red; margin: 0; }") === "css");
check("detect lang scss", detectLang("$c: red;\n.a { .b { color: $c; } }") === "scss");
check("detect lang yaml", detectLang("name: kit\nversion: 1\nlist:\n  - a") === "yaml");
check("detect lang markdown", detectLang("# Title\n\nSome [link](http://x).") === "markdown");
check("langFromPath", langFromPath("a.tsx") === "typescript" && langFromPath("x.yml") === "yaml");

{
  const html = `<!DOCTYPE html>
<html>
  <!-- normal comment -->
  <!--[if IE]><p>old IE</p><![endif]-->
  <body>
    <p>Hello   <b>big</b>   world</p>
    <pre>  keep
     this  </pre>
    <textarea>  a   b  </textarea>
    <script>  var  x = "<b>  </b>";  </script>
    <style> a  { color : red } </style>
    <input   type="text"   value="a  b"  >
  </body>
</html>`;
  const m = minifyMarkup(html);
  check("html minify strips normal comment", !m.includes("normal comment"), m);
  check("html minify keeps conditional comment", m.includes("<!--[if IE]><p>old IE</p><![endif]-->"), m);
  check("html minify collapses text keeps inline space", m.includes("<p>Hello <b>big</b> world</p>"), m);
  check("html minify keeps pre", m.includes("<pre>  keep\n     this  </pre>"), m);
  check("html minify keeps textarea", m.includes("<textarea>  a   b  </textarea>"), m);
  check("html minify keeps script", m.includes('<script>  var  x = "<b>  </b>";  </script>'), m);
  check("html minify keeps style", m.includes("<style> a  { color : red } </style>"), m);
  check("html minify tidies tag, keeps attr value", m.includes('<input type="text" value="a  b">'), m);
  check("html minify removes indentation", m.startsWith("<!DOCTYPE html><html><!--[if IE]>") && m.endsWith("</body></html>"), m);
}
{
  const xml = '<?xml version="1.0"?>\n<root>\n  <!-- c -->\n  <a x="1"   y="2">t  t</a>\n  <b><![CDATA[ <raw>  ]]></b>\n  <e/>\n</root>';
  const m = minifyMarkup(xml, true);
  check("xml minify", m === '<?xml version="1.0"?><root><a x="1" y="2">t  t</a><b><![CDATA[ <raw>  ]]></b><e/></root>', m);
  const f = formatXml('<?xml version="1.0"?><root><!-- c --><a x="1">t</a><b><![CDATA[ <raw> ]]></b><c><d/></c><m>text<i>it</i></m></root>');
  const want = '<?xml version="1.0"?>\n<root>\n  <!-- c -->\n  <a x="1">t</a>\n  <b><![CDATA[ <raw> ]]></b>\n  <c>\n    <d/>\n  </c>\n  <m>\n    text\n    <i>it</i>\n  </m>\n</root>\n';
  check("xml format", f === want, JSON.stringify(f));
  let err = "";
  try {
    formatXml("<a>\n<b></a>");
  } catch (e) {
    err = (e as Error).message + " @" + (e as { line?: number }).line;
  }
  check("xml format mismatch error", /Expected <\/b>/.test(err) && err.endsWith("@2"), err);
}
{
  const sql = "SELECT a,  b -- comment\nFROM t /* block\n comment */ WHERE name = 'it''s  --not a comment'  AND x = \"Col  Name\";";
  const m = minifySql(sql);
  check("sql minify", m === "SELECT a,b FROM t WHERE name='it''s  --not a comment' AND x=\"Col  Name\";", m);
  check("sql minify dollar quotes", minifySql("select $$ a  b $$ ,  1") === "select $$ a  b $$,1", minifySql("select $$ a  b $$ ,  1"));
}
check("sizeStats", JSON.stringify(sizeStats("aaaa", "aa")) === '{"before":4,"after":2,"saved":50}');

await checkAsync("format js (prettier, 4 spaces, single quotes)", async () => {
  const out = await formatCode('function f(a){return {a:a,"b":"x"}}', "javascript", { ...DEFAULT_FORMAT, indent: 4, singleQuote: true });
  return out === "function f(a) {\n    return { a: a, b: 'x' };\n}\n" || JSON.stringify(out);
});
await checkAsync("format ts", async () => {
  const out = await formatCode("interface A{x:number}\nconst a:A={x:1}", "typescript", DEFAULT_FORMAT);
  return out === "interface A {\n  x: number;\n}\nconst a: A = { x: 1 };\n" || JSON.stringify(out);
});
await checkAsync("format css tabs", async () => {
  const out = await formatCode("a{color:red;margin:0}", "css", { ...DEFAULT_FORMAT, indent: "tab" });
  return out === "a {\n\tcolor: red;\n\tmargin: 0;\n}\n" || JSON.stringify(out);
});
await checkAsync("format scss", async () => (await formatCode("$c:red;.a{.b{color:$c}}", "scss", DEFAULT_FORMAT)).includes(".a {\n  .b {\n    color: $c;"));
await checkAsync("format html", async () => (await formatCode("<div><p>hi</p></div>", "html", DEFAULT_FORMAT)).includes("<div><p>hi</p></div>"));
await checkAsync("format yaml", async () => (await formatCode("a:   1\nb:\n    - x", "yaml", DEFAULT_FORMAT)) === "a: 1\nb:\n  - x\n");
await checkAsync("format markdown", async () => (await formatCode("# T\n* a\n* b", "markdown", DEFAULT_FORMAT)) === "# T\n\n- a\n- b\n");
await checkAsync("format json", async () => (await formatCode('{"a":1,"b":[1,2]}', "json", DEFAULT_FORMAT)) === '{ "a": 1, "b": [1, 2] }\n');
await checkAsync("format sql postgres", async () => {
  const out = await formatCode("select a,b from t where x=1", "sql", { ...DEFAULT_FORMAT, dialect: "postgresql" });
  return out === "SELECT\n  a,\n  b\nFROM\n  t\nWHERE\n  x = 1\n" || JSON.stringify(out);
});
await checkAsync("format js syntax error throws with loc", async () => {
  try {
    await formatCode("function (", "javascript", DEFAULT_FORMAT);
    return "no error";
  } catch (e) {
    const { friendlyError } = await import("../../src/lib/codefmt.ts");
    const m = friendlyError(e);
    return /^Line 1, column \d+/.test(m) || m;
  }
});
await checkAsync("minify js (terser)", async () => {
  const out = await minifyCode("function add(first, second) { return first + second; }\nconsole.log(add(1, 2));", "javascript");
  return out.length < 60 && out.includes("console.log") || out;
});
await checkAsync("minify css (csso)", async () => (await minifyCode("a { color: #ff0000; margin: 0px; }\nb { }", "css")) === "a{color:red;margin:0}");
await checkAsync("minify json", async () => (await minifyCode('{ "a": [1, 2] }', "json")) === '{"a":[1,2]}');
await checkAsync("minify ts gives friendly error", async () => {
  try {
    await minifyCode("let a: number = 1", "typescript");
    return "no error";
  } catch (e) {
    return /compile/i.test((e as Error).message);
  }
});

// ================================================================ colors
{
  const red = parseColor("#ff0000");
  const [l, c, h] = rgbToOklch(red);
  check("#ff0000 → oklch(0.628 0.2577 29.23)", toOklchString(red) === "oklch(0.628 0.2577 29.23)", toOklchString(red));
  check("oklch values", near(l, 0.62796, 1e-4) && near(c, 0.25768, 1e-4) && near(h, 29.2339, 0.01));
  const lab = rgbToLab(red);
  check("#ff0000 → lab(54.29 80.8 69.89)", near(lab[0], 54.29, 0.02) && near(lab[1], 80.8, 0.1) && near(lab[2], 69.89, 0.1), lab.join(" "));
  const ok = rgbToOklab(parseColor("white"));
  check("white oklab L=1 a=b=0", near(ok[0], 1, 1e-4) && near(ok[1], 0, 1e-4) && near(ok[2], 0, 1e-4), ok.join(" "));
}
const same = (input: string, hex: string) => {
  try {
    const got = toHex(parseColor(input));
    check(`parse ${input} → ${hex}`, got === hex, got);
  } catch (e) {
    check(`parse ${input} → ${hex}`, false, (e as Error).message);
  }
};
same("#f80", "#ff8800");
same("#f808", "#ff880088");
same("#11223344", "#11223344");
same("rgb(255, 136, 0)", "#ff8800");
same("rgba(255,136,0,0.5)", "#ff880080");
same("rgb(100% 0% 0% / 50%)", "#ff000080");
same("hsl(120, 100%, 25%)", "#008000");
same("hsl(0.5turn 100% 50%)", "#00ffff");
same("hsla(240deg 100% 50% / .5)", "#0000ff80");
same("hwb(0 0% 0%)", "#ff0000");
same("hwb(120 20% 30%)", "#33b333");
same("oklch(0.628 0.2577 29.23)", "#ff0000");
same("oklch(62.8% 0.2577 29.23deg)", "#ff0000");
same("oklab(0.628 0.2249 0.1258)", "#ff0000");
same("lab(54.29 80.8 69.89)", "#ff0000");
same("lch(54.29 106.84 40.85)", "#ff0000");
same("rebeccapurple", "#663399");
same("CornflowerBlue", "#6495ed");
same("transparent", "#00000000");
same("color(srgb 1 0.5 0)", "#ff8000");
check("148 named colors", Object.keys(NAMED_COLORS).length === 148, String(Object.keys(NAMED_COLORS).length));
{
  let msg = "";
  try {
    parseColor("#ggg");
  } catch (e) {
    msg = (e as Error).message;
  }
  check("bad hex friendly error", /hex/i.test(msg), msg);
  try {
    parseColor("rgb(1,2)");
    msg = "";
  } catch (e) {
    msg = (e as Error).message;
  }
  check("rgb arg count error", /needs 3 values/.test(msg), msg);
  try {
    parseColor("banana");
    msg = "";
  } catch (e) {
    msg = (e as Error).message;
  }
  check("unknown color error", /isn't a color/.test(msg), msg);
}
{
  const w = parseColor("#fff"), b = parseColor("#000");
  check("white/black contrast 21", near(contrastRatio(w, b), 21, 1e-9));
  const r = contrastRatio(parseColor("#777"), w);
  check("#777 on #fff ≈ 4.48", near(r, 4.48, 0.005), String(r));
  const g = wcagGrades(r);
  check("#777 grades: AA large yes, AA normal no", g.aaLarge && !g.aaNormal && g.ui && !g.aaaNormal);
  check("APCA black on white ≈ 106.04", near(apcaContrast(b, w), 106.04, 0.05), String(apcaContrast(b, w)));
  check("APCA white on black ≈ -107.88", near(apcaContrast(w, b), -107.88, 0.05), String(apcaContrast(w, b)));
  check("APCA #888 on #fff ≈ 63.06", near(apcaContrast(parseColor("#888"), w), 63.06, 0.05), String(apcaContrast(parseColor("#888"), w)));
  check("semi-transparent fg composited", near(contrastRatio(parseColor("rgb(0 0 0 / 0)"), w), 1, 1e-9));
}
{
  check("nearest name exact", nearestName(parseColor("#663399")).name === "rebeccapurple" && nearestName(parseColor("#663399")).exact);
  check("nearest name approx", nearestName(parseColor("#fe0101")).name === "red" && !nearestName(parseColor("#fe0101")).exact);
  const hsl = rgbToHsl(parseColor("#3b82f6"));
  check("hsl #3b82f6", near(hsl[0], 217.2, 0.1) && near(hsl[1], 91.2, 0.1) && near(hsl[2], 59.8, 0.1), hsl.join(" "));
  const cmyk = rgbToCmyk(parseColor("#ff8000"));
  check("cmyk #ff8000", near(cmyk[0], 0, 1e-9) && near(cmyk[1], 49.8, 0.1) && near(cmyk[2], 100, 1e-9) && near(cmyk[3], 0, 1e-9), cmyk.join(" "));
  const conv = conversions(parseColor("#ff0000"));
  check("conversions list", conv.length === 10 && conv[0].value === "#ff0000" && conv[1].value === "rgb(255 0 0)" && conv[9].value === "red", JSON.stringify(conv));
  check("half alpha formatting", conversions(parseColor("#ff000080"))[1].value === "rgb(255 0 0 / 50.2%)");
}
{
  const t = tints(parseColor("#3366cc")), s = shades(parseColor("#3366cc"));
  check("10 tints/shades", t.length === 10 && s.length === 10);
  check("tints get lighter", rgbToOklab(parseColor(t[9]))[0] > rgbToOklab(parseColor(t[0]))[0] && rgbToOklab(parseColor(t[0]))[0] > rgbToOklab(parseColor("#3366cc"))[0]);
  check("shades get darker", rgbToOklab(parseColor(s[9]))[0] < rgbToOklab(parseColor(s[0]))[0]);
  const comp = harmony(parseColor("#3366cc"), "complementary");
  const h0 = rgbToOklch(parseColor(comp[0]))[2], h1 = rgbToOklch(parseColor(comp[1]))[2];
  check("complementary hue +180 in OKLCH", near(((h1 - h0 + 360) % 360), 180, 1.5), `${h0} ${h1}`);
  check("harmony sizes", harmony(parseColor("red"), "triadic").length === 3 && harmony(parseColor("red"), "tetradic").length === 4 && harmony(parseColor("red"), "analogous").length === 3 && harmony(parseColor("red"), "split-complementary").length === 3);
  const g = oklchToRgbGamut([0.7, 0.4, 150]);
  check("gamut mapping stays in sRGB", inGamut(g));
}
{
  const g = { type: "linear" as const, angle: 90, space: "oklch" as const, stops: [{ color: "#ff0000", pos: 0 }, { color: "#0000ff", pos: 100 }] };
  check("gradient css oklch", gradientCss(g) === "linear-gradient(90deg in oklch, #ff0000 0%, #0000ff 100%)", gradientCss(g));
  check("gradient css radial srgb", gradientCss({ ...g, type: "radial", space: "srgb" }) === "radial-gradient(circle, #ff0000 0%, #0000ff 100%)");
  const st = canvasStops(g, 8);
  check("canvas stops expanded for oklch", st.length === 9 && st[0].offset === 0 && st[8].offset === 1 && st[0].color === "rgba(255, 0, 0, 1)");
  check("canvas stops srgb plain", canvasStops({ ...g, space: "srgb" }).length === 2);
  const line = linearGradientLine(90, 1920, 1080);
  check("linear 90deg line left→right", near(line[0], 0, 1e-6) && near(line[1], 540, 1e-6) && near(line[2], 1920, 1e-6));
  const l180 = linearGradientLine(180, 1920, 1080);
  check("linear 180deg line top→bottom", near(l180[1], 0, 1e-6) && near(l180[3], 1080, 1e-6));
}

// ================================================================ review regressions
{
  check("sql minify backslash-escaped quote (mysql)", minifySql("SELECT 'it\\'s -- here' AS a, b FROM t", "mysql") === "SELECT 'it\\'s -- here' AS a,b FROM t", minifySql("SELECT 'it\\'s -- here' AS a, b FROM t", "mysql"));
  check("sql minify hash comment at line start", minifySql("SELECT 1\n# secret\nFROM t") === "SELECT 1 FROM t", minifySql("SELECT 1\n# secret\nFROM t"));
  check("sql minify keeps the postgres # operator", minifySql("SELECT data #> '{a}' FROM t") === "SELECT data #> '{a}' FROM t", minifySql("SELECT data #> '{a}' FROM t"));
  const html = '<input value="a = b">';
  check("html minify keeps spaces inside quoted attribute values", minifyMarkup(html) === html, minifyMarkup(html));
}
await checkAsync("minify json keeps big integers exact", async () => (await minifyCode('{ "n": 12345678901234567890, "a": [1, 2] }', "json")) === '{"n":12345678901234567890,"a":[1,2]}');
{
  const o = sortKeysDeep(JSON.parse('{"__proto__": {"x": 1}, "b": 2, "a": 1}')) as Record<string, unknown>;
  check("dataconv keeps __proto__ as an own key", Object.prototype.hasOwnProperty.call(o, "__proto__") && Object.getPrototypeOf(o) === Object.prototype && o.a === 1, JSON.stringify(Object.keys(o)));
  let msg = "";
  try { parseColor("constructor"); } catch (e) { msg = (e as Error).message; }
  check("colors: prototype names give a friendly error", msg !== "" && !/is not a function/.test(msg), msg);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
