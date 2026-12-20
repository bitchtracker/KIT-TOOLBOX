// Unit tests for the Unit Converter: reference values and round trips for every category, number parsing
// and formatting, the natural-language query parser and its error messages.
// Run: node scripts/unit/units.test.ts
import * as U from "../../src/lib/units.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const near = (a: number | null | undefined, b: number, m: string, rel = 1e-9) =>
  ok(typeof a === "number" && Math.abs(a - b) <= Math.max(Math.abs(b) * rel, 1e-12), `${m}: got ${a}, want ${b}`);
const conv = (v: number, cat: string, f: string, t: string, ctx?: Partial<U.Ctx>) => U.convert(v, cat, f, t, ctx);
const throwsMsg = (fn: () => unknown, re: RegExp, m: string) => {
  try { fn(); ok(false, `${m}: did not throw`); } catch (e) { ok(re.test((e as Error).message), `${m}: message ${(e as Error).message}`); }
};
const q = (text: string, opts?: Parameters<typeof U.parseQuery>[1]) => {
  const r = U.parseQuery(text, opts);
  if (!r || !r.ok) { ok(false, `parse "${text}": ${r ? r.error : "null"}`); return null; }
  return r.q;
};
const qerr = (text: string, re: RegExp, m: string, opts?: Parameters<typeof U.parseQuery>[1]) => {
  const r = U.parseQuery(text, opts);
  ok(!!r && !r.ok && re.test(r.error), `${m} ("${text}"): ${r ? (r.ok ? "parsed OK" : r.error) : "null"}`);
};

// ---------- table sanity ----------
{
  const ids = ["length", "area", "volume", "mass", "temperature", "speed", "time", "data", "datarate", "energy", "power", "pressure", "fuel", "angle", "frequency", "cooking", "typography"];
  eq(U.UNIT_CATS.map((c) => c.id), ids, "categories in brief order");
  for (const c of U.UNIT_CATS) {
    ok(c.units.some((x) => x.id === c.from) && c.units.some((x) => x.id === c.to), `${c.id}: default units exist`);
    const uniq = new Set(c.units.map((x) => x.id));
    ok(uniq.size === c.units.length, `${c.id}: unit ids unique`);
    for (const x of c.units) ok(!!U.lookupUnit(x.symbol)?.some((cd) => cd.cat === c && cd.unit.id === x.id), `${c.id}: symbol ${x.symbol} resolves to its unit`);
  }
}

// ---------- round trips: every unit of every category → every other and back ----------
for (const c of U.UNIT_CATS) {
  const ctx = { ingredient: "flour" };
  for (const a of c.units) for (const b of c.units) {
    const v = c.id === "temperature" ? 37.5 : 3.7;
    const there = conv(v, c.id, a.id, b.id, ctx);
    const back = conv(there, c.id, b.id, a.id, ctx);
    near(back, v, `${c.id}: ${a.id}→${b.id}→${a.id}`, 1e-9);
  }
}

