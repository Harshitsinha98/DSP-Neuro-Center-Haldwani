import {
  SEAT_HOLDING,
  addDays,
  bookingCode,
  istNow,
  planDay,
  tokenFor,
  type BookingSource,
  type DayPlan,
  type Gender,
  type Slot,
  type SlotRules,
  type Stage,
} from "@dsp/shared";
import type { Env } from "../env";
import { newId, randomBytes, randomToken } from "../lib/crypto";
import { auditStmt, getSettings, nowIso, rulesForService, type ServiceRow } from "../lib/db";
import { ApiError } from "../lib/http";
import { cancelAppointmentNotifications, notifyChange, scheduleAppointmentReminders } from "./notifications";

const HOLDING_SQL = SEAT_HOLDING.map((s) => `'${s}'`).join(",");

export async function getService(db: D1Database, idOrSlug: string): Promise<ServiceRow> {
  const row = await db
    .prepare("SELECT * FROM services WHERE (id = ? OR slug = ?) AND active = 1")
    .bind(idOrSlug, idOrSlug)
    .first<ServiceRow>();
  if (!row) throw new ApiError(404, "Service not found");
  return row;
}

export type DoctorLeave = { date: string; doctorId: string; doctorName: string; reason: string | null };
export type PlanWithLeave = DayPlan & { doctorLeave?: DoctorLeave };

/**
 * Days off of the doctor who runs this service. A consultation belongs to the
 * service's doctor, or the primary doctor when the service has none. Services
 * without a doctor of their own that are not consultations (X-ray, tests only)
 * keep running when the doctor is away.
 */
export async function leaveFor(db: D1Database, service: ServiceRow, from: string, to = from): Promise<DoctorLeave[]> {
  const doctorId = (service as ServiceRow & { doctor_id?: string | null }).doctor_id ?? null;
  if (!doctorId && service.category !== "consultation") return [];
  const { results } = await db
    .prepare(
      `SELECT l.date, l.doctor_id, u.name, l.reason FROM doctor_leave l JOIN users u ON u.id = l.doctor_id
       WHERE l.date BETWEEN ? AND ? AND l.doctor_id = COALESCE(?, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1))`,
    )
    .bind(from, to, doctorId)
    .all<{ date: string; doctor_id: string; name: string; reason: string | null }>();
  return results.map((r) => ({ date: r.date, doctorId: r.doctor_id, doctorName: r.name, reason: r.reason }));
}

/** Leave days written as closures, for the online date picker (the website shows the reason). */
export async function leaveClosures(db: D1Database, service: ServiceRow, from: string, to = from) {
  return (await leaveFor(db, service, from, to)).map((l) => ({ date: l.date, reason: leaveReason(l) }));
}
export const leaveReason = (l: DoctorLeave) => `डॉक्टर छुट्टी पर · ${l.doctorName} on leave`;

/**
 * The day's slots for a service. A doctor's leave closes the day for online
 * booking; staff (`staff: true`, or a negative lead time, which only staff
 * screens use) still see the slots, with `plan.doctorLeave` set so the screen
 * can warn before booking.
 */
export async function loadDayPlan(
  db: D1Database,
  service: ServiceRow,
  date: string,
  opts: { leadMinutes?: number; staff?: boolean } = {},
): Promise<{ plan: PlanWithLeave; rules: SlotRules; leave: DoctorLeave | null }> {
  const staff = opts.staff ?? (opts.leadMinutes !== undefined && opts.leadMinutes < 0);
  const s = await getSettings(db, ["schedule", "slot_rules"]);
  const rules = rulesForService(s.slot_rules, service);
  const [{ results: counts }, { results: closures }, leaves] = await Promise.all([
    db
      .prepare(
        `SELECT slot_start, COUNT(*) AS n FROM appointments
         WHERE date = ? AND service_id = ? AND status IN (${HOLDING_SQL}) GROUP BY slot_start`,
      )
      .bind(date, service.id)
      .all<{ slot_start: string; n: number }>(),
    db.prepare("SELECT date, reason FROM closures WHERE date = ?").bind(date).all<{ date: string; reason: string }>(),
    leaveFor(db, service, date),
  ]);
  const leave = leaves[0] ?? null;
  const bookedBySlot = Object.fromEntries(counts.map((r) => [r.slot_start, r.n]));
  const all = leave && !staff ? [...closures, { date, reason: leaveReason(leave) }] : closures;
  const plan: PlanWithLeave = planDay({ date, schedule: s.schedule, rules, closures: all, bookedBySlot, now: istNow(), leadMinutes: opts.leadMinutes });
  if (leave) plan.doctorLeave = leave;
  return { plan, rules, leave };
}

