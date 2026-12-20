import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCHEDULE,
  DEFAULT_SLOT_RULES,
  addDays,
  canCreateRole,
  effectivePermissions,
  formatTime12,
  istNow,
  istToUtc,
  normalizeIndianMobile,
  planDay,
  tokenFor,
  validateSchedule,
} from "./index";

describe("time", () => {
  it("converts UTC to IST date and minutes", () => {
    // 2026-01-05 20:00 UTC = 2026-01-06 01:30 IST
    const now = istNow(new Date("2026-01-05T20:00:00Z"));
    expect(now).toEqual({ date: "2026-01-06", minutes: 90, weekday: 2 });
  });
  it("round-trips IST to UTC", () => {
    expect(istToUtc("2026-01-06", "10:00").toISOString()).toBe("2026-01-06T04:30:00.000Z");
  });
  it("formats 12h time", () => {
    expect(formatTime12("16:05")).toBe("4:05 PM");
    expect(formatTime12("00:30")).toBe("12:30 AM");
  });
  it("adds days across months", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
  });
});

describe("planDay", () => {
  const base = {
    schedule: DEFAULT_SCHEDULE,
    rules: DEFAULT_SLOT_RULES,
    closures: [],
    bookedBySlot: {},
    now: { date: "2026-01-01", minutes: 0 },
  };

  it("is closed on Sunday", () => {
    expect(planDay({ ...base, date: "2026-01-04" }).open).toBe(false);
  });

  it("builds 16 morning and 8 evening slots of 15 minutes", () => {
    const plan = planDay({ ...base, date: "2026-01-05" });
    expect(plan.sessions.map((s) => s.slots.length)).toEqual([16, 8]);
    const evening = plan.sessions[1]!.slots[0]!;
    expect(evening).toMatchObject({ start: "16:00", end: "16:15", index: 16, capacity: 3 });
  });

  it("marks full and past slots as non-bookable", () => {
    const plan = planDay({
      ...base,
      date: "2026-01-05",
      bookedBySlot: { "10:15": 3 },
      now: { date: "2026-01-05", minutes: 10 * 60 },
    });
    const [first, second, third] = plan.sessions[0]!.slots;
    expect(first!.bookable).toBe(false); // 10:00 is inside the 30 min lead time
    expect(second!.bookable).toBe(false); // full
    expect(third!.bookable).toBe(true); // 10:30 is exactly 30 minutes away
  });

  it("respects closures", () => {
    const plan = planDay({ ...base, date: "2026-01-05", closures: [{ date: "2026-01-05", reason: "Holi" }] });
    expect(plan).toMatchObject({ open: false, closedReason: "Holi" });
  });
});

describe("tokens", () => {
  it("follow time order", () => {
    expect(tokenFor(0, 1, 3)).toBe(1);
    expect(tokenFor(2, 3, 3)).toBe(9);
  });
});

describe("validateSchedule", () => {
  it("accepts the default", () => expect(validateSchedule(DEFAULT_SCHEDULE)).toBeNull());
  it("rejects overlaps", () => {
    const bad = DEFAULT_SCHEDULE.map(() => [
      { id: "a", labelEn: "A", labelHi: "A", start: "10:00", end: "12:00" },
      { id: "b", labelEn: "B", labelHi: "B", start: "11:00", end: "13:00" },
    ]);
    expect(validateSchedule(bad)).toMatch(/overlap/);
  });
});

describe("mobile numbers", () => {
  it.each([
    ["9410138690", "919410138690"],
    ["094101 38690", "919410138690"],
    ["+91 70555 95111", "917055595111"],
  ])("normalises %s", (input, out) => expect(normalizeIndianMobile(input)).toBe(out));
  it("rejects landlines and short numbers", () => {
    expect(normalizeIndianMobile("12345")).toBeNull();
    expect(normalizeIndianMobile("5946123456")).toBeNull();
  });
});

describe("permissions", () => {
  it("never gives staff clinical or admin rights", () => {
    expect(effectivePermissions("staff", ["bookings.view", "records.clinical", "staff.manage"])).toEqual(["bookings.view"]);
  });
  it("lets doctors create staff only", () => {
    expect(canCreateRole("doctor", "staff")).toBe(true);
    expect(canCreateRole("doctor", "admin")).toBe(false);
    expect(canCreateRole("staff", "staff")).toBe(false);
  });
});
