/**
 * Reading what a barcode scanner (or the phone camera) gives us.
 *
 * A scanner in keyboard mode types the code and presses Enter. What it types:
 * - a plain 1D barcode: EAN-13 / EAN-8 / UPC-A digits, or Code 128 text (our own "DK0000123");
 * - a GS1 2D code (QR / DataMatrix on many Indian medicine packs): Application Identifiers
 *   such as (01) GTIN, (17) expiry YYMMDD, (10) batch, (21) serial. Fields of variable
 *   length end with the GS character (ASCII 29), which some scanners drop or send as
 *   another character; human-readable "(01)…(17)…" and GS1 Digital Link URLs also occur;
 * - a free-text label (some Indian QR codes): "Batch No.: AB123 Exp: 12/2027".
 *
 * `parseScan` returns the key to look up (`code`) and whatever batch/expiry it found.
 */

// Code 128 encoder for printing our own stickers (packages/ui Code128 draws it).
export * from "./code128";

export type ScanInfo = {
  raw: string;
  /** Key for the pharmacy_barcodes table: GTIN-14 for retail barcodes, else the cleaned text. */
  code: string;
  kind: "own" | "gtin" | "gs1" | "text";
  gtin?: string;
  batch?: string;
  /** YYYY-MM */
  expiry?: string;
  serial?: string;
};

const GS = "\u001d";
/** Our own sticker codes: DK + 7 digits (Daksh Medical Store). */
export const OWN_PREFIX = "DK";
export const ownCode = (n: number) => `${OWN_PREFIX}${String(n).padStart(7, "0")}`;
export const isOwnCode = (s: string) => /^DK\d{7}$/.test(s);

/** GS1 check digit (mod 10, weights 3/1 from the right) of the digits before it. */
export function gs1CheckDigit(body: string) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const d = body.charCodeAt(body.length - 1 - i) - 48;
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}
export const validGtin = (digits: string) => /^\d{8}$|^\d{12,14}$/.test(digits) && gs1CheckDigit(digits.slice(0, -1)) === Number(digits.at(-1));

/**
 * The lookup key. Retail barcodes (EAN-8, UPC-A, EAN-13, GTIN-14) become GTIN-14 so the
 * EAN-13 on a strip and the (01) GTIN inside the pack's QR code match the same medicine.
 */
export function normalizeCode(s: string) {
  const t = s.replace(/[\s\u0000-\u001f]/g, "").toUpperCase();
  if (/^\d+$/.test(t) && [8, 12, 13, 14].includes(t.length) && validGtin(t)) return t.padStart(14, "0");
  return t.slice(0, 80);
}

/** YYMMDD (DD 00 = end of month) → YYYY-MM. */
function gs1Date(v: string) {
  if (!/^\d{6}$/.test(v)) return undefined;
  const yy = Number(v.slice(0, 2));
  const mm = Number(v.slice(2, 4));
  if (mm < 1 || mm > 12) return undefined;
  // GS1 rule of thumb for 2-digit years: these are all 20xx for medicines on sale now.
  return `${2000 + yy}-${String(mm).padStart(2, "0")}`;
}

