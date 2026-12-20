// Unit tests for the Currency Converter pure logic: ECB XML parsing, cross rates, rounding, number
// parsing, the expression calculator, on-date lookup, cache age and history sampling.
// Run: node scripts/unit/currency.test.ts
import * as C from "../../src/lib/currency.ts";

let fails = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { fails++; console.log("FAIL", m); } };
const eq = (a: unknown, b: unknown, m: string) => ok(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const near = (a: number | null | undefined, b: number, m: string, eps = 1e-9) => ok(a != null && Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${m}: got ${a}, want ${b}`);
const throws = (f: () => unknown, re: RegExp, m: string) => {
  try { f(); ok(false, `${m}: did not throw`); } catch (e) { ok(e instanceof C.CalcError && re.test((e as Error).message), `${m}: ${(e as Error).message}`); }
};

// ---------- ECB XML ----------
const DAILY = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
	<gesmes:subject>Reference rates</gesmes:subject>
	<gesmes:Sender>
		<gesmes:name>European Central Bank</gesmes:name>
	</gesmes:Sender>
	<Cube>
		<Cube time='2026-12-18'>
			<Cube currency='USD' rate='1.0512'/>
			<Cube currency='JPY' rate='161.27'/>
			<Cube currency='GBP' rate='0.83915'/>
			<Cube currency='CHF' rate='0.9318'/>
			<Cube currency='IDR' rate='17012.44'/>
		</Cube>
	</Cube>
</gesmes:Envelope>`;
const daily = C.parseEcbXml(DAILY);
eq(daily.length, 1, "daily: one day");
eq(daily[0].date, "2026-12-18", "daily: date");
eq(daily[0].rates, { USD: 1.0512, JPY: 161.27, GBP: 0.83915, CHF: 0.9318, IDR: 17012.44 }, "daily: rates");
eq(C.currenciesOf(daily[0]), ["CHF", "EUR", "GBP", "IDR", "JPY", "USD"], "currenciesOf includes EUR");

// History: newest first like the ECB file, double quotes, an old currency, an empty day, and a bad rate.
const HIST = `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope><Cube>
<Cube time="2026-01-02"><Cube currency="USD" rate="1.30"/><Cube currency="GBP" rate="0.80"/></Cube>
<Cube time="2025-12-31"><Cube currency="USD" rate="1.29"/><Cube currency="GBP" rate="0.81"/></Cube>
<Cube time="2025-12-30"><Cube currency="USD" rate="1.28"/><Cube currency="GBP" rate="0.82"/></Cube>
<Cube time="2025-12-29"><Cube currency="USD" rate="1.27"/><Cube currency="GBP" rate="0.83"/></Cube>
<Cube time="2025-12-24"><Cube currency="USD" rate="1.26"/><Cube currency="GBP" rate="0.84"/><Cube currency="HRK" rate="7.5"/></Cube>
<Cube time="2025-12-23"><Cube currency="USD" rate="1.25"/><Cube currency="GBP" rate="N/A"/></Cube>
<Cube time="2025-12-20"></Cube>
<Cube time="2025-12-22"><Cube rate="1.24" currency="usd"/></Cube>
</Cube></gesmes:Envelope>`;
const hist = C.parseEcbXml(HIST);
eq(hist.map((d) => d.date), ["2025-12-22", "2025-12-23", "2025-12-24", "2025-12-29", "2025-12-30", "2025-12-31", "2026-01-02"], "hist: ascending, empty day dropped");
eq(hist[0].rates, { USD: 1.24 }, "hist: attribute order and lowercase code");
eq(hist[1].rates, { USD: 1.25 }, "hist: non-numeric rate skipped");
eq(hist[2].rates.HRK, 7.5, "hist: old currency kept");
eq(C.parseEcbXml("<html>error</html>"), [], "non-ECB body → no days");

const merged = C.mergeDays(hist, [{ date: "2026-01-02", rates: { USD: 9 } }, { date: "2026-01-05", rates: { USD: 1.31 } }]);
eq(merged.length, 8, "mergeDays: union");
eq(merged[6].rates, { USD: 9 }, "mergeDays: later list wins");
eq(merged[7].date, "2026-01-05", "mergeDays: sorted");

// ---------- cross rates & rounding ----------
const day: C.RateDay = { date: "2026-12-18", rates: { USD: 1.25, GBP: 0.8, JPY: 160, CHF: 0.95 } };
near(C.crossRate(day, "EUR", "USD"), 1.25, "EUR→USD");
near(C.crossRate(day, "USD", "EUR"), 0.8, "USD→EUR");
near(C.crossRate(day, "USD", "GBP"), 0.64, "USD→GBP via EUR");
near(C.crossRate(day, "GBP", "JPY"), 200, "GBP→JPY via EUR");
near(C.crossRate(day, "CHF", "CHF"), 1, "same currency");
eq(C.crossRate(day, "USD", "XYZ"), null, "missing rate → null");
near(C.convert(100, day, "USD", "GBP"), 64, "convert 100 USD → GBP");
near(C.convert(1, daily[0], "JPY", "USD")! * C.convert(1, daily[0], "USD", "JPY")!, 1, "round trip is identity");

eq(C.roundTo(1.005, 2), 1.01, "roundTo 1.005");
eq(C.roundTo(2.675, 2), 2.68, "roundTo 2.675");
eq(C.roundTo(-1.005, 2), -1.01, "roundTo negative half away from zero");
eq(C.roundTo(1234.5, 0), 1235, "roundTo 0 digits");
eq(C.minorDigits("USD"), 2, "USD minor digits");
eq(C.minorDigits("JPY"), 0, "JPY minor digits");
eq(C.roundMoney(1234.567, "JPY"), 1235, "roundMoney JPY");
eq(C.roundMoney(1234.565, "USD"), 1234.57, "roundMoney USD");
eq(C.roundMoney(0.000123456, "USD"), 0.0001235, "roundMoney tiny → 4 significant");
eq(C.formatAmount(1234.5, "USD", "en-US"), "1,234.50", "formatAmount USD");
eq(C.formatAmount(1234.5, "JPY", "en-US"), "1,235", "formatAmount JPY");
eq(C.formatAmount(1234.5, "EUR", "de-DE"), "1.234,50", "formatAmount de");
eq(C.formatAmount(0.0005678, "EUR", "en-US"), "0.0005678", "formatAmount tiny");
eq(C.formatRate(161.27, "en-US"), "161.27", "formatRate");

// ---------- locale → currency ----------
eq(C.currencyForLocale("en-US"), "USD", "en-US");
eq(C.currencyForLocale("en-GB"), "GBP", "en-GB");
eq(C.currencyForLocale("de-DE"), "EUR", "de-DE");
eq(C.currencyForLocale("de-CH"), "CHF", "de-CH");
eq(C.currencyForLocale("en"), "USD", "en → likely US");
eq(C.currencyForLocale("ja"), "JPY", "ja → JP");
eq(C.currencyForLocale("bg-BG"), "EUR", "Bulgaria uses the euro");
eq(C.currencyForLocale(""), null, "empty");
eq(C.currencyForLocale("not a locale!"), null, "invalid");

// ---------- number parsing ----------
const pn: [string, boolean, number | null][] = [
  ["1234.5", false, 1234.5], ["1,234.56", false, 1234.56], ["1.234,56", false, 1234.56], ["19,99", false, 19.99],
  ["1,234", false, 1234], ["1.234", false, 1.234], ["1,234", true, 1.234], ["1.234", true, 1234],
  ["0,125", false, 0.125], ["1,234,567", false, 1234567], ["1.234.567", true, 1234567], ["1'234.50", false, 1234.5],
  ["1 234,50", true, 1234.5], [".5", false, 0.5], [",5", true, 0.5], ["12,34,567", false, null], ["1.2.3,4", false, null],
  ["abc", false, null], ["", false, null], ["1,23.4", false, null],
];
for (const [s, dc, want] of pn) eq(C.parseNumber(s, dc), want, `parseNumber ${JSON.stringify(s)} dc=${dc}`);

// ---------- calculator ----------
const opts = { day, defaultCurrency: "EUR" };
const calc = (s: string, o: Partial<C.CalcOptions> = {}) => C.evaluate(s, { ...opts, ...o });
const r1 = calc("120 USD + 45 EUR in GBP");
near(r1.value, 112.8, "120 USD + 45 EUR in GBP");
eq(r1.currency, "GBP", "…currency");
eq(r1.used, ["USD", "EUR", "GBP"], "…used currencies");
near(calc("19.99 × 3 USD to EUR").value, 47.976, "19.99 × 3 USD to EUR");
near(calc("19.99 * 3 USD").value, 59.97, "19.99 * 3 USD");
eq(calc("19.99 x 3 USD").currency, "USD", "x as multiply keeps currency");
near(calc("19.99x3 usd").value, 59.97, "attached x and lowercase code");
const vat = calc("€100 + 19 % VAT");
near(vat.value, 119, "€100 + 19 % VAT");
eq(vat.currency, "EUR", "…stays EUR");
near(calc("100 EUR - 10%").value, 90, "- 10%");
near(calc("100 EUR + 19 % VAT - 10 % discount").value, 107.1, "chained percentages");
near(calc("200 USD * 15%").value, 30, "× percentage");
near(calc("10%").value, 0.1, "bare percentage is a fraction");
near(calc("(10 + 5) USD in EUR").value, 12, "parenthesised amount with currency");
near(calc("2 × (4,50 € + 0,50 €)").value, 10, "decimal comma inside parentheses");
const mix = calc("$10 + £8");
near(mix.value, 22.5, "$10 + £8 in left currency");
eq(mix.currency, "USD", "…USD");
near(calc("¥1600 in EUR").value, 10, "¥ = JPY");
near(calc("19,99 € x 2").value, 39.98, "decimal comma + suffix symbol");
near(calc("1.234,50 EUR in USD", { decimalComma: true }).value, 1543.125, "German number");
near(calc("100 in USD").value, 125, "plain number uses default currency with target");
const plain = calc("2 + 3 * 4");
near(plain.value, 14, "precedence");
eq(plain.currency, null, "no currency → plain number");
near(calc("-5 USD + 10 USD").value, 5, "unary minus");
near(calc("50 USD / 2").value, 25, "money / number");
const ratio = calc("50 USD / 25 EUR");
near(ratio.value, 1.6, "money / money → ratio");
eq(ratio.currency, null, "…plain");
near(calc("100 + 20 USD").value, 120, "plain + money adopts currency");
near(calc("5 dollars → euros").value, 4, "names and arrow");
near(calc("USD 100 = CHF").value, 76, "prefix code and '='");
near(calc("100 USD -> GBP").value, 64, "-> keyword");
near(calc("C$ 10 + A$ 5", { day: { date: "2026-12-18", rates: { CAD: 1.5, AUD: 1.6 } } }).value, 10 + 5 * 1.5 / 1.6, "C$ = CAD, A$ = AUD (not USD)");

throws(() => calc(""), /Type an amount/, "empty");
throws(() => calc("100 XYZ"), /Unknown currency "XYZ"/, "unknown code");
throws(() => calc("100 USD in"), /Which currency/, "missing target");
throws(() => calc("100 USD in XYZ"), /Unknown currency "XYZ"/, "unknown target");
throws(() => calc("(100 USD"), /Missing "\)"/, "unclosed paren");
throws(() => calc("100 USD)"), /Unmatched "\)"/, "extra paren");
throws(() => calc("10 USD * 2 EUR"), /multiply two amounts/, "money × money");
throws(() => calc("5 / 0"), /Division by zero/, "division by zero");
throws(() => calc("5 / 2 USD"), /divide a number by an amount/, "number / money");
throws(() => calc("10 GBP USD"), /Two currencies/, "two currencies");
throws(() => calc("100 USD %"), /percentage can't have a currency/, "percent of money");
throws(() => calc("₽100"), /no RUB rate/, "symbol without ECB rate");
throws(() => calc("hello"), /Didn't understand "hello"/, "word");
throws(() => calc("100 +"), /ends too early/, "dangling operator");
throws(() => calc("1,2,3 USD"), /Can't read the number/, "bad number");
throws(() => calc("100 USD # 4"), /Unexpected "#"/, "bad character");

// ---------- on-date lookup ----------
const at = (d: string) => C.dayOnOrBefore(hist, d)?.date ?? null;
eq(at("2025-12-24"), "2025-12-24", "exact date");
eq(at("2025-12-25"), "2025-12-24", "Christmas → 24 Dec");
eq(at("2025-12-27"), "2025-12-24", "Saturday after holidays → 24 Dec");
eq(at("2025-12-28"), "2025-12-24", "Sunday → 24 Dec");
eq(at("2026-01-01"), "2025-12-31", "New Year → 31 Dec");
eq(at("2026-01-04"), "2026-01-02", "weekend → Friday");
eq(at("2030-01-01"), "2026-01-02", "future → latest");
eq(at("2025-12-21"), null, "before first → null");
ok(C.onDateNote("2025-12-27", C.dayOnOrBefore(hist, "2025-12-27"), "2025-12-22", "en-GB").includes("using Wed, 24 Dec 2025"), "onDateNote names the used date");
ok(C.onDateNote("2025-12-24", C.dayOnOrBefore(hist, "2025-12-24"), "2025-12-22", "en-GB").startsWith("Using ECB rates of"), "onDateNote exact");
ok(C.onDateNote("2025-01-01", null, "2025-12-22", "en-GB").includes("No ECB rates before 22 Dec 2025"), "onDateNote before history");
eq(C.isIsoDate("2025-02-29"), false, "isIsoDate rejects invalid day");
eq(C.isIsoDate("2024-02-29"), true, "isIsoDate leap day");
eq(C.kindForDate("2026-12-01", "2026-12-18"), "hist90", "recent date → 90-day file");
eq(C.kindForDate("2026-06-01", "2026-12-18"), "hist", "old date → full history");

// ---------- cache age ----------
const now = Date.UTC(2026, 11, 20, 12);
eq(C.isStale(null, now), true, "no cache is stale");
eq(C.isStale(now - 11 * C.HOUR, now), false, "11 h old is fresh");
eq(C.isStale(now - 12 * C.HOUR, now), true, "12 h old is stale");
eq(C.isStale(now - 13 * C.HOUR, now), true, "13 h old is stale");
eq(C.isStale(now + C.HOUR, now), true, "fetched in the future (clock change) is stale");
eq(C.isStale(now + 60_000, now), false, "small clock skew tolerated");
eq(C.needsFullHistory(null, "2026-09-20"), true, "no full history");
eq(C.needsFullHistory("2026-09-01", "2026-09-20"), true, "gap before 90-day file");
eq(C.needsFullHistory("2026-09-25", "2026-09-20"), true, "too little overlap");
eq(C.needsFullHistory("2026-12-18", "2026-09-20"), false, "overlaps");
eq(C.needsFullHistory("2026-08-01", null), false, "nothing newer to compare with");

// ---------- history series & chart ----------
eq(C.addMonths("2026-03-31", -1), "2026-02-28", "addMonths clamps");
eq(C.rangeStart("2026-12-18", "1Y"), "2025-12-18", "1Y start");
eq(C.rangeStart("2026-12-18", "5Y"), "2021-12-18", "5Y start");
const ser = C.pairSeries(hist, "USD", "GBP", "2025-12-23", "2025-12-31");
eq(ser.map((p) => p.date), ["2025-12-24", "2025-12-29", "2025-12-30", "2025-12-31"], "pairSeries skips days missing a currency and stays in range");
near(ser[0].v, 0.84 / 1.26, "pairSeries value");
const many: C.Point[] = Array.from({ length: 1000 }, (_, i) => ({ date: C.addDays("2020-01-01", i), v: i === 500 ? 99 : i === 700 ? -5 : Math.sin(i / 50) }));
const s = C.samplePoints(many, 100);
ok(s.length <= 202, `samplePoints bounded (${s.length})`);
ok(s.some((p) => p.v === 99) && s.some((p) => p.v === -5), "samplePoints keeps extremes");
eq([s[0].date, s[s.length - 1].date], [many[0].date, many[999].date], "samplePoints keeps ends");
ok(s.every((p, i) => i === 0 || p.date > s[i - 1].date), "samplePoints ordered");
eq(C.niceTicks(1.0512, 1.0987, 5), [1.04, 1.06, 1.08, 1.1], "niceTicks");
eq(C.niceTicks(0, 100, 5), [0, 25, 50, 75, 100], "niceTicks 0-100");
const st = C.seriesStats(ser)!;
near(st.changePct, ((0.81 / 1.29) / (0.84 / 1.26) - 1) * 100, "seriesStats change %");
const chart = C.buildChart(ser, { w: 600, h: 200, left: 40, right: 10, top: 10, bottom: 20 })!;
ok(chart.line.startsWith("M40.0,") && chart.area.endsWith("Z"), "buildChart paths");
eq(chart.xs[chart.xs.length - 1], 590, "buildChart last x at right edge");
ok(chart.ys.every((y) => y >= 10 && y <= 180), "buildChart y inside box");
eq(C.buildChart(ser.slice(0, 1), { w: 600, h: 200, left: 40, right: 10, top: 10, bottom: 20 }), null, "buildChart needs 2 points");

console.log(`${n - fails}/${n} passed`);
if (fails) process.exit(1);
