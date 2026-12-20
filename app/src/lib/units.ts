// Unit Converter: unit tables, conversion maths and the natural-language query parser.
//
// Input conventions (also shown in the tool's "How input is read" help):
// - Unit symbols are matched case-sensitively first, so "m" = metre, "mm" = millimetre, "mW" = milliwatt,
//   "MW" = megawatt, "nm" = nanometre, "NM" = nautical mile, "Cal" = kilocalorie, "cal" = calorie.
//   If the exact spelling is unknown, the all-lowercase spelling is tried, then a case-insensitive match;
//   when that leaves two different units ("mw"), the parser asks for the right capitals instead of guessing.
// - Data size: capital B = bytes, small b = bits ("MB" megabyte, "Mb" megabit). All-lowercase "kb", "mb",
//   "gb", "tb", "kib", "mib", … are read as BYTES (that's what people mean when they type them).
//   kB/KB/MB/GB… are decimal (1000); KiB/MiB/GiB… are binary (1024). Rates ending in "ps" ("Mbps", "mbps",
//   "kbps") are always bits per second (network convention); "MB/s"/"mb/s"/"MBps" are bytes per second.
// - "mpg" alone is US mpg; "ton" alone is the US short ton; "cup"/"tbsp"/"tsp"/"fl oz"/"pint"/"gallon" alone
//   are US units. "c" is not a cup (it would clash with Celsius) and "m" is not a minute.
// - Numbers: dot or comma decimal ("1.5" = "1,5"). A comma is the decimal mark unless the number also has a
//   dot ("1,234.5") or several 3-digit comma groups ("1,000,000"). Fractions "1/2", "1 1/2", "½", and
//   exponents "1e6" work; 5'11" means 5 ft 11 in.
// - Compound amounts are added up: "5 ft 11 in", "1 h 30 min", "1 lb 4 oz" (not for temperature/fuel economy).
// - Typography accepts "at 300 dpi" and "base 18px" inside the query.

export interface Ctx {
  /** Pixels per inch for typography (CSS reference pixel: 96). */
  dpi: number;
  /** Base (root) font size in px for em/rem. */
  fontPx: number;
  /** Ingredient id used to convert cooking volume ↔ weight. */
  ingredient?: string;
}
export const DEFAULT_CTX: Ctx = { dpi: 96, fontPx: 16 };

export interface Unit {
  id: string;
  name: string;
  symbol: string;
  aliases: string[];
  /** Sub-heading in the "all units" view. */
  group?: string;
  /** Base units per 1 of this unit (linear units). */
  factor?: number | ((c: Ctx) => number);
  /** Non-linear units (temperature, fuel economy). */
  toBase?: (v: number) => number;
  fromBase?: (b: number) => number;
  /** Cooking: weight units (base gram) as opposed to volume units (base millilitre). */
  mass?: boolean;
  /** Plural used in messages when it isn't regular. */
  plural?: string;
  note?: string;
}

export interface Category {
  id: string;
  name: string;
  units: Unit[];
  from: string;
  to: string;
  /** false: values can't be summed ("5 ft 11 in" style), e.g. temperature and fuel economy. */
  additive: boolean;
  note?: string;
}

export interface Ingredient {
  id: string;
  name: string;
  /** Grams per US cup (236.59 mL), from common baking references. */
  gPerCup: number;
  aliases: string[];
}

// ---------- unit tables ----------

const US_CUP_ML = 236.5882365;
const US_FLOZ_ML = 29.5735295625;
const IMP_FLOZ_ML = 28.4130625;
const IMP_GAL_L = 4.54609;
const US_GAL_L = 3.785411784;
const MILE_KM = 1.609344;

type Extra = Partial<Omit<Unit, "id" | "name" | "symbol" | "aliases">>;
const u = (id: string, name: string, symbol: string, factor: Unit["factor"], aliases: string[] = [], extra: Extra = {}): Unit => ({ id, name, symbol, factor, aliases, ...extra });
const g = (group: string, units: Unit[]) => units.map((x) => ({ ...x, group: x.group ?? group }));

// Shared between Length/Typography, Volume/Cooking and Mass/Cooking.
const ML = u("ml", "millilitre", "mL", 1, ["ml", "mL", "cm³", "cc", "ccm"]);
const L = u("l", "litre", "L", 1000, ["l", "L", "ltr", "lt"]);
const TSP_US = u("tsp_us", "US teaspoon", "tsp", US_FLOZ_ML / 6, ["tsp", "tsps", "teaspoon", "teaspoons", "tsp (US)", "US tsp"]);
const TBSP_US = u("tbsp_us", "US tablespoon", "tbsp", US_FLOZ_ML / 2, ["tbsp", "tbsps", "tbs", "tbl", "tablespoon", "tablespoons", "tbsp (US)", "US tbsp"]);
const FLOZ_US = u("floz_us", "US fluid ounce", "fl oz", US_FLOZ_ML, ["fl oz", "fl. oz", "fl. oz.", "floz", "fluid ounce", "fluid ounces", "fl oz (US)", "US fl oz"]);
const CUP_US = u("cup_us", "US cup", "cup", US_CUP_ML, ["cup", "cups", "cup (US)", "US cup", "US cups"]);
const FLOZ_IMP = u("floz_imp", "imperial fluid ounce", "fl oz (imp)", IMP_FLOZ_ML, ["fl oz (UK)", "fl oz (imp)", "UK fl oz", "imp fl oz", "imperial fl oz"]);
const GRAM = u("g", "gram", "g", 1, ["g", "gr.", "gm", "gms", "grams", "gramme", "grammes"]);
const KG = u("kg", "kilogram", "kg", 1000, ["kg", "kgs", "kilo", "kilos", "kilogramme"]);
const OZ = u("oz", "ounce", "oz", 28.349523125, ["oz", "ozs"]);
const LB = u("lb", "pound", "lb", 453.59237, ["lb", "lbs", "#"]);

