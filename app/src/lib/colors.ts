// Color Tools: CSS color parsing, conversions, contrast, palettes and gradients (pure logic).

/** sRGB color, channels 0..1 (may be out of range for wide-gamut input), alpha 0..1. */
export interface RGBA {
  r: number;
  g: number;
  b: number;
  alpha: number;
}
export type Vec3 = [number, number, number];

// ---------------------------------------------------------------- named colors (CSS Color 4, all 148)
const NAMED_SRC =
  "aliceblue:f0f8ff,antiquewhite:faebd7,aqua:00ffff,aquamarine:7fffd4,azure:f0ffff,beige:f5f5dc,bisque:ffe4c4,black:000000,blanchedalmond:ffebcd," +
  "blue:0000ff,blueviolet:8a2be2,brown:a52a2a,burlywood:deb887,cadetblue:5f9ea0,chartreuse:7fff00,chocolate:d2691e,coral:ff7f50,cornflowerblue:6495ed," +
  "cornsilk:fff8dc,crimson:dc143c,cyan:00ffff,darkblue:00008b,darkcyan:008b8b,darkgoldenrod:b8860b,darkgray:a9a9a9,darkgreen:006400,darkgrey:a9a9a9," +
  "darkkhaki:bdb76b,darkmagenta:8b008b,darkolivegreen:556b2f,darkorange:ff8c00,darkorchid:9932cc,darkred:8b0000,darksalmon:e9967a,darkseagreen:8fbc8f," +
  "darkslateblue:483d8b,darkslategray:2f4f4f,darkslategrey:2f4f4f,darkturquoise:00ced1,darkviolet:9400d3,deeppink:ff1493,deepskyblue:00bfff,dimgray:696969," +
  "dimgrey:696969,dodgerblue:1e90ff,firebrick:b22222,floralwhite:fffaf0,forestgreen:228b22,fuchsia:ff00ff,gainsboro:dcdcdc,ghostwhite:f8f8ff,gold:ffd700," +
  "goldenrod:daa520,gray:808080,green:008000,greenyellow:adff2f,grey:808080,honeydew:f0fff0,hotpink:ff69b4,indianred:cd5c5c,indigo:4b0082,ivory:fffff0," +
  "khaki:f0e68c,lavender:e6e6fa,lavenderblush:fff0f5,lawngreen:7cfc00,lemonchiffon:fffacd,lightblue:add8e6,lightcoral:f08080,lightcyan:e0ffff," +
  "lightgoldenrodyellow:fafad2,lightgray:d3d3d3,lightgreen:90ee90,lightgrey:d3d3d3,lightpink:ffb6c1,lightsalmon:ffa07a,lightseagreen:20b2aa," +
  "lightskyblue:87cefa,lightslategray:778899,lightslategrey:778899,lightsteelblue:b0c4de,lightyellow:ffffe0,lime:00ff00,limegreen:32cd32,linen:faf0e6," +
  "magenta:ff00ff,maroon:800000,mediumaquamarine:66cdaa,mediumblue:0000cd,mediumorchid:ba55d3,mediumpurple:9370db,mediumseagreen:3cb371," +
  "mediumslateblue:7b68ee,mediumspringgreen:00fa9a,mediumturquoise:48d1cc,mediumvioletred:c71585,midnightblue:191970,mintcream:f5fffa,mistyrose:ffe4e1," +
  "moccasin:ffe4b5,navajowhite:ffdead,navy:000080,oldlace:fdf5e6,olive:808000,olivedrab:6b8e23,orange:ffa500,orangered:ff4500,orchid:da70d6," +
  "palegoldenrod:eee8aa,palegreen:98fb98,paleturquoise:afeeee,palevioletred:db7093,papayawhip:ffefd5,peachpuff:ffdab9,peru:cd853f,pink:ffc0cb,plum:dda0dd," +
  "powderblue:b0e0e6,purple:800080,rebeccapurple:663399,red:ff0000,rosybrown:bc8f8f,royalblue:4169e1,saddlebrown:8b4513,salmon:fa8072,sandybrown:f4a460," +
  "seagreen:2e8b57,seashell:fff5ee,sienna:a0522d,silver:c0c0c0,skyblue:87ceeb,slateblue:6a5acd,slategray:708090,slategrey:708090,snow:fffafa," +
  "springgreen:00ff7f,steelblue:4682b4,tan:d2b48c,teal:008080,thistle:d8bfd8,tomato:ff6347,turquoise:40e0d0,violet:ee82ee,wheat:f5deb3,white:ffffff," +
  "whitesmoke:f5f5f5,yellow:ffff00,yellowgreen:9acd32";