// ---------- reference values per category ----------
// Length
near(conv(1, "length", "mi", "m"), 1609.344, "1 mile = 1609.344 m");
near(conv(1, "length", "in", "cm"), 2.54, "1 in = 2.54 cm");
near(conv(1, "length", "nmi", "m"), 1852, "1 nmi = 1852 m");
near(conv(3, "length", "ft", "yd"), 1, "3 ft = 1 yd");
// Area
near(conv(1, "area", "acre", "m2"), 4046.8564224, "1 acre");
near(conv(1, "area", "ha", "m2"), 10000, "1 ha");
near(conv(1, "area", "ft2", "in2"), 144, "1 ft² = 144 in²");
// Volume
near(conv(1, "volume", "gal_us", "l"), 3.785411784, "1 US gal");
near(conv(1, "volume", "gal_imp", "l"), 4.54609, "1 imp gal");
near(conv(1, "volume", "cup_us", "floz_us"), 8, "1 US cup = 8 fl oz");
near(conv(1, "volume", "m3", "l"), 1000, "1 m³ = 1000 L");
// Mass
near(conv(1, "mass", "lb", "kg"), 0.45359237, "1 lb");
near(conv(1, "mass", "lb", "oz"), 16, "1 lb = 16 oz");
near(conv(1, "mass", "st", "lb"), 14, "1 st = 14 lb");
near(conv(1, "mass", "ton_us", "lb"), 2000, "short ton");
near(conv(1, "mass", "ton_uk", "lb"), 2240, "long ton");
// Temperature (affine)
near(conv(350, "temperature", "f", "c"), 176.66666666666666, "350 °F = 176.667 °C");
near(conv(-40, "temperature", "c", "f"), -40, "-40 °C = -40 °F");
near(conv(0, "temperature", "c", "k"), 273.15, "0 °C = 273.15 K");
near(conv(100, "temperature", "c", "f"), 212, "100 °C = 212 °F");
near(conv(0, "temperature", "k", "r"), 0, "0 K = 0 °R");
near(conv(32, "temperature", "f", "r"), 491.67, "32 °F = 491.67 °R");
// Speed
near(conv(60, "speed", "mph", "kmh"), 96.56064, "60 mph");
near(conv(1, "speed", "kn", "kmh"), 1.852, "1 knot");
near(conv(10, "speed", "ms", "kmh"), 36, "10 m/s = 36 km/h");
// Time
near(conv(1, "time", "d", "s"), 86400, "1 day");
near(conv(1, "time", "yr", "d"), 365.2425, "Gregorian year");
near(conv(1, "time", "wk", "h"), 168, "1 week");
// Data size: decimal vs binary
near(conv(1, "data", "gib", "gb"), 1.073741824, "1 GiB = 1.073741824 GB");
near(conv(1, "data", "kib", "b8"), 1024, "1 KiB = 1024 B");
near(conv(1, "data", "kb", "b8"), 1000, "1 kB = 1000 B");
near(conv(1, "data", "b8", "bit"), 8, "1 byte = 8 bits");
near(conv(1, "data", "mbit", "kb"), 125, "1 Mbit = 125 kB");
near(conv(1, "data", "tb", "gib"), 931.3225746154785, "1 TB = 931.32 GiB");
near(conv(1, "data", "gibit", "mib"), 128, "1 Gibit = 128 MiB");
// Data rate
near(conv(100, "datarate", "mbps", "mbs"), 12.5, "100 Mbit/s = 12.5 MB/s");
near(conv(1, "datarate", "gbps", "mibs"), 119.20928955078125, "1 Gbit/s = 119.2 MiB/s");
// Energy
near(conv(1, "energy", "kwh", "mj"), 3.6, "1 kWh = 3.6 MJ");
near(conv(1, "energy", "kcal", "kj"), 4.184, "1 kcal = 4.184 kJ");
near(conv(1, "energy", "btu", "j"), 1055.05585262, "1 BTU");
// Power
near(conv(1, "power", "hp", "w"), 745.69987158227022, "1 hp");
near(conv(1, "power", "ps", "w"), 735.49875, "1 PS");
near(conv(1, "power", "kw", "w"), 1000, "1 kW");
// Pressure
near(conv(1, "pressure", "atm", "pa"), 101325, "1 atm");
near(conv(1, "pressure", "bar", "psi"), 14.503773773, "1 bar = 14.5038 psi", 1e-9);
near(conv(760, "pressure", "mmhg", "atm"), 1, "760 mmHg ≈ 1 atm", 1e-6);
near(conv(1, "pressure", "atm", "torr"), 760, "1 atm = 760 Torr");
// Fuel economy: reciprocal
near(conv(8, "fuel", "l100", "mpg_us"), 29.401822916666667, "8 L/100 km = 29.40 mpg US");
ok(conv(8, "fuel", "l100", "mpg_us").toFixed(2) === "29.40", "8 L/100 km → 29.40 mpg US (2 dp)");
ok(conv(8, "fuel", "l100", "mpg_uk").toFixed(2) === "35.31", "8 L/100 km → 35.31 mpg UK (2 dp)");
near(conv(8, "fuel", "l100", "kml"), 12.5, "8 L/100 km = 12.5 km/L");
near(conv(4, "fuel", "l100", "mpg_us") * 4, conv(16, "fuel", "l100", "mpg_us") * 16, "reciprocal: L/100 × mpg is constant");
near(conv(30, "fuel", "mpg_us", "mpg_uk"), 36.0285, "30 mpg US = 36.03 mpg UK", 1e-5);
eq(U.formatNum(conv(0, "fuel", "l100", "mpg_us")), "∞", "0 L/100 km → ∞ mpg");
// Angle
near(conv(180, "angle", "deg", "rad"), Math.PI, "180° = π rad");
near(conv(1, "angle", "turn", "grad"), 400, "1 turn = 400 gon");
near(conv(1, "angle", "deg", "arcsec"), 3600, "1° = 3600″");
near(conv(1, "angle", "turn", "mil"), 6400, "1 turn = 6400 NATO mil");
// Frequency
near(conv(1, "frequency", "ghz", "mhz"), 1000, "1 GHz");
near(conv(60, "frequency", "rpm", "hz"), 1, "60 rpm = 1 Hz");
near(conv(1, "frequency", "hz", "rads"), 2 * Math.PI, "1 Hz = 2π rad/s");
// Cooking
near(conv(1, "cooking", "cup_us", "g", { ingredient: "flour" }), 125, "1 cup flour = 125 g (table)");
ok((() => { const v = Number(conv(1, "cooking", "cup_us", "g", { ingredient: "flour" }).toFixed(6)); return v >= 120 && v <= 125; })(), "1 cup flour within 120–125 g");
near(conv(1, "cooking", "cup_us", "g", { ingredient: "sugar" }), 200, "1 cup sugar = 200 g");
near(conv(1, "cooking", "cup_us", "g", { ingredient: "butter" }), 227, "1 cup butter = 227 g");
near(conv(1, "cooking", "cup_us", "g", { ingredient: "water" }), 236.5882365, "1 cup water = 236.59 g");
near(conv(100, "cooking", "ml", "g", { ingredient: "water" }), 100, "100 mL water = 100 g");
near(conv(340, "cooking", "g", "cup_us", { ingredient: "honey" }), 1, "340 g honey = 1 cup");
near(conv(1, "cooking", "cup_us", "tbsp_us"), 16, "1 US cup = 16 tbsp");
near(conv(1, "cooking", "tbsp_us", "tsp_us"), 3, "1 tbsp = 3 tsp");
near(conv(1, "cooking", "cup_m", "ml"), 250, "metric cup = 250 mL");
near(conv(1, "cooking", "cup_imp", "ml"), 284.130625, "imperial cup = 284.13 mL");
near(conv(1, "cooking", "tbsp_m", "tsp_m"), 3, "metric tbsp = 3 metric tsp");
near(conv(1, "cooking", "lb", "g", { ingredient: "flour" }), 453.59237, "weight → weight ignores the ingredient");
throwsMsg(() => conv(1, "cooking", "cup_us", "g"), /needs an ingredient/, "cooking volume→weight without ingredient");
for (const ing of U.INGREDIENTS) ok(ing.gPerCup > 50 && ing.gPerCup < 400, `ingredient ${ing.id} density plausible`);
// Typography
near(conv(12, "typography", "pt", "px"), 16, "12 pt = 16 px at 96 DPI");
near(conv(1, "typography", "rem", "px"), 16, "1 rem = 16 px at base 16");
near(conv(1, "typography", "rem", "px", { fontPx: 18 }), 18, "1 rem = 18 px at base 18");
near(conv(1, "typography", "in", "px", { dpi: 300 }), 300, "1 in = 300 px at 300 DPI");
near(conv(1, "typography", "pc", "pt"), 12, "1 pica = 12 pt");
near(conv(72, "typography", "pt", "in"), 1, "72 pt = 1 in");
near(conv(24, "typography", "px", "em", { fontPx: 16 }), 1.5, "24 px = 1.5 em");
near(conv(150, "typography", "pct", "px"), 24, "150% = 24 px");