export const UNIT_CATS: Category[] = [
  {
    id: "length", name: "Length", from: "m", to: "ft", additive: true,
    units: [
      ...g("Metric", [
        u("nm", "nanometre", "nm", 1e-9, ["nm"]),
        u("um", "micrometre", "µm", 1e-6, ["µm", "um", "micron", "microns"]),
        u("mm", "millimetre", "mm", 1e-3, ["mm"]),
        u("cm", "centimetre", "cm", 0.01, ["cm"]),
        u("dm", "decimetre", "dm", 0.1, ["dm"]),
        u("m", "metre", "m", 1, ["m"]),
        u("km", "kilometre", "km", 1000, ["km", "klick"]),
      ]),
      ...g("Imperial / US", [
        u("thou", "thou", "thou", 0.0000254, ["thou", "mil", "mils"], { plural: "thou" }),
        u("in", "inch", "in", 0.0254, ["in", "in.", "inches", '"', "″"]),
        u("ft", "foot", "ft", 0.3048, ["ft", "ft.", "feet", "'", "′"], { plural: "feet" }),
        u("yd", "yard", "yd", 0.9144, ["yd", "yds"]),
        u("mi", "mile", "mi", 1609.344, ["mi"]),
      ]),
      ...g("Nautical & astronomical", [
        u("nmi", "nautical mile", "nmi", 1852, ["nmi", "NM", "nautical mile"]),
        u("au", "astronomical unit", "au", 149597870700, ["au", "AU"]),
        u("ly", "light-year", "ly", 9460730472580800, ["ly", "light year", "light years", "lightyear", "lightyears"]),
      ]),
    ],
  },
  {
    id: "area", name: "Area", from: "m2", to: "ft2", additive: true,
    units: [
      ...g("Metric", [
        u("mm2", "square millimetre", "mm²", 1e-6, ["mm²", "sq mm", "sqmm"]),
        u("cm2", "square centimetre", "cm²", 1e-4, ["cm²", "sq cm", "sqcm"]),
        u("m2", "square metre", "m²", 1, ["m²", "sq m", "sqm"]),
        u("ha", "hectare", "ha", 1e4, ["ha"]),
        u("km2", "square kilometre", "km²", 1e6, ["km²", "sq km", "sqkm"]),
      ]),
      ...g("Imperial / US", [
        u("in2", "square inch", "in²", 0.00064516, ["in²", "sq in", "sqin", "square inches"]),
        u("ft2", "square foot", "ft²", 0.09290304, ["ft²", "sq ft", "sqft", "square feet"], { plural: "square feet" }),
        u("yd2", "square yard", "yd²", 0.83612736, ["yd²", "sq yd", "sqyd"]),
        u("acre", "acre", "ac", 4046.8564224, ["ac", "acres"]),
        u("mi2", "square mile", "mi²", 2589988.110336, ["mi²", "sq mi", "sqmi"]),
      ]),
    ],
  },
  {
    id: "volume", name: "Volume", from: "l", to: "gal_us", additive: true,
    units: [
      ...g("Metric", [
        ML,
        u("cl", "centilitre", "cL", 10, ["cl", "cL"]),
        u("dl", "decilitre", "dL", 100, ["dl", "dL"]),
        L,
        u("m3", "cubic metre", "m³", 1e6, ["m³", "cu m", "cbm"]),
      ]),
      ...g("US", [
        TSP_US, TBSP_US, FLOZ_US, CUP_US,
        u("pint_us", "US pint", "pt", 473.176473, ["pt", "pint", "pints", "pt (US)", "US pint", "US pints"]),
        u("quart_us", "US quart", "qt", 946.352946, ["qt", "quart", "quarts", "qt (US)", "US quart", "US quarts"]),
        u("gal_us", "US gallon", "gal", US_GAL_L * 1000, ["gal", "gallon", "gallons", "gal (US)", "US gal", "US gallon", "US gallons"]),
        u("in3", "cubic inch", "in³", 16.387064, ["in³", "cu in", "cubic inches"]),
        u("ft3", "cubic foot", "ft³", 28316.846592, ["ft³", "cu ft", "cubic feet"], { plural: "cubic feet" }),
        u("bbl", "oil barrel", "bbl", 158987.294928, ["bbl", "barrel", "barrels"]),
      ]),
      ...g("Imperial (UK)", [
        FLOZ_IMP,
        u("pint_imp", "imperial pint", "pt (imp)", 568.26125, ["pt (UK)", "pt (imp)", "UK pint", "UK pints", "imperial pints", "imp pint"]),
        u("quart_imp", "imperial quart", "qt (imp)", 1136.5225, ["qt (UK)", "qt (imp)", "UK quart", "imp quart"]),
        u("gal_imp", "imperial gallon", "gal (imp)", IMP_GAL_L * 1000, ["gal (UK)", "gal (imp)", "UK gal", "UK gallon", "UK gallons", "imp gal", "imperial gallons"]),
      ]),
    ],
  },
  {
    id: "mass", name: "Mass", from: "kg", to: "lb", additive: true,
    units: [
      ...g("Metric", [
        u("ug", "microgram", "µg", 1e-6, ["µg", "ug", "mcg"]),
        u("mg", "milligram", "mg", 1e-3, ["mg"]),
        GRAM, KG,
        u("t", "tonne", "t", 1e6, ["t", "metric ton", "metric tons", "tonnes"]),
      ]),
      ...g("Imperial / US", [
        u("gr", "grain", "gr", 0.06479891, ["gr", "grains"]),
        OZ, LB,
        u("st", "stone", "st", 6350.29318, ["st", "stones"], { plural: "stone" }),
        u("ton_us", "US short ton", "ton", 907184.74, ["ton", "tons", "short ton", "short tons", "US ton", "US tons"]),
        u("ton_uk", "UK long ton", "long ton", 1016046.9088, ["long ton", "long tons", "UK ton", "UK tons", "imperial ton"]),
      ]),
      ...g("Other", [
        u("ozt", "troy ounce", "oz t", 31.1034768, ["oz t", "ozt", "troy oz", "troy ounces"]),
        u("ct", "carat", "ct", 0.2, ["ct", "carats"]),
      ]),
    ],
  },
  {
    id: "temperature", name: "Temperature", from: "c", to: "f", additive: false,
    note: "Converts readings (350 °F = 176.67 °C), not temperature differences.",
    units: [
      u("c", "degree Celsius", "°C", undefined, ["°C", "C", "degC", "deg C", "degree C", "degrees C", "celsius", "centigrade", "degrees celsius"], { toBase: (v) => v + 273.15, fromBase: (b) => b - 273.15, plural: "degrees Celsius" }),
      u("f", "degree Fahrenheit", "°F", undefined, ["°F", "F", "degF", "deg F", "degree F", "degrees F", "fahrenheit", "degrees fahrenheit"], { toBase: (v) => ((v + 459.67) * 5) / 9, fromBase: (b) => (b * 9) / 5 - 459.67, plural: "degrees Fahrenheit" }),
      u("k", "kelvin", "K", undefined, ["K", "kelvins", "degK"], { toBase: (v) => v, fromBase: (b) => b }),
      u("r", "degree Rankine", "°R", undefined, ["°R", "R", "degR", "rankine", "degrees rankine"], { toBase: (v) => (v * 5) / 9, fromBase: (b) => (b * 9) / 5, plural: "degrees Rankine" }),
    ],
  },
  {
    id: "speed", name: "Speed", from: "kmh", to: "mph", additive: true,
    units: [
      u("ms", "metre per second", "m/s", 1, ["m/s", "mps", "m/sec"]),
      u("kmh", "kilometre per hour", "km/h", 1 / 3.6, ["km/h", "kph", "kmh", "km/hr", "km/hour", "kmph", "kilometres an hour", "kilometers an hour"]),
      u("kms", "kilometre per second", "km/s", 1000, ["km/s", "km/sec"]),
      u("mph", "mile per hour", "mph", 0.44704, ["mph", "mi/h", "mi/hr", "miles an hour"]),
      u("fts", "foot per second", "ft/s", 0.3048, ["ft/s", "fps", "ft/sec"], { plural: "feet per second" }),
      u("kn", "knot", "kn", 1852 / 3600, ["kn", "kt", "kts", "knots"]),
      u("mach", "Mach (sea level, 15 °C)", "Mach", 340.29, ["mach", "Ma"], { plural: "Mach", note: "≈ speed of sound at sea level, 15 °C" }),
    ],
  },
  {
    id: "time", name: "Time", from: "h", to: "min", additive: true,
    units: [
      u("ns", "nanosecond", "ns", 1e-9, ["ns", "nsec"]),
      u("us", "microsecond", "µs", 1e-6, ["µs", "us", "usec"]),
      u("msec", "millisecond", "ms", 1e-3, ["ms", "msec", "millis"]),
      u("s", "second", "s", 1, ["s", "sec", "secs"]),
      u("min", "minute", "min", 60, ["min", "mins"]),
      u("h", "hour", "h", 3600, ["h", "hr", "hrs"]),
      u("d", "day", "d", 86400, ["d", "days"]),
      u("wk", "week", "wk", 604800, ["wk", "wks", "weeks"]),
      u("mo", "month (average)", "mo", 2629746, ["mo", "month", "months", "mos"], { plural: "months", note: "1/12 of a Gregorian year (30.44 days)" }),
      u("yr", "year (average)", "yr", 31556952, ["yr", "yrs", "year", "years", "y"], { plural: "years", note: "Gregorian year: 365.2425 days" }),
      u("decade", "decade", "decade", 315569520, ["decades"]),
      u("century", "century", "century", 3155695200, ["centuries"]),
    ],
  },
  {
    id: "data", name: "Data size", from: "gb", to: "gib", additive: true,
    note: "kB, MB, GB… use 1000; KiB, MiB, GiB… use 1024 (Windows Explorer labels those as “KB, MB, GB”). Capital B = bytes, small b = bits; all-lowercase “mb”, “gb” are read as bytes.",
    units: [
      ...g("Bytes, decimal (SI: 1 kB = 1000 B)", [
        u("b8", "byte", "B", 1, ["B", "byte", "bytes"]),
        u("kb", "kilobyte", "kB", 1e3, ["kB", "KB", "kb", "kbyte"]),
        u("mb", "megabyte", "MB", 1e6, ["MB", "mb", "mbyte"]),
        u("gb", "gigabyte", "GB", 1e9, ["GB", "gb", "gbyte"]),
        u("tb", "terabyte", "TB", 1e12, ["TB", "tb"]),
        u("pb", "petabyte", "PB", 1e15, ["PB", "pb"]),
        u("eb", "exabyte", "EB", 1e18, ["EB", "eb"]),
      ]),
      ...g("Bytes, binary (IEC: 1 KiB = 1024 B)", [
        u("kib", "kibibyte", "KiB", 1024, ["KiB", "kib", "KIB"]),
        u("mib", "mebibyte", "MiB", 1024 ** 2, ["MiB", "mib", "MIB"]),
        u("gib", "gibibyte", "GiB", 1024 ** 3, ["GiB", "gib", "GIB"]),
        u("tib", "tebibyte", "TiB", 1024 ** 4, ["TiB", "tib", "TIB"]),
        u("pib", "pebibyte", "PiB", 1024 ** 5, ["PiB", "pib", "PIB"]),
        u("eib", "exbibyte", "EiB", 1024 ** 6, ["EiB", "eib", "EIB"]),
      ]),
      ...g("Bits, decimal (1 kbit = 1000 bit)", [
        u("bit", "bit", "bit", 1 / 8, ["bit", "b", "bits"]),
        u("kbit", "kilobit", "kbit", 1e3 / 8, ["kbit", "Kbit", "Kb", "kbits"]),
        u("mbit", "megabit", "Mbit", 1e6 / 8, ["Mbit", "Mb", "mbit", "Mbits"]),
        u("gbit", "gigabit", "Gbit", 1e9 / 8, ["Gbit", "Gb", "gbit", "Gbits"]),
        u("tbit", "terabit", "Tbit", 1e12 / 8, ["Tbit", "Tb", "tbit"]),
      ]),
      ...g("Bits, binary (1 Kibit = 1024 bit)", [
        u("kibit", "kibibit", "Kibit", 1024 / 8, ["Kibit", "Kib", "kibit"]),
        u("mibit", "mebibit", "Mibit", 1024 ** 2 / 8, ["Mibit", "Mib", "mibit"]),
        u("gibit", "gibibit", "Gibit", 1024 ** 3 / 8, ["Gibit", "Gib", "gibit"]),
      ]),
    ],
  },
  {
    id: "datarate", name: "Data rate", from: "mbps", to: "mbs", additive: true,
    note: "“…ps” (Mbps, kbps) is always bits per second; “MB/s” is bytes per second.",
    units: [
      ...g("Bits per second", [
        u("bps", "bit per second", "bit/s", 1, ["bit/s", "bps", "b/s"]),
        u("kbps", "kilobit per second", "kbit/s", 1e3, ["kbit/s", "kbps", "Kbps", "Kb/s", "kbit/sec"]),
        u("mbps", "megabit per second", "Mbit/s", 1e6, ["Mbit/s", "Mbps", "mbps", "Mb/s", "MBit/s"]),
        u("gbps", "gigabit per second", "Gbit/s", 1e9, ["Gbit/s", "Gbps", "gbps", "Gb/s"]),
        u("tbps", "terabit per second", "Tbit/s", 1e12, ["Tbit/s", "Tbps", "tbps", "Tb/s"]),
      ]),
      ...g("Bytes per second, decimal", [
        u("bs", "byte per second", "B/s", 8, ["B/s", "Bps", "byte/s"]),
        u("kbs", "kilobyte per second", "kB/s", 8e3, ["kB/s", "KB/s", "kb/s", "kBps", "KBps"]),
        u("mbs", "megabyte per second", "MB/s", 8e6, ["MB/s", "mb/s", "MBps"]),
        u("gbs", "gigabyte per second", "GB/s", 8e9, ["GB/s", "gb/s", "GBps"]),
        u("tbs", "terabyte per second", "TB/s", 8e12, ["TB/s", "tb/s", "TBps"]),
      ]),
      ...g("Bytes per second, binary", [
        u("kibs", "kibibyte per second", "KiB/s", 8 * 1024, ["KiB/s", "kib/s"]),
        u("mibs", "mebibyte per second", "MiB/s", 8 * 1024 ** 2, ["MiB/s", "mib/s"]),
        u("gibs", "gibibyte per second", "GiB/s", 8 * 1024 ** 3, ["GiB/s", "gib/s"]),
      ]),
    ],
  },
  {
    id: "energy", name: "Energy", from: "kwh", to: "mj", additive: true,
    units: [
      ...g("SI", [
        u("j", "joule", "J", 1, ["J"]),
        u("kj", "kilojoule", "kJ", 1e3, ["kJ"]),
        u("mj", "megajoule", "MJ", 1e6, ["MJ"]),
        u("gj", "gigajoule", "GJ", 1e9, ["GJ"]),
        u("ev", "electronvolt", "eV", 1.602176634e-19, ["eV", "electron volt", "electron volts"]),
      ]),
      ...g("Electricity", [
        u("wh", "watt-hour", "Wh", 3600, ["Wh", "watt hour", "watt hours"]),
        u("kwh", "kilowatt-hour", "kWh", 3.6e6, ["kWh", "kilowatt hour", "kilowatt hours"]),
        u("mwh", "megawatt-hour", "MWh", 3.6e9, ["MWh", "megawatt hour", "megawatt hours"]),
      ]),
      ...g("Heat & food", [
        u("cal", "calorie", "cal", 4.184, ["cal", "cals"]),
        u("kcal", "kilocalorie (food Calorie)", "kcal", 4184, ["kcal", "Cal", "kilocalorie", "kilocalories", "food calorie", "food calories", "Calories"], { plural: "kilocalories" }),
        u("btu", "British thermal unit", "BTU", 1055.05585262, ["BTU", "btu", "Btu"]),
        u("therm", "US therm", "thm", 105480400, ["thm", "therm", "therms"]),
        u("ftlbf", "foot-pound", "ft·lbf", 1.3558179483314004, ["ft·lbf", "ft·lb", "ft-lb", "ft-lbs", "ft lb", "ft lbs", "ft-lbf", "foot pound", "foot pounds", "foot-pounds"], { plural: "foot-pounds" }),
      ]),
    ],
  },
  {
    id: "power", name: "Power", from: "kw", to: "hp", additive: true,
    units: [
      ...g("SI", [
        u("mw_milli", "milliwatt", "mW", 1e-3, ["mW"]),
        u("w", "watt", "W", 1, ["W"]),
        u("kw", "kilowatt", "kW", 1e3, ["kW"]),
        u("mw", "megawatt", "MW", 1e6, ["MW"]),
        u("gw", "gigawatt", "GW", 1e9, ["GW"]),
      ]),
      ...g("Other", [
        u("hp", "horsepower (mechanical)", "hp", 745.69987158227022, ["hp", "bhp", "horsepower", "HP"], { plural: "horsepower" }),
        u("ps", "metric horsepower", "PS", 735.49875, ["PS", "cv", "CV", "metric hp"], { plural: "metric horsepower" }),
        u("btuh", "BTU per hour", "BTU/h", 1055.05585262 / 3600, ["BTU/h", "btu/h", "BTU/hr", "btu/hr", "Btu/h"], { plural: "BTU per hour" }),
        u("kcalh", "kilocalorie per hour", "kcal/h", 4184 / 3600, ["kcal/h", "kcal/hr"]),
      ]),
    ],
  },
  {
    id: "pressure", name: "Pressure", from: "bar", to: "psi", additive: true,
    units: [
      ...g("SI & metric", [
        u("pa", "pascal", "Pa", 1, ["Pa"]),
        u("hpa", "hectopascal", "hPa", 100, ["hPa"]),
        u("kpa", "kilopascal", "kPa", 1e3, ["kPa"]),
        u("mpa", "megapascal", "MPa", 1e6, ["MPa"]),
        u("mbar", "millibar", "mbar", 100, ["mbar"]),
        u("bar", "bar", "bar", 1e5, ["bars"]),
        u("kgfcm2", "kilogram-force per cm²", "kgf/cm²", 98066.5, ["kgf/cm²", "kg/cm²"], { plural: "kilograms-force per cm²" }),
      ]),
      ...g("Other", [
        u("atm", "standard atmosphere", "atm", 101325, ["atm", "atmosphere", "atmospheres"]),
        u("psi", "pound per square inch", "psi", 6894.757293168361, ["psi", "lbf/in²", "lb/in²"], { plural: "pounds per square inch" }),
        u("mmhg", "millimetre of mercury", "mmHg", 133.322387415, ["mmHg", "mm Hg"], { plural: "millimetres of mercury" }),
        u("inhg", "inch of mercury", "inHg", 3386.388640341, ["inHg", "in Hg"], { plural: "inches of mercury" }),
        u("torr", "torr", "Torr", 101325 / 760, ["Torr", "torr"], { plural: "torr" }),
      ]),
    ],
  },
  {
    id: "fuel", name: "Fuel economy", from: "l100", to: "mpg_us", additive: false,
    note: "Litres per 100 km and miles/kilometres per volume are reciprocal: halving L/100 km doubles mpg.",
    units: [
      u("l100", "litres per 100 km", "L/100 km", undefined, ["L/100 km", "L/100km", "l/100 km", "l/100km", "l/100", "L/100", "liters per 100 km", "litres per 100km", "liters per 100km", "lp100km"], { toBase: (v) => v, fromBase: (b) => b, plural: "litres per 100 km" }),
      u("kml", "kilometres per litre", "km/L", undefined, ["km/L", "km/l", "kmpl", "kilometers per liter", "km per litre", "km per liter"], { toBase: (v) => 100 / v, fromBase: (b) => 100 / b, plural: "kilometres per litre" }),
      u("mpg_us", "miles per US gallon", "mpg (US)", undefined, ["mpg", "mpg (US)", "mpg US", "US mpg", "mpgus", "mpg(us)", "mi/gal", "miles per gallon", "miles per US gallon"], { toBase: (v) => (100 * US_GAL_L) / (MILE_KM * v), fromBase: (b) => (100 * US_GAL_L) / (MILE_KM * b), plural: "miles per US gallon" }),
      u("mpg_uk", "miles per imperial gallon", "mpg (UK)", undefined, ["mpg (UK)", "mpg UK", "UK mpg", "mpg (imp)", "mpg imp", "imperial mpg", "mpguk", "mpg(uk)", "miles per imperial gallon", "miles per UK gallon"], { toBase: (v) => (100 * IMP_GAL_L) / (MILE_KM * v), fromBase: (b) => (100 * IMP_GAL_L) / (MILE_KM * b), plural: "miles per imperial gallon" }),
    ],
  },
  {
    id: "angle", name: "Angle", from: "deg", to: "rad", additive: true,
    units: [
      u("deg", "degree", "°", 1, ["°", "deg", "degs"]),
      u("rad", "radian", "rad", 180 / Math.PI, ["rad", "rads"]),
      u("grad", "gradian", "gon", 0.9, ["gon", "grad", "grads", "gradians"]),
      u("arcmin", "arcminute", "arcmin", 1 / 60, ["arcmin", "arcminutes", "moa"]),
      u("arcsec", "arcsecond", "arcsec", 1 / 3600, ["arcsec", "arcseconds"]),
      u("turn", "turn", "turn", 360, ["turns", "rev", "revs", "revolution", "revolutions", "rotation", "rotations"]),
      u("mil", "mil (NATO)", "mil", 360 / 6400, ["NATO mil", "mils (NATO)"], { plural: "mils (NATO)" }),
    ],
  },
  {
    id: "frequency", name: "Frequency", from: "mhz", to: "khz", additive: true,
    units: [
      u("hz", "hertz", "Hz", 1, ["Hz", "hz", "cps"], { plural: "hertz" }),
      u("khz", "kilohertz", "kHz", 1e3, ["kHz"], { plural: "kilohertz" }),
      u("mhz", "megahertz", "MHz", 1e6, ["MHz"], { plural: "megahertz" }),
      u("ghz", "gigahertz", "GHz", 1e9, ["GHz"], { plural: "gigahertz" }),
      u("thz", "terahertz", "THz", 1e12, ["THz"], { plural: "terahertz" }),
      u("rpm", "revolution per minute", "rpm", 1 / 60, ["rpm", "RPM", "r/min", "rev/min"], { plural: "revolutions per minute" }),
      u("bpm", "beat per minute", "bpm", 1 / 60, ["bpm", "BPM"], { plural: "beats per minute" }),
      u("rads", "radian per second", "rad/s", 1 / (2 * Math.PI), ["rad/s"], { plural: "radians per second" }),
    ],
  },
  {
    id: "cooking", name: "Cooking", from: "cup_us", to: "g", additive: true,
    note: "Volume ↔ weight uses the chosen ingredient's density (typical values; how you fill the cup matters).",
    units: [
      ...g("Metric", [
        ML, L,
        u("tsp_m", "metric teaspoon", "tsp (metric)", 5, ["tsp (metric)", "metric tsp", "metric teaspoons"]),
        u("tbsp_m", "metric tablespoon", "tbsp (metric)", 15, ["tbsp (metric)", "metric tbsp", "metric tablespoons"]),
        u("cup_m", "metric cup", "cup (metric)", 250, ["cup (metric)", "metric cups"]),
        u("tbsp_au", "Australian tablespoon", "tbsp (AU)", 20, ["tbsp (AU)", "AU tbsp", "australian tablespoons"]),
      ]),
      ...g("US", [TSP_US, TBSP_US, FLOZ_US, CUP_US]),
      ...g("Imperial (UK)", [
        u("tsp_imp", "imperial teaspoon", "tsp (imp)", IMP_FLOZ_ML * 5 / 24, ["tsp (UK)", "tsp (imp)", "UK tsp", "imperial teaspoons"]),
        u("tbsp_imp", "imperial tablespoon", "tbsp (imp)", IMP_FLOZ_ML * 5 / 8, ["tbsp (UK)", "tbsp (imp)", "UK tbsp", "imperial tablespoons"]),
        FLOZ_IMP,
        u("cup_imp", "imperial cup", "cup (imp)", IMP_FLOZ_ML * 10, ["cup (UK)", "cup (imp)", "UK cup", "UK cups", "imperial cups"]),
      ]),
      ...g("Weight (by ingredient)", [GRAM, KG, OZ, LB].map((x) => ({ ...x, mass: true }))),
    ],
  },
  {
    id: "typography", name: "Typography", from: "pt", to: "px", additive: true,
    note: "Physical sizes use the chosen DPI (CSS uses 96); em and rem use the base font size.",
    units: [
      u("px", "pixel", "px", 1, ["px", "pixels", "pxs"]),
      u("pt", "point", "pt", (c) => c.dpi / 72, ["pt", "pts", "points"]),
      u("pc", "pica", "pc", (c) => c.dpi / 6, ["pc", "picas"]),
      u("in", "inch", "in", (c) => c.dpi, ["in", "in.", "inches", '"']),
      u("mm", "millimetre", "mm", (c) => c.dpi / 25.4, ["mm"]),
      u("cm", "centimetre", "cm", (c) => c.dpi / 2.54, ["cm"]),
      u("em", "em", "em", (c) => c.fontPx, ["em", "ems"]),
      u("rem", "rem", "rem", (c) => c.fontPx, ["rem", "rems"]),
      u("pct", "percent of base size", "%", (c) => c.fontPx / 100, ["%", "percent"], { plural: "percent of base size" }),
    ],
  },
];