export type PatientInput = { name: string; phone: string; age?: number | null; gender?: Gender | null; address?: string | null };

export async function nextPatientUid(db: D1Database): Promise<string> {
  // If the counter row is missing (e.g. after clearing test data), restart it after the highest number in use.
  await db
    .prepare("INSERT OR IGNORE INTO counters (name, value) SELECT 'patient_uid', COALESCE(MAX(CAST(substr(uid, -5) AS INTEGER)), 0) FROM patients")
    .run();
  const row = await db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'patient_uid' RETURNING value").first<{ value: number }>();
  if (!row) throw new Error("patient_uid counter missing");
  const yy = istNow().date.slice(2, 4);
  return `DSP-${yy}-${String(row.value).padStart(5, "0")}`;
}

/**
 * Families in India often share one mobile number, so a patient is matched on
 * phone + name (any case, spaces trimmed: the same rule as the unique index
 * idx_patients_phone_name). A different name on the same phone becomes a new
 * patient. Age and gender only fill blanks: an online form must not change
 * what the clinic already has on file (staff edit the record to change them).
 */
export async function findOrCreatePatient(db: D1Database, input: PatientInput, createdBy: string | null) {
  const find = () =>
    db
      .prepare("SELECT id, uid, age, gender FROM patients WHERE phone = ? AND lower(trim(name)) = lower(trim(?)) AND archived = 0 AND merged_into IS NULL LIMIT 1")
      .bind(input.phone, input.name)
      .first<{ id: string; uid: string; age: number | null; gender: string | null }>();
  const fillBlanks = async (p: { id: string; age: number | null; gender: string | null }) => {
    if ((input.age != null && p.age == null) || (input.gender && !p.gender)) {
      await db
        .prepare("UPDATE patients SET age = COALESCE(age, ?), gender = COALESCE(gender, ?), updated_at = ? WHERE id = ?")
        .bind(input.age ?? null, input.gender ?? null, nowIso(), p.id)
        .run();
    }
  };
  const existing = await find();
  if (existing) {
    await fillBlanks(existing);
    return { id: existing.id, uid: existing.uid, created: false };
  }
  const id = newId("pat");
  const uid = await nextPatientUid(db);
  const ts = nowIso();
  try {
    await db
      .prepare(
        `INSERT INTO patients (id, uid, name, phone, age, gender, address, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, uid, input.name.trim(), input.phone, input.age ?? null, input.gender ?? null, input.address ?? null, createdBy, ts, ts)
      .run();
  } catch (err) {
    // Two bookings for the same new patient at once: the other one created the record.
    if (!isUniqueViolation(err)) throw err;
    const other = await find();
    if (!other) throw err;
    await fillBlanks(other);
    return { id: other.id, uid: other.uid, created: false };
  }
  return { id, uid, created: true };
}

/** OPD visits within the validity window after a paid consultation count as follow-ups. */
async function isFollowup(db: D1Database, patientId: string, service: ServiceRow, date: string): Promise<boolean> {
  if (service.category !== "consultation") return false;
  const { reminders } = await getSettings(db, ["reminders"]);
  const since = addDays(date, -reminders.validityDays);
  const row = await db
    .prepare(
      `SELECT 1 FROM appointments WHERE patient_id = ? AND service_id = ? AND status = 'completed'
       AND is_followup = 0 AND date >= ? AND date < ? LIMIT 1`,
    )
    .bind(patientId, service.id, since, date)
    .first();
  return Boolean(row);
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

export type CreateAppointmentInput = {
  service: ServiceRow;
  date: string;
  slotStart: string;
  patientId: string;
  source: BookingSource;
  complaint?: string | null;
  referred?: boolean;
  createdBy: string | null;
  verified: boolean;
  /** Staff may add a walk-in to a full slot; the token goes after the day's regular tokens. */
  allowOverbook?: boolean;
  /** Staff may book inside the lead-time window or a slot that already started today. */
  ignoreLeadTime?: boolean;
};

export async function createAppointment(db: D1Database, input: CreateAppointmentInput) {
  const { service, date, slotStart } = input;
  const { plan, rules, leave } = await loadDayPlan(db, service, date, { leadMinutes: input.ignoreLeadTime ? -24 * 60 : undefined });
  if (!plan.open) throw new ApiError(409, plan.closedReason ? `Clinic closed: ${plan.closedReason}` : "Clinic is closed on this day");
  // Staff see the slots on a doctor's leave day; they confirm with overbook to book anyway.
  if (leave && !input.allowOverbook) throw new ApiError(409, `${leave.doctorName} is on leave on ${date}. Book anyway?`, "doctor_leave");
  const slots = plan.sessions.flatMap((s) => s.slots);
  const slot = slots.find((s) => s.start === slotStart);
  if (!slot) throw new ApiError(422, "This time is not in the clinic schedule");
  if (!input.ignoreLeadTime && !slot.bookable && slot.available > 0) throw new ApiError(409, "This time has passed, please pick a later slot");

  const followup = await isFollowup(db, input.patientId, service, date);
  const ts = nowIso();
  const status = input.verified ? "confirmed" : "booked";

  for (let attempt = 0; attempt < 4; attempt++) {
    const { results: taken } = await db
      .prepare(
        `SELECT token_no FROM appointments WHERE date = ? AND service_id = ? AND status != 'cancelled'`,
      )
      .bind(date, service.id)
      .all<{ token_no: number }>();
    const used = new Set(taken.map((t) => t.token_no));
    let token: number | null = null;
    for (let seat = 1; seat <= rules.patientsPerSlot; seat++) {
      const candidate = tokenFor(slot.index, seat, rules.patientsPerSlot);
      if (!used.has(candidate)) {
        token = candidate;
        break;
      }
    }
    const heldInSlot = slot.booked;
    if (token === null || heldInSlot >= rules.patientsPerSlot) {
      if (!input.allowOverbook) throw new ApiError(409, "This slot just filled up, please pick another time", "slot_full");
      const regularMax = slots.length * rules.patientsPerSlot;
      token = Math.max(regularMax, ...used) + 1;
    }

    const id = newId("apt");
    const code = bookingCode(randomBytes(6));
    try {
      await db
        .prepare(
          `INSERT INTO appointments (id, code, manage_token, patient_id, service_id, date, slot_start, slot_end, token_no,
             status, source, complaint, referred, is_followup, verified_at, status_changed_at, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          code,
          randomToken(18),
          input.patientId,
          service.id,
          date,
          slot.start,
          slot.end,
          token,
          status,
          input.source,
          input.complaint ?? null,
          input.referred ? 1 : 0,
          followup ? 1 : 0,
          input.verified ? ts : null,
          ts,
          input.createdBy,
          ts,
          ts,
        )
        .run();
      const appt = await getAppointment(db, id);
      await scheduleAppointmentReminders(db, appt);
      return appt;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Another booking took this token (or the code collided). Reload and retry.
      const fresh = await loadDayPlan(db, service, date, { leadMinutes: input.ignoreLeadTime ? -24 * 60 : undefined });
      const again = fresh.plan.sessions.flatMap((s) => s.slots).find((s) => s.start === slotStart);
      if (again) slot.booked = again.booked;
    }
  }
  throw new ApiError(409, "Could not reserve this slot, please try again");
}

