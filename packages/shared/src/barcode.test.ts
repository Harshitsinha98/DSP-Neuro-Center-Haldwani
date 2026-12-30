import { describe, expect, it } from "vitest";
import { gs1CheckDigit, normalizeCode, ownCode, parseScan } from "./barcode";

describe("barcode scans", () => {
  it("EAN-13 on a strip becomes GTIN-14", () => {
    const r = parseScan("8901030865275");
    expect(r.kind).toBe("gtin");
    expect(r.code).toBe("08901030865275");
  });
  it("a wrong check digit is not treated as a GTIN", () => {
    expect(parseScan("8901030865271").kind).toBe("text");
  });
  it("GS1 DataMatrix with GS separators", () => {
    const r = parseScan("]d2010890103086527517271231" + "10AB12C" + "\u001d" + "21SER99");
    expect(r).toMatchObject({ kind: "gs1", code: "08901030865275", expiry: "2027-12", batch: "AB12C", serial: "SER99" });
  });
  it("GS1 without separators: batch last", () => {
    expect(parseScan("01089010308652751727063010BN4471")).toMatchObject({ gtin: "08901030865275", expiry: "2027-06", batch: "BN4471" });
  });
  it("GS1 without separators: expiry after the batch", () => {
    expect(parseScan("010890103086527510BN447117270630")).toMatchObject({ batch: "BN4471", expiry: "2027-06" });
  });
  it("matches the strip EAN and the QR GTIN to one key", () => {
    expect(parseScan("(01)08901030865275(17)280131(10)X9").code).toBe(parseScan("8901030865275").code);
  });
  it("human readable and digital link forms", () => {
    expect(parseScan("(01)08901030865275(17)280131(10)X9")).toMatchObject({ batch: "X9", expiry: "2028-01" });
    expect(parseScan("https://id.gs1.org/01/08901030865275/10/LOT7?17=290500")).toMatchObject({ gtin: "08901030865275", batch: "LOT7", expiry: "2029-05" });
  });
  it("labelled text QR used by some Indian packs", () => {
    expect(parseScan("Brand: Pregaba 75, Batch No.: PG2311, Exp. Date: 11/2027, Mfg Lic: X")).toMatchObject({ kind: "text", batch: "PG2311", expiry: "2027-11" });
    expect(parseScan("B.No: AX12 EXP DEC 2026")).toMatchObject({ batch: "AX12", expiry: "2026-12" });
  });
  it("our own sticker codes", () => {
    expect(ownCode(123)).toBe("DK0000123");
    expect(parseScan("dk0000123")).toMatchObject({ kind: "own", code: "DK0000123" });
  });
  it("check digit and normalising", () => {
    expect(gs1CheckDigit("890103086527")).toBe(5);
    expect(normalizeCode(" 8901030865275\r")).toBe("08901030865275");
    expect(normalizeCode("abc-12")).toBe("ABC-12");
  });
});