export const INGREDIENTS: Ingredient[] = [
  { id: "water", name: "Water", gPerCup: US_CUP_ML, aliases: ["water"] },
  { id: "milk", name: "Milk", gPerCup: 245, aliases: ["milk", "whole milk"] },
  { id: "flour", name: "Flour (all-purpose)", gPerCup: 125, aliases: ["flour", "all-purpose flour", "all purpose flour", "ap flour", "plain flour", "wheat flour"] },
  { id: "flour_ww", name: "Flour (whole wheat)", gPerCup: 120, aliases: ["whole wheat flour", "wholemeal flour", "whole-wheat flour"] },
  { id: "sugar", name: "Sugar (granulated)", gPerCup: 200, aliases: ["sugar", "granulated sugar", "white sugar", "caster sugar"] },
  { id: "sugar_brown", name: "Sugar (brown, packed)", gPerCup: 213, aliases: ["brown sugar", "packed brown sugar"] },
  { id: "sugar_icing", name: "Sugar (powdered / icing)", gPerCup: 120, aliases: ["powdered sugar", "icing sugar", "confectioners sugar", "confectioners' sugar"] },
  { id: "butter", name: "Butter", gPerCup: 227, aliases: ["butter"] },
  { id: "rice", name: "Rice (white, uncooked)", gPerCup: 185, aliases: ["rice", "white rice", "uncooked rice"] },
  { id: "honey", name: "Honey", gPerCup: 340, aliases: ["honey"] },
  { id: "maple", name: "Maple syrup", gPerCup: 322, aliases: ["maple syrup", "syrup"] },
  { id: "oil", name: "Oil (vegetable)", gPerCup: 218, aliases: ["oil", "vegetable oil", "olive oil", "sunflower oil"] },
  { id: "salt", name: "Salt (table)", gPerCup: 292, aliases: ["salt", "table salt"] },
  { id: "cocoa", name: "Cocoa powder", gPerCup: 85, aliases: ["cocoa", "cocoa powder"] },
  { id: "oats", name: "Oats (rolled)", gPerCup: 90, aliases: ["oats", "rolled oats", "oatmeal"] },
  { id: "cream", name: "Cream (heavy)", gPerCup: 238, aliases: ["cream", "heavy cream", "double cream", "whipping cream"] },
  { id: "yogurt", name: "Yogurt", gPerCup: 245, aliases: ["yogurt", "yoghurt"] },
  { id: "choc_chips", name: "Chocolate chips", gPerCup: 170, aliases: ["chocolate chips", "choc chips"] },
  { id: "cornstarch", name: "Cornstarch / cornflour", gPerCup: 128, aliases: ["cornstarch", "corn starch", "cornflour"] },
];

