/**
 * Code 128 encoder for our own pharmacy stickers (DK0000123) — no dependencies.
 *
 * Code set B for text, code set C (two digits per symbol) for digit runs, using
 * the minimum-length rules of ISO/IEC 15417 Annex E: start in C when the text
 * begins with 4+ digits (or is exactly 2 digits); switch to C for 4+ digits at the
 * end or 6+ in the middle; an odd run puts its first digit in B before switching.
 * Only printable ASCII (space … ~) is supported, which is all a label needs.
 */

/** Bar/space widths (in modules) of symbols 0–105, then STOP (106). Each symbol is 11 modules, STOP 13. */
export const CODE128_PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
] as const;

const START_B = 104;
const START_C = 105;
const CODE_B = 100; // in set C: switch to B
const CODE_C = 99; // in set B: switch to C
const STOP = 106;
/** Light modules on each side; the standard asks for at least 10. */
export const CODE128_QUIET = 10;

const isDigit = (ch: string) => ch >= "0" && ch <= "9";
function digitRun(s: string, i: number) {
  let j = i;
  while (j < s.length && isDigit(s[j]!)) j++;
  return j - i;
}

/** Symbol values from the start code up to and including the check symbol (no STOP). */
export function code128Values(text: string): number[] {
  if (!text) throw new Error("Code 128: nothing to encode");
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`Code 128: character ${JSON.stringify(ch)} is not supported`);
  }
  const out: number[] = [];
  let set: "B" | "C";
  let i = 0;
  const lead = digitRun(text, 0);
  if (lead >= 4 || (lead === 2 && text.length === 2)) {
    set = "C";
    out.push(START_C);
  } else {
    set = "B";
    out.push(START_B);
  }
  while (i < text.length) {
    if (set === "C") {
      if (digitRun(text, i) >= 2) {
        out.push(Number(text.slice(i, i + 2)));
        i += 2;
        continue;
      }
      out.push(CODE_B);
      set = "B";
      continue;
    }
    const run = digitRun(text, i);
    const atEnd = i + run === text.length;
    if (run >= 6 || (run >= 4 && atEnd)) {
      // Odd run: the first digit stays in B so the rest pairs up.
      if (run % 2 === 1) {
        out.push(text.charCodeAt(i) - 32);
        i++;
      }
      out.push(CODE_C);
      set = "C";
      continue;
    }
    out.push(text.charCodeAt(i) - 32);
    i++;
  }
  let sum = out[0]!;
  for (let k = 1; k < out.length; k++) sum += out[k]! * k;
  out.push(sum % 103);
  return out;
}

/**
 * Widths of alternating bars and spaces (starting with a bar) for the whole
 * symbol including STOP, without quiet zones.
 */
export function code128Widths(text: string): number[] {
  const widths: number[] = [];
  for (const v of [...code128Values(text), STOP]) for (const ch of CODE128_PATTERNS[v]!) widths.push(Number(ch));
  return widths;
}

/** Bars as [x, width] in modules, x counted from the left edge of the quiet zone. */
export function code128Bars(text: string, quiet = CODE128_QUIET): { bars: [number, number][]; modules: number } {
  const bars: [number, number][] = [];
  let x = quiet;
  code128Widths(text).forEach((w, k) => {
    if (k % 2 === 0) bars.push([x, w]);
    x += w;
  });
  return { bars, modules: x + quiet };
}