export type AppointmentView = {
  id: string;
  code: string;
  manage_token: string;
  patient_id: string;
  patient_uid: string;
  patient_name: string;
  patient_phone: string;
  patient_age: number | null;
  patient_gender: string | null;
  whatsapp_opt_in: number;
  service_id: string;
  service_code: string;
  service_name_en: string;
  service_name_hi: string;
  service_prep_hi: string;
  service_prep_en: string;
  date: string;
  slot_start: string;
  slot_end: string;
  token_no: number;
  status: string;
  source: string;
  complaint: string | null;
  referred: number;
  is_followup: number;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
  doctor_id: string | null;
  /** NULL = general OPD, not tied to one doctor: any doctor with full rights may take it. */
  assigned_doctor_id: string | null;
  doctor_name: string | null;
};

export const APPOINTMENT_SELECT = `
  SELECT a.id, a.code, a.manage_token, a.patient_id, p.uid AS patient_uid, p.name AS patient_name, p.phone AS patient_phone,
         p.age AS patient_age, p.gender AS patient_gender, p.whatsapp_opt_in,
         a.service_id, s.code AS service_code, s.name_en AS service_name_en, s.name_hi AS service_name_hi,
         s.prep_hi AS service_prep_hi, s.prep_en AS service_prep_en,
         a.date, a.slot_start, a.slot_end, a.token_no, a.status, a.source, a.complaint, a.referred, a.is_followup,
         a.verified_at, a.created_at, a.updated_at,
         COALESCE(a.doctor_id, s.doctor_id, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1)) AS doctor_id,
         COALESCE(a.doctor_id, s.doctor_id) AS assigned_doctor_id,
         (SELECT name FROM users WHERE id = COALESCE(a.doctor_id, s.doctor_id, (SELECT user_id FROM doctor_profiles WHERE is_primary = 1 LIMIT 1))) AS doctor_name
  FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN services s ON s.id = a.service_id`;