/** Grams per millilitre. */
export const density = (ing: Ingredient) => ing.gPerCup / US_CUP_ML;

export const catById = (id: string) => UNIT_CATS.find((c) => c.id === id);
export const ingredientById = (id: string | undefined) => (id ? INGREDIENTS.find((x) => x.id === id) : undefined);
function unitIn(cat: Category, id: string): Unit {
  const x = cat.units.find((v) => v.id === id);
  if (!x) throw new Error(`Unknown unit “${id}” in ${cat.name}.`);
  return x;
}

// ---------- names ----------

function pluralWord(w: string) {
  if (/(s|x|z|ch|sh)$/i.test(w)) return w + "es";
  if (/[^aeiou]y$/i.test(w)) return w.slice(0, -1) + "ies";
  if (/^foot$/i.test(w)) return "feet";
  return w + "s";
}
/** Plural unit name for messages and alias generation ("feet", "miles per hour", "square metres"). */
export function pluralName(x: Unit): string {
  if (x.plural) return x.plural;
  const n = x.name.replace(/\s*\(.*\)$/, "");
  const per = n.indexOf(" per ");
  if (per > 0) return pluralName({ ...x, name: n.slice(0, per), plural: undefined }) + n.slice(per);
  const words = n.split(" ");
  words[words.length - 1] = pluralWord(words[words.length - 1]);
  return words.join(" ");
}