// convertAll
{
  const rows = U.convertAll(1, "data", "gib");
  near(rows.find((r) => r.unit.id === "mb")!.value, 1073.741824, "convertAll GiB → MB");
  eq(rows.length, U.catById("data")!.units.length, "convertAll covers every unit");
  const cook = U.convertAll(1, "cooking", "cup_us");
  eq(cook.find((r) => r.unit.id === "g")!.value, null, "convertAll cooking weight is null without ingredient");
  near(U.convertAll(1, "cooking", "cup_us", { ingredient: "rice" }).find((r) => r.unit.id === "g")!.value, 185, "convertAll cooking with rice");
}

// ---------- numbers ----------
eq(U.parseNumber("1,5"), 1.5, "comma decimal");
eq(U.parseNumber("1.5"), 1.5, "dot decimal");
eq(U.parseNumber("1,234.5"), 1234.5, "comma grouping + dot decimal");
eq(U.parseNumber("1.234,5"), 1234.5, "dot grouping + comma decimal");
eq(U.parseNumber("1,000,000"), 1000000, "several comma groups");
eq(U.parseNumber("-40"), -40, "negative");
eq(U.parseNumber("1e6"), 1000000, "exponent");
eq(U.parseNumber("3/4"), 0.75, "fraction");
eq(U.parseNumber(".5"), 0.5, "leading dot");
ok(Number.isNaN(U.parseNumber("1,2,3")), "bad grouping is NaN");
ok(Number.isNaN(U.parseNumber("abc")), "text is NaN");
eq(U.formatNum(1609.344, 6), "1609.34", "format 6 sig");
eq(U.formatNum(1609.344, 10), "1609.344", "format strips trailing zeros");
eq(U.formatNum(176.66666666666666, 6), "176.667", "format 176.667");
eq(U.formatNum(0.1 + 0.2, 12), "0.3", "format hides FP noise");
eq(U.formatNum(9460730472580800000, 4), "9.461e18", "format large → exponent");
eq(U.formatNum(1.602176634e-19, 3), "1.6e-19", "format tiny → exponent");
eq(U.formatNum(0), "0", "format zero");
eq(U.displayNum(1073741824, 12), "1\u202f073\u202f741\u202f824", "display groups digits");
eq(U.displayNum(1234.5678, 8), "1\u202f234.5678", "display groups only integer part");