/** Fixed-length AIs we may meet on medicine packs (length of the data, not counting the AI). */
const FIXED: Record<string, number> = { "00": 18, "01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6 };
/** Variable-length AIs (max length). */
const VARIABLE: Record<string, number> = { "10": 20, "21": 20, "22": 20, "240": 30, "241": 30, "30": 8, "37": 8, "710": 20, "711": 20, "712": 20, "713": 20, "714": 20, "91": 90, "92": 90 };

function aiAt(s: string, i: number) {
  for (const len of [2, 3]) {
    const ai = s.slice(i, i + len);
    if (ai in FIXED || ai in VARIABLE) return ai;
  }
  return null;
}

/** Element string without separators: a variable field ends where the next known AI fits. */
function endOfVariable(s: string, start: number, max: number) {
  const gs = s.indexOf(GS, start);
  const hard = Math.min(gs === -1 ? s.length : gs, start + max);
  if (gs !== -1 && gs <= start + max) return gs;
  // No separator (the scanner dropped it): stop before a date AI ("17"/"11"/"15" + a valid YYMMDD)
  // that ends the code or is followed by another AI. A serial (21) after the batch can't be told
  // apart without the separator, so the batch may then be too long; staff see and fix it.
  for (let j = start + 1; j < hard; j++) {
    const ai = s.slice(j, j + 2);
    if ((ai === "17" || ai === "11" || ai === "15") && /^\d{6}$/.test(s.slice(j + 2, j + 8)) && gs1Date(s.slice(j + 2, j + 8)) && (j + 8 === s.length || aiAt(s, j + 8))) return j;
  }
  return hard;
}

function parseElementString(s: string): Partial<ScanInfo> | null {
  const out: Partial<ScanInfo> = {};
  let i = 0;
  let seen = 0;
  while (i < s.length) {
    if (s[i] === GS) {
      i++;
      continue;
    }
    const ai = aiAt(s, i);
    if (!ai) return seen ? out : null;
    i += ai.length;
    let v: string;
    if (ai in FIXED) {
      v = s.slice(i, i + FIXED[ai]!);
      if (v.length !== FIXED[ai]) return seen ? out : null;
      i += FIXED[ai]!;
    } else {
      const end = endOfVariable(s, i, VARIABLE[ai]!);
      v = s.slice(i, end);
      i = end;
    }
    seen++;
    if (ai === "01" || ai === "02") out.gtin = v;
    else if (ai === "17") out.expiry = gs1Date(v) ?? out.expiry;
    else if (ai === "10") out.batch = v;
    else if (ai === "21") out.serial = v;
  }
  return seen ? out : null;
}

/** "(01)08901234567890(17)271231(10)AB123" */
function parseHumanReadable(s: string): Partial<ScanInfo> | null {
  if (!/^\(\d{2,4}\)/.test(s)) return null;
  const out: Partial<ScanInfo> = {};
  for (const m of s.matchAll(/\((\d{2,4})\)([^(]*)/g)) {
    const [, ai, v] = m as unknown as [string, string, string];
    if (ai === "01" || ai === "02") out.gtin = v.trim();
    else if (ai === "17") out.expiry = gs1Date(v.trim()) ?? out.expiry;
    else if (ai === "10") out.batch = v.trim();
    else if (ai === "21") out.serial = v.trim();
  }
  return out.gtin || out.batch ? out : null;
}

/** GS1 Digital Link: https://example.com/01/08901234567890/10/AB123?17=271231 */
function parseDigitalLink(s: string): Partial<ScanInfo> | null {
  if (!/^https?:\/\//i.test(s)) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const parts = u.pathname.split("/").filter(Boolean);
  const out: Partial<ScanInfo> = {};
  for (let i = 0; i + 1 < parts.length; i++) {
    const v = decodeURIComponent(parts[i + 1]!);
    if (parts[i] === "01" && /^\d{14}$/.test(v)) out.gtin = v;
    if (parts[i] === "10") out.batch = v;
    if (parts[i] === "21") out.serial = v;
  }
  const exp = u.searchParams.get("17");
  if (exp) out.expiry = gs1Date(exp);
  for (const k of ["gtin", "batch", "exp", "expiry"]) {
    const v = u.searchParams.get(k);
    if (!v) continue;
    if (k === "gtin" && /^\d{8,14}$/.test(v)) out.gtin = v.padStart(14, "0");
    if (k === "batch") out.batch = v;
    if (k.startsWith("exp")) out.expiry = textExpiry(v) ?? out.expiry;
  }
  return out.gtin ? out : null;
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** "12/2027", "12/27", "DEC 2027", "2027-12" → 2027-12 */
function textExpiry(v: string) {
  const t = v.toUpperCase().trim();
  let m = /^(\d{4})[-/.](\d{1,2})/.exec(t);
  if (m) return `${m[1]}-${m[2]!.padStart(2, "0")}`;
  m = /^(\d{1,2})[-/.](\d{2}|\d{4})\b/.exec(t);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return `${m[2]!.length === 2 ? `20${m[2]}` : m[2]}-${m[1]!.padStart(2, "0")}`;
  m = /^([A-Z]{3})[A-Z]*[-/.\s]*(\d{2}|\d{4})\b/.exec(t);
  if (m && MONTHS.includes(m[1]!)) return `${m[2]!.length === 2 ? `20${m[2]}` : m[2]}-${String(MONTHS.indexOf(m[1]!) + 1).padStart(2, "0")}`;
  return undefined;
}

/** Free text on some Indian QR codes: "Batch No.: AB123, Exp. Date: 12/2027, GTIN: 08901…" */
function parseLabelledText(s: string): Partial<ScanInfo> | null {
  if (s.length < 8 || !/[A-Za-z]{3,}/.test(s)) return null;
  const out: Partial<ScanInfo> = {};
  const batch = /\b(?:batch|b\.?\s?no|lot)\.?\s*(?:no\.?|number)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9/-]{1,19})/i.exec(s);
  if (batch) out.batch = batch[1]!.toUpperCase();
  const exp = /\b(?:exp(?:iry)?|use before|best before)\.?\s*(?:date)?\s*[:-]?\s*([A-Z]{3,9}[-/.\s]*\d{2,4}|\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2})/i.exec(s);
  if (exp) out.expiry = textExpiry(exp[1]!);
  const gtin = /\b(?:gtin|upc|ean|product\s*code)\s*[:#-]?\s*(\d{8,14})\b/i.exec(s);
  if (gtin) out.gtin = gtin[1]!.padStart(14, "0");
  return out.batch || out.expiry || out.gtin ? out : null;
}

export function parseScan(input: string): ScanInfo {
  // Symbology identifier some scanners add: ]C1 (GS1-128), ]d2 (GS1 DataMatrix), ]Q3 (GS1 QR), ]e0.
  let s = input.replace(/\r|\n/g, "").trim();
  s = s.replace(/^\][A-Za-z][0-9]/, "");
  // Scanners that can't type GS sometimes send it as one of these.
  s = s.replace(/<GS>|\\x1d|\u241d|~1|\^\]/gi, GS);
  const raw = input.trim();
  const own = s.toUpperCase();
  if (isOwnCode(own)) return { raw, code: own, kind: "own" };
  if (/^\d+$/.test(s) && [8, 12, 13, 14].includes(s.length) && validGtin(s)) {
    const gtin = s.padStart(14, "0");
    return { raw, code: gtin, kind: "gtin", gtin };
  }
  const gs1 = (s.startsWith("01") || s.startsWith("02") || s.startsWith(GS) ? parseElementString(s.replace(/^\u001d+/, "")) : null) ?? parseHumanReadable(s) ?? parseDigitalLink(s);
  if (gs1 && (gs1.gtin || gs1.batch)) {
    const gtin = gs1.gtin && validGtin(gs1.gtin) ? gs1.gtin.padStart(14, "0") : gs1.gtin;
    return { raw, code: gtin ? normalizeCode(gtin) : normalizeCode(s), kind: "gs1", ...gs1, gtin };
  }
  const text = parseLabelledText(s);
  if (text) return { raw, code: text.gtin ?? normalizeCode(s), kind: "text", ...text };
  return { raw, code: normalizeCode(s), kind: "text" };
}