// ---------- conversion ----------

const factorOf = (x: Unit, c: Ctx) => (typeof x.factor === "function" ? x.factor(c) : (x.factor as number));
const toBase = (x: Unit, v: number, c: Ctx) => (x.toBase ? x.toBase(v) : v * factorOf(x, c));
const fromBase = (x: Unit, b: number, c: Ctx) => (x.fromBase ? x.fromBase(b) : b / factorOf(x, c));
const fullCtx = (c?: Partial<Ctx>): Ctx => ({ ...DEFAULT_CTX, ...c });

export const NEEDS_INGREDIENT = "Converting between volume and weight needs an ingredient, e.g. “2 cups flour in g”.";

/** Convert `v` between two units of a category. Throws with a user-facing message. */
export function convertUnit(v: number, cat: Category, from: Unit, to: Unit, ctx?: Partial<Ctx>): number {
  const c = fullCtx(ctx);
  if (!!from.mass !== !!to.mass) {
    const ing = ingredientById(c.ingredient);
    if (!ing) throw new Error(NEEDS_INGREDIENT);
    const b = toBase(from, v, c);
    return fromBase(to, from.mass ? b / density(ing) : b * density(ing), c);
  }
  return fromBase(to, toBase(from, v, c), c);
}

/** Convert by ids ("length", "mi", "m"). Throws with a user-facing message. */
export function convert(v: number, catId: string, fromId: string, toId: string, ctx?: Partial<Ctx>): number {
  const cat = catById(catId);
  if (!cat) throw new Error(`Unknown category “${catId}”.`);
  return convertUnit(v, cat, unitIn(cat, fromId), unitIn(cat, toId), ctx);
}

