// Pure number / base conversion helpers (BigInt, no DOM; runnable under node).

export type Parsed = { ok: true; value: bigint } | { ok: false; error: string };

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";
const PREFIX: Record<string, number> = { "0x": 16, "0b": 2, "0o": 8 };

/**
 * Parse an integer in `base` (2–36). Accepts a leading sign, spaces/underscores/apostrophes as
 * separators and the 0x/0b/0o prefix that matches the base (in base 10 any prefix switches base).
 */
export function parseBig(input: string, base: number): Parsed {
  if (!Number.isInteger(base) || base < 2 || base > 36) return { ok: false, error: "Base must be 2–36" };
  let s = input.trim().replace(/[\s_']/g, "").toLowerCase();
  if (!s) return { ok: false, error: "Empty" };
  let neg = false;
  if (s[0] === "-" || s[0] === "+") {
    neg = s[0] === "-";
    s = s.slice(1);
  }
  const p = s.slice(0, 2);
  if (p in PREFIX && s.length > 2 && (PREFIX[p] === base || base === 10)) {
    base = PREFIX[p];
    s = s.slice(2);
  }
  if (!s) return { ok: false, error: "No digits" };
  const b = BigInt(base);
  let v = 0n;
  for (const ch of s) {
    const d = DIGITS.indexOf(ch);
    if (d < 0 || d >= base) return { ok: false, error: `“${ch}” is not a base-${base} digit` };
    v = v * b + BigInt(d);
  }
  return { ok: true, value: neg ? -v : v };
}

export function toBase(v: bigint, base: number, upper = false): string {
  const s = v.toString(base);
  return upper ? s.toUpperCase() : s;
}

export function bitLength(v: bigint): number {
  const a = v < 0n ? -v : v;
  return a === 0n ? 0 : a.toString(2).length;
}

/** Binary padded to whole bytes, grouped "00000001 00000000". */
export function groupBinary(v: bigint): string {
  const neg = v < 0n;
  const s = (neg ? -v : v).toString(2);
  const padded = s.padStart(Math.ceil(s.length / 8) * 8, "0");
  return (neg ? "-" : "") + (padded.match(/.{8}/g) ?? []).join(" ");
}

/** Two's complement bit pattern for `bits` width, or null when the value doesn't fit. */
export function twosComplement(v: bigint, bits: number): { bin: string; hex: string } | null {
  const B = BigInt(bits);
  const size = 1n << B;
  if (v >= size || v < -(size >> 1n)) return null;
  const u = v < 0n ? size + v : v;
  const bin = u.toString(2).padStart(bits, "0");
  return { bin: (bin.match(/.{8}/g) ?? []).join(" "), hex: u.toString(16).toUpperCase().padStart(bits / 4, "0") };
}

export function textToHex(text: string): string {
  return Array.from(new TextEncoder().encode(text), (b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
}

export function hexToText(hex: string): { ok: true; text: string } | { ok: false; error: string } {
  const s = hex.replace(/0x/gi, "").replace(/[\s,:;\-\\x]/gi, "");
  if (!s) return { ok: true, text: "" };
  if (!/^[0-9a-f]*$/i.test(s)) return { ok: false, error: "Only hex digits 0–9 and A–F allowed" };
  if (s.length % 2) return { ok: false, error: "Odd number of hex digits" };
  const bytes = new Uint8Array(s.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, error: "Not valid UTF-8" };
  }
}

const ROMAN: [number, string][] = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];

export function toRoman(n: number): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 3999) return null;
  let out = "";
  for (const [v, r] of ROMAN) while (n >= v) {
    out += r;
    n -= v;
  }
  return out;
}

export function fromRoman(s: string): number | null {
  const t = s.trim().toUpperCase();
  if (!t || !/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(t)) return null;
  let n = 0;
  let i = 0;
  for (const [v, r] of ROMAN) while (t.startsWith(r, i)) {
    n += v;
    i += r.length;
  }
  return n;
}