export const NAMED_COLORS: Record<string, string> = Object.fromEntries(NAMED_SRC.split(",").map((p) => {
  const [n, h] = p.split(":");
  return [n, "#" + h];
}));

// ---------------------------------------------------------------- math helpers
type M3 = [Vec3, Vec3, Vec3];
const mul = (m: M3, v: Vec3): Vec3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];
const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const round = (x: number, d: number) => {
  const r = Math.round(x * 10 ** d) / 10 ** d;
  return Object.is(r, -0) ? 0 : r;
};
const normHue = (h: number) => ((h % 360) + 360) % 360;

const toLin = (c: number) => {
  const a = Math.abs(c);
  return a <= 0.04045 ? c / 12.92 : Math.sign(c) * ((a + 0.055) / 1.055) ** 2.4;
};
const fromLin = (c: number) => {
  const a = Math.abs(c);
  return a <= 0.0031308 ? c * 12.92 : Math.sign(c) * (1.055 * a ** (1 / 2.4) - 0.055);
};

// CSS Color 4 matrices
const LIN_SRGB_TO_XYZ: M3 = [
  [0.41239079926595934, 0.357584339383878, 0.1804807884018343],
  [0.21263900587151027, 0.715168678767756, 0.07219231536073371],
  [0.01933081871559182, 0.11919477979462598, 0.9505321522496607],
];
const XYZ_TO_LIN_SRGB: M3 = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];
const D65_TO_D50: M3 = [
  [1.0479298208405488, 0.022946793341019088, -0.05019222954313557],
  [0.029627815688159344, 0.990434484573249, -0.01707382502938514],
  [-0.009243058152591178, 0.015055144896577895, 0.7518742899580008],
];
const D50_TO_D65: M3 = [
  [0.9554734527042182, -0.023098536874261423, 0.0632593086610217],
  [-0.028369706963208136, 1.0099954580058226, 0.021041398966943008],
  [0.012314001688319899, -0.020507696433477912, 1.3303659366080753],
];
const D50: Vec3 = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];