export interface AllRow {
  unit: Unit;
  /** null when the row can't be computed (cooking weight without an ingredient). */
  value: number | null;
}
/** The value in every unit of the category (the live "all units" view). */
export function convertAll(v: number, catId: string, fromId: string, ctx?: Partial<Ctx>): AllRow[] {
  const cat = catById(catId);
  if (!cat) return [];
  const from = unitIn(cat, fromId);
  return cat.units.map((unit) => {
    try {
      return { unit, value: convertUnit(v, cat, from, unit, ctx) };
    } catch {
      return { unit, value: null };
    }
  });
}

// ---------- number formatting ----------

/** Round to `sig` significant digits; plain decimals between 1e-6 and 1e15, exponent notation outside. */
export function formatNum(v: number, sig = 6): string {
  if (Number.isNaN(v)) return "—";
  if (!Number.isFinite(v)) return v > 0 ? "∞" : "-∞";
  if (v === 0) return "0";
  const s = Math.min(17, Math.max(1, Math.round(sig)));
  const r = Number(v.toPrecision(s));
  const a = Math.abs(r);
  if (a >= 1e15 || a < 1e-6) return r.toExponential().replace("e+", "e");
  return String(r);
}

/** formatNum with thin-space digit grouping for display ("1 073 741 824"). Copy the plain formatNum value. */
export function displayNum(v: number, sig = 6): string {
  const s = formatNum(v, sig);
  if (/e|∞|—/.test(s)) return s;
  const [i, f] = s.split(".");
  const gi = i.replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f");
  return f === undefined ? gi : `${gi}.${f}`;
}

/** Parse a number with dot or comma decimals, fractions ("1/2") and exponents. NaN when it isn't one. */
export function parseNumber(raw: string): number {
  let s = raw.trim().replace(/^\+/, "").replace(/^[−–]/, "-");
  const frac = /^(-?\d+)\/(\d+)$/.exec(s);
  if (frac) return Number(frac[2]) === 0 ? NaN : Number(frac[1]) / Number(frac[2]);
  const m = /^(-?)([\d.,]*\d[\d.,]*|[\d.,]+)(e[-+]?\d+)?$/i.exec(s);
  if (!m) return NaN;
  let body = m[2];
  const hasDot = body.includes("."), hasComma = body.includes(",");
  if (hasDot && hasComma) {
    const dec = body.lastIndexOf(".") > body.lastIndexOf(",") ? "." : ",";
    const grp = dec === "." ? "," : ".";
    const [ip, fp, ...more] = body.split(dec);
    if (more.length || fp.includes(grp) || !/^\d{1,3}([.,]\d{3})*$/.test(ip)) return NaN;
    body = ip.split(grp).join("") + "." + fp;
  } else if (hasComma || hasDot) {
    const sep = hasComma ? "," : ".";
    const parts = body.split(sep);
    if (parts.length > 2) {
      if (!/^\d{1,3}$/.test(parts[0]) || !parts.slice(1).every((p) => /^\d{3}$/.test(p))) return NaN;
      body = parts.join("");
    } else body = parts.join(".");
  }
  if (!/^(\d+\.?\d*|\.\d+)$/.test(body)) return NaN;
  return Number(m[1] + body + (m[3] ?? ""));
}

// ---------- unit lookup ----------

export interface Cand {
  cat: Category;
  unit: Unit;
}