// ---------- parser ----------
{
  const a = q("5 ft 11 in to cm");
  eq(a?.cat.id, "length", "5 ft 11 in: length");
  eq(a?.parts.length, 2, "5 ft 11 in: two parts");
  near(a?.result, 180.34, "5 ft 11 in = 180.34 cm");
  near(a?.value, 5 + 11 / 12, "5 ft 11 in = 5.9167 ft");
  near(q(`5'11" to cm`)?.result, 180.34, "5'11\" to cm");
  near(q("5 ft 11 in in cm")?.result, 180.34, "5 ft 11 in in cm (inch then separator)");
  const noTarget = q("5 ft 11 in");
  eq(noTarget?.to, null, "5 ft 11 in without target");
  near(noTarget?.value, 5 + 11 / 12, "5 ft 11 in value");
  near(q("180 lbs in kg")?.result, 81.6466266, "180 lbs in kg", 1e-8);
  const t = q("350 F in C");
  eq(t?.cat.id, "temperature", "350 F: temperature");
  near(t?.result, 176.66666666666666, "350 F in C");
  near(q("350°F to °C")?.result, 176.66666666666666, "350°F to °C");
  near(q("350 degrees fahrenheit in celsius")?.result, 176.66666666666666, "spelled-out temperatures");
  near(q("-40 c to f")?.result, -40, "lowercase c/f");
  near(q("1.5 GiB to MB")?.result, 1610.612736, "1.5 GiB to MB");
  near(q("1,5 GiB to MB")?.result, 1610.612736, "comma decimal in query");
  near(q("60 mph in km/h")?.result, 96.56064, "60 mph in km/h");
  near(q("60 miles per hour in kilometers per hour")?.result, 96.56064, "spelled-out speed");
  near(q("60mph to kph")?.result, 96.56064, "glued number and unit");
  const c = q("2 cups flour in g");
  eq(c?.cat.id, "cooking", "2 cups flour: cooking");
  eq(c?.ingredient?.id, "flour", "2 cups flour: ingredient");
  near(c?.result, 250, "2 cups flour = 250 g");
  near(q("2 cups of flour to grams")?.result, 250, "cups of flour");
  near(q("200 g to cups of sugar")?.result, 1, "ingredient after the target");
  near(q("1 1/2 cups sugar in g")?.result, 300, "mixed fraction");
  near(q("½ cup butter in g")?.result, 113.5, "unicode fraction");
  near(q("2 cups in g", { ctx: { ingredient: "water" } })?.result, 473.176473, "ingredient from context");
  const f = q("8 L/100km to mpg");
  eq(f?.to?.id, "mpg_us", "plain mpg is US");
  ok(f?.result?.toFixed(2) === "29.40", "8 L/100km to mpg = 29.40");
  ok(q("8 l/100 km to mpg uk")?.result?.toFixed(2) === "35.31", "8 l/100 km to mpg uk = 35.31");
  ok(q("8 L/100 km in UK mpg")?.result?.toFixed(2) === "35.31", "UK mpg spelled first");
  near(q("1 h 30 min to s")?.result, 5400, "1 h 30 min to s");
  near(q("1 hour 30 minutes in seconds")?.result, 5400, "spelled-out compound time");
  near(q("1 lb 4 oz in g")?.result, 566.9904625, "1 lb 4 oz");
  near(q("12 pt to px")?.result, 16, "12 pt to px (typography, not pint)");
  near(q("12 pt to px at 300 dpi")?.result, 50, "dpi in the query");
  near(q("1 rem to px base 18px")?.result, 18, "base font size in the query");
  eq(q("1 pt to ml")?.cat.id, "volume", "pt with ml is a pint");
  eq(q("1 in to mm")?.cat.id, "length", "inch → mm defaults to length");
  eq(q("1 in to mm", { prefer: "typography" })?.cat.id, "typography", "prefer picks typography");
  eq(q("2 cups to ml")?.cat.id, "volume", "cups → ml defaults to volume");
  eq(q("2 cups to ml", { prefer: "cooking" })?.cat.id, "cooking", "prefer cooking");
  eq(q("mile in km")?.value, 1, "bare unit means 1");
  near(q("mile in km")?.result, 1.609344, "mile in km");
  eq(q("5 ft to")?.to, null, "dangling separator ignored");
  near(q("5 sq ft in m2")?.result, 0.46451520, "square units with sq / m2");
  near(q("100 square meters to square feet")?.result, 1076.391041670972, "square units spelled out");
  near(q("1 m^3 in l")?.result, 1000, "m^3");
  near(q("100 Mbps in MB/s")?.result, 12.5, "Mbps → MB/s");
  near(q("100 mbps in mb/s")?.result, 12.5, "lowercase: mbps bits, mb/s bytes");
  near(q("1 Mb to kB")?.result, 125, "Mb = megabit");
  near(q("1 mb to kB")?.result, 1000, "lowercase mb = megabyte");
  near(q("1 MB to KB")?.result, 1000, "KB is decimal");
  near(q("1 gib in mb")?.result, 1073.741824, "lowercase gib = gibibyte");
  near(q("1 GB to GiB")?.result, 0.9313225746154785, "GB to GiB");
  near(q("1 km in m")?.result, 1000, "m = metre");
  near(q("1 mm in m")?.result, 0.001, "mm = millimetre");
  near(q("1 NM in km")?.result, 1.852, "NM = nautical mile");
  near(q("1 nm in m")?.result, 1e-9, "nm = nanometre");
  near(q("1 MW to kW")?.result, 1000, "MW = megawatt");
  near(q("1 mW to W")?.result, 0.001, "mW = milliwatt");
  near(q("1 Cal in cal")?.result, 1000, "Cal = kilocalorie");
  near(q("1 KM in M")?.result, 1000, "all caps falls back to lower case");
  near(q("2 MHZ in khz")?.result, 2000, "mhz case-insensitive");
  near(q("1,000,000 B in MB")?.result, 1, "grouped thousands");
  near(q("1 kWh = ? MJ")?.result, 3.6, "= as separator, trailing ?");
  near(q("90 deg to rad")?.result, Math.PI / 2, "angle deg → rad");
  near(q("3000 rpm in Hz")?.result, 50, "rpm → Hz");
  near(q("10 bar in psi")?.result, 145.03773773, "bar → psi", 1e-9);
  near(q("1 BTU to J")?.result, 1055.05585262, "BTU");
  near(q("1 hp in kW")?.result, 0.74569987158227022, "hp → kW");
  near(q("2 metric cups in ml")?.result, 500, "metric cup");
  near(q("1 UK cup in ml")?.result, 284.130625, "UK cup");
  near(q("2 m 30 cm in m")?.result, 2.3, "metric compound");
  eq(U.parseQuery(""), null, "empty → null");
  eq(U.parseQuery("   "), null, "blank → null");
}