// ---------------------------------------------------------------- space conversions (from/to sRGB 0..1)
export function rgbToOklab(c: RGBA): Vec3 {
  const r = toLin(c.r), g = toLin(c.g), b = toLin(c.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
export function oklabToRgb([L, a, b]: Vec3, alpha = 1): RGBA {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return {
    r: fromLin(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLin(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    alpha,
  };
}
const labToLch = ([L, a, b]: Vec3, eps: number): Vec3 => {
  const C = Math.hypot(a, b);
  return [L, C, C < eps ? 0 : normHue((Math.atan2(b, a) * 180) / Math.PI)];
};
const lchToLab = ([L, C, H]: Vec3): Vec3 => [L, C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180)];

export const rgbToOklch = (c: RGBA): Vec3 => labToLch(rgbToOklab(c), 2e-4);
export const oklchToRgb = (lch: Vec3, alpha = 1): RGBA => oklabToRgb(lchToLab(lch), alpha);

export function rgbToLab(c: RGBA): Vec3 {
  const xyz = mul(D65_TO_D50, mul(LIN_SRGB_TO_XYZ, [toLin(c.r), toLin(c.g), toLin(c.b)]));
  const e = 216 / 24389, k = 24389 / 27;
  const f = xyz.map((v, i) => {
    const x = v / D50[i];
    return x > e ? Math.cbrt(x) : (k * x + 16) / 116;
  });
  return [116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])];
}
export function labToRgb([L, a, b]: Vec3, alpha = 1): RGBA {
  const e = 216 / 24389, k = 24389 / 27;
  const f1 = (L + 16) / 116, f0 = a / 500 + f1, f2 = f1 - b / 200;
  const xyz: Vec3 = [
    (f0 ** 3 > e ? f0 ** 3 : (116 * f0 - 16) / k) * D50[0],
    (L > k * e ? ((L + 16) / 116) ** 3 : L / k) * D50[1],
    (f2 ** 3 > e ? f2 ** 3 : (116 * f2 - 16) / k) * D50[2],
  ];
  const [r, g, bl] = mul(XYZ_TO_LIN_SRGB, mul(D50_TO_D65, xyz));
  return { r: fromLin(r), g: fromLin(g), b: fromLin(bl), alpha };
}
export const rgbToLch = (c: RGBA): Vec3 => labToLch(rgbToLab(c), 0.0015);
export const lchToRgb = (lch: Vec3, alpha = 1): RGBA => labToRgb(lchToLab(lch), alpha);

export function rgbToHsl(c: RGBA): Vec3 {
  const r = clamp(c.r), g = clamp(c.g), b = clamp(c.b);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (d > 1e-9) {
    s = d / (1 - Math.abs(2 * l - 1));
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = normHue(h * 60);
  }
  return [h, s * 100, l * 100];
}
export function hslToRgb([h, s, l]: Vec3, alpha = 1): RGBA {
  s = clamp(s / 100);
  l = clamp(l / 100);
  const f = (n: number) => {
    const k = (n + normHue(h) / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return { r: f(0), g: f(8), b: f(4), alpha };
}
export function rgbToHwb(c: RGBA): Vec3 {
  const [h] = rgbToHsl(c);
  const r = clamp(c.r), g = clamp(c.g), b = clamp(c.b);
  return [h, Math.min(r, g, b) * 100, (1 - Math.max(r, g, b)) * 100];
}
export function hwbToRgb([h, w, bl]: Vec3, alpha = 1): RGBA {
  w /= 100;
  bl /= 100;
  if (w + bl >= 1) {
    const g = w / (w + bl);
    return { r: g, g, b: g, alpha };
  }
  const c = hslToRgb([h, 100, 50]);
  const f = (x: number) => x * (1 - w - bl) + w;
  return { r: f(c.r), g: f(c.g), b: f(c.b), alpha };
}
export function rgbToCmyk(c: RGBA): [number, number, number, number] {
  const r = clamp(c.r), g = clamp(c.g), b = clamp(c.b);
  const k = 1 - Math.max(r, g, b);
  if (k >= 1 - 1e-9) return [0, 0, 0, 100];
  return [((1 - r - k) / (1 - k)) * 100, ((1 - g - k) / (1 - k)) * 100, ((1 - b - k) / (1 - k)) * 100, k * 100];
}

// ---------------------------------------------------------------- gamut
export const inGamut = (c: RGBA, eps = 1e-4) => [c.r, c.g, c.b].every((v) => v >= -eps && v <= 1 + eps);
export const clip = (c: RGBA): RGBA => ({ r: clamp(c.r), g: clamp(c.g), b: clamp(c.b), alpha: clamp(c.alpha) });

/** OKLCH → sRGB with chroma reduction (CSS Color 4 style) instead of hard clipping. */
export function oklchToRgbGamut(lch: Vec3, alpha = 1): RGBA {
  const [L, C, H] = lch;
  if (L >= 1) return { r: 1, g: 1, b: 1, alpha };
  if (L <= 0) return { r: 0, g: 0, b: 0, alpha };
  const direct = oklchToRgb(lch, alpha);
  if (inGamut(direct)) return clip(direct);
  let lo = 0, hi = C;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const c = oklchToRgb([L, mid, H], alpha);
    if (inGamut(c)) lo = mid;
    else {
      const cl = clip(c);
      if (deltaEOK(c, cl) < 0.002) lo = mid; // close enough: clipping is invisible and the hue stays put
      else hi = mid;
    }
  }
  return clip(oklchToRgb([L, lo, H], alpha));
}

/** Euclidean distance in OKLab. */
export function deltaEOK(a: RGBA, b: RGBA): number {
  const x = rgbToOklab(a), y = rgbToOklab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

// ---------------------------------------------------------------- parsing
function parseHex(h: string): RGBA | null {
  if (!/^[0-9a-f]+$/i.test(h) || ![3, 4, 6, 8].includes(h.length)) return null;
  const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
  const n = (i: number) => parseInt(full.slice(i, i + 2), 16) / 255;
  return { r: n(0), g: n(2), b: n(4), alpha: full.length === 8 ? n(6) : 1 };
}

/** Parse a numeric CSS token. pct100 = value that 100% maps to. */
function num(tok: string | undefined, pct100: number, name: string): number {
  if (tok === undefined) throw new Error(`Missing ${name} value`);
  if (tok === "none") return 0;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%)?$/i.exec(tok);
  if (!m) throw new Error(`Invalid ${name} value "${tok}"`);
  const v = parseFloat(m[1]);
  return m[2] ? (v / 100) * pct100 : v;
}
function hue(tok: string | undefined): number {
  if (tok === undefined) throw new Error("Missing hue value");
  if (tok === "none") return 0;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)?$/i.exec(tok);
  if (!m) throw new Error(`Invalid hue "${tok}"`);
  const v = parseFloat(m[1]);
  const u = (m[2] ?? "deg").toLowerCase();
  return u === "deg" ? v : u === "grad" ? v * 0.9 : u === "rad" ? (v * 180) / Math.PI : v * 360;
}
function alphaOf(tok: string | undefined): number {
  return tok === undefined ? 1 : clamp(num(tok, 1, "alpha"));
}

/** Parse any CSS color string. Throws an Error with a friendly message. */
export function parseColor(input: string): RGBA {
  const s = input.trim().toLowerCase().replace(/;$/, "").trim();
  if (!s) throw new Error("Enter a color, e.g. #3b82f6, rgb(59 130 246), hsl(217 91% 60%) or rebeccapurple");
  if (s === "transparent") return { r: 0, g: 0, b: 0, alpha: 0 };
  if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, s)) return parseHex(NAMED_COLORS[s].slice(1))!;
  const hex = s.startsWith("#") ? s.slice(1) : /^[0-9a-f]{3,8}$/.test(s) && /\d/.test(s) ? s : null;
  if (hex !== null) {
    const c = parseHex(hex);
    if (!c) throw new Error("Hex colors need 3, 4, 6 or 8 hex digits, e.g. #f80 or #ff8800");
    return c;
  }
  const fm = /^([a-z-]+)\(\s*(.*?)\s*\)$/.exec(s);
  if (!fm) throw new Error(`"${input.trim()}" isn't a color I know. Try hex, rgb(), hsl(), hwb(), lab(), lch(), oklab(), oklch() or a CSS color name.`);
  const fn = fm[1];
  // split into channels and an optional "/ alpha"
  let body = fm[2];
  let alphaTok: string | undefined;
  const slash = body.split("/");
  if (slash.length > 2) throw new Error("Too many \"/\" in color");
  if (slash.length === 2) {
    body = slash[0];
    alphaTok = slash[1].trim();
  }
  let parts = body.includes(",") ? body.split(",").map((p) => p.trim()) : body.trim().split(/\s+/);
  if (body.includes(",") && parts.length === 4 && alphaTok === undefined) alphaTok = parts.pop();
  parts = parts.filter((p) => p !== "");
  const want = (n: number) => {
    if (parts.length !== n) throw new Error(`${fn}() needs ${n} values (plus optional / alpha), got ${parts.length}`);
  };
  const alpha = alphaOf(alphaTok);
  switch (fn) {
    case "rgb":
    case "rgba": {
      want(3);
      const [r, g, b] = parts.map((p, i) => num(p, 255, "rgb"[i]) / 255);
      return { r: clamp(r), g: clamp(g), b: clamp(b), alpha };
    }
    case "hsl":
    case "hsla": {
      want(3);
      return hslToRgb([hue(parts[0]), num(parts[1], 100, "saturation"), num(parts[2], 100, "lightness")], alpha);
    }
    case "hwb": {
      want(3);
      return hwbToRgb([hue(parts[0]), num(parts[1], 100, "whiteness"), num(parts[2], 100, "blackness")], alpha);
    }
    case "lab": {
      want(3);
      return labToRgb([clamp(num(parts[0], 100, "L"), 0, 100), num(parts[1], 125, "a"), num(parts[2], 125, "b")], alpha);
    }
    case "lch": {
      want(3);
      return lchToRgb([clamp(num(parts[0], 100, "L"), 0, 100), Math.max(0, num(parts[1], 150, "C")), hue(parts[2])], alpha);
    }
    case "oklab": {
      want(3);
      return oklabToRgb([clamp(num(parts[0], 1, "L")), num(parts[1], 0.4, "a"), num(parts[2], 0.4, "b")], alpha);
    }
    case "oklch": {
      want(3);
      return oklchToRgb([clamp(num(parts[0], 1, "L")), Math.max(0, num(parts[1], 0.4, "C")), hue(parts[2])], alpha);
    }
    case "color": {
      const space = parts.shift();
      want(3);
      const v = parts.map((p) => num(p, 1, "channel")) as Vec3;
      if (space === "srgb") return { r: v[0], g: v[1], b: v[2], alpha };
      if (space === "srgb-linear") return { r: fromLin(v[0]), g: fromLin(v[1]), b: fromLin(v[2]), alpha };
      throw new Error(`color(${space} …) isn't supported; use srgb or srgb-linear`);
    }
    default:
      throw new Error(`Unknown color function ${fn}()`);
  }
}