/** Canonical form for alias matching: spaces collapsed, ² ³ for "m2"/"m^2", " per " → "/", µ unified. */
export function normUnit(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, " ")
    .replace(/μ/g, "µ")
    .replace(/º/g, "°")
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+per\s+/gi, "/")
    .replace(/\^2|(?<=[a-zA-Zµ])2(?![\d])/g, "²")
    .replace(/\^3|(?<=[a-zA-Zµ])3(?![\d])/g, "³")
    .replace(/^(sq|square)\.?\s+(\w+)$/i, "$2²")
    .replace(/^(cu|cubic)\.?\s+(\w+)$/i, "$2³");
}

let maps: { exact: Map<string, Cand[]>; lower: Map<string, Cand[]> } | null = null;
function lookupMaps() {
  if (maps) return maps;
  const exact = new Map<string, Cand[]>();
  const lower = new Map<string, Cand[]>();
  const add = (m: Map<string, Cand[]>, key: string, c: Cand) => {
    const list = m.get(key) ?? [];
    if (!list.some((x) => x.cat === c.cat && x.unit.id === c.unit.id)) list.push(c);
    m.set(key, list);
  };
  for (const cat of UNIT_CATS) {
    for (const unit of cat.units) {
      const names = new Set<string>([unit.symbol, unit.name, pluralName(unit), ...unit.aliases]);
      for (const n of [...names]) {
        const base = n.replace(/\s*\(.*\)$/, "");
        if (base && base !== n && !/\((US|UK|imp|metric|AU)\)$/i.test(n)) names.add(base);
        if (/metre|litre/.test(n)) names.add(n.replace(/metre/g, "meter").replace(/litre/g, "liter"));
      }
      for (const n of names) {
        const k = normUnit(n);
        add(exact, k, { cat, unit });
        add(lower, k.toLowerCase(), { cat, unit });
      }
    }
  }
  maps = { exact, lower };
  return maps;
}

/** Look up a unit phrase. Exact spelling first, then the all-lowercase spelling, then any case. */
export function lookupUnit(phrase: string): Cand[] | null {
  const { exact, lower } = lookupMaps();
  const k = normUnit(phrase);
  if (!k) return null;
  return exact.get(k) ?? exact.get(k.toLowerCase()) ?? lower.get(k.toLowerCase()) ?? null;
}

export function lookupIngredient(phrase: string): Ingredient | null {
  const k = phrase.trim().toLowerCase().replace(/\s+/g, " ").replace(/^of /, "");
  if (!k) return null;
  for (const ing of INGREDIENTS) if (ing.aliases.includes(k) || ing.id === k || ing.name.toLowerCase() === k) return ing;
  const sing = k.replace(/(e?s)$/, "");
  for (const ing of INGREDIENTS) if (ing.aliases.some((a) => a === sing || a + "s" === k || a + "es" === k)) return ing;
  return null;
}

// ---------- query parser ----------

export interface Query {
  cat: Category;
  /** First unit of the amount ("ft" in "5 ft 11 in"). */
  from: Unit;
  /** Whole amount expressed in `from` (5.9167 for "5 ft 11 in"). */
  value: number;
  to: Unit | null;
  /** The amount in `to`, when a target was given. */
  result: number | null;
  ingredient: Ingredient | null;
  parts: { value: number; unit: Unit }[];
  /** DPI / base font size given inside the query ("at 300 dpi", "base 18px"). */
  dpi?: number;
  fontPx?: number;
}
export type QueryResult = { ok: true; q: Query } | { ok: false; error: string };

