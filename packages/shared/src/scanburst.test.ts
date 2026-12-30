import { describe, expect, it } from "vitest";
import { ScanBurst, scansIn } from "./barcode";

/** Keys typed `every` ms apart from time `start`. */
const typed = (s: string, every: number, start = 0) => [...s].map((key, i) => ({ key, t: start + i * every }));

describe("scanner bursts", () => {
  it("a fast burst ending with Enter is a scan", () => {
    const keys = typed("8901030865275", 8);
    expect(scansIn([...keys, { key: "Enter", t: keys.at(-1)!.t + 5 }])).toEqual(["8901030865275"]);
  });
  it("a fast burst without Enter ends on the pause", () => {
    expect(scansIn([...typed("DK0000012", 6), ...typed("x", 1, 500)])).toEqual(["DK0000012"]);
  });
  it("ordinary typing is not a scan", () => {
    expect(scansIn([...typed("paracetamol", 120), { key: "Enter", t: 2000 }])).toEqual([]);
  });
  it("too short a burst is not a scan", () => {
    expect(scansIn([...typed("12345", 5), { key: "Enter", t: 30 }])).toEqual([]);
  });
  it("two scans back to back", () => {
    const a = typed("8901030865275", 5);
    const b = typed("DK0000007", 5, 400);
    expect(scansIn([...a, { key: "Enter", t: 70 }, ...b, { key: "Enter", t: 450 }])).toEqual(["8901030865275", "DK0000007"]);
  });
  it("a person typing, then a scan into the same box", () => {
    const keys = [...typed("cro", 150), ...typed("8901030865275", 7, 600), { key: "Enter", t: 700 }];
    expect(scansIn(keys)).toEqual(["8901030865275"]);
  });
  it("GS separators stay in the code", () => {
    const keys = typed("0108901030865275", 4).concat([{ key: "\u001d", t: 66 }], typed("10AB1", 4, 70));
    expect(scansIn([...keys, { key: "Enter", t: 100 }])).toEqual(["0108901030865275\u001d10AB1"]);
  });
  it("holds keys back only after a few fast ones, and gives a short burst back", () => {
    const b = new ScanBurst(6, 35, 4);
    expect([b.key("a", 0).hold, b.key("b", 5).hold, b.key("c", 10).hold, b.key("d", 15).hold]).toEqual([false, false, false, true]);
    expect(b.end()).toEqual({ replay: "abcd" });
    expect(b.key("x", 100).first).toBe(true);
    expect(b.end()).toBeUndefined();
  });
});
