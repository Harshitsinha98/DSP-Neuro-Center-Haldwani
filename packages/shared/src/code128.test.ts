import { describe, expect, it } from "vitest";
import { ownCode } from "./barcode";
import { CODE128_PATTERNS, code128Bars, code128Values, code128Widths } from "./code128";

/** Reference decoder written separately from the encoder: widths → values → text, checking the checksum. */
function decode(widths: number[]): string {
  const pats = widths.join("");
  const symbols: number[] = [];
  let i = 0;
  while (i < pats.length) {
    const rest = pats.slice(i);
    if (rest === CODE128_PATTERNS[106]) break;
    const v = CODE128_PATTERNS.indexOf(rest.slice(0, 6) as (typeof CODE128_PATTERNS)[number]);
    if (v < 0 || v > 105) throw new Error(`bad symbol at ${i}`);
    symbols.push(v);
    i += 6;
  }
  const check = symbols.pop()!;
  const sum = symbols.reduce((s, v, k) => s + v * (k === 0 ? 1 : k), 0);
  if (sum % 103 !== check) throw new Error("bad checksum");
  let set = symbols[0] === 105 ? "C" : symbols[0] === 104 ? "B" : "A";
  let out = "";
  for (const v of symbols.slice(1)) {
    if (set === "C") {
      if (v === 100) set = "B";
      else out += String(v).padStart(2, "0");
    } else if (v === 99) set = "C";
    else out += String.fromCharCode(v + 32);
  }
  return out;
}

describe("Code 128", () => {
  it("pattern table is well formed", () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
    CODE128_PATTERNS.forEach((p, v) => {
      const w = [...p].map(Number);
      expect(w.reduce((a, b) => a + b, 0)).toBe(v === 106 ? 13 : 11);
      // Code 128 parity: the bars of every symbol add up to an even number of modules.
      expect(w.filter((_, k) => k % 2 === 0).reduce((a, b) => a + b, 0) % 2).toBe(0);
      expect(w.every((x) => x >= 1 && x <= 4)).toBe(true);
    });
  });
  it("our own code DK0000123: B for DK0, then C for 00 01 23 (worked out by hand)", () => {
    // Start B=104, D=36, K=43, '0'=16, Code C=99, 00, 01, 23;
    // check = (104 + 36·1 + 43·2 + 16·3 + 99·4 + 0·5 + 1·6 + 23·7) mod 103 = 837 mod 103 = 13
    expect(code128Values("DK0000123")).toEqual([104, 36, 43, 16, 99, 0, 1, 23, 13]);
    expect(code128Values(ownCode(123))).toEqual(code128Values("DK0000123"));
  });
  it("text only stays in B", () => {
    // Start B, P J J 1 2 3 C; check = 879 mod 103 = 55
    expect(code128Values("PJJ123C")).toEqual([104, 48, 42, 42, 17, 18, 19, 35, 55]);
  });
  it("digits use set C, odd leftovers go back to B", () => {
    expect(code128Values("12345678").slice(0, -1)).toEqual([105, 12, 34, 56, 78]);
    expect(code128Values("1234567").slice(0, -1)).toEqual([105, 12, 34, 56, 100, 23]);
    expect(code128Values("DK123456").slice(0, -1)).toEqual([104, 36, 43, 99, 12, 34, 56]);
    // 4 digits in the middle aren't worth two switches.
    expect(code128Values("A1234B").slice(0, -1)).toEqual([104, 33, 17, 18, 19, 20, 34]);
    expect(code128Values("12").slice(0, -1)).toEqual([105, 12]);
  });
  it("round-trips through an independent decoder", () => {
    for (const s of ["DK0000001", "DK9999999", ownCode(4567), "AB-12/x", "0", "12", "123", "A12345678901B", "hello world 2027"]) {
      expect(decode(code128Widths(s))).toBe(s);
    }
  });
  it("bars with quiet zones: DK + 7 digits is 112 modules + 2×10 quiet", () => {
    const { bars, modules } = code128Bars("DK0000123");
    expect(modules).toBe(132);
    expect(bars[0]![0]).toBe(10);
    const last = bars.at(-1)!;
    expect(last[0] + last[1]).toBe(122);
  });
  it("refuses characters a label can't carry", () => {
    expect(() => code128Values("")).toThrow();
    expect(() => code128Values("a\tb")).toThrow();
    expect(() => code128Values("₹10")).toThrow();
  });
});