const FRACTIONS: Record<string, string> = { "½": "1/2", "¼": "1/4", "¾": "3/4", "⅓": "1/3", "⅔": "2/3", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8", "⅕": "1/5" };
const SEPARATORS: Record<string, true> = { to: true, in: true, into: true, as: true };
const NUM_RE = /^[-+−]?(?:\d[\d.,]*|[.,]\d+)(?:e[-+]?\d+)?$/i;
const FRAC_RE = /^\d+\/\d+$/;

export function tokenize(text: string): string[] {
  const s = text
    .replace(/[½¼¾⅓⅔⅛⅜⅝⅞⅕]/g, (m) => ` ${FRACTIONS[m]} `)
    .replace(/(\d)\s*['′’](?=\s*\d|\s|$)/g, "$1 ft ")
    .replace(/(\d)\s*["″”]/g, "$1 in ")
    .replace(/→|->|=>|=/g, " to ")
    .replace(/[?!]/g, " ")
    .trim();
  const out: string[] = [];
  for (const t of s.split(/\s+/)) {
    if (!t) continue;
    if (NUM_RE.test(t) || FRAC_RE.test(t)) {
      out.push(t.replace(/,$/, ""));
      continue;
    }
    const m = /^(\d+\/\d+|[-+−]?(?:\d+(?:[.,]\d+)*|[.,]\d+)(?:e[-+]?\d+)?)([^\d.,/].*)$/i.exec(t);
    if (m) out.push(m[1], m[2]);
    else out.push(t);
  }
  return out;
}

/** Longest unit phrase (up to 4 tokens) starting at `i`. */
function readUnit(tokens: string[], i: number): { cands: Cand[]; next: number; text: string } | null {
  for (let len = Math.min(4, tokens.length - i); len >= 1; len--) {
    const text = tokens.slice(i, i + len).join(" ");
    const cands = lookupUnit(text);
    if (cands) return { cands, next: i + len, text };
  }
  return null;
}

function readNumber(tokens: string[], i: number): { value: number; next: number } | null {
  const t = tokens[i];
  if (t === undefined || !(NUM_RE.test(t) || FRAC_RE.test(t))) return null;
  const v = parseNumber(t);
  if (Number.isNaN(v)) return null;
  const nx = tokens[i + 1];
  if (!FRAC_RE.test(t) && /^-?\d+$/.test(t) && nx && FRAC_RE.test(nx)) {
    const f = parseNumber(nx);
    if (!Number.isNaN(f)) return { value: v < 0 ? v - f : v + f, next: i + 2 };
  }
  return { value: v, next: i + 1 };
}

interface Side {
  parts: { value: number; cands: Cand[]; text: string }[];
  ingredient: Ingredient | null;
}
type SideResult = { ok: true; side: Side } | { ok: false; error: string };

function restIngredient(rest: string[]): { ok: true; ing: Ingredient | null } | { ok: false; error: string } {
  const words = rest[0]?.toLowerCase() === "of" ? rest.slice(1) : rest;
  if (!words.length) return { ok: true, ing: null };
  const ing = lookupIngredient(words.join(" "));
  if (ing) return { ok: true, ing };
  return { ok: false, error: `I don't know the unit or ingredient “${words.join(" ")}”.` };
}

function parseSource(tokens: string[]): SideResult {
  const parts: Side["parts"] = [];
  let i = 0;
  if (!readNumber(tokens, 0)) {
    // "mile in km": a bare unit means 1 of it.
    const unit = readUnit(tokens, 0);
    if (!unit) return { ok: false, error: tokens.length ? `Start with a number, e.g. “5 ft to cm”.` : "Type an amount with a unit." };
    parts.push({ value: 1, cands: unit.cands, text: unit.text });
    i = unit.next;
  }
  while (i < tokens.length) {
    const num = readNumber(tokens, i);
    if (!num) break;
    const unit = readUnit(tokens, num.next);
    if (!unit) {
      const t = tokens[num.next];
      return { ok: false, error: t === undefined ? "Add a unit after the number, e.g. “5 ft” or “180 lbs”." : `I don't know the unit “${t}”.` };
    }
    parts.push({ value: num.value, cands: unit.cands, text: unit.text });
    i = unit.next;
  }
  const ing = restIngredient(tokens.slice(i));
  if (!ing.ok) return ing;
  return { ok: true, side: { parts, ingredient: ing.ing } };
}

function parseTarget(tokens: string[]): SideResult {
  const unit = readUnit(tokens, 0);
  if (!unit) return { ok: false, error: `I don't know the unit “${tokens.join(" ")}”.` };
  const ing = restIngredient(tokens.slice(unit.next));
  if (!ing.ok) return ing;
  return { ok: true, side: { parts: [{ value: 1, cands: unit.cands, text: unit.text }], ingredient: ing.ing } };
}

const describe = (c: Cand) => `${pluralName(c.unit)} (${c.cat.name})`;

/**
 * Parse "5 ft 11 in to cm", "2 cups flour in g", "8 L/100km to mpg", "1 h 30 min to s".
 * Returns null for empty input. `prefer` picks the category when a unit exists in several (e.g. "cup" in Volume and Cooking).
 */
export function parseQuery(text: string, opts: { prefer?: string; ctx?: Partial<Ctx> } = {}): QueryResult | null {
  let src = text.trim();
  if (!src) return null;
  let dpi: number | undefined, fontPx: number | undefined;
  src = src.replace(/(?:\bat\s+|@\s*)(\d+(?:[.,]\d+)?)\s*(?:dpi|ppi)\b/i, (_, n) => ((dpi = parseNumber(n)), " "));
  src = src.replace(/\b(?:at\s+)?(?:base|root)(?:\s+font)?(?:\s+size)?(?:\s+of)?\s*(\d+(?:[.,]\d+)?)\s*px\b/i, (_, n) => ((fontPx = parseNumber(n)), " "));
  const tokens = tokenize(src);
  // Drop a separator typed without a target yet ("5 ft to"), but keep a trailing inch ("5 ft 11 in").
  while (tokens.length > 1) {
    const last = tokens[tokens.length - 1].toLowerCase();
    if (!SEPARATORS[last] || (last === "in" && readNumber(tokens, tokens.length - 2))) break;
    tokens.pop();
  }

  // Split at the rightmost separator whose right side is a unit.
  let source: SideResult | null = null, target: SideResult | null = null, firstTargetError = "";
  for (let i = tokens.length - 2; i >= 1; i--) {
    if (!SEPARATORS[tokens[i].toLowerCase()]) continue;
    const t = parseTarget(tokens.slice(i + 1));
    if (!t.ok) {
      firstTargetError ||= t.error;
      continue;
    }
    const s = parseSource(tokens.slice(0, i));
    if (!s.ok) {
      if (!source) source = s;
      continue;
    }
    source = s;
    target = t;
    break;
  }
  if (!target) {
    const whole = parseSource(tokens);
    if (whole.ok) source = whole;
    else return { ok: false, error: firstTargetError || (source && !source.ok ? source.error : whole.error) };
  }
  if (!source || !source.ok) return { ok: false, error: source && !source.ok ? source.error : "Type an amount with a unit." };
  const lhs = source.side;
  const rhs = target && target.ok ? target.side : null;
  if (!lhs.parts.length) return { ok: false, error: "Type an amount with a unit." };
  const ingredient = lhs.ingredient ?? rhs?.ingredient ?? null;

  // Pick the category every unit belongs to.
  const inAll = (sets: Cand[][]) => UNIT_CATS.filter((c) => sets.every((s) => s.some((x) => x.cat === c)));
  const lhsCats = inAll(lhs.parts.map((p) => p.cands));
  if (!lhsCats.length) {
    const a = lhs.parts[0].cands[0], b = lhs.parts.find((p) => !p.cands.some((x) => a.cat === x.cat))?.cands[0] ?? lhs.parts[1].cands[0];
    return { ok: false, error: `Can't add ${describe(a)} and ${describe(b)}.` };
  }
  let cats = rhs ? lhsCats.filter((c) => rhs.parts[0].cands.some((x) => x.cat === c)) : lhsCats;
  if (!cats.length) return { ok: false, error: `Can't convert ${describe(lhs.parts[0].cands.find((x) => x.cat === lhsCats[0])!)} to ${describe(rhs!.parts[0].cands[0])}.` };
  if (ingredient) {
    cats = cats.filter((c) => c.id === "cooking");
    if (!cats.length) return { ok: false, error: "Ingredients only work with cooking units (cups, spoons, millilitres, grams, ounces)." };
  }
  const cat = cats.find((c) => c.id === opts.prefer) ?? cats[0];

  const pick = (cands: Cand[], text: string): { ok: true; unit: Unit } | { ok: false; error: string } => {
    const units = cands.filter((x) => x.cat === cat).map((x) => x.unit);
    const distinct = units.filter((x, i) => units.findIndex((y) => y.id === x.id) === i);
    if (distinct.length > 1) return { ok: false, error: `“${text}” could mean ${distinct.map((x) => `${x.name} (${x.symbol})`).join(" or ")}. Write it with the right capitals.` };
    return { ok: true, unit: distinct[0] };
  };
  const parts: Query["parts"] = [];
  for (const p of lhs.parts) {
    const r = pick(p.cands, p.text);
    if (!r.ok) return r;
    parts.push({ value: p.value, unit: r.unit });
  }
  let to: Unit | null = null;
  if (rhs) {
    const r = pick(rhs.parts[0].cands, rhs.parts[0].text);
    if (!r.ok) return r;
    to = r.unit;
  }
  if (parts.length > 1) {
    if (!cat.additive) return { ok: false, error: `${cat.name} values can't be added together like “5 ft 11 in”.` };
    if (parts.some((p) => !!p.unit.mass !== !!parts[0].unit.mass)) return { ok: false, error: "Can't add a volume and a weight together." };
  }
  const ctx: Ctx = { ...fullCtx(opts.ctx), ...(dpi ? { dpi } : {}), ...(fontPx ? { fontPx } : {}), ...(ingredient ? { ingredient: ingredient.id } : {}) };
  try {
    const from = parts[0].unit;
    const value = parts.reduce((sum, p) => sum + (p.unit === from ? p.value : convertUnit(p.value, cat, p.unit, from, ctx)), 0);
    const result = to ? convertUnit(value, cat, from, to, ctx) : null;
    return { ok: true, q: { cat, from, value, to, result, ingredient, parts, ...(dpi ? { dpi } : {}), ...(fontPx ? { fontPx } : {}) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