export async function getAppointment(db: D1Database, id: string): Promise<AppointmentView> {
  const row = await db.prepare(`${APPOINTMENT_SELECT} WHERE a.id = ?`).bind(id).first<AppointmentView>();
  if (!row) throw new ApiError(404, "Appointment not found");
  return row;
}

export function tokenLabel(appt: Pick<AppointmentView, "service_code" | "token_no">): string {
  return `${appt.service_code}-${String(appt.token_no).padStart(2, "0")}`;
}

export type VisitNowInput = {
  service: ServiceRow;
  patientId: string;
  createdBy: string;
  status: "arrived" | "in_consultation";
  stage: Stage;
  doctorId?: string | null;
  referredBy?: string | null;
  priority?: boolean;
  complaint?: string | null;
};

/**
 * A visit that starts now, made by staff for a patient standing at the
 * counter (tests only, or a doctor seeing someone straight away). Unlike
 * createAppointment it does not need the clinic to be open: it takes the
 * first free seat from the current slot onwards, or, outside OPD hours or on
 * a holiday, the current time with a token after the day's last token.
 */
export async function createVisitNow(db: D1Database, input: VisitNowInput): Promise<AppointmentView> {
  const { service } = input;
  const s = await getSettings(db, ["schedule", "slot_rules"]);
  const rules = rulesForService(s.slot_rules, service);
  const now = istNow();
  const date = now.date;
  // Closures are ignored on purpose: staff may run tests on a clinic holiday.
  const plan = planDay({ date, schedule: s.schedule, rules, closures: [], bookedBySlot: {}, now, leadMinutes: -24 * 60 });
  const slots: Slot[] = plan.sessions.flatMap((x) => x.slots);
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const fromMin = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const from = slots.filter((x) => toMin(x.end) > now.minutes);
  const ts = nowIso();

  for (let attempt = 0; attempt < 4; attempt++) {
    const { results: taken } = await db
      .prepare("SELECT token_no FROM appointments WHERE date = ? AND service_id = ? AND status != 'cancelled'")
      .bind(date, service.id)
      .all<{ token_no: number }>();
    const used = new Set(taken.map((t) => t.token_no));
    let pick: { start: string; end: string; token: number } | null = null;
    for (const slot of from) {
      for (let seat = 1; seat <= rules.patientsPerSlot && !pick; seat++) {
        const token = tokenFor(slot.index, seat, rules.patientsPerSlot);
        if (!used.has(token)) pick = { start: slot.start, end: slot.end, token };
      }
      if (pick) break;
    }
    if (!pick) {
      // After hours or every seat taken: the current time, token after the last one.
      const cur = from[0] ?? null;
      const startMin = Math.floor(now.minutes / rules.slotMinutes) * rules.slotMinutes;
      const token = Math.max(slots.length * rules.patientsPerSlot, ...used) + 1;
      pick = cur && toMin(cur.start) <= now.minutes ? { start: cur.start, end: cur.end, token } : { start: fromMin(startMin), end: fromMin(Math.min(startMin + rules.slotMinutes, 23 * 60 + 59)), token };
    }
    const id = newId("apt");
    try {
      await db
        .prepare(
          `INSERT INTO appointments (id, code, manage_token, patient_id, service_id, date, slot_start, slot_end, token_no,
             status, source, complaint, referred, is_followup, verified_at, status_changed_at, created_by, created_at, updated_at,
             stage, stage_at, doctor_id, sent_to_doctor_at, referred_by, priority, arrived_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'walk_in', ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          bookingCode(randomBytes(6)),
          randomToken(18),
          input.patientId,
          service.id,
          date,
          pick.start,
          pick.end,
          pick.token,
          input.status,
          input.complaint ?? null,
          ts,
          ts,
          input.createdBy,
          ts,
          ts,
          input.stage,
          ts,
          input.doctorId ?? null,
          input.status === "in_consultation" ? ts : null,
          input.referredBy ?? null,
          input.priority ? 1 : 0,
          ts, // in the clinic now: vitals from this moment count for this visit
        )
        .run();
      return await getAppointment(db, id);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new ApiError(409, "Could not give a token, please try again");
}

/**
 * Cancel upcoming bookings (clinic holiday, doctor on leave): same effect as
 * cancelling each one at the desk. Reminders stop, online payments become
 * "refund due" and the patient gets the cancellation WhatsApp if they opted in.
 * A booking that changed in the meantime (arrived, already cancelled) is skipped.
 */
export async function cancelBookings(env: Env, ctx: { waitUntil(p: Promise<unknown>): void }, ids: string[], reason: string, userId: string) {
  const db = env.DB;
  let cancelled = 0;
  let whatsapp = 0;
  for (const id of ids) {
    const ts = nowIso();
    const res = await db
      .prepare("UPDATE appointments SET status = 'cancelled', cancelled_reason = ?, status_changed_at = ?, updated_at = ? WHERE id = ? AND status IN ('booked','confirmed')")
      .bind(reason, ts, ts, id)
      .run();
    if (!res.meta.changes) continue;
    cancelled++;
    await auditStmt(db, userId, "status", "appointment", id, { to: "cancelled", reason }).run();
    await cancelAppointmentNotifications(db, id);
    await db.prepare("UPDATE payments SET status = 'refund_due', updated_at = ? WHERE appointment_id = ? AND status = 'paid'").bind(ts, id).run();
    const appt = await getAppointment(db, id);
    if (appt.whatsapp_opt_in) whatsapp++;
    await notifyChange(env, ctx, "booking_cancelled", appt);
  }
  return { cancelled, whatsapp };
}