export function tryParseColor(input: string): RGBA | null {
  try {
    return parseColor(input);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- formatting
const b255 = (x: number) => Math.round(clamp(x) * 255);
const alphaSuffix = (a: number) => (a < 1 ? ` / ${round(a * 100, 1)}%` : "");

export function toHex(c: RGBA, forceAlpha = false): string {
  const h = (x: number) => b255(x).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}${c.alpha < 1 || forceAlpha ? h(c.alpha) : ""}`;
}
export const toRgbString = (c: RGBA) => `rgb(${b255(c.r)} ${b255(c.g)} ${b255(c.b)}${alphaSuffix(c.alpha)})`;
export function toHslString(c: RGBA) {
  const [h, s, l] = rgbToHsl(c);
  return `hsl(${round(h, 1)} ${round(s, 1)}% ${round(l, 1)}%${alphaSuffix(c.alpha)})`;
}
export function toHwbString(c: RGBA) {
  const [h, w, b] = rgbToHwb(c);
  return `hwb(${round(h, 1)} ${round(w, 1)}% ${round(b, 1)}%${alphaSuffix(c.alpha)})`;
}
export function toCmykString(c: RGBA) {
  return `cmyk(${rgbToCmyk(c).map((v) => `${round(v, 1)}%`).join(" ")})`;
}
export function toOklchString(c: RGBA) {
  const [l, ch, h] = rgbToOklch(c);
  return `oklch(${round(l, 3)} ${round(ch, 4)} ${round(h, 2)}${alphaSuffix(c.alpha)})`;
}
export function toOklabString(c: RGBA) {
  const [l, a, b] = rgbToOklab(c);
  return `oklab(${round(l, 3)} ${round(a, 4)} ${round(b, 4)}${alphaSuffix(c.alpha)})`;
}
export function toLabString(c: RGBA) {
  const [l, a, b] = rgbToLab(c);
  return `lab(${round(l, 2)} ${round(a, 2)} ${round(b, 2)}${alphaSuffix(c.alpha)})`;
}
export function toLchString(c: RGBA) {
  const [l, ch, h] = rgbToLch(c);
  return `lch(${round(l, 2)} ${round(ch, 2)} ${round(h, 2)}${alphaSuffix(c.alpha)})`;
}

/** Nearest CSS named color by OKLab distance. */
export function nearestName(c: RGBA): { name: string; hex: string; exact: boolean; distance: number } {
  let best = { name: "black", hex: "#000000", exact: false, distance: Infinity };
  const solid = { ...clip(c), alpha: 1 };
  for (const [name, hex] of Object.entries(NAMED_COLORS)) {
    const d = deltaEOK(solid, parseHex(hex.slice(1))!);
    if (d < best.distance - 1e-12) best = { name, hex, exact: false, distance: d };
  }
  best.exact = best.hex === toHex(solid);
  return best;
}

export interface Conversion {
  label: string;
  value: string;
}
export function conversions(c: RGBA): Conversion[] {
  const near = nearestName(c);
  return [
    { label: "HEX", value: toHex(c) },
    { label: "RGB", value: toRgbString(c) },
    { label: "HSL", value: toHslString(c) },
    { label: "HWB", value: toHwbString(c) },
    { label: "CMYK", value: toCmykString(c) },
    { label: "OKLCH", value: toOklchString(c) },
    { label: "OKLAB", value: toOklabString(c) },
    { label: "CIE Lab", value: toLabString(c) },
    { label: "CIE LCH", value: toLchString(c) },
    { label: near.exact ? "Name" : "Nearest name", value: near.name },
  ];
}

// ---------------------------------------------------------------- contrast
/** Alpha-composite fg over bg (both sRGB). */
export function over(fg: RGBA, bg: RGBA): RGBA {
  const a = fg.alpha + bg.alpha * (1 - fg.alpha);
  if (a <= 0) return { r: 0, g: 0, b: 0, alpha: 0 };
  const m = (f: number, b: number) => (f * fg.alpha + b * bg.alpha * (1 - fg.alpha)) / a;
  return { r: m(fg.r, bg.r), g: m(fg.g, bg.g), b: m(fg.b, bg.b), alpha: a };
}
const WHITE: RGBA = { r: 1, g: 1, b: 1, alpha: 1 };

/** WCAG 2.x relative luminance. */
export function luminance(c: RGBA): number {
  const [r, g, b] = [c.r, c.g, c.b].map((x) => toLin(clamp(x)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio (1..21). Transparent colors are composited (bg over white, fg over bg). */
export function contrastRatio(fg: RGBA, bg: RGBA): number {
  const B = bg.alpha < 1 ? over(bg, WHITE) : bg;
  const F = fg.alpha < 1 ? over(fg, B) : fg;
  const l1 = luminance(F), l2 = luminance(B);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function wcagGrades(ratio: number) {
  return {
    aaNormal: ratio >= 4.5,
    aaaNormal: ratio >= 7,
    aaLarge: ratio >= 3,
    aaaLarge: ratio >= 4.5,
    ui: ratio >= 3,
  };
}

/** APCA 0.0.98G-4g lightness contrast Lc (text on background). Positive = dark text on light bg. */
export function apcaContrast(text: RGBA, bg: RGBA): number {
  const B = bg.alpha < 1 ? over(bg, WHITE) : bg;
  const T = text.alpha < 1 ? over(text, B) : text;
  const Y = (c: RGBA) => {
    const y = 0.2126729 * clamp(c.r) ** 2.4 + 0.7151522 * clamp(c.g) ** 2.4 + 0.072175 * clamp(c.b) ** 2.4;
    return y > 0.022 ? y : y + (0.022 - y) ** 1.414;
  };
  const yt = Y(T), yb = Y(B);
  if (Math.abs(yb - yt) < 0.0005) return 0;
  let out: number;
  if (yb > yt) {
    const sapc = (yb ** 0.56 - yt ** 0.57) * 1.14;
    out = sapc < 0.1 ? 0 : sapc - 0.027;
  } else {
    const sapc = (yb ** 0.65 - yt ** 0.62) * 1.14;
    out = sapc > -0.1 ? 0 : sapc + 0.027;
  }
  return out * 100;
}

// ---------------------------------------------------------------- palettes
/** Mix two colors in OKLab; t=0 → a, t=1 → b. */
export function mixOklab(a: RGBA, b: RGBA, t: number): RGBA {
  const x = rgbToOklab(a), y = rgbToOklab(b);
  return clip(oklabToRgb([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t], a.alpha + (b.alpha - a.alpha) * t));
}
export function tints(c: RGBA, steps = 10): string[] {
  const solid = { ...c, alpha: 1 };
  return Array.from({ length: steps }, (_, i) => toHex(mixOklab(solid, WHITE, (i + 1) / (steps + 1))));
}
export function shades(c: RGBA, steps = 10): string[] {
  const solid = { ...c, alpha: 1 };
  return Array.from({ length: steps }, (_, i) => toHex(mixOklab(solid, { r: 0, g: 0, b: 0, alpha: 1 }, (i + 1) / (steps + 1))));
}

export type Harmony = "complementary" | "analogous" | "triadic" | "tetradic" | "split-complementary";
export const HARMONIES: Record<Harmony, number[]> = {
  complementary: [0, 180],
  analogous: [-30, 0, 30],
  triadic: [0, 120, 240],
  tetradic: [0, 90, 180, 270],
  "split-complementary": [0, 150, 210],
};
/** Harmony colors computed by rotating the OKLCH hue (gamut-mapped to sRGB). */
export function harmony(c: RGBA, kind: Harmony): string[] {
  const [L, C, H] = rgbToOklch(clip(c));
  return HARMONIES[kind].map((d) => (d === 0 ? toHex({ ...clip(c), alpha: 1 }) : toHex(oklchToRgbGamut([L, C, normHue(H + d)]))));
}

// ---------------------------------------------------------------- gradients
export interface GradientStop {
  color: string;
  pos: number; // 0..100
}
export interface Gradient {
  type: "linear" | "radial";
  angle: number;
  space: "oklch" | "srgb";
  stops: GradientStop[];
}

export function gradientCss(g: Gradient): string {
  const stops = g.stops.map((s) => `${s.color.trim()} ${round(s.pos, 1)}%`).join(", ");
  const interp = g.space === "oklch" ? " in oklch" : "";
  if (g.type === "linear") return `linear-gradient(${round(g.angle, 1)}deg${interp}, ${stops})`;
  return `radial-gradient(circle${interp}, ${stops})`;
}

/** Interpolate two colors in OKLCH (shorter hue arc, powerless hues adopt the other's hue). */
export function mixOklch(a: RGBA, b: RGBA, t: number): RGBA {
  const x = rgbToOklch(a), y = rgbToOklch(b);
  let h1 = x[2], h2 = y[2];
  if (x[1] < 2e-4) h1 = h2;
  if (y[1] < 2e-4) h2 = h1;
  let dh = h2 - h1;
  if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  return oklchToRgbGamut([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, normHue(h1 + dh * t)], a.alpha + (b.alpha - a.alpha) * t);
}

/** Color stops for a canvas gradient (offset 0..1, rgba() string). oklch is approximated with extra sRGB stops. */
export function canvasStops(g: Gradient, perSegment = 24): { offset: number; color: string }[] {
  const st = g.stops.map((s) => ({ c: parseColor(s.color), p: clamp(s.pos / 100) })).sort((a, b) => a.p - b.p);
  const css = (c: RGBA) => `rgba(${b255(c.r)}, ${b255(c.g)}, ${b255(c.b)}, ${round(clamp(c.alpha), 4)})`;
  if (!st.length) return [];
  const out: { offset: number; color: string }[] = [];
  for (let i = 0; i < st.length; i++) {
    out.push({ offset: st[i].p, color: css(clip(st[i].c)) });
    if (g.space === "oklch" && i < st.length - 1 && st[i + 1].p > st[i].p) {
      for (let k = 1; k < perSegment; k++) {
        const t = k / perSegment;
        out.push({ offset: st[i].p + (st[i + 1].p - st[i].p) * t, color: css(mixOklch(st[i].c, st[i + 1].c, t)) });
      }
    }
  }
  return out;
}

/** Start/end points of a CSS linear-gradient line for a w×h box. */
export function linearGradientLine(angleDeg: number, w: number, h: number): [number, number, number, number] {
  const a = (angleDeg * Math.PI) / 180;
  const len = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a));
  const dx = (Math.sin(a) * len) / 2, dy = (-Math.cos(a) * len) / 2;
  return [w / 2 - dx, h / 2 - dy, w / 2 + dx, h / 2 + dy];
}
