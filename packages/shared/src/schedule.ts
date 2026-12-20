import { fromMinutes, isTime, toMinutes, weekdayOf } from "./time";

/** One working block in a day, e.g. morning OPD 10:00–14:00. */
export type Session = {
  id: string;
  labelEn: string;
  labelHi: string;
  start: string; // "HH:MM" IST
  end: string; // "HH:MM" IST, exclusive
};

/** Index 0 = Sunday … 6 = Saturday. An empty array means closed. */
export type WeeklySchedule = Session[][];

export type SlotRules = {
  /** Length of one slot in minutes. */
  slotMinutes: number;
  /** How many patients are booked into one slot (the "average" per slot). */
  patientsPerSlot: number;
  /** How many days ahead patients may book online. */
  bookingWindowDays: number;
  /** Online bookings must start at least this many minutes from now. */
  minLeadMinutes: number;
};

export const MORNING: Session = { id: "morning", labelEn: "Morning", labelHi: "सुबह", start: "10:00", end: "14:00" };
export const EVENING: Session = { id: "evening", labelEn: "Evening", labelHi: "शाम", start: "16:00", end: "18:00" };

/** Timings printed on the clinic letterhead: 10–2 and 4–6, Sunday closed. */
export const DEFAULT_SCHEDULE: WeeklySchedule = [
  [],
  [MORNING, EVENING],
  [MORNING, EVENING],
  [MORNING, EVENING],
  [MORNING, EVENING],
  [MORNING, EVENING],
  [MORNING, EVENING],
];

export const DEFAULT_SLOT_RULES: SlotRules = {
  slotMinutes: 15,
  patientsPerSlot: 3,
  bookingWindowDays: 14,
  minLeadMinutes: 30,
};

export type Slot = {
  sessionId: string;
  start: string;
  end: string;
  index: number; // position of the slot within the whole day, used for token numbers
  capacity: number;
  booked: number;
  available: number;
  bookable: boolean;
};

export type DayPlan = {
  date: string;
  open: boolean;
  closedReason?: string;
  sessions: { session: Session; slots: Slot[] }[];
};

export function validateSchedule(schedule: unknown): string | null {
  if (!Array.isArray(schedule) || schedule.length !== 7) return "Schedule must list 7 weekdays";
  for (const day of schedule) {
    if (!Array.isArray(day)) return "Each weekday must be a list of sessions";
    const sorted = [...day].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
    let lastEnd = -1;
    for (const s of sorted) {
      if (!s || typeof s.id !== "string" || !isTime(s.start) || !isTime(s.end)) return "Invalid session time";
      if (toMinutes(s.end) <= toMinutes(s.start)) return `Session ${s.labelEn || s.id} ends before it starts`;
      if (toMinutes(s.start) < lastEnd) return "Sessions on the same day overlap";
      lastEnd = toMinutes(s.end);
    }
  }
  return null;
}

export function validateSlotRules(rules: SlotRules): string | null {
  if (!Number.isInteger(rules.slotMinutes) || rules.slotMinutes < 5 || rules.slotMinutes > 120) return "Slot length must be 5–120 minutes";
  if (!Number.isInteger(rules.patientsPerSlot) || rules.patientsPerSlot < 1 || rules.patientsPerSlot > 50) return "Patients per slot must be 1–50";
  if (!Number.isInteger(rules.bookingWindowDays) || rules.bookingWindowDays < 1 || rules.bookingWindowDays > 90) return "Booking window must be 1–90 days";
  if (!Number.isInteger(rules.minLeadMinutes) || rules.minLeadMinutes < 0 || rules.minLeadMinutes > 1440) return "Lead time must be 0–1440 minutes";
  return null;
}

/**
 * Build the slot grid for one date.
 * `bookedBySlot` maps "HH:MM" slot start -> number of active bookings.
 * `now` is the current IST date/minutes; slots in the past (or inside the lead
 * time) are returned but marked non-bookable so staff views stay complete.
 */
export function planDay(opts: {
  date: string;
  schedule: WeeklySchedule;
  rules: SlotRules;
  closures: { date: string; reason: string }[];
  bookedBySlot: Record<string, number>;
  now: { date: string; minutes: number };
  leadMinutes?: number;
}): DayPlan {
  const { date, schedule, rules, closures, bookedBySlot, now } = opts;
  const closure = closures.find((c) => c.date === date);
  const sessions = schedule[weekdayOf(date)] ?? [];
  if (closure || sessions.length === 0) {
    return { date, open: false, closedReason: closure?.reason, sessions: [] };
  }
  const lead = opts.leadMinutes ?? rules.minLeadMinutes;
  const ordered = [...sessions].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  let index = 0;
  const out: DayPlan["sessions"] = [];
  for (const session of ordered) {
    const slots: Slot[] = [];
    for (let t = toMinutes(session.start); t + rules.slotMinutes <= toMinutes(session.end); t += rules.slotMinutes) {
      const start = fromMinutes(t);
      const booked = bookedBySlot[start] ?? 0;
      const capacity = rules.patientsPerSlot;
      const inPast = date < now.date || (date === now.date && t < now.minutes + lead);
      slots.push({
        sessionId: session.id,
        start,
        end: fromMinutes(t + rules.slotMinutes),
        index,
        capacity,
        booked,
        available: Math.max(0, capacity - booked),
        bookable: !inPast && booked < capacity,
      });
      index += 1;
    }
    out.push({ session, slots });
  }
  return { date, open: true, sessions: out };
}

/**
 * Token numbers follow time order: slot #0 seats get tokens 1..cap, slot #1
 * gets cap+1..2cap, and so on. `seat` is 1-based within the slot. Walk-ins
 * beyond capacity get tokens after the last regular token of the day.
 */
export function tokenFor(slotIndex: number, seat: number, patientsPerSlot: number): number {
  return slotIndex * patientsPerSlot + seat;
}