// ---------- parser errors ----------
qerr("5 kg to m", /Can't convert kilograms \(Mass\) to metres \(Length\)/, "incompatible units");
qerr("350 F to cm", /Can't convert degrees Fahrenheit \(Temperature\) to centimetres \(Length\)/, "temperature vs length");
qerr("5 ft 3 kg", /Can't add feet \(Length\) and kilograms \(Mass\)/, "can't add different quantities");
qerr("5 mw in w", /could mean milliwatt \(mW\) or megawatt \(MW\)/, "ambiguous case asks for capitals");
qerr("5 xyz to m", /I don't know the unit “xyz”/, "unknown source unit");
qerr("5 m to xyz", /I don't know the unit “xyz”/, "unknown target unit");
qerr("5", /Add a unit/, "number without unit");
qerr("hello", /Start with a number/, "text only");
qerr("2 cups in g", /needs an ingredient/, "volume → weight without ingredient");
qerr("2 cups unobtainium in g", /unit or ingredient “unobtainium”/, "unknown ingredient");
qerr("2 kg flour in m", /Can't convert|Ingredients only/, "ingredient with non-cooking target");
qerr("10 C 5 F to K", /can't be added/, "temperatures can't be compounded");
qerr("8 L/100km 2 mpg", /can't be added/, "fuel economy can't be compounded");
qerr("1 cup 50 g to ml", /volume and a weight/, "cooking volume + weight can't be added");

console.log(`units: ${n - fails}/${n} passed`);
if (fails) process.exit(1);