/**
 * Telling a "keyboard wedge" scanner from a person typing. A scanner types a
 * whole code in a burst (a few ms per character) and usually ends it with
 * Enter or Tab; people leave 80 ms or more between keys.
 *
 * Feed every character key to `key()` and Enter/Tab or a pause to `end()`.
 * Characters arrive in the focused input until `holdAfter` fast keys have come
 * in a row; from then on `hold` says to keep them out (preventDefault). At the
 * end the caller gets either `scan` (put the input back as it was before the
 * burst, then use the code) or `replay` (a short fast burst that was held back
 * but is not a code: type it into the input after all). No result: ordinary
 * typing, nothing to do.
 */
export type BurstEnd = { scan: string; replay?: undefined } | { replay: string; scan?: undefined };
export class ScanBurst {
  private chars: string[] = [];
  private last = -Infinity;
  private held = false;
  constructor(
    public minLength = 6,
    /** Most ms between two characters of one burst. */
    public gap = 35,
    public holdAfter = 4,
  ) {}
  get length() {
    return this.chars.length;
  }
  get lastAt() {
    return this.last;
  }
  /** A typed character at time `t` (ms). `ended` is the earlier burst that a pause before this key finished. */
  key(ch: string, t: number): { hold: boolean; first: boolean; ended?: BurstEnd } {
    const ended = this.chars.length && t - this.last > this.gap ? this.end() : undefined;
    this.chars.push(ch);
    this.last = t;
    if (this.chars.length >= this.holdAfter) this.held = true;
    return { hold: this.held, first: this.chars.length === 1, ended };
  }
  /** Enter, Tab or a pause. */
  end(): BurstEnd | undefined {
    const text = this.chars.join("");
    const held = this.held;
    this.chars = [];
    this.held = false;
    this.last = -Infinity;
    if (held && text.replace(/\u001d/g, "").length >= this.minLength) return { scan: text };
    if (held) return { replay: text };
    return undefined;
  }
}

/** Run a list of keys through ScanBurst (for tests and replaying logs): the codes found. */
export function scansIn(keys: { key: string; t: number }[], minLength = 6, gap = 35, pauseMs = 100) {
  const b = new ScanBurst(minLength, gap);
  const out: string[] = [];
  const take = (e?: BurstEnd) => e?.scan && out.push(e.scan);
  for (const k of keys) {
    if (b.length && k.t - b.lastAt > pauseMs) take(b.end());
    if (k.key === "Enter" || k.key === "Tab") take(b.end());
    else take(b.key(k.key, k.t).ended);
  }
  take(b.end());
  return out;
}
